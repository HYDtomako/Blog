import { loadEnv } from 'vite';
import {
	ArticleEditError,
	assertStructurePreserved,
	protectMarkdown,
	restoreMarkdown,
} from './dev-article-markdown.ts';

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const DEFAULT_MODEL = 'deepseek-v4-flash';

const SYSTEM_PROMPT = `You translate simplified Chinese into natural English for a technical personal blog.
Return a JSON object with exactly two string keys, "title" and "body".
The body is Markdown. Translate the prose only.
Keep Markdown structure identical:
- heading marks (#) and their levels
- list markers, nesting, and the number of list items
- emphasis marks such as **bold**
- links and images, including the placeholder tokens that stand in for destinations
- fenced code, inline code, and URLs, which are already replaced by tokens like @@C0@@, @@I0@@, and @@U0@@
Copy every @@…@@ token exactly. Do not translate tokens, code, or URLs.
Do not add a preface, a note, or a surrounding code fence.
Keep first person ("I") when the Chinese uses 我.
When "body" is empty, translate the title and return an empty body.`;

type ChatMessage = { content?: unknown };

export function readTranslateConfig(projectRoot: string): { apiKey: string; model: string } {
	const fromFiles = loadEnv('development', projectRoot, 'DEEPSEEK_');
	const apiKey = (fromFiles.DEEPSEEK_API_KEY || process.env.DEEPSEEK_API_KEY || '').trim();
	const model = (fromFiles.DEEPSEEK_MODEL || process.env.DEEPSEEK_MODEL || DEFAULT_MODEL).trim();
	return { apiKey, model: model || DEFAULT_MODEL };
}

export function parseTranslationPayload(raw: string): { title: string; body: string } {
	let text = raw.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text);
	if (fenced) text = fenced[1].trim();
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		const start = text.indexOf('{');
		const end = text.lastIndexOf('}');
		if (start < 0 || end <= start) throw new ArticleEditError('translate_failed');
		try {
			parsed = JSON.parse(text.slice(start, end + 1));
		} catch {
			throw new ArticleEditError('translate_failed');
		}
	}
	if (!parsed || typeof parsed !== 'object') throw new ArticleEditError('translate_failed');
	const record = parsed as { title?: unknown; body?: unknown };
	if (typeof record.body !== 'string') throw new ArticleEditError('translate_failed');
	const title = typeof record.title === 'string' ? record.title.trim() : '';
	return { title, body: record.body };
}

function messageText(message: ChatMessage | undefined): string {
	const content = message?.content;
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	return content
		.map((part) => {
			if (typeof part === 'string') return part;
			if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') return part.text;
			return '';
		})
		.join('');
}

type CompleteOptions = {
	apiKey: string;
	model: string;
	fetchImpl: typeof fetch;
	maxTokens: number;
};

async function complete(
	payload: { title: string; body: string },
	options: CompleteOptions,
): Promise<{ title: string; body: string; truncated: boolean }> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 90_000);
	const messages = [
		{ role: 'system', content: SYSTEM_PROMPT },
		{ role: 'user', content: JSON.stringify(payload) },
	];
	const post = (extra: Record<string, unknown>) =>
		options.fetchImpl(DEEPSEEK_URL, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${options.apiKey}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({
				model: options.model,
				temperature: 0.1,
				max_tokens: options.maxTokens,
				messages,
				...extra,
			}),
			signal: controller.signal,
		});
	try {
		let response = await post({
			thinking: { type: 'disabled' },
			response_format: { type: 'json_object' },
		});
		if (response.status === 400) response = await post({});
		if (response.status === 401 || response.status === 403) throw new ArticleEditError('translate_auth');
		if (!response.ok) throw new ArticleEditError('translate_failed');
		const data = (await response.json()) as {
			choices?: Array<{ finish_reason?: string; message?: ChatMessage }>;
		};
		const choice = data.choices?.[0];
		const text = messageText(choice?.message).trim();
		if (!text) throw new ArticleEditError('translate_failed');
		const parsed = parseTranslationPayload(text);
		return { ...parsed, truncated: choice?.finish_reason === 'length' };
	} catch (error) {
		if (error instanceof ArticleEditError) throw error;
		throw new ArticleEditError('translate_failed');
	} finally {
		clearTimeout(timer);
	}
}

/** Split protected Markdown on headings, then on blank lines so each chunk stays small. */
export function chunkMaskedMarkdown(masked: string, limit = 2500): string[] {
	if (!masked) return [];
	const sections = masked.split(/^(?=#{1,6}\s)/m);
	const chunks: string[] = [];
	for (const section of sections) {
		if (section.length <= limit) {
			chunks.push(section);
			continue;
		}
		const blocks = section.split(/\n{2,}/);
		let buffer = '';
		for (const block of blocks) {
			const next = buffer ? `${buffer}\n\n${block}` : block;
			if (buffer && next.length > limit) {
				chunks.push(buffer);
				buffer = block;
			} else {
				buffer = next;
			}
		}
		if (buffer) chunks.push(buffer);
	}
	return chunks.filter((chunk) => chunk.length > 0);
}

async function translateMasked(
	title: string,
	maskedBody: string,
	options: CompleteOptions,
): Promise<{ title: string; body: string }> {
	const chunks = chunkMaskedMarkdown(maskedBody);
	if (chunks.length === 0) {
		const only = await complete({ title, body: '' }, options);
		if (!only.title.trim()) throw new ArticleEditError('translate_failed');
		return { title: only.title.trim(), body: '' };
	}
	const translated: string[] = [];
	let translatedTitle = '';
	for (let index = 0; index < chunks.length; index += 1) {
		const result = await complete(
			index === 0 ? { title, body: chunks[index] } : { title: '', body: chunks[index] },
			options,
		);
		if (result.truncated) throw new ArticleEditError('translate_truncated');
		if (index === 0) translatedTitle = result.title.trim();
		translated.push(result.body.replace(/\s+$/, ''));
	}
	if (!translatedTitle) throw new ArticleEditError('translate_failed');
	return { title: translatedTitle, body: translated.join('\n\n') };
}

/**
 * Translate a Chinese title and Markdown body into English.
 * Code fences, inline code, and URLs are masked before the request and restored after.
 */
export async function translateZhManuscript(
	input: { title: string; body: string },
	options: { apiKey: string; model?: string; fetchImpl?: typeof fetch },
): Promise<{ title: string; body: string }> {
	if (!options.apiKey.trim()) throw new ArticleEditError('missing_api_key');
	const completeOptions: CompleteOptions = {
		apiKey: options.apiKey.trim(),
		model: options.model?.trim() || DEFAULT_MODEL,
		fetchImpl: options.fetchImpl ?? fetch,
		maxTokens: 8192,
	};
	const body = input.body.replace(/\r\n/g, '\n');
	const protectedBody = protectMarkdown(body);
	const translated = await translateMasked(input.title, protectedBody.text, completeOptions);
	const restored = restoreMarkdown(translated.body, protectedBody.tokens);
	assertStructurePreserved(body, restored);
	return { title: translated.title, body: restored.replace(/^\n+/, '').replace(/\s+$/, '') };
}
