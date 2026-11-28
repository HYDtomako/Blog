import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
	ArticleEditError,
	composeManuscript,
	manuscriptRelFromEntry,
	parseManuscript,
	replaceTitle,
	resolveManuscriptPath,
	saveManuscript,
	yamlScalar,
} from './dev-article-manuscript.ts';
import { handleDevArticleRequest } from './dev-article-server.ts';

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

test('manuscript paths stay inside articles and notes', () => {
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

test('saving Chinese writes only the Chinese file and leaves English byte-for-byte', async () => {
	const { root, zh, en } = await scaffold();
	const enBefore = await readFile(en);
	await saveManuscript(
		{ file: 'notes/zh-CN/sample.md', title: '新标题', body: '## 第一节\n\n新正文。' },
		{ contentRoot: root },
	);
	const zhNext = await readFile(zh, 'utf8');
	assert.match(zhNext, /^title: 新标题$/m);
	assert.match(zhNext, /新正文。/);
	assert.match(zhNext, /^description: 中文描述$/m);
	assert.deepEqual(await readFile(en), enBefore);
});

test('saving Chinese again still does not change English', async () => {
	const { root, en } = await scaffold();
	const enBefore = await readFile(en);
	await saveManuscript({ file: 'notes/zh-CN/sample.md', title: '一次', body: '第一次。' }, { contentRoot: root });
	await saveManuscript({ file: 'notes/zh-CN/sample.md', title: '两次', body: '第二次。' }, { contentRoot: root });
	assert.deepEqual(await readFile(en), enBefore);
	const zhNext = await readFile(path.join(root, 'notes/zh-CN/sample.md'), 'utf8');
	assert.match(zhNext, /^title: 两次$/m);
	assert.match(zhNext, /第二次。/);
});

test('saving English does not modify the Chinese file', async () => {
	const { root, zh, en } = await scaffold();
	const before = await readFile(zh);
	await saveManuscript(
		{ file: 'notes/en/sample.md', title: 'English only', body: '## First\n\nOnly English.' },
		{ contentRoot: root },
	);
	assert.deepEqual(await readFile(zh), before);
	const enNext = await readFile(en, 'utf8');
	assert.match(enNext, /^title: English only$/m);
	assert.match(enNext, /Only English/);
	assert.match(enNext, /^description: English description$/m);
});

test('the save route rejects remote clients and writes the requested locale only', async () => {
	const { root, zh, en } = await scaffold();
	const enBefore = await readFile(en);
	const remote = await request({
		body: JSON.stringify({ file: 'notes/zh-CN/sample.md', title: '黑客', body: '不行' }),
		address: '203.0.113.8',
		contentRoot: root,
	});
	assert.equal(remote.status, 403);
	assert.equal(JSON.parse(remote.body).code, 'not_local');
	assert.match(await readFile(zh, 'utf8'), /旧标题/);

	const local = await request({
		body: JSON.stringify({ file: 'notes/zh-CN/sample.md', title: '本地中文', body: '只写中文。' }),
		address: '::ffff:127.0.0.1',
		contentRoot: root,
	});
	assert.equal(local.status, 200);
	assert.deepEqual(JSON.parse(local.body), { ok: true });
	assert.match(await readFile(zh, 'utf8'), /本地中文/);
	assert.match(await readFile(zh, 'utf8'), /只写中文。/);
	assert.deepEqual(await readFile(en), enBefore);
});

test('the save route ignores other paths', async () => {
	const handled = await handleDevArticleRequest(fakeReq('{}', { url: '/writing/' }), fakeResObject(), {
		route: '/api/dev/article',
		contentRoot: '/tmp',
	});
	assert.equal(handled, false);
});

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
	});
	return { status, body };
}
