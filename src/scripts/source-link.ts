export function resolveSameOriginSource(candidate: string, siteOrigin: string, allowRootRelative = false): URL | null {
	try {
		const allowedOrigin = new URL(siteOrigin).origin;
		const rootRelative = allowRootRelative && /^\/(?![\\/])/.test(candidate);
		const source = rootRelative ? new URL(candidate, allowedOrigin) : new URL(candidate);
		if (
			(source.protocol === 'https:' || source.protocol === 'http:') &&
			source.origin === allowedOrigin
		) {
			return source;
		}
	} catch {
		// Invalid or disallowed URLs are rendered as plain text.
	}
	return null;
}
