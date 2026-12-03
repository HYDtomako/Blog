import type { SupportedLanguage } from "./instance-policy.ts";

/** Entry points the canned answer points visitors at when retrieval grounds nothing. */
const GUIDE_TOKENS = /\{answers\}|\{topics\}/g;

export const NO_REFERENCE_ANSWER_VARIANTS = [
  "我暂时没在本站公开内容里找到足够依据回答这个问题。你可以从 {topics} 浏览已发布的文章。",
  "本站现有的公开资料还不足以回答这个问题。可以先看看 {answers} 或 {topics}。",
] as const;

export const NO_REFERENCE_ANSWER_VARIANTS_EN = [
  "I could not find enough public evidence on this site to answer that reliably. Browse {topics} for the site's published articles.",
  "The site's published material does not answer that question yet. You can browse {answers} or {topics}.",
] as const;

/**
 * The static site serves the default locale at the root and every other locale
 * under `/<locale>/`, so guide links follow the same rule.
 */
function guideTargets(siteUrl: string | undefined, language: SupportedLanguage) {
  const prefix = language === "zh-CN" ? "" : `/${language}`;
  const base = siteUrl ? siteUrl.replace(/\/+$/, "") : "";
  return {
    "{answers}": `${base}${prefix}/answers/`,
    "{topics}": `${base}${prefix}/topics/`,
  };
}

function fillGuides(text: string, language: SupportedLanguage, siteUrl?: string): string {
  const targets = guideTargets(siteUrl, language);
  return text.replace(GUIDE_TOKENS, (token) => targets[token as keyof typeof targets]);
}

export function selectNoReferenceAnswer(
  random = Math.random,
  language: SupportedLanguage = "zh-CN",
  siteUrl?: string,
): string {
  const variants = language === "zh-CN"
    ? NO_REFERENCE_ANSWER_VARIANTS
    : NO_REFERENCE_ANSWER_VARIANTS_EN;
  const index = Math.min(
    variants.length - 1,
    Math.floor(random() * variants.length),
  );
  return fillGuides(variants[Math.max(0, index)], language, siteUrl);
}
