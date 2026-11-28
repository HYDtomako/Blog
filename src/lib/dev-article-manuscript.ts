import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { siteConfig, siteRoot } from '../../site.config.mjs';
import { ArticleEditError } from './dev-article-markdown.ts';

const MANUSCRIPT_REL = /^(articles|notes)\/(zh-CN|en)\/[^/\\]+\.md$/;

export type ManuscriptTranslator = (input: { title: string; body: string }) => Promise<{
	title: string;
	body: string;
}>;

export function projectContentRoot(projectRoot = siteRoot): string {
	return path.resolve(projectRoot, siteConfig.contentRoot);
}

export function isManuscriptRel(rel: string): boolean {
	return MANUSCRIPT_REL.test(rel);
}

export function manuscriptLocale(rel: string): 'zh-CN' | 'en' {
	if (rel.startsWith('articles/zh-CN/') || rel.startsWith('notes/zh-CN/')) return 'zh-CN';
	if (rel.startsWith('articles/en/') || rel.startsWith('notes/en/')) return 'en';
	throw new ArticleEditError('not_article');
}

/** English file for a Chinese manuscript. English manuscripts have no sibling write. */
export function englishSiblingRel(rel: string): string | null {
	if (manuscriptLocale(rel) !== 'zh-CN') return null;
	return rel.replace('/zh-CN/', '/en/');
}

export function resolveManuscriptPath(contentRoot: string, rel: string): string {
	if (!isManuscriptRel(rel)) throw new ArticleEditError('not_article');
	const root = path.resolve(contentRoot);
	const abs = path.resolve(root, rel);
	const relative = path.relative(root, abs);
	if (relative.startsWith('..') || path.isAbsolute(relative)) throw new ArticleEditError('not_article');
	return abs;
}

export function manuscriptRelFromEntry(entry: { id: string; filePath?: string }, projectRoot = siteRoot): string | null {
	if (entry.filePath) {
		const abs = path.resolve(projectRoot, entry.filePath);
		const rel = path.relative(projectContentRoot(projectRoot), abs).split(path.sep).join('/');
		return isManuscriptRel(rel) ? rel : null;
	}
	return relFromDocId(entry.id);
}

function relFromDocId(id: string): string | null {
	const note = /^(en\/)?notes\/([^/]+)$/.exec(id);
	if (note) {
		const rel = `notes/${note[1] ? 'en' : 'zh-CN'}/${note[2]}.md`;
		return isManuscriptRel(rel) ? rel : null;
	}
	const article = /^(en\/)?\d{4}\/\d{2}\/\d{2}\/([^/]+)$/.exec(id);
	if (article) {
		const rel = `articles/${article[1] ? 'en' : 'zh-CN'}/${article[2]}.md`;
		return isManuscriptRel(rel) ? rel : null;
	}
	return null;
}

export function yamlScalar(value: string): string {
	const title = value.trim();
	if (title.length === 0 || title.length > 300 || /[\n\r]/.test(title)) {
		throw new ArticleEditError('invalid_title');
	}
	const needsQuote =
		/[:#&*!|>%@`'"[\]{},\\]/.test(title) ||
		/^\s|\s$/.test(value) ||
		/^(?:true|false|null|~|yes|no|on|off)$/i.test(title) ||
		/^[?0-9]/.test(title) ||
		title.startsWith('-') ||
		title.includes(': ');
	if (!needsQuote) return title;
	return `'${title.replace(/'/g, "''")}'`;
}

export function unquoteYamlScalar(raw: string): string {
	const value = raw.trim();
	if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
		return value.slice(1, -1).replace(/''/g, "'");
	}
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		try {
			const parsed = JSON.parse(value);
			return typeof parsed === 'string' ? parsed : value.slice(1, -1);
		} catch {
			return value.slice(1, -1);
		}
	}
	return value;
}

export function replaceTitle(frontmatter: string, title: string): string {
	const scalar = yamlScalar(title);
	const lines = frontmatter.split('\n');
	const index = lines.findIndex((line) => /^title:/.test(line));
	if (index < 0) throw new ArticleEditError('missing_title');
	let end = index + 1;
	if (/^title:\s*[>|][-+]?\s*$/.test(lines[index])) {
		while (end < lines.length && /^\s+\S/.test(lines[end])) end += 1;
	}
	lines.splice(index, end - index, `title: ${scalar}`);
	return lines.join('\n');
}

export function normalizeBody(body: string): string {
	return body.replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
}

export function composeManuscript(frontmatter: string, body: string): string {
	return `---\n${frontmatter.replace(/\s+$/, '')}\n---\n\n${normalizeBody(body)}\n`;
}

export function parseManuscript(raw: string): { frontmatter: string; title: string; body: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
	if (!match) throw new ArticleEditError('missing_frontmatter');
	const frontmatter = match[1];
	const titleLine = /^title:[ \t]*(.*)$/m.exec(frontmatter);
	if (!titleLine) throw new ArticleEditError('missing_title');
	return {
		frontmatter,
		title: unquoteYamlScalar(titleLine[1]),
		body: normalizeBody(match[2]),
	};
}

export function loadEditorManuscript(entry: { id: string; filePath?: string }): {
	file: string;
	title: string;
	body: string;
} | null {
	try {
		const rel = manuscriptRelFromEntry(entry);
		if (!rel) return null;
		const abs = resolveManuscriptPath(projectContentRoot(), rel);
		if (!existsSync(abs)) return null;
		const parsed = parseManuscript(readFileSync(abs, 'utf8'));
		return { file: rel, title: parsed.title, body: parsed.body };
	} catch (error) {
		console.warn('[local article editor] skipped', error instanceof Error ? error.message : error);
		return null;
	}
}

async function writeAtomic(file: string, contents: string) {
	const tmp = `${file}.${process.pid}.dev-editor-tmp`;
	try {
		await writeFile(tmp, contents, 'utf8');
		await rename(tmp, file);
	} catch (error) {
		await unlink(tmp).catch(() => {});
		throw error;
	}
}

function assertTranslatedTitle(title: string) {
	const cleaned = title.trim();
	if (!cleaned || cleaned.length > 300 || /[\n\r]/.test(cleaned)) {
		throw new ArticleEditError('translate_failed');
	}
	return cleaned;
}

/**
 * Write the edited title and body back to the manuscript.
 * A Chinese save translates first and also overwrites the English sibling.
 * An English save never reads or writes the Chinese file.
 */
export async function saveManuscript(
	input: { file: string; title: string; body: string },
	options: { contentRoot: string; translate?: ManuscriptTranslator },
): Promise<{ translated: boolean }> {
	if (typeof input.body !== 'string' || input.body.length > 200_000) {
		throw new ArticleEditError('too_large');
	}
	const abs = resolveManuscriptPath(options.contentRoot, input.file);
	if (!existsSync(abs)) throw new ArticleEditError('not_article');
	const current = parseManuscript(await readFile(abs, 'utf8'));
	const title = input.title.replace(/[\r\n]+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
	yamlScalar(title);
	const nextBody = normalizeBody(input.body);
	const next = composeManuscript(replaceTitle(current.frontmatter, title), nextBody);
	const locale = manuscriptLocale(input.file);

	if (locale === 'en') {
		await writeAtomic(abs, next);
		return { translated: false };
	}

	if (!options.translate) throw new ArticleEditError('missing_api_key');
	const translated = await options.translate({ title, body: nextBody });
	const translatedTitle = assertTranslatedTitle(translated.title);
	if (typeof translated.body !== 'string' || translated.body.length > 200_000) {
		throw new ArticleEditError('translate_failed');
	}
	const siblingRel = englishSiblingRel(input.file);
	if (!siblingRel) throw new ArticleEditError('not_article');
	const siblingAbs = resolveManuscriptPath(options.contentRoot, siblingRel);
	let siblingFrontmatter = current.frontmatter;
	if (existsSync(siblingAbs)) {
		siblingFrontmatter = parseManuscript(await readFile(siblingAbs, 'utf8')).frontmatter;
	} else {
		await mkdir(path.dirname(siblingAbs), { recursive: true });
	}
	const siblingNext = composeManuscript(
		replaceTitle(siblingFrontmatter, translatedTitle),
		translated.body,
	);
	await writeAtomic(abs, next);
	try {
		await writeAtomic(siblingAbs, siblingNext);
	} catch (error) {
		if (error instanceof ArticleEditError) throw error;
		throw new ArticleEditError('sibling_write_failed');
	}
	return { translated: true };
}
