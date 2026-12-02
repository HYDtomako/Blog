import { sitePath, withBase, askPageUrl } from "../lib/paths.ts";

export type AnswerResult = { url: string; q: string; a: string; full?: string };
export type ArticleResult = {
  url: string;
  title: string;
  excerpt: string;
  tags: string[];
  seriesName?: string;
  date: string;
};
export type SearchData = { answers: AnswerResult[]; articles: ArticleResult[]; notes?: ArticleResult[] };

export const normalizeAskQuery = (value: string) =>
  value
    .trim()
    .toLocaleLowerCase("zh-CN")
    .replace(/[\s？?！!，,。；;：:“”'‘’（）()、·-]/g, "");

export const findExactAnswer = (answers: AnswerResult[], query: string) => {
  const normalized = normalizeAskQuery(query);
  if (!normalized) return undefined;
  return answers.find(({ q }) => normalizeAskQuery(q) === normalized);
};

const segmenter = typeof Intl.Segmenter === 'function'
	? new Intl.Segmenter('zh-CN', { granularity: 'word' })
	: undefined;
const questionWords = new Set([
	'about', 'any', 'are', 'article', 'articles', 'blog', 'can', 'does', 'how', 'site', 'the', 'this', 'what', 'which',
	'一篇', '什么', '介绍', '关于', '博客', '哪些', '怎么', '文章', '有些', '有没有', '有没有什么', '本站', '相关', '这个', '里面',
]);

export function rankAskMatches<T>(items: T[], query: string, fields: (item: T) => [string, string]) {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return [];
	const words = segmenter
		? [...segmenter.segment(normalized)].filter(({ isWordLike }) => isWordLike).map(({ segment }) => segment)
		: normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
	const terms = [...new Set(words.filter((word) => word.length > 1 && !questionWords.has(word)))];
	return items.map((item) => {
		const [name, description] = fields(item).map((value) => value.toLowerCase());
		const exact = name.includes(normalized) || description.includes(normalized);
		const score = terms.reduce((total, term) => total + (name.includes(term) ? 3 : description.includes(term) ? 1 : 0), 0);
		return { item, exact, score };
	}).filter(({ exact, score }) => exact || score > 0)
		.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score)
		.map(({ item }) => item);
}

export type AskSearchLimits = {
	answersEmpty: number;
	answersQuery: number;
	articlesEmpty: number;
	articlesQuery: number;
};

export type AskSearchLabels = {
	retry: string;
	answersGroup: string;
	articlesGroup: string;
	aiFallback: string;
	loadingIndex: string;
	indexFailed: string;
	noResults: string;
};

export type AskSearchConfig = Partial<AskSearchLimits> & {
	onResultsRendered?: () => void;
	busyTarget?: HTMLElement;
	showAskFallback?: boolean;
	labels?: AskSearchLabels;
	/** Search index for the current locale (deploy base already applied). */
	indexHref?: string;
	/** Locale path prefix for ask links (`''` for the default locale). */
	askPrefix?: string;
};

const defaultLimits: AskSearchLimits = {
  answersEmpty: 3,
  answersQuery: 3,
  articlesEmpty: 4,
  articlesQuery: 6,
};

const defaultLabels: AskSearchLabels = {
	retry: 'Retry',
	answersGroup: 'Curated answers',
	articlesGroup: 'Related articles',
	aiFallback: 'Not finding what you need? Try a live AI answer ✨',
	loadingIndex: 'Loading search index…',
	indexFailed: 'Failed to load search index. Check your network and retry.',
	noResults: 'Nothing matched. Try different wording.',
};


const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
};

export function createAskSearch(
	input: HTMLInputElement | HTMLTextAreaElement,
	results: HTMLElement,
	config: AskSearchConfig = {},
) {
	const limits: AskSearchLimits = { ...defaultLimits, ...config };
	const labels: AskSearchLabels = { ...defaultLabels, ...config.labels };
	const { onResultsRendered, busyTarget } = config;
	let searchData: SearchData | null = null;
	let loading: Promise<SearchData | null> | undefined;

	const setBusy = (busy: boolean) => {
		busyTarget?.setAttribute('aria-busy', busy ? 'true' : 'false');
	};

  const renderMessage = (message: string, retry = false) => {
    const state = element("div", "overlay-state");
    state.textContent = message;
    if (retry) {
      const button = element("button", "btn btn-ghost");
      button.type = "button";
      button.textContent = labels.retry;
      button.addEventListener("click", () => loadSearchData(true));
      state.appendChild(button);
    }
    results.replaceChildren(state);
  };

  const appendGroup = (label: string, items: HTMLElement[], className?: string) => {
    if (items.length === 0) return;
    const heading = element("div", `res-group-label ${className || ''}`.trim());
    heading.textContent = label;
    results.appendChild(heading);
    items.forEach((item) => results.appendChild(item));
  };

  const answerNode = (answer: AnswerResult) => {
    const link = element("a", "res res-answer");
    link.href = askPageUrl(answer.q, undefined, config.askPrefix ?? '');
    const question = element("div", "res-q");
    question.textContent = answer.q;
    const summary = element("div", "res-a");
    summary.textContent = answer.a;
    link.appendChild(question);
    link.appendChild(summary);
    return link;
  };

  const articleNode = (article: ArticleResult) => {
    const link = element("a", "res");
    link.href = article.url.startsWith("http") ? article.url : withBase(sitePath(article.url));
    const row = element("div", "res-art");
    const title = element("span", "t");
    title.textContent = article.title;
    const meta = element("span", "d");
    meta.textContent = [article.seriesName, article.date]
      .filter(Boolean)
      .join(" · ");
    row.appendChild(title);
    row.appendChild(meta);
    link.appendChild(row);
    return link;
  };

  const renderResults = (query: string) => {
    if (!searchData) return;
    const normalized = query.trim().toLocaleLowerCase("zh-CN");
    const answers = normalized
      ? rankAskMatches(searchData.answers, normalized, ({ q, a }) => [q, a]).slice(0, limits.answersQuery)
      : searchData.answers.slice(0, limits.answersEmpty);
    const docs = [...searchData.articles, ...(searchData.notes ?? [])];
    const articles = normalized
      ? rankAskMatches(docs, normalized, ({ title, excerpt, tags }) => [
          `${title} ${tags.join(" ")}`, excerpt,
        ]).slice(0, limits.articlesQuery)
      : docs.slice(0, limits.articlesEmpty);

    results.replaceChildren();
    appendGroup(labels.answersGroup, answers.map(answerNode), "res-group-answers");
    appendGroup(labels.articlesGroup, articles.map(articleNode));

    if (answers.length === 0 && articles.length === 0) {
      const empty = element("div", "overlay-state");
      empty.textContent = labels.noResults;
      results.appendChild(empty);
    }
    
    if (config.showAskFallback && query.trim()) {
      const askLink = element("a", "res-ask");
      askLink.href = askPageUrl(query.trim(), undefined, config.askPrefix ?? '');
      askLink.textContent = labels.aiFallback;
      results.appendChild(askLink);
    }
    
    onResultsRendered?.();
  };

  const fetchSearchData = async () => {
    setBusy(true);
    renderMessage(labels.loadingIndex);
    onResultsRendered?.();
    try {
      const response = await fetch(config.indexHref ?? withBase("/api/search-index.json"), {
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      searchData = (await response.json()) as SearchData;
      renderResults(input.value);
      return searchData;
    } catch (error) {
      console.error("Failed to load search index", error);
      renderMessage(labels.indexFailed, true);
      onResultsRendered?.();
      return null;
    } finally {
      setBusy(false);
    }
  };

  const loadSearchData = async (force = false) => {
    if (!force && searchData) return searchData;
    loading ??= fetchSearchData().finally(() => { loading = undefined; });
    return loading;
  };

  const invalidate = () => {
    searchData = null;
  };

  const setQuery = (query: string) => {
    input.value = query;
    if (searchData) renderResults(query);
  };

  input.addEventListener("input", () => renderResults(input.value));

  const getExactAnswer = (query: string) =>
    searchData ? findExactAnswer(searchData.answers, query) : undefined;

  return { loadSearchData, renderResults, setQuery, invalidate, getExactAnswer };
}
