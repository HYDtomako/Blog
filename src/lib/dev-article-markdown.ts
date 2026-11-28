/** Mask Markdown syntax so a translation pass can edit prose and put the syntax back. */

export type MaskToken = {
	placeholder: string;
	value: string;
	kind: 'code' | 'inline' | 'url';
};

export class ArticleEditError extends Error {
	code: string;

	constructor(code: string) {
		super(code);
		this.name = 'ArticleEditError';
		this.code = code;
	}
}

function take(tokens: MaskToken[], kind: MaskToken['kind'], value: string): string {
	const marker = kind === 'code' ? 'C' : kind === 'inline' ? 'I' : 'U';
	const placeholder = `@@${marker}${tokens.length}@@`;
	tokens.push({ placeholder, value, kind });
	return placeholder;
}

/** Replace fenced blocks, inline code, and URLs with stable placeholders. */
export function protectMarkdown(source: string): { text: string; tokens: MaskToken[] } {
	const tokens: MaskToken[] = [];
	const lines = source.split('\n');
	const masked: string[] = [];
	let index = 0;
	while (index < lines.length) {
		const open = /^[ ]{0,3}(`{3,}|~{3,})/.exec(lines[index]);
		if (!open) {
			masked.push(lines[index]);
			index += 1;
			continue;
		}
		const fence = open[1];
		let close = index + 1;
		const fencePattern = new RegExp(`^[ ]{0,3}${fence[0]}{${fence.length},}\\s*$`);
		while (close < lines.length && !fencePattern.test(lines[close])) close += 1;
		if (close >= lines.length) {
			masked.push(lines[index]);
			index += 1;
			continue;
		}
		masked.push(take(tokens, 'code', lines.slice(index, close + 1).join('\n')));
		index = close + 1;
	}

	let text = masked.join('\n');
	text = text.replace(/`[^`\n]+`/g, (code) => take(tokens, 'inline', code));
	text = text.replace(/(!?\[[^\]\n]*\]\()([^)\n]+)(\))/g, (_full, openMark: string, url: string, closeMark: string) => {
		return `${openMark}${take(tokens, 'url', url)}${closeMark}`;
	});
	text = text.replace(/<https?:\/\/[^>\s]+>/g, (url) => take(tokens, 'url', url));
	text = text.replace(/https?:\/\/[^\s<>)\]]+/g, (url) => take(tokens, 'url', url));
	return { text, tokens };
}

export function restoreMarkdown(text: string, tokens: readonly MaskToken[]): string {
	let next = text;
	for (const token of tokens) {
		if (!next.includes(token.placeholder)) throw new ArticleEditError('translate_structure');
		next = next.split(token.placeholder).join(token.value);
	}
	return next;
}

function signature(source: string) {
	const protectedMd = protectMarkdown(source);
	const text = protectedMd.text;
	return {
		tokens: protectedMd.tokens.map((token) => `${token.kind}:${token.value}`),
		headings: [...text.matchAll(/^(#{1,6})(?=\s)/gm)].map((match) => match[1]).join(' '),
		unordered: (text.match(/^\s*[-*+]\s/gm) ?? []).length,
		ordered: (text.match(/^\s*\d+\.\s/gm) ?? []).length,
		bold: (text.match(/\*\*/g) ?? []).length,
	};
}

/** Fail when headings, lists, emphasis, code, or URLs drifted. */
export function assertStructurePreserved(source: string, translated: string) {
	const before = signature(source);
	const after = signature(translated);
	if (
		before.headings !== after.headings ||
		before.unordered !== after.unordered ||
		before.ordered !== after.ordered ||
		before.bold !== after.bold ||
		before.tokens.join('\n') !== after.tokens.join('\n')
	) {
		throw new ArticleEditError('translate_structure');
	}
}
