import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';
import { siteRoot } from '../../site.config.mjs';
import { articleSavePath, handleDevArticleRequest } from '../lib/dev-article-server.ts';
import { projectContentRoot } from '../lib/dev-article-manuscript.ts';
import { readTranslateConfig, translateZhManuscript } from '../lib/dev-article-translate.ts';

const stubPath = fileURLToPath(new URL('../components/DevArticleEditorStub.astro', import.meta.url));

/**
 * Local manuscript editor. The save route is attached in `astro:server:setup`,
 * which Astro runs for `astro dev` only. Production builds alias the editor
 * component to an empty stub so its markup, script, and styles are not emitted.
 */
export function devArticleEditor(): AstroIntegration {
	return {
		name: 'dev-article-editor',
		hooks: {
			'astro:config:setup': ({ command, updateConfig }) => {
				if (command !== 'build') return;
				updateConfig({
					vite: {
						resolve: {
							alias: [{ find: /DevArticleEditor\.astro$/, replacement: stubPath }],
						},
					},
				});
			},
			'astro:server:setup': ({ server }) => {
				const route = articleSavePath(server.config.base);
				const contentRoot = projectContentRoot(siteRoot);
				server.middlewares.use((req, res, next) => {
					void handleDevArticleRequest(req, res, {
						route,
						contentRoot,
						translate: (input) => {
							const config = readTranslateConfig(siteRoot);
							return translateZhManuscript(input, config);
						},
					})
						.then((handled) => {
							if (!handled) next();
						})
						.catch((error: unknown) => {
							const code = error instanceof Error ? error.message : 'write_failed';
							console.error('[local article editor]', code);
							if (!res.writableEnded) {
								res.statusCode = 500;
								res.setHeader('content-type', 'application/json; charset=utf-8');
								res.end(JSON.stringify({ code: 'write_failed' }));
							}
						});
				});
			},
		},
	};
}
