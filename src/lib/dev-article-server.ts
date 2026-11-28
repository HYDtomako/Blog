import type { Readable } from 'node:stream';
import { ArticleEditError } from './dev-article-markdown.ts';
import { saveManuscript, type ManuscriptTranslator } from './dev-article-manuscript.ts';
import { isLoopbackAddress } from './dev-article-route.ts';

export { DEV_ARTICLE_ROUTE, articleSavePath, isLoopbackAddress } from './dev-article-route.ts';

const STATUS: Record<string, number> = {
	invalid_request: 400,
	invalid_title: 400,
	not_article: 400,
	missing_title: 400,
	missing_frontmatter: 400,
	too_large: 413,
	not_local: 403,
	missing_api_key: 409,
	translate_auth: 502,
	translate_failed: 502,
	translate_truncated: 502,
	translate_structure: 422,
	sibling_write_failed: 500,
	write_failed: 500,
};

type NodeRequest = Readable & {
	method?: string;
	url?: string;
	headers: Record<string, string | string[] | undefined>;
	socket?: { remoteAddress?: string | null };
};

type NodeResponse = {
	statusCode: number;
	setHeader(name: string, value: string): void;
	end(body?: string): void;
};

function send(res: NodeResponse, status: number, payload: Record<string, unknown>) {
	res.statusCode = status;
	res.setHeader('content-type', 'application/json; charset=utf-8');
	res.setHeader('cache-control', 'no-store');
	res.end(JSON.stringify(payload));
}

function readBody(req: Readable, limit: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let settled = false;
		const finish = (error?: Error, value?: string) => {
			if (settled) return;
			settled = true;
			if (error) reject(error);
			else resolve(value ?? '');
		};
		req.on('data', (chunk: Buffer | string) => {
			const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
			size += buffer.length;
			if (size > limit) {
				finish(new ArticleEditError('too_large'));
				req.destroy();
				return;
			}
			chunks.push(buffer);
		});
		req.on('end', () => finish(undefined, Buffer.concat(chunks).toString('utf8')));
		req.on('error', (error) => finish(error));
	});
}

/**
 * Dev-server middleware for the local article editor.
 * Returns false when the request is not the save route so the caller can continue.
 */
export async function handleDevArticleRequest(
	req: NodeRequest,
	res: NodeResponse,
	options: { route: string; contentRoot: string; translate: ManuscriptTranslator },
): Promise<boolean> {
	const pathname = (req.url ?? '').split('?')[0].replace(/\/$/, '') || '/';
	if (pathname !== options.route) return false;
	if (req.method !== 'POST') {
		send(res, 404, { code: 'not_article' });
		return true;
	}
	if (!isLoopbackAddress(req.socket?.remoteAddress)) {
		send(res, 403, { code: 'not_local' });
		return true;
	}
	const contentType = req.headers['content-type'];
	const type = Array.isArray(contentType) ? contentType[0] : contentType;
	if (!type?.includes('application/json')) {
		send(res, 400, { code: 'invalid_request' });
		return true;
	}
	try {
		const raw = await readBody(req, 1_000_000);
		const parsed = JSON.parse(raw) as { file?: unknown; title?: unknown; body?: unknown };
		if (typeof parsed.file !== 'string' || typeof parsed.title !== 'string' || typeof parsed.body !== 'string') {
			send(res, 400, { code: 'invalid_request' });
			return true;
		}
		const result = await saveManuscript(
			{ file: parsed.file, title: parsed.title, body: parsed.body },
			{ contentRoot: options.contentRoot, translate: options.translate },
		);
		send(res, 200, { ok: true, translated: result.translated });
	} catch (error) {
		const code = error instanceof ArticleEditError ? error.code : 'write_failed';
		if (error instanceof SyntaxError) {
			send(res, 400, { code: 'invalid_request' });
			return true;
		}
		send(res, STATUS[code] ?? 500, { code });
	}
	return true;
}
