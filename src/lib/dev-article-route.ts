/** Shared by the dev server and the editor page. No Node or network imports. */

export const DEV_ARTICLE_ROUTE = '/api/dev/article';

export function isLoopbackAddress(address: string | null | undefined): boolean {
	return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function articleSavePath(base = '/'): string {
	if (!base || base === '/') return DEV_ARTICLE_ROUTE;
	return `${base.replace(/\/$/, '')}${DEV_ARTICLE_ROUTE}`;
}
