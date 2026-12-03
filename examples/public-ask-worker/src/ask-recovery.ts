import { modelInstructions, type InstancePolicy } from "./instance-policy.ts";
import { boundedModelSources } from "./model-context.ts";
import type { NlWebResult } from "./protocol.ts";
import { readBoundedBodyBytes } from "./request-envelope.ts";

const CONTENT_TYPES = ["article", "note", "answer", "project", "page"] as const;
type ContentType = typeof CONTENT_TYPES[number];
export type Evidence = {
  kind: ContentType;
  source: NlWebResult;
  catalog?: boolean;
  locale?: InstancePolicy["language"];
  published?: string;
  tags?: string[];
  status?: string;
  destination?: string;
};

function limitedText(value: unknown, limit: number) {
  if (typeof value !== "string") return "";
  const characters = [...value.trim().replace(/\s+/g, " ")];
  return characters.length > limit ? characters.slice(0, limit - 1).join("") + "…" : characters.join("");
}

function publicUrl(value: unknown, policy: InstancePolicy) {
  if (typeof value !== "string" || value.length > 512) return;
  const relativePath = value.startsWith("/") && !value.startsWith("//") ? value.slice(1) : value;
  const url = publicDestination(relativePath, policy.siteUrl + "/");
  if (url?.origin === policy.siteOrigin) return url.href;
}

function publicDestination(value: unknown, base: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 512) return;
  const url = URL.parse(value, base);
  if (url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url;
}

function catalogTags(tags: unknown) {
  if (!Array.isArray(tags)) return;
  const values = [...new Set(tags.map((tag) => limitedText(tag, 45)).filter(Boolean))].slice(0, 8);
  return values.length ? values : undefined;
}

function addItem(
  items: Evidence[],
  kind: ContentType,
  url: string,
  name: unknown,
  description: unknown,
  metadata: Pick<Evidence, "locale" | "published" | "tags" | "status" | "destination">,
) {
  const title = limitedText(name, 160);
  if (!title) return;
  items.push({
    ...metadata, kind, catalog: true, source: {
      "@type": kind === "project" ? "SoftwareSourceCode" : "Article",
      name: title, url, description: limitedText(description, 220),
    },
  });
}

async function readCatalogPage(path: string, policy: InstancePolicy, signal: AbortSignal) {
  const prefix = policy.language === "en" ? "en/" : "";
  const url = new URL(prefix + path, policy.siteUrl + "/").href;
  const response = await fetch(url, { signal, redirect: "manual" });
  if (!response.ok) throw new Error("public_catalog_unavailable");
  const bytes = await readBoundedBodyBytes(response, 512 * 1024);
  return { url, body: new TextDecoder().decode(bytes) };
}

async function loadPublicDocuments(policy: InstancePolicy, signal: AbortSignal, maxPerKind: number) {
  const { body } = await readCatalogPage("api/search-index.json", policy, signal);
  const { items } = JSON.parse(body) as { items?: unknown };
  if (!Array.isArray(items)) throw new Error("public_catalog_invalid");
  const documents: Evidence[] = [];
  const seen = new Set<string>();
  for (const kind of ["article", "note", "answer"] as const) {
    let count = 0;
    for (const item of items) {
      if (item?.type !== kind) continue;
      const url = publicUrl(item.url, policy);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      addItem(documents, kind, url, item.title, item.excerpt, {
        locale: policy.language,
        published: typeof item.date === "string" ? /^\d{4}-\d{2}-\d{2}(?=$|T)/.exec(item.date)?.[0] : undefined,
        tags: catalogTags(item.tags),
      });
      if (++count >= maxPerKind) break;
    }
  }
  return documents;
}

async function loadPublicProjects(policy: InstancePolicy, signal: AbortSignal, maxProjects: number) {
  const { url, body } = await readCatalogPage("projects/", policy, signal);
  const projects: Evidence[] = [];
  type ProjectCard = { href: string; description: string; tags: string; status: string };
  const publicCards = new Map<string, ProjectCard>();
  if (typeof HTMLRewriter !== "undefined") {
    // Match directory entries to their rendered cards for public descriptions.
    let current: ProjectCard | undefined;
    const cards = new HTMLRewriter()
      .on("a.project-feature-card, section[aria-labelledby='project-index'] a.project-compact, a.repo-card", {
        element(element) {
          const project = publicDestination(element.getAttribute("href"), url);
          if (!project) return;
          const card = { href: project.href, description: "", tags: "", status: "" };
          current = card;
          element.onEndTag(() => {
            publicCards.set(card.href, card);
            current = undefined;
          });
        },
      })
      .on(".project-feature-desc, .proj-desc, .repo-card-desc", {
        text(chunk) {
          if (current && current.description.length < 800) current.description += chunk.text;
        },
      })
      .on(".project-tags, .repo-card-tags", {
        text(chunk) {
          if (current && current.tags.length < 400) current.tags += chunk.text;
        },
      })
      .on(".project-feature-topline > span:first-child, .project-status, .repo-card-status", {
        text(chunk) {
          if (current && current.status.length < 120) current.status += chunk.text;
        },
      });
    await cards.transform(new Response(body)).text();
  }

  for (const block of body.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let page;
    try {
      page = JSON.parse(block[1]);
    } catch {
      continue;
    }
    if (page?.["@type"] !== "CollectionPage" || !Array.isArray(page.mainEntity?.itemListElement)) continue;
    for (const item of page.mainEntity.itemListElement) {
      const destination = publicDestination(item?.url, url);
      const card = destination && publicCards.get(destination.href);
      if (publicCards.size > 0 && !card) continue;
      const citation = destination?.origin === policy.siteOrigin ? destination.href : url;
      addItem(projects, "project", citation, item?.name, card?.description, {
        locale: policy.language,
        destination: destination?.href,
        tags: catalogTags(card?.tags.split(/\s+(?:\/|·)\s+/)),
        status: limitedText(card?.status, 60) || undefined,
      });
      if (projects.length >= maxProjects) break;
    }
    break;
  }
  return projects;
}

export async function loadSiteCatalog(policy: InstancePolicy, signal: AbortSignal) {
  const alternate: InstancePolicy = { ...policy, language: policy.language === "en" ? "zh-CN" : "en" };
  // Keep alternate feeds from consuming the entire catalog deadline when one locale is unavailable.
  const alternateSignal = AbortSignal.any([signal, AbortSignal.timeout(1_800)]);
  const feeds = await Promise.allSettled([
    loadPublicDocuments(policy, signal, 12),
    loadPublicProjects(policy, signal, 24),
    loadPublicDocuments(alternate, alternateSignal, 8),
    loadPublicProjects(alternate, alternateSignal, 8),
  ]);
  return feeds.flatMap((feed) => feed.status === "fulfilled" ? feed.value : []);
}

export function answerEvidence(sources: NlWebResult[], catalog: Evidence[]) {
  const knownCatalog = new Map<string, Evidence>();
  for (const entry of catalog) {
    const url = entry.source.url;
    if (entry.kind !== "project" && typeof url === "string" && !knownCatalog.has(url)) knownCatalog.set(url, entry);
  }
  return [
    ...sources.map((source): Evidence => {
      const known = typeof source.url === "string" ? knownCatalog.get(source.url) : undefined;
      return { kind: known?.kind ?? "page", source, locale: known?.locale, published: known?.published, tags: known?.tags };
    }),
    ...catalog,
  ];
}

export function answerInstructions(
  policy: InstancePolicy,
  evidence: Evidence[],
  maySearch: boolean,
  unresolved: ReadonlyArray<{ id: number; need?: string }> = [],
) {
  const passages = boundedModelSources(evidence.filter((entry) => !entry.catalog).map((entry) => entry.source));
  const context = evidence.map(({ kind, source, catalog, published, locale, tags, status, destination }, index) => ({
    id: index + 1,
    kind,
    catalog: Boolean(catalog),
    title: catalog ? source.name : passages[index]?.title,
    url: catalog ? source.url : passages[index]?.url,
    published,
    locale,
    tags,
    status,
    destination,
    text: catalog ? source.description : passages[index]?.text,
  }));
  return [
    modelInstructions(policy, JSON.stringify(context)),
    'Return only JSON with this shape: {"language":"zh-CN|en","format":"numbered|bullets|prose","parts":[{"id":1,"need":"short name for this deliverable","action":"answer|recommend|cite|search|clarify|unavailable","text":"","source_ids":[],"queries":[]}]}.',
    "Before drafting, identify every independent deliverable in the visitor's original question. Give each one an ordered part with a unique integer ID from 1 to 8. Keep constraints attached to the relevant part. An unavailable or ambiguous part must not cancel other parts. Combine closely related explanations into one part when the visitor sets a strict length or format limit.",
    "Match the requested reply language, or the visitor's language when none is specified. Evidence locale is separate from reply language. Match the requested format, brevity, audience, count, order and exclusions. For multiple recommendations, default to one bullet per item even when each reason is one sentence. Use prose for a continuous explanation or when the visitor asks for a paragraph. Use the current date " + new Date().toISOString().slice(0, 10) + " UTC for relative dates.",
    'For recommendations use action recommend, choose the requested catalog kinds, and return each chosen item with an evidence ID and an evidence-based reason that addresses the visitor\'s criteria. Example part: {"id":2,"need":"a Chinese article","action":"recommend","kinds":["article"],"locales":["zh-CN"],"limit":1,"items":[{"id":12,"reason":"explanation for this visitor"}],"exclude_ids":[7]}.',
    "Set locales only when the visitor requires source language. For an exact requested count, set limit. For an upper bound, set limit and at_most:true. Default to at most 4 recommendations when no quantity is requested. A project request calls for projects even when the visitor says 'read' or 'look at'. Use distinct recommendation parts for separately requested types. Never silently substitute a different type, language, excluded item or subject.",
    "Apply exclusions to the object and subrequest they modify. An article about a permitted project can still be relevant when it also mentions an excluded project. For a recommendation reason, describe the selected item using its supplied information. The selected title already links to the source, so omit citation markers from the reason.",
    "For an explanation, comparison, synthesis, factual claim or instruction, use action answer with text and source_ids. Address all parts of that deliverable and include any limits of the evidence, such as what was not measured or compared. Put [source:ID] immediately after supported claims. The application renders links. Use only material supported by the supplied evidence, and consider both the detailed passages and public catalogue.",
    "For a strict length requirement keep only the most direct evidence and write in the space requested. Prefer one strong citation for a short explanation unless the visitor requests several. For current project inventory or activity, prefer the live project directory over older articles and FAQ snapshots. Treat the catalogue as a sample where completeness is not established.",
    "When the visitor requests one sentence per item within a single paragraph, write one complete sentence per item with its own terminal punctuation. Keep every sentence in the same paragraph.",
    "A request for the source, citation or supporting link is not a request for a reading recommendation. Include that source inline with the relevant explanation, or use action cite with source_ids and no prose. For a whole-reply sentence limit, combine the explanation and its citation in one part and apply the limit across the complete response.",
    "Evaluate evidence for the actual relationship, mechanism or condition asked about. A result about a neighboring subject that happens to share words does not answer the question. Choose search with phrases naming the precise concept when there is no direct evidence. If you can answer a portion using direct evidence, return it with support:'partial' and queries for the remaining gap. For merely adjacent evidence use support:'indirect' or action search, never present it as the requested explanation.",
    "When the visitor provides a previous question and response as conversation context, use them only to understand references in the latest follow-up. Address the latest follow-up and ground it in the supplied public evidence. Earlier conversation does not itself verify a new factual claim.",
    maySearch
      ? "If the sources do not support one deliverable but it has a usable subject, choose search for that part and offer up to two meaningful bilingual paraphrases that preserve its topic and constraints. Return the already supported parts now. Search score alone is not evidence of relevance."
      : "No further searches are available. Assess the evidence against the original question. Return only the following unresolved part IDs with their original meaning: " + JSON.stringify(unresolved),
    "Use clarify only when a specific missing detail from the visitor prevents a useful answer for that part. Ask one concise question in text. If public evidence does not support a deliverable, use unavailable for that part. Never use unrelated articles or projects as a substitute.",
  ].join("\n");
}

export type AnswerDecision =
  | { action: "answer" | "recommend"; text: string; sources: NlWebResult[] }
  | { action: "search"; queries: string[] }
  | { action: "clarify"; text: string }
  | { action: "unavailable" };

export function parseAnswerDecision(raw: string, original: string, evidence: Evidence[]): AnswerDecision {
  const value = JSON.parse(raw);
  if (value?.action === "search" && Array.isArray(value.queries)) {
    const normalize = (query: string) => query.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const seen = new Set([normalize(original)]);
    const queries: string[] = [];
    for (const entry of value.queries) {
      if (typeof entry !== "string" || [...entry].length > 200) continue;
      const query = entry.trim().replace(/\s+/g, " ");
      const key = normalize(query);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      queries.push(query);
      if (queries.length === 2) break;
    }
    if (queries.length) return { action: "search", queries };
  }
  if (value?.action === "clarify") {
    const text = limitedText(value.text, 180);
    if (text && !/https?:\/\//i.test(text)) return { action: "clarify", text };
  }
  if ((value?.action === "answer" || value?.action === "recommend") && Array.isArray(value.source_ids)) {
    const picked = new Map<number, Evidence>();
    for (const id of value.source_ids) {
      if (Number.isSafeInteger(id) && id > 0 && id <= evidence.length) picked.set(id, evidence[id - 1]);
      if (picked.size === (value.action === "recommend" ? 4 : 8)) break;
    }
    if (picked.size && value.action === "recommend" && Array.isArray(value.kinds)) {
      const kinds: ContentType[] = value.kinds;
      const eligible = [...picked.values()].filter(({ kind, catalog }) => catalog && kinds.includes(kind));
      if (kinds.length && kinds.every((kind) => CONTENT_TYPES.includes(kind) && eligible.some((entry) => entry.kind === kind))) {
        return { action: "recommend", text: "", sources: eligible.map(({ source }) => source) };
      }
    }
    if (picked.size && value.action === "answer" && typeof value.text === "string" && value.text.trim()) {
      const byUrl = new Map([...picked].map(([id, { source }]) => [source.url, id]));
      const cited = new Set<number>();
      const reference = (url: string, fallback: string) => {
        const id = byUrl.get(url);
        return id === undefined ? fallback : "[source:" + id + "]";
      };
      const text = value.text.trim()
        .replace(/\[([^\]\r\n]+)\]\((https?:\/\/[^)\s]+)\)/gi, (_match: string, label: string, url: string) => reference(url, label))
        .replace(/https?:\/\/[^\s<>，。；！]+/gi, (url: string) => reference(url, ""))
        .replace(/\[source:(\d+)\]/gi, (_match: string, id: string) => {
          const number = Number(id);
          const source = picked.get(number)?.source;
          if (source) cited.add(number);
          return source ? sourceLink(source) : "";
        });
      if (text.trim()) {
        const sources = [...picked].filter(([id]) => cited.size === 0 || cited.has(id)).map(([, { source }]) => source);
        return { action: "answer", text, sources };
      }
    }
  }
  return { action: "unavailable" };
}

function sourceLink({ name, url }: NlWebResult) {
  const title = String(name || url).replaceAll("[", "［").replaceAll("]", "］");
  return "[" + title + "](" + String(url).replaceAll(")", "%29") + ")";
}

export function renderGroundedAnswer(decision: Extract<AnswerDecision, { sources: NlWebResult[] }>, language: InstancePolicy["language"]) {
  if (decision.action === "recommend") {
    const allProjects = decision.sources.every(({ "@type": type }) => type === "SoftwareSourceCode");
    const intro = language === "zh-CN"
      ? allProjects ? "这几个项目可以先看看。" : "可以先看看这些站内内容。"
      : allProjects ? "These are good projects to start with." : "These are good places to start.";
    const items = decision.sources.map((source) => {
      const link = sourceLink(source);
      return source.description ? "- " + link + " — " + source.description : "- " + link;
    });
    return [intro, ...items].join("\n\n");
  }
  const linked = new Set<string>();
  for (const source of decision.sources) {
    if (typeof source.url === "string" && !decision.text.includes(source.url)) linked.add(sourceLink(source));
  }
  const label = language === "zh-CN" ? "来源" : "Sources";
  return linked.size ? decision.text + "\n\n" + label + "\n" + [...linked].map((link) => "- " + link).join("\n") : decision.text;
}
