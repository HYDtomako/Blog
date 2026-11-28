import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/** Strings that only the local article editor should emit. */
export const DEV_EDITOR_MARKERS = ['/api/dev/article', 'data-dev-article-editor'];

const TEXT_EXT = new Set(['.html', '.js', '.css', '.mjs', '.json', '.txt', '.xml', '.svg', '.map']);

/**
 * Production `dist/` must not contain the local editor or its write route.
 * @param {string} distRoot
 * @returns {Promise<string[]>}
 */
export async function findDevEditorLeaks(distRoot) {
	const leaks = [];
	await walk(distRoot, async (file) => {
		if (!TEXT_EXT.has(path.extname(file))) return;
		let text;
		try {
			text = await readFile(file, 'utf8');
		} catch {
			return;
		}
		for (const marker of DEV_EDITOR_MARKERS) {
			if (text.includes(marker)) {
				leaks.push(
					`${path.relative(distRoot, file)} includes the local article editor (${marker})`,
				);
			}
		}
	});
	return leaks;
}

async function walk(directory, visit) {
	let entries;
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const entryPath = path.join(directory, entry.name);
		if (entry.isDirectory()) await walk(entryPath, visit);
		else if (entry.isFile()) await visit(entryPath);
	}
}
