import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findDevEditorLeaks } from './dev-editor-build-guard.mjs';

test('a clean dist has no local article editor', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'editor-dist-'));
	await mkdir(path.join(root, 'notes/sample'), { recursive: true });
	await mkdir(path.join(root, 'asset'), { recursive: true });
	await writeFile(path.join(root, 'notes/sample/index.html'), '<h1>Note</h1>');
	await writeFile(path.join(root, 'asset/photo.webp'), 'not text');
	assert.deepEqual(await findDevEditorLeaks(root), []);
});

test('editor markup or the write route fails the production check', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'editor-dist-'));
	await writeFile(path.join(root, 'index.html'), '<div data-dev-article-editor></div>');
	await mkdir(path.join(root, '_astro'), { recursive: true });
	await writeFile(path.join(root, '_astro/page.js'), 'fetch("/api/dev/article")');
	const leaks = await findDevEditorLeaks(root);
	assert.equal(leaks.length, 2);
	assert.match(leaks.join('\n'), /data-dev-article-editor/);
	assert.match(leaks.join('\n'), /\/api\/dev\/article/);
});
