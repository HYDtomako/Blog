import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
	ArticleEditError,
	assertStructurePreserved,
	protectMarkdown,
	restoreMarkdown,
} from './dev-article-markdown.ts';
import {
	composeManuscript,
	englishSiblingRel,
	manuscriptLocale,
	manuscriptRelFromEntry,
	parseManuscript,
	replaceTitle,
	resolveManuscriptPath,
	saveManuscript,
	yamlScalar,
} from './dev-article-manuscript.ts';
import { handleDevArticleRequest } from './dev-article-server.ts';
import { chunkMaskedMarkdown, parseTranslationPayload, translateZhManuscript } from './dev-article-translate.ts';

const contentDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../content');

const zhFixture = `---
title: 旧标题
description: 中文描述
contentType: note
slug: sample
pubDate: 2026-01-01T00:00:00+08:00
llmSummary: 摘要
---

## 第一节

正文。
`;

const enFixture = `---
title: 'Old title: kept'
description: English description
contentType: note
slug: sample
pubDate: 2026-01-01T00:00:00+08:00
llmSummary: Summary
---

## First

Old English.
`;

async function scaffold() {
	const root = await mkdtemp(path.join(tmpdir(), 'article-editor-'));
	const zh = path.join(root, 'notes/zh-CN/sample.md');
	const en = path.join(root, 'notes/en/sample.md');
	await mkdir(path.dirname(zh), { recursive: true });
	await mkdir(path.dirname(en), { recursive: true });
	await writeFile(zh, zhFixture);
	await writeFile(en, enFixture);
	return { root, zh, en };
}

test('yamlScalar quotes ASCII colons and leaves Chinese titles plain', () => {
	assert.equal(yamlScalar('Transformer 学习笔记：从整体架构到多头注意力'), 'Transformer 学习笔记：从整体架构到多头注意力');
	assert.equal(yamlScalar('Hello: world'), "'Hello: world'");
});

test('replaceTitle keeps every other frontmatter line', () => {
	const parsed = parseManuscript(zhFixture);
	const next = composeManuscript(replaceTitle(parsed.frontmatter, '新标题'), '## 第一节\n\n新正文。');
	assert.match(next, /^title: 新标题$/m);
	assert.match(next, /^description: 中文描述$/m);
	assert.match(next, /^llmSummary: 摘要$/m);
	assert.match(next, /^pubDate: 2026-01-01T00:00:00\+08:00$/m);
	assert.equal(parseManuscript(next).body, '## 第一节\n\n新正文。');
});

test('sibling mapping is Chinese to English only', () => {
	assert.equal(englishSiblingRel('articles/zh-CN/post.md'), 'articles/en/post.md');
	assert.equal(englishSiblingRel('notes/zh-CN/sample.md'), 'notes/en/sample.md');
	assert.equal(englishSiblingRel('notes/en/sample.md'), null);
	assert.equal(manuscriptLocale('articles/en/post.md'), 'en');
	assert.throws(() => resolveManuscriptPath('/tmp/content', 'notes/zh-CN/../../secrets.md'), ArticleEditError);
	assert.throws(() => resolveManuscriptPath('/tmp/content', 'pages/zh-CN/about.md'), ArticleEditError);
});

test('doc ids map onto locale manuscripts', () => {
	assert.equal(manuscriptRelFromEntry({ id: 'notes/from-csdn' }), 'notes/zh-CN/from-csdn.md');
	assert.equal(manuscriptRelFromEntry({ id: 'en/notes/from-csdn' }), 'notes/en/from-csdn.md');
	assert.equal(
		manuscriptRelFromEntry({ id: '2026/04/04/transformer-learning-notes' }),
		'articles/zh-CN/transformer-learning-notes.md',
	);
	assert.equal(
		manuscriptRelFromEntry({ id: 'en/2026/04/04/transformer-learning-notes' }),
		'articles/en/transformer-learning-notes.md',
	);
	assert.equal(
		manuscriptRelFromEntry({ id: 'ignored', filePath: 'content/notes/en/from-csdn.md' }),
		'notes/en/from-csdn.md',
	);
	assert.equal(manuscriptRelFromEntry({ id: 'answers/who-is-author', filePath: 'content/answers/zh-CN/who-is-author.md' }), null);
});

test('protectMarkdown round-trips manuscripts and hides fenced code', async () => {
	const sample = 'Before\n\n````\n```\ninner\n```\n````\n\n`inline` and [a link](https://example.com/a)\n';
	const masked = protectMarkdown(sample);
	assert.equal(restoreMarkdown(masked.text, masked.tokens), sample);
	assert.equal(masked.text.includes('inner'), false);
	assert.equal(masked.text.includes('https://example.com/a'), false);
	assert.match(masked.text, /@@C\d+@@/);
	assert.match(masked.text, /@@I\d+@@/);
	assert.match(masked.text, /@@U\d+@@/);

	const files = await manuscriptFiles(contentDir);
	assert.ok(files.length >= 8);
	for (const file of files) {
		const raw = await readFile(file, 'utf8');
		const body = parseManuscript(raw).body;
		const protectedBody = protectMarkdown(body);
		assert.equal(restoreMarkdown(protectedBody.text, protectedBody.tokens), body, file);
	}
});

test('structure check rejects a dropped code fence', () => {
	const source = '## 标题\n\n```js\nconst x = 1;\n```\n';
	assert.doesNotThrow(() => assertStructurePreserved(source, '## Title\n\n```js\nconst x = 1;\n```\n'));
	assert.throws(() => assertStructurePreserved(source, '## Title\n\nconst x = 1;\n'), ArticleEditError);
});

test('chunking keeps every placeholder', () => {
	const masked = protectMarkdown('## 一\n\n段落。\n\n## 二\n\n```js\nconst x = 1;\n```\n').text;
	const chunks = chunkMaskedMarkdown(masked, 12);
	assert.ok(chunks.length > 1);
	assert.equal(chunks.join('').includes('@@'), true);
	for (const token of ['@@C', '##']) {
		assert.equal(chunks.some((chunk) => chunk.includes(token)), true, token);
	}
});

test('saving Chinese writes both manuscripts and overwrites the previous English text', async () => {
	const { root, zh, en } = await scaffold();
	const result = await saveManuscript(
		{ file: 'notes/zh-CN/sample.md', title: '新标题', body: '## 第一节\n\n新正文。' },
		{
			contentRoot: root,
			translate: async () => ({ title: 'Brand new title', body: '## First\n\nBrand new English.' }),
		},
	);
	assert.equal(result.translated, true);
	const zhNext = await readFile(zh, 'utf8');
	const enNext = await readFile(en, 'utf8');
	assert.match(zhNext, /^title: 新标题$/m);
	assert.match(zhNext, /新正文。/);
	assert.match(zhNext, /^description: 中文描述$/m);
	assert.doesNotMatch(zhNext, /Brand new English/);
	assert.match(enNext, /^title: Brand new title$/m);
	assert.match(enNext, /Brand new English/);
	assert.match(enNext, /^description: English description$/m);
	assert.doesNotMatch(enNext, /Old English/);
	assert.match(enNext, /^llmSummary: Summary$/m);
});

test('saving Chinese again replaces the English translation', async () => {
	const { root, en } = await scaffold();
	await saveManuscript(
		{ file: 'notes/zh-CN/sample.md', title: '一次', body: '第一次。' },
		{ contentRoot: root, translate: async () => ({ title: 'Once', body: 'First pass.' }) },
	);
	await saveManuscript(
		{ file: 'notes/zh-CN/sample.md', title: '两次', body: '第二次。' },
		{ contentRoot: root, translate: async () => ({ title: 'Twice', body: 'Second pass.' }) },
	);
	const enNext = await readFile(en, 'utf8');
	assert.match(enNext, /Second pass/);
	assert.doesNotMatch(enNext, /First pass/);
});

test('saving English does not read the translator or modify the Chinese file', async () => {
	const { root, zh, en } = await scaffold();
	const before = await readFile(zh, 'utf8');
	let called = false;
	const result = await saveManuscript(
		{ file: 'notes/en/sample.md', title: 'English only', body: '## First\n\nOnly English.' },
		{
			contentRoot: root,
			translate: async () => {
				called = true;
				return { title: 'nope', body: 'nope' };
			},
		},
	);
	assert.equal(result.translated, false);
	assert.equal(called, false);
	assert.equal(await readFile(zh, 'utf8'), before);
	const enNext = await readFile(en, 'utf8');
	assert.match(enNext, /^title: English only$/m);
	assert.match(enNext, /Only English/);
	assert.match(enNext, /^description: English description$/m);
});

test('a missing translation key writes nothing', async () => {
	const { root, zh, en } = await scaffold();
	const zhBefore = await readFile(zh, 'utf8');
	const enBefore = await readFile(en, 'utf8');
	await assert.rejects(
		() =>
			saveManuscript(
				{ file: 'notes/zh-CN/sample.md', title: '新标题', body: '新正文。' },
				{
					contentRoot: root,
					translate: async () => {
						throw new ArticleEditError('missing_api_key');
					},
				},
			),
		(error: unknown) => error instanceof ArticleEditError && error.code === 'missing_api_key',
	);
	assert.equal(await readFile(zh, 'utf8'), zhBefore);
	assert.equal(await readFile(en, 'utf8'), enBefore);
});

test('parseTranslationPayload accepts raw and fenced JSON', () => {
	assert.deepEqual(parseTranslationPayload('{"title":"Hi","body":"## A"}'), { title: 'Hi', body: '## A' });
	assert.deepEqual(parseTranslationPayload('```json\n{"title":"Hi","body":"x"}\n```'), { title: 'Hi', body: 'x' });
});

test('translateZhManuscript masks code before the request and restores it', async () => {
	let sawCode = false;
	let sawToken = false;
	const translated = await translateZhManuscript(
		{ title: '标题', body: '## 小节\n\n看 `keep` 和 [站](https://example.com)。\n\n```js\nconst x = 1;\n```\n' },
		{
			apiKey: 'test-key',
			model: 'test-model',
			fetchImpl: async (_url, init) => {
				const request = JSON.parse(String(init?.body)) as {
					model: string;
					messages: Array<{ content: string }>;
				};
				assert.equal(request.model, 'test-model');
				const payload = JSON.parse(request.messages[1].content) as { title: string; body: string };
				sawCode = payload.body.includes('const x = 1');
				sawToken = payload.body.includes('@@C');
				const body = payload.body.replace(/[\u3400-\u9fff]/g, 'x');
				return new Response(
					JSON.stringify({
						choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ title: 'Title', body }) } }],
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } },
				);
			},
		},
	);
	assert.equal(sawCode, false);
	assert.equal(sawToken, true);
	assert.equal(translated.title, 'Title');
	assert.match(translated.body, /```js\nconst x = 1;\n```/);
	assert.match(translated.body, /https:\/\/example\.com/);
	assert.match(translated.body, /`keep`/);
});

test('translateZhManuscript fails before fetch when the key is missing', async () => {
	let called = false;
	await assert.rejects(
		() =>
			translateZhManuscript(
				{ title: '标题', body: '正文' },
				{
					apiKey: '  ',
					fetchImpl: async () => {
						called = true;
						return new Response('nope');
					},
				},
			),
		(error: unknown) => error instanceof ArticleEditError && error.code === 'missing_api_key',
	);
	assert.equal(called, false);
});

test('the save route rejects remote clients and writes for loopback', async () => {
	const { root, zh } = await scaffold();
	const remote = await request({
		body: JSON.stringify({ file: 'notes/zh-CN/sample.md', title: '黑客', body: '不行' }),
		address: '203.0.113.8',
		contentRoot: root,
	});
	assert.equal(remote.status, 403);
	assert.equal(JSON.parse(remote.body).code, 'not_local');
	assert.match(await readFile(zh, 'utf8'), /旧标题/);

	const local = await request({
		body: JSON.stringify({ file: 'notes/en/sample.md', title: 'Saved locally', body: 'Body from the route.' }),
		address: '::ffff:127.0.0.1',
		contentRoot: root,
	});
	assert.equal(local.status, 200);
	assert.equal(JSON.parse(local.body).translated, false);
	assert.match(await readFile(zh, 'utf8'), /旧标题/);
	assert.match(await readFile(path.join(root, 'notes/en/sample.md'), 'utf8'), /Saved locally/);
});

test('the save route ignores other paths', async () => {
	const handled = await handleDevArticleRequest(fakeReq('{}', { url: '/writing/' }), fakeResObject(), {
		route: '/api/dev/article',
		contentRoot: '/tmp',
		translate: async () => ({ title: '', body: '' }),
	});
	assert.equal(handled, false);
});

async function manuscriptFiles(dir: string): Promise<string[]> {
	const found: string[] = [];
	for (const collection of ['articles', 'notes']) {
		for (const locale of ['zh-CN', 'en']) {
			const folder = path.join(dir, collection, locale);
			for (const name of await readdir(folder)) {
				if (name.endsWith('.md')) found.push(path.join(folder, name));
			}
		}
	}
	return found;
}

function fakeReq(
	body: string,
	init: { method?: string; url?: string; address?: string; contentType?: string } = {},
) {
	const stream = Readable.from([Buffer.from(body)]) as Readable & {
		method?: string;
		url?: string;
		headers: Record<string, string>;
		socket: { remoteAddress: string };
	};
	stream.method = init.method ?? 'POST';
	stream.url = init.url ?? '/api/dev/article';
	stream.headers = { 'content-type': init.contentType ?? 'application/json' };
	stream.socket = { remoteAddress: init.address ?? '127.0.0.1' };
	return stream;
}

function fakeResObject() {
	return {
		statusCode: 200,
		setHeader() {},
		end() {},
	};
}

async function request(init: { body: string; address: string; contentRoot: string }) {
	let status = 0;
	let body = '';
	const res = {
		statusCode: 200,
		setHeader() {},
		end(payload = '') {
			status = this.statusCode;
			body = String(payload);
		},
	};
	await handleDevArticleRequest(fakeReq(init.body, { address: init.address }), res, {
		route: '/api/dev/article',
		contentRoot: init.contentRoot,
		translate: async () => ({ title: 'Translated', body: 'Translated body.' }),
	});
	return { status, body };
}
