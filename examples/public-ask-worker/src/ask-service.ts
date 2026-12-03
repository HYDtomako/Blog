import {
  RequestProblem,
  responseModes,
  fitResponseResults,
  type AskEntry,
  type NlWebRequest,
  type NlWebResult,
} from "./protocol.ts";
import { deriveAnonymousActor, MissingActorKeyError } from "./actor.ts";
import { RequestEnvelopeProblem } from "./request-envelope.ts";
import { verifyBrowserChallenge, type AccessClass } from "./access-guard.ts";
import {
  enqueueDurableEvent,
  type DurableAskEvent,
  type TokenUsage,
} from "./durable-events.ts";
import {
  commitGeneration,
  reserveGeneration,
  reserveKeyRequest,
  reserveRequest,
  releaseKeyRequest,
  budgetExhaustedRejection,
} from "./usage-governor.ts";
import { authenticateMachineCredential, type TrustedMachineKey } from "./api-keys.ts";
import { redactValue, type CredentialCategory } from "./content-policy.ts";
import { messageText } from "./model-response.ts";
import { DeadlineExceeded, RequestCancelled, RequestDeadline } from "./deadline.ts";
import {
  buildCacheRequest,
  cacheTtl,
  readExactCache,
  writeExactCache,
  type ExactCache,
} from "./exact-cache.ts";
import { getKnowledgeVersion } from "./knowledge-version.ts";
import { aiSearchOptions, FALLBACK_GROUNDING_SCORE, resolveMinGroundingScore, RETRIEVAL_CONFIG, sourceResults } from "./retrieval.ts";
import { answerEvidence, answerInstructions, loadSiteCatalog, type Evidence } from "./ask-recovery.ts";
import { mergeRetriedParts, parseAnswerPlan, renderAnswerPlan, searchTextForAsk, type AnswerPart } from "./ask-answer-plan.ts";
import { askQueryInstructions, readAskQueries } from "./ask-query-planner.ts";
import { selectNoReferenceAnswer } from "./no-reference-answer.ts";
import {
  classifyRequestViolation,
  getManualBlock,
  getTemporaryBlock,
} from "./abuse-rules.ts";
import { violationRejection, securityRejection, internalErrorRejection, buildSecurityContext, type RejectionPayload, type RejectionRuntime } from "./abuse-guard.ts";
import { runPreAuthChecks } from "./pre-auth.ts";
import {
  answerCacheIdentity,
  generationBudgetFallback,
  publicMessage,
  resolveInstancePolicy,
  type InstancePolicy,
} from "./instance-policy.ts";

type ChatCompletionResponse = {
  choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};

class UpstreamProblem extends Error {
  readonly failureCode: "AI_SEARCH_FAILED" | "MODEL_FAILED" | "AI_SEARCH_TIMEOUT" | "MODEL_TIMEOUT";

  constructor(failureCode: "AI_SEARCH_FAILED" | "MODEL_FAILED" | "AI_SEARCH_TIMEOUT" | "MODEL_TIMEOUT") {
    super(failureCode);
    this.failureCode = failureCode;
  }
}

function upstreamFailureDetail(failureCode: UpstreamProblem["failureCode"]) {
  return {
    stage: failureCode.startsWith("AI_SEARCH_") ? "retrieval" : "model",
    reason: failureCode.endsWith("_TIMEOUT") ? "timeout" : "failure",
    internal_code: failureCode,
  };
}

class UsageProblem extends Error {
  readonly failureCode: "GENERATION_RESERVE_FAILED" | "GENERATION_COMMIT_FAILED";

  constructor(failureCode: "GENERATION_RESERVE_FAILED" | "GENERATION_COMMIT_FAILED") {
    super(failureCode);
    this.failureCode = failureCode;
  }
}

class OutputProblem extends Error {
  constructor() {
    super("RESPONSE_TOO_LARGE");
  }
}

const jsonHeaders = { "content-type": "application/json; charset=utf-8" };
const PROMPT_VERSION = "public-ask-v12";
const AI_SEARCH_TIMEOUT_MS = 15_000;
const AI_SEARCH_RETRY_TIMEOUT_MS = 4_000;
const NO_TOKEN_USAGE: TokenUsage = { promptTokens: null, completionTokens: null, totalTokens: null };
const OUTPUT_LIMITS = { sourceCharacters: 1200, contextBytes: 10 * 1024, maxTokens: 1600, responseBytes: 128 * 1024 };

export type AskRuntime = {
  cache?: ExactCache;
  getCache?: () => Promise<ExactCache>;
  waitUntil?: (promise: Promise<unknown>) => void;
  personaVersion?: string;
};


type CachedAnswer = {
  answerId: string;
  text: string;
  results: NlWebResult[];
  model: string;
  usage: TokenUsage;
  redactionCategories: CredentialCategory[];
};

async function callModel(
  question: string,
  instructions: string,
  env: Env,
  policy: InstancePolicy,
  signal: AbortSignal,
  maxTokens: number,
): Promise<{ text: string; usage: TokenUsage }> {
  // DeepSeek directly: this instance's AI Gateway rejects unauthenticated requests
  // (Authenticated Gateway), and the Worker already carries its own quotas and privacy controls.
  const endpoint = "https://api.deepseek.com/chat/completions";
  const headers: Record<string, string> = {
    authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
    "content-type": "application/json",
  };
  if (env.CF_AIG_TOKEN) {
    headers["cf-aig-authorization"] = `Bearer ${env.CF_AIG_TOKEN}`;
  }
  if (!policy.persistInteractions) {
    headers["cf-aig-collect-log-payload"] = "false";
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: env.DEEPSEEK_MODEL,
      thinking: { type: "disabled" },
      temperature: 0.1,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: question },
      ],
    }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`model_upstream_${response.status}`);
  }
  const payload: ChatCompletionResponse = await response.json();
  const text = messageText(payload.choices?.[0]?.message).trim();
  if (!text) throw new Error("model_empty_response");
  return {
    text,
    usage: {
      promptTokens: payload.usage?.prompt_tokens ?? null,
      completionTokens: payload.usage?.completion_tokens ?? null,
      totalTokens: payload.usage?.total_tokens ?? null,
    },
  };
}

function combineUsage(first: TokenUsage, second: TokenUsage): TokenUsage {
  const sum = (a: number | null, b: number | null) => a === null && b === null ? null : (a ?? 0) + (b ?? 0);
  return {
    promptTokens: sum(first.promptTokens, second.promptTokens),
    completionTokens: sum(first.completionTokens, second.completionTokens),
    totalTokens: sum(first.totalTokens, second.totalTokens),
  };
}

function positiveLimit(value: string, name: string) {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(`invalid_${name}`);
  return limit;
}

function interaction(
  requestId: string,
  createdAt: string,
  request: NlWebRequest,
  actorId: string | null,
  keyId: string | null,
  accessClass: AccessClass,
  status: "succeeded" | "failed",
  answerId: string | null,
  failureCode: string | null,
  redactionCategories: CredentialCategory[],
): DurableAskEvent["interaction"] {
  return {
    id: requestId,
    createdAt,
    question: request.query.text,
    request,
    actorId,
    keyId,
    accessClass,
    status,
    failureCode,
    answerId,
    redactionCategories,
  };
}

async function recordFailedInteraction(
  env: Env,
  deadline: RequestDeadline,
  requestId: string,
  createdAt: string,
  request: NlWebRequest,
  actorId: string | null,
  keyId: string | null,
  accessClass: AccessClass,
  failureCode: string,
) {
  const policy = resolveInstancePolicy(env, request.prefer?.["accept-language"]);
  if (!policy.persistInteractions) return;
  const queue = env.LEARNING_QUEUE;
  if (!queue) {
    console.error(JSON.stringify({
      event: "interaction_enqueue_error",
      requestId,
      actorId,
      keyId,
      accessClass,
      errorType: "MissingQueueBinding",
    }));
    return;
  }
  const redacted = redactValue(request);
  const event: DurableAskEvent = {
    version: 1,
    eventId: requestId,
    interaction: interaction(
      requestId,
      createdAt,
      redacted.value,
      actorId,
      keyId,
      accessClass,
      "failed",
      null,
      failureCode,
      redacted.categories,
    ),
    answer: null,
  };
  try {
    await deadline.run("queue", deadline.remainingMs(), (signal) =>
      enqueueDurableEvent(queue, event, signal));
  } catch (enqueueError) {
    console.error(JSON.stringify({
      event: "interaction_enqueue_error",
      requestId,
      actorId,
      keyId,
      accessClass,
      errorType: errorType(enqueueError),
    }));
  }
}

function errorType(error: unknown) {
  return error instanceof Error ? error.name : "UnknownError";
}


export type AskActionContext = {
  requestId: string;
  createdAt: string;
  method: string;
  route?: "/ask" | "/mcp";
  remoteIp: string;
  authorization: string | null;
  turnstileToken: string | null;
  preAuthCompleted?: boolean;
  payloadProvider: () => Promise<NlWebRequest>;
  signal: AbortSignal;
};

export type AskActionResult = {
  ok: true;
  results: NlWebResult[];
  answerId: string;
  text?: string;
  streaming?: boolean;
} | RejectionPayload;

export async function executeAskAction(
  context: AskActionContext,
  env: Env,
  runtime: AskRuntime = {}
): Promise<AskActionResult> {
  const { requestId, createdAt, method, remoteIp, authorization, turnstileToken, payloadProvider, signal } = context;
  const route = context.route ?? "/ask";
  const deadline = new RequestDeadline(signal, 45_000);
  let defaultPolicy: InstancePolicy;
  try {
    defaultPolicy = resolveInstancePolicy(env);
  } catch (error) {
    console.error(JSON.stringify({ event: "instance_policy_error", requestId, errorType: errorType(error) }));
    return internalErrorRejection("en");
  }
  let responseLanguage = defaultPolicy.language;
  async function storage<T>(operation: () => Promise<T>) {
    return deadline.run("storage", deadline.remainingMs(), () => operation());
  }
  const rejectionRuntime = { ...runtime, runStorage: storage };
  const security = (
    rejectionRuntimeForCall: RejectionRuntime,
    actorId: string | null,
    keyId: string | null,
    accessClass: AccessClass,
  ) => buildSecurityContext({
    env,
    runtime: rejectionRuntimeForCall,
    method,
    requestId,
    route,
    actorId,
    keyId,
    accessClass,
    language: responseLanguage,
  });
  
  let actorId: string;
  try {
    actorId = await deriveAnonymousActor(
      remoteIp,
      env.ACTOR_HMAC_KEY,
    );
  } catch (error) {
    console.error(JSON.stringify({
      event: error instanceof MissingActorKeyError ? "actor_key_missing" : "actor_derivation_failed",
      requestId,
      route,
      errorType: errorType(error),
    }));
    return internalErrorRejection(responseLanguage);
  }

  if (!context.preAuthCompleted) {
    const preAuth = await runPreAuthChecks(
      env,
      remoteIp,
      requestId,
      route,
      method,
      rejectionRuntime,
      storage,
      defaultPolicy.language,
    );
    if (!preAuth.ok) {
      return preAuth.rejection;
    }
  }
  const actorSubject = { type: "actor", id: actorId } as const;
  let parsed: NlWebRequest;
  try {
    parsed = await payloadProvider();
  } catch (error: any) {
    if (error instanceof RequestEnvelopeProblem) {
      const reason = classifyRequestViolation({ kind: "envelope", message: error.message });
      return violationRejection(security(rejectionRuntime, actorId, null, "anonymous"), actorSubject, reason ?? "INVALID_QUERY_SHAPE", error.code, publicMessage(responseLanguage, "invalidQuery"), 400);
    } else if (error instanceof RequestProblem) {
      const reason = classifyRequestViolation({ kind: "request", code: error.code, message: error.message });
      return violationRejection(security(rejectionRuntime, actorId, null, "anonymous"), actorSubject, reason ?? "INVALID_QUERY_SHAPE", error.code, publicMessage(responseLanguage, "invalidQuery"), 400);
    }
    return violationRejection(security(rejectionRuntime, actorId, null, "anonymous"), actorSubject, "JSON_MALFORMED", "INVALID_QUERY", publicMessage(responseLanguage, "invalidQuery"), 400);
  }
  const policy = resolveInstancePolicy(env, parsed.prefer?.["accept-language"]);
  responseLanguage = policy.language;
  const entry: AskEntry = route === "/mcp" ? "mcp" : "http";
  const modes = responseModes(parsed.prefer?.mode, entry);
  let accessClass: AccessClass = "anonymous";
  let trustedKey: TrustedMachineKey | null = null;

  if (authorization) {
    let authentication;
    try {
      authentication = await storage(() => authenticateMachineCredential(env.DB, authorization));
    } catch (error) {
      console.error(JSON.stringify({ event: "api_key_store_error", requestId, errorType: errorType(error) }));
      return internalErrorRejection(policy.language);
    }
    if (!authentication.ok) {
      console.warn(JSON.stringify({ event: "api_key_rejected", requestId, reason: authentication.reason }));
      const reason = classifyRequestViolation({ kind: "api_key", reason: authentication.reason });
      return violationRejection(security(rejectionRuntime, actorId, authentication.reason === "revoked" ? authentication.keyId : null, "anonymous"), actorSubject, 
        reason ?? "API_KEY_INVALID",
        "UNAUTHORIZED",
        publicMessage(policy.language, "apiKeyInvalid"),
        401, 
        false, 
      );
    }
    trustedKey = authentication.key;
    const keySubject = { type: "key", id: trustedKey.keyId } as const;
    try {
      const keyBlock = await storage(() => getTemporaryBlock(env.DB, keySubject));
      if (keyBlock) {
        return securityRejection(security(runtime, null, trustedKey.keyId, "trusted_machine"),  "temporary_block",  "TEMPORARY_BLOCK_ACTIVE",  "RATE_LIMITED",  publicMessage(policy.language, "temporarilyBlocked"),  429,  keyBlock.retryAfter,
    );
      }
      const manualBlock = await storage(() => getManualBlock(env.DB, keySubject));
      if (manualBlock) {
        return securityRejection(security(runtime, null, trustedKey.keyId, "trusted_machine"),  "manual_block",  manualBlock.reasonCode,  "FORBIDDEN",  publicMessage(policy.language, "forbidden"),  403,
    );
      }
    } catch (error) {
      console.error(JSON.stringify({ event: "abuse_store_error", requestId, errorType: errorType(error) }));
      return internalErrorRejection(policy.language);
    }
    if (modes.some((mode) => !trustedKey!.allowedModes.includes(mode as "list" | "summarize"))) {
      return violationRejection(security(rejectionRuntime, null, trustedKey.keyId, "trusted_machine"), keySubject,  "MODE_FORBIDDEN",  "FORBIDDEN",  publicMessage(policy.language, "apiKeyModeForbidden"),  403,
    );
    }
    const keyRate = await env.KEY_RATE_LIMITER.limit({ key: `key:${trustedKey.keyId}` });
    if (!keyRate.success) {
      return securityRejection(security(runtime, null, trustedKey.keyId, "trusted_machine"),  "rate_limit",  "KEY_RATE_LIMIT",  "RATE_LIMITED",  publicMessage(policy.language, "keyRateLimited"),  429,  60,
    );
    }
    accessClass = "trusted_machine";
  } else if (modes.includes("summarize")) {
    if (route === "/mcp") {
      return violationRejection(
        security(rejectionRuntime, actorId, null, "anonymous"),
        actorSubject,
        "MODE_FORBIDDEN",
        "FORBIDDEN",
        publicMessage(policy.language, "summarizeAuthRequired"),
        403,
      );
    }
    const token = turnstileToken;
    if (!token) {
      return violationRejection(security(rejectionRuntime, actorId, null, "anonymous"), actorSubject,  "CHALLENGE_REQUIRED",  "CHALLENGE_REQUIRED",  publicMessage(policy.language, "challengeRequired"),  403,
    );
    }
    let challenge;
    try {
      challenge = await deadline.run("siteverify", 3_000, (signal) =>
        verifyBrowserChallenge({
          token,
          secret: env.TURNSTILE_SECRET_KEY,
          expectedHostname: env.TURNSTILE_EXPECTED_HOSTNAME ?? new URL(env.ALLOWED_ORIGIN).hostname,
          expectedAction: env.TURNSTILE_EXPECTED_ACTION === ""
            ? undefined
            : env.TURNSTILE_EXPECTED_ACTION ?? "public-ask",
          remoteIp: remoteIp || undefined,
          signal,
        }));
    } catch (error) {
      if (error instanceof RequestCancelled) {
        return { ok: false, code: "UPSTREAM_ERROR", message: publicMessage(policy.language, "clientCancelled"), status: 499 };
      }
      console.warn(JSON.stringify({
        event: "turnstile_verification_failed",
        requestId,
        errorType: errorType(error),
        elapsedMs: 3_000,
      }));
      return securityRejection(security(runtime, actorId, null, "anonymous"),  "reject",  "CHALLENGE_UNAVAILABLE",  "UPSTREAM_TIMEOUT",  publicMessage(policy.language, "challengeUnavailable"),  504,
    );
    }
    if (!challenge.ok) {
      if (challenge.diagnostic) {
        console.warn(JSON.stringify({ event: "turnstile_verification_failed", requestId, ...challenge.diagnostic }));
      }
      const message = challenge.code === "CHALLENGE_EXPIRED"
        ? publicMessage(policy.language, "challengeExpired")
        : publicMessage(policy.language, "challengeFailed");
      const reason = classifyRequestViolation({ kind: "challenge", code: challenge.code });
      if (reason) {
        return violationRejection(security(rejectionRuntime, actorId, null, "anonymous"), actorSubject,  reason,  challenge.code,  message,  403, 
    );
      }
      return securityRejection(security(runtime, actorId, null, "anonymous"),  "reject",  challenge.code,  challenge.code,  message,  403, 
    );
    }
    const browserRate = await env.BROWSER_RATE_LIMITER.limit({ key: `browser:${actorId}` });
    if (!browserRate.success) {
      return securityRejection(security(runtime, actorId, null, "challenge_verified_browser_request"),  "rate_limit",  "BROWSER_RATE_LIMIT",  "RATE_LIMITED",  publicMessage(policy.language, "browserRateLimited"),  429,  60,
    );
    }
    accessClass = "challenge_verified_browser_request";
  }
  const durableActorId = trustedKey ? null : actorId;
  const durableKeyId = trustedKey?.keyId ?? null;
  let requestLimit: number;
  let generationLimit: number;
  try {
    requestLimit = positiveLimit(env.DAILY_REQUEST_LIMIT, "daily_request_limit");
    generationLimit = positiveLimit(env.DAILY_GENERATION_LIMIT, "daily_generation_limit");
  } catch (error) {
    console.error(JSON.stringify({ event: "usage_policy_error", requestId, errorType: errorType(error) }));
    return internalErrorRejection(policy.language);
  }
  const budgetNow = new Date();
  let keyRequestReserved = false;
  if (trustedKey) {
    try {
      keyRequestReserved = await storage(() =>
        reserveKeyRequest(env.DB, trustedKey!.keyId, trustedKey!.dailyLimit, budgetNow));
    } catch (error) {
      console.error(JSON.stringify({ event: "key_budget_error", requestId, keyId: trustedKey.keyId, errorType: errorType(error) }));
      return internalErrorRejection(policy.language);
    }
    if (!keyRequestReserved) {
      return budgetExhaustedRejection(budgetNow, publicMessage(policy.language, "keyBudgetExhausted"));
    }
  }
  try {
    if (!(await storage(() => reserveRequest(env.DB, requestLimit, budgetNow)))) {
      if (trustedKey && keyRequestReserved) {
        await storage(() => releaseKeyRequest(env.DB, trustedKey!.keyId, budgetNow));
      }
      return budgetExhaustedRejection(budgetNow, publicMessage(policy.language, "requestBudgetExhausted"));
    }
  } catch (error) {
    if (trustedKey && keyRequestReserved) {
      try {
        await storage(() => releaseKeyRequest(env.DB, trustedKey!.keyId, budgetNow));
      } catch (releaseError) {
        console.error(JSON.stringify({ event: "key_budget_release_error", requestId, keyId: trustedKey.keyId, errorType: errorType(releaseError) }));
      }
    }
    console.error(JSON.stringify({ event: "request_budget_error", requestId, errorType: errorType(error) }));
    return internalErrorRejection(policy.language);
  }

  try {
    const knowledgeVersion = await storage(() => getKnowledgeVersion(env.DB));
    let exactCache = runtime.cache;
    if (!exactCache && runtime.getCache) {
      try {
        exactCache = await runtime.getCache();
      } catch {
        console.warn(JSON.stringify({ event: "cache_error", requestId, cacheType: "all", operation: "open" }));
      }
    }
    const normalizedQuery = parsed.query.text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const firstSearch = searchTextForAsk(parsed.query.text);
    const language = policy.language;
    const normalizedModes = [...modes].sort();
    const requestRedaction = redactValue(parsed);
    const cacheAllowed = requestRedaction.categories.length === 0 && Boolean(exactCache);
    const summarize = modes.includes("summarize");
    const answerKey = await buildCacheRequest("answer", knowledgeVersion, {
      query: normalizedQuery,
      language,
      mode: normalizedModes,
      retrieval: RETRIEVAL_CONFIG,
      model: env.DEEPSEEK_MODEL,
      prompt: {
        base: PROMPT_VERSION,
        ...answerCacheIdentity(policy, runtime.personaVersion),
      },
      output: OUTPUT_LIMITS,
    });
    let cachedAnswer: CachedAnswer | null = null;
    if (cacheAllowed && exactCache && summarize) {
      const cached = await readExactCache<CachedAnswer>(exactCache, answerKey);
      if (
        cached.status === "hit" &&
        typeof cached.value?.answerId === "string" &&
        typeof cached.value?.text === "string" &&
        Array.isArray(cached.value?.results)
      ) cachedAnswer = cached.value;
      else if (cached.status === "error" || cached.status === "hit") {
        console.warn(JSON.stringify({ event: "cache_error", requestId, cacheType: "answer", operation: "read" }));
      }
    }
    const retrievalKey = await buildCacheRequest("retrieval", knowledgeVersion, {
      query: firstSearch.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase(),
      language,
      mode: normalizedModes,
      retrieval: RETRIEVAL_CONFIG,
    });
    let retrievalMiss = true;
    const groundingFloor = resolveMinGroundingScore(env);
    /** Index-side floor: broad enough for both the strict filter and the rescued one. */
    const retrievalFloor = Math.min(FALLBACK_GROUNDING_SCORE, groundingFloor);
    const searchContent = (query: string, timeMs: number) =>
      deadline.run("ai_search", timeMs, () => env.PUBLIC_CONTENT.search({
        query,
        ai_search_options: aiSearchOptions(retrievalFloor),
      }));
    const searchScore = (source: NlWebResult) =>
      (source.grounding as { score?: number } | undefined)?.score ?? 0;
    let originalSources: NlWebResult[] | null = null;
    let retrievalProblem: UpstreamProblem | undefined;
    if (!cachedAnswer && cacheAllowed && exactCache) {
      const cached = await readExactCache<{ sources: NlWebResult[] }>(exactCache, retrievalKey);
      if (cached.status === "hit" && Array.isArray(cached.value?.sources)) {
        originalSources = cached.value.sources;
        retrievalMiss = false;
      } else if (cached.status === "error" || cached.status === "hit") {
        console.warn(JSON.stringify({ event: "cache_error", requestId, cacheType: "retrieval", operation: "read" }));
      }
    }
    if (!cachedAnswer && !originalSources) {
      try {
        const search = await searchContent(firstSearch, AI_SEARCH_TIMEOUT_MS);
        originalSources = sourceResults(search, policy.siteUrl, groundingFloor);
        if (originalSources.length === 0 && retrievalFloor < groundingFloor) {
          originalSources = sourceResults(search, policy.siteUrl, retrievalFloor);
        }
      } catch (error) {
        if (error instanceof RequestCancelled) throw error;
        retrievalProblem = new UpstreamProblem(error instanceof DeadlineExceeded ? "AI_SEARCH_TIMEOUT" : "AI_SEARCH_FAILED");
        if (!summarize || !env.DEEPSEEK_API_KEY) throw retrievalProblem;
      }
    }
    let modelInvoked = false;
    let usage = NO_TOKEN_USAGE;
    const runModel = async (instructions: string, planning = false) => {
      let reserved: boolean;
      try {
        // Leave the last available generation slot for the visitor-facing answer.
        reserved = await storage(() => reserveGeneration(env.DB, generationLimit - Number(planning), budgetNow));
      } catch (error) {
        console.error(JSON.stringify({ event: "generation_budget_error", requestId, errorType: errorType(error) }));
        throw new UsageProblem("GENERATION_RESERVE_FAILED");
      }
      if (!reserved) return null;
      try {
        modelInvoked = true;
        const completion = await deadline.run("model", planning ? 6_000 : 10_000, (signal) =>
          callModel(parsed.query.text, instructions, env, policy, signal, planning ? 350 : OUTPUT_LIMITS.maxTokens));
        usage = combineUsage(usage, completion.usage);
        return completion.text;
      } finally {
        try {
          await storage(() => commitGeneration(env.DB, budgetNow));
        } catch {
          throw new UsageProblem("GENERATION_COMMIT_FAILED");
        }
      }
    };

    let sources = cachedAnswer
      ? cachedAnswer.results.filter((result) => result["@type"] !== "SearchSummary")
      : originalSources ?? [];
    let text = cachedAnswer?.text ?? "";
    let degraded = Boolean(retrievalProblem);
    const searchAlternatives = async (queries: string[]) => {
      const searches = await Promise.allSettled(queries.map((query) =>
        searchContent(query, AI_SEARCH_RETRY_TIMEOUT_MS)));
      const matches = new Map<unknown, NlWebResult>();
      const leadUrls = new Set<unknown>();
      for (const search of searches) {
        if (search.status === "rejected") {
          if (search.reason instanceof RequestCancelled) throw search.reason;
          degraded = true;
          continue;
        }
        const candidates = sourceResults(search.value, policy.siteUrl, retrievalFloor);
        if (candidates.length) leadUrls.add(candidates[0].url);
        for (const source of candidates) {
          const previous = matches.get(source.url);
          if (!previous || searchScore(source) > searchScore(previous)) matches.set(source.url, source);
        }
      }
      if (!matches.size) return false;
      const leadSources = [...leadUrls].flatMap((url) => {
        const source = matches.get(url);
        return source ? [source] : [];
      });
      const otherMatches = [...matches.values()].filter((source) => !leadUrls.has(source.url))
        .sort((a, b) => searchScore(b) - searchScore(a));
      const retrySources = [...leadSources, ...otherMatches];
      sources = [...retrySources.slice(0, 5), ...sources.filter((source) => !matches.has(source.url)), ...retrySources.slice(5)].slice(0, 8);
      return true;
    };
    try {
      if (!cachedAnswer && summarize) {
        let catalog: Evidence[] = [];
        if (env.DEEPSEEK_API_KEY) {
          try {
            catalog = await deadline.run("ai_search", 3_000, (signal) => loadSiteCatalog(policy, signal));
          } catch (error) {
            if (error instanceof RequestCancelled) throw error;
            console.warn(JSON.stringify({ event: "public_catalog_failed", requestId, errorType: errorType(error) }));
          }
        }
        if (sources.length > 0 || env.DEEPSEEK_API_KEY) {
          if (retrievalProblem && catalog.length === 0) throw retrievalProblem;
          let plannedQueries: string[] = [];
          if (env.DEEPSEEK_API_KEY && generationLimit > 1 && deadline.remainingMs() > 16_000) {
            try {
              const queryPlan = await runModel(askQueryInstructions(catalog, sources), true);
              if (queryPlan) {
                plannedQueries = readAskQueries(queryPlan, firstSearch);
                if (plannedQueries.length) await searchAlternatives(plannedQueries);
              }
            } catch (error) {
              if (error instanceof RequestCancelled || error instanceof UsageProblem) throw error;
              degraded = true;
              console.warn(JSON.stringify({ event: "ask_query_plan_failed", requestId, errorType: errorType(error) }));
            }
          }
          const respond = async (maySearch: boolean, unresolved: readonly AnswerPart[] = []) => {
            const evidence = answerEvidence(sources, catalog);
            const completion = await runModel(answerInstructions(policy, evidence, maySearch,
              unresolved.map(({ id, need }) => ({ id, need }))));
            return completion === null ? null : parseAnswerPlan(completion, firstSearch, evidence, language);
          };
          let plan = await respond(true);
          if (plan) {
            const unresolved = plan.parts.filter(({ action, queries }) => action === "search" || queries?.length);
            const queries = [...new Set([
              ...unresolved.flatMap(({ queries }) => queries?.slice(0, 1) ?? []),
              ...unresolved.flatMap(({ queries }) => queries?.slice(1) ?? []),
            ])].filter((query) => !plannedQueries.includes(query)).slice(0, 4);
            const repair = unresolved.some(({ queries }) => queries?.length === 0);
            if (queries.length || repair) {
              if (await searchAlternatives(queries) || repair) {
                try {
                  const retry = await respond(false, unresolved);
                  if (retry) plan = mergeRetriedParts(plan, retry);
                  else degraded = true;
                } catch (error) {
                  if (error instanceof RequestCancelled || error instanceof UsageProblem) throw error;
                  degraded = true;
                  console.warn(JSON.stringify({ event: "ask_partial_retry_failed", requestId, errorType: errorType(error) }));
                }
              }
            }
            const reply = renderAnswerPlan(plan, language);
            sources = reply.sources;
            text = reply.text;
          } else {
            degraded = true;
            text = generationBudgetFallback(policy.language, sources);
          }
        }
        if (!text) text = selectNoReferenceAnswer(Math.random, policy.language, policy.siteUrl);
      }
    } catch (error) {
      if (error instanceof UsageProblem || error instanceof UpstreamProblem) throw error;
      if (error instanceof DeadlineExceeded) throw new UpstreamProblem("MODEL_TIMEOUT");
      if (error instanceof RequestCancelled) throw error;
      throw new UpstreamProblem("MODEL_FAILED");
    }
    const rawResults = cachedAnswer?.results ?? (text
      ? [{ "@type": "SearchSummary", text } satisfies NlWebResult, ...sources]
      : sources);
    const redactedRequest = requestRedaction;
    const redactedResults = redactValue(rawResults);
    let results: NlWebResult[];
    try {
      results = fitResponseResults(requestId, redactedResults.value);
    } catch {
      throw new OutputProblem();
    }
    const safeAnswer = redactValue(text).value;

    const answerId = cachedAnswer?.answerId ?? requestId;
    const event: DurableAskEvent = {
      version: 1,
      eventId: requestId,
      interaction: interaction(
        requestId,
        createdAt,
        redactedRequest.value,
        durableActorId,
        durableKeyId,
        accessClass,
        "succeeded",
        answerId,
        null,
        redactedRequest.categories,
      ),
      answer: cachedAnswer ? null : {
        id: requestId,
        createdAt,
        text: safeAnswer,
        results,
        model: modelInvoked ? env.DEEPSEEK_MODEL : "none",
        usage,
        redactionCategories: redactedResults.categories,
      },
    };
    if (policy.persistInteractions) {
      const queue = env.LEARNING_QUEUE;
      if (!queue) {
        console.error(JSON.stringify({
          event: "durable_event_enqueue_failed",
          requestId,
          actorId: durableActorId,
          keyId: durableKeyId,
          accessClass,
          errorType: "MissingQueueBinding",
        }));
        return internalErrorRejection(policy.language);
      }
      try {
        await deadline.run("queue", deadline.remainingMs(), (signal) =>
          enqueueDurableEvent(queue, event, signal));
      } catch (error) {
        console.error(
          JSON.stringify({ event: "durable_event_enqueue_failed", requestId, actorId: durableActorId, keyId: durableKeyId, accessClass, errorType: errorType(error) }),
        );
        return internalErrorRejection(policy.language);
      }
    }

    const cacheCategories = [...new Set([...redactedRequest.categories, ...redactedResults.categories])];
    if (cacheAllowed && cacheCategories.length === 0 && exactCache && runtime.waitUntil) {
      if (retrievalMiss && originalSources !== null) {
        runtime.waitUntil(writeExactCache(exactCache, retrievalKey, { sources: originalSources }, cacheTtl.retrieval).then((ok) => {
          if (!ok) console.warn(JSON.stringify({ event: "cache_error", requestId, cacheType: "retrieval", operation: "write" }));
        }));
      }
      if (!cachedAnswer && !degraded && summarize && sources.length > 0) {
        const value: CachedAnswer = {
          answerId,
          text: safeAnswer,
          results,
          model: env.DEEPSEEK_MODEL,
          usage,
          redactionCategories: redactedResults.categories,
        };
        runtime.waitUntil(writeExactCache(exactCache, answerKey, value, cacheTtl.answer).then((ok) => {
          if (!ok) console.warn(JSON.stringify({ event: "cache_error", requestId, cacheType: "answer", operation: "write" }));
        }));
      }
    }

    // Rescued sets carry scores below the configured floor: low confidence, but still grounded.
    const lowConfidence = sources.length > 0 && sources.every((source) => searchScore(source) < groundingFloor);
    const grounding = sources.some((source) => !source.grounding) ? "catalog" : lowConfidence ? "low" : "strict";
    console.log(JSON.stringify({
      event: sources.length === 0 ? "public_ask_no_grounding" : "public_ask_ok",
      requestId,
      actorId: durableActorId,
      keyId: durableKeyId,
      accessClass,
      resultCount: results.length,
      grounding: sources.length === 0 ? "none" : grounding,
      redactionCategories: [...new Set([...redactedRequest.categories, ...redactedResults.categories])].sort(),
    }));
    return { ok: true, results, answerId, text: safeAnswer, streaming: parsed.prefer?.streaming };
  } catch (error) {
    if (error instanceof UpstreamProblem) {
      await recordFailedInteraction(env, deadline, requestId, createdAt, parsed, durableActorId, durableKeyId, accessClass, error.failureCode);
      const detail = upstreamFailureDetail(error.failureCode);
      console.error(JSON.stringify({ event: "public_ask_failed", requestId, actorId: durableActorId, keyId: durableKeyId, accessClass, failureCode: error.failureCode, ...detail }));
      const timedOut = error.failureCode.endsWith("_TIMEOUT");
      return {
        ok: false,
        code: timedOut ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR",
        message: publicMessage(policy.language, timedOut ? "upstreamTimeout" : "upstreamFailure"),
        status: timedOut ? 504 : 502,
        detail,
      };
    }
    if (error instanceof UsageProblem) {
      await recordFailedInteraction(env, deadline, requestId, createdAt, parsed, durableActorId, durableKeyId, accessClass, error.failureCode);
      console.error(JSON.stringify({ event: "usage_governor_failed", requestId, actorId: durableActorId, keyId: durableKeyId, accessClass, failureCode: error.failureCode }));
      return internalErrorRejection(policy.language);
    }
    if (error instanceof RequestCancelled) {
      await recordFailedInteraction(env, deadline, requestId, createdAt, parsed, durableActorId, durableKeyId, accessClass, "CLIENT_CANCELLED");
      return { ok: false, code: "UPSTREAM_ERROR", message: publicMessage(policy.language, "clientCancelled"), status: 499 };
    }
    if (error instanceof OutputProblem) {
      await recordFailedInteraction(env, deadline, requestId, createdAt, parsed, durableActorId, durableKeyId, accessClass, "RESPONSE_TOO_LARGE");
      return { ok: false, code: "INTERNAL_ERROR", message: publicMessage(policy.language, "responseTooLarge"), status: 500 };
    }
    console.error(JSON.stringify({ event: "public_ask_failed", requestId, actorId: durableActorId, keyId: durableKeyId, accessClass, errorType: errorType(error) }));
    return internalErrorRejection(policy.language);
  }

}

