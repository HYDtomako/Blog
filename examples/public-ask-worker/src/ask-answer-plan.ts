import { parseAnswerDecision, renderGroundedAnswer, type Evidence } from "./ask-recovery.ts";
import type { InstancePolicy } from "./instance-policy.ts";
import type { NlWebResult } from "./protocol.ts";

type Language = InstancePolicy["language"];
type Format = "numbered" | "bullets" | "prose";
type Action = "answer" | "recommend" | "clarify" | "unavailable" | "search";
export type AnswerPart = { id: number; need?: string; action: Action; text: string; sources: NlWebResult[]; queries?: string[]; citationOnly?: boolean };
export type AnswerPlan = { parts: AnswerPart[]; format?: Format; language?: Language };
const MAX_PARTS = 8;
const KINDS = new Set(["project", "article", "note", "answer"]);

export function searchTextForAsk(question: string) {
  const followup = /^Answer only the latest request\.\n\[Previous question\] ([^\n]+)\n\[Previous answer\] [^\n]+\n\[Latest request\]\n([\s\S]*\S)/.exec(question);
  return followup ? followup[2] + "\n" + followup[1] : question;
}

function boundedLine(value: unknown, limit: number) {
  if (typeof value !== "string") return "";
  return [...value.trim().replace(/\s+/g, " ")].slice(0, limit).join("");
}

function label(value: unknown) {
  return boundedLine(value, 85).replace(/https?:\/\/\S+|[\[\]\x60*_]/gi, "");
}

function supportedLanguages(values: unknown) {
  return Array.isArray(values) ? values.filter((item) => item === "zh-CN" || item === "en") : [];
}

function citation({ name, url }: NlWebResult) {
  const title = String(name || url).replaceAll("[", "［").replaceAll("]", "］");
  return "[" + title + "](" + String(url).replaceAll(")", "%29") + ")";
}

function catalogKey(entry: Evidence) {
  if (entry.kind === "project") {
    return "project:" + (entry.destination ?? String(entry.source.name)).toLowerCase();
  }
  const url = typeof entry.source.url === "string" ? URL.parse(entry.source.url) : null;
  return entry.kind + ":" + (url ? url.origin + url.pathname.replace(/^\/en(?=\/)/, "") : String(entry.source.name));
}

function sourceAddress(source: NlWebResult) {
  const url = typeof source.url === "string" ? URL.parse(source.url) : null;
  return url ? url.origin + url.pathname.replace(/\/+$/, "") : String(source.url);
}

function missingCoverage(language: Language) {
  return language === "zh-CN"
    ? "这一部分暂时没有足够的站内公开资料支撑。"
    : "There is currently insufficient public material on this site for this part.";
}

function namedGap(need: string, language: Language) {
  return language === "zh-CN"
    ? "关于「" + need + "」，站内公开资料不足以确认。"
    : "The site's public material is insufficient for " + need + ".";
}

function recommendation(
  raw: Record<string, unknown>,
  part: AnswerPart,
  evidence: Evidence[],
  language: Language,
  format: Format | undefined,
) {
  const kinds = new Set(Array.isArray(raw.kinds) ? raw.kinds.filter((kind) => KINDS.has(kind)) : []);
  if (!kinds.size) return part;
  const catalog = new Map(evidence.filter((entry) => entry.catalog && entry.kind !== "project")
    .map((entry) => [sourceAddress(entry.source), entry]));
  const catalogEntry = (entry: Evidence) => entry.catalog ? entry : catalog.get(sourceAddress(entry.source));
  const locales = supportedLanguages(raw.locales);
  const excluded = new Set(Array.isArray(raw.exclude_ids) ? raw.exclude_ids.flatMap((id) =>
    Number.isSafeInteger(id) && id > 0 && id <= evidence.length
      ? [catalogKey(catalogEntry(evidence[id - 1]) ?? evidence[id - 1])]
      : []) : []);
  const count = Number.isSafeInteger(raw.limit) && Number(raw.limit) > 0 ? Number(raw.limit) : undefined;
  const limit = Math.min(count ?? 4, 12);
  const items = Array.isArray(raw.items) ? raw.items : [];
  const selected = new Map<string, { entry: Evidence; reason: string }>();
  for (const item of items) {
    if (selected.size >= limit) break;
    const id = item?.id;
    if (!Number.isSafeInteger(id) || id < 1 || id > evidence.length) continue;
    // AI Search and the public catalogue may expose the same page under distinct evidence IDs.
    const entry = catalogEntry(evidence[id - 1]);
    if (!entry || !kinds.has(entry.kind) || (locales.length && (!entry.locale || !locales.includes(entry.locale)))) continue;
    const key = catalogKey(entry);
    if (excluded.has(key)) continue;
    if (!selected.has(key)) {
      const reason = boundedLine(item.reason, 260)
        .replace(/\[([^\]\r\n]+)\]\(https?:\/\/[^)\s]+\)/gi, "$1")
        .replace(/https?:\/\/\S+|\[source:\d+\]/gi, "")
        .replace(/\s+([。！？；，])/g, "$1")
        .trim();
      selected.set(key, { entry, reason: reason || boundedLine(entry.source.description, 220) });
    }
  }
  if (!selected.size) return items.length ? { ...part, action: "search" as const, queries: [] } : part;
  const values = [...selected.values()];
  const lines = values.map(({ entry, reason }, index) => {
    const source = citation(entry.source);
    const item = source + (reason ? " — " + reason : "");
    if (values.length === 1) return item;
    if (format === "prose") {
      const sentence = item.replace(/[,;:，；：、]+$/, "");
      if (/[.!?。！？…]$/.test(sentence)) return sentence;
      return sentence + (language === "zh-CN" ? "。" : ".");
    }
    if (format === "numbered") return (index + 1) + ". " + item;
    return "- " + item;
  });
  const incomplete = [...kinds].some((kind) => !values.some(({ entry }) => entry.kind === kind))
    || (count !== undefined && selected.size < count && raw.at_most !== true);
  const text = lines.join(format === "prose" ? (language === "zh-CN" ? "" : " ") : "\n\n");
  return {
    ...part,
    action: "recommend" as const,
    text: incomplete ? text + "\n\n" + missingCoverage(language) : text,
    sources: values.map(({ entry }) => entry.source),
  };
}

export function parseAnswerPlan(raw: string, original: string, evidence: Evidence[], fallbackLanguage: Language): AnswerPlan {
  const payload = JSON.parse(raw);
  const format = payload?.format === "numbered" || payload?.format === "bullets" || payload?.format === "prose"
    ? payload.format as Format : undefined;
  const language = payload?.language === "zh-CN" || payload?.language === "en" ? payload.language as Language : fallbackLanguage;
  const items = Array.isArray(payload?.parts) ? payload.parts.slice(0, MAX_PARTS) : [payload];
  const parts: AnswerPart[] = [];
  for (const [index, item] of items.entries()) {
    const id = Number.isSafeInteger(item?.id) && item.id > 0 && item.id <= MAX_PARTS ? item.id : index + 1;
    if (parts.some((part) => part.id === id)) continue;
    let part: AnswerPart = { id, need: label(item?.need) || undefined, action: "unavailable", text: "", sources: [] };
    if (item?.action === "cite" && Array.isArray(item.source_ids)) {
      const ids = [...new Set<number>(item.source_ids.filter((id: unknown) =>
        Number.isSafeInteger(id) && Number(id) >= 1 && Number(id) <= evidence.length))].slice(0, 4);
      if (ids.length) {
        part = { ...part, action: "answer", citationOnly: true, sources: ids.map((id) => evidence[id - 1].source) };
      }
    } else if (item?.action === "recommend" && Array.isArray(payload?.parts)) {
      const entries = Array.isArray(item.items) ? item.items
        : Array.isArray(item.source_ids) ? item.source_ids.map((id: unknown) => ({ id })) : [];
      part = recommendation({ ...item, items: entries }, part, evidence, language, format);
    } else if (item && typeof item === "object") {
      const retry = item.action === "answer" && (item.support === "partial" || item.support === "indirect")
        ? parseAnswerDecision(JSON.stringify({ action: "search", queries: item.queries }), original, evidence)
        : undefined;
      const decision = (item.support === "indirect" ? retry : undefined)
        ?? parseAnswerDecision(JSON.stringify(item), original, evidence);
      switch (decision.action) {
        case "answer":
        case "recommend":
          part = {
            ...part,
            action: decision.action,
            text: renderGroundedAnswer(decision, language),
            sources: decision.sources,
            queries: retry?.action === "search" ? retry.queries : undefined,
          };
          break;
        case "clarify":
          part = { ...part, action: decision.action, text: decision.text };
          break;
        case "search":
          part = { ...part, action: decision.action, queries: decision.queries };
          break;
      }
    }
    parts.push(part);
  }
  return { parts, format, language };
}

export function mergeRetriedParts(plan: AnswerPlan, retry: AnswerPlan): AnswerPlan {
  return {
    ...plan,
    parts: plan.parts.map((part) => {
      if (part.action !== "search" && !part.queries?.length) return part;
      const updated = retry.parts.find((candidate) => candidate.id === part.id);
      if (!updated || updated.action === "search" || (part.text && !updated.sources.length)) return part;
      return { ...updated, need: part.need || updated.need };
    }),
  };
}

export function renderAnswerPlan(plan: AnswerPlan, fallbackLanguage: Language) {
  const language = plan.language ?? fallbackLanguage;
  const narrative = plan.parts.filter((part) => !part.citationOnly);
  const multi = narrative.length > 1;
  const content = narrative.map((part, index) => {
    const showHeading = multi && plan.format !== "prose";
    const text = part.text || (part.need
      ? showHeading ? missingCoverage(language) : namedGap(part.need, language)
      : multi ? missingCoverage(language) : "");
    if (!text) return "";
    if (!showHeading || !part.need) return text;
    const number = plan.format === "numbered" ? (index + 1) + ". " : "";
    return number + "**" + part.need + "**\n\n" + text;
  });
  let text = content.filter(Boolean).join("\n\n");
  const additionalCitations = new Map<string, NlWebResult>();
  for (const part of plan.parts.filter((item) => item.citationOnly)) {
    for (const source of part.sources) {
      if (typeof source.url === "string" && !text.includes(source.url)) {
        additionalCitations.set(sourceAddress(source), source);
      }
    }
  }
  if (additionalCitations.size) {
    const links = [...additionalCitations.values()].map(citation).join(" ");
    text = text ? text + " " + links : links;
  }
  const sources = new Map<string, NlWebResult>();
  for (const part of plan.parts) {
    for (const source of part.sources) {
      const key = source["@type"] === "SoftwareSourceCode"
        ? "project:" + String(source.name).toLowerCase()
        : sourceAddress(source);
      if (!sources.has(key)) sources.set(key, source);
    }
  }
  return { text, sources: [...sources.values()] };
}
