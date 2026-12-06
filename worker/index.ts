import { deriveAnonymousActor } from './actor.ts'
import { adminPage, handleAdmin } from './admin.ts'
import type { Env } from './env.ts'
import { handleGuestbook } from './guestbook.ts'
import { handleGuestbookCredentials } from './guestbook-accounts.ts'
import { handleGuestbookOAuth } from './guestbook-oauth.ts'
import { clientIp, failure, isRateLimited, json, readJsonBody, toErrorResponse } from './http.ts'
import {
	LinksProblem,
	MAX_URL_BODY_BYTES,
	fetchSiteMetadata,
	parseSubmitRequest,
	type LinksSubmitRequest,
} from './links-service.ts'
import { createSubmission, readSignals, readWall } from './links-store.ts'
import {
	MAX_BODY_BYTES,
	isJsonContentType,
	normalizePagePath,
	parsePageRequest,
	type StatsEvent,
} from './stats-service.ts'
import { applyPageEvent, checkDatabase, readPageStatsSnapshot, readTotalStats } from './stats-store.ts'

export { GuestbookPasswordHasher } from './guestbook-password.ts'

async function handlePageStats(request: Request, env: Env): Promise<Response> {
	const readOnly = request.method === 'GET'
	if (!readOnly && request.method !== 'POST') {
		return failure(405, 'method_not_allowed', 'use GET or POST /api/stats/page', { allow: 'GET, POST' })
	}
	if (!readOnly && !isJsonContentType(request.headers.get('content-type'))) {
		return failure(415, 'invalid_content_type', 'content-type must be application/json')
	}

	let parsed: { path: string, event: StatsEvent | 'snapshot' }
	try {
		parsed = readOnly
			? { path: normalizePagePath(new URL(request.url).searchParams.get('path')), event: 'snapshot' }
			: parsePageRequest(await readJsonBody(request, MAX_BODY_BYTES))
	} catch (error) {
		return toErrorResponse(error)
	}

	// Likes are only meaningful with a pseudonymous identity, so without the secret they are
	// reported as unavailable while views keep working.
	const secret = env.STATS_ACTOR_SECRET
	const actorId = secret === undefined ? null : await deriveAnonymousActor(clientIp(request), secret)

	if (await isRateLimited(env.STATS_RATE_LIMITER, actorId)) {
		return failure(429, 'rate_limited', 'too many requests', { 'retry-after': '60' })
	}
	if (parsed.event === 'snapshot') {
		return json(await readPageStatsSnapshot(env.STATS_DB, parsed.path, actorId))
	}
	if (parsed.event === 'view') {
		return json(await applyPageEvent(env.STATS_DB, parsed.path, { event: 'view', actorId }))
	}
	if (actorId === null) {
		return failure(503, 'likes_unavailable', 'likes require STATS_ACTOR_SECRET')
	}
	return json(await applyPageEvent(env.STATS_DB, parsed.path, { event: parsed.event, actorId }))
}

async function handleTotalStats(request: Request, env: Env): Promise<Response> {
	if (request.method !== 'GET') {
		return failure(405, 'method_not_allowed', 'use GET /api/stats/total', { allow: 'GET' })
	}
	return json(await readTotalStats(env.STATS_DB))
}

async function handleHealth(request: Request, env: Env): Promise<Response> {
	if (request.method !== 'GET') {
		return failure(405, 'method_not_allowed', 'use GET /api/stats/health', { allow: 'GET' })
	}
	try {
		const ok = await checkDatabase(env.STATS_DB)
		return json({ ok }, ok ? 200 : 503)
	} catch {
		return json({ ok: false }, 503)
	}
}

async function linksActor(request: Request, env: Env): Promise<string | null> {
	const secret = env.STATS_ACTOR_SECRET
	return secret === undefined ? null : await deriveAnonymousActor(clientIp(request), secret)
}

/** `GET` shows approved links; `POST` stores a pending application. */
async function handleLinks(request: Request, env: Env): Promise<Response> {
	if (request.method === 'GET') return handleLinksWall(request, env)
	if (request.method === 'POST') return handleLinksSubmit(request, env)
	return failure(405, 'method_not_allowed', 'use GET or POST /api/links', { allow: 'GET, POST' })
}

async function handleLinksWall(request: Request, env: Env): Promise<Response> {
	if (await isRateLimited(env.LINKS_RATE_LIMITER, await linksActor(request, env))) {
		return failure(429, 'rate_limited', 'too many requests', { 'retry-after': '60' })
	}
	return json(await readWall(env.STATS_DB))
}

async function handleLinksSubmit(request: Request, env: Env): Promise<Response> {
	if (!isJsonContentType(request.headers.get('content-type'))) {
		return failure(415, 'invalid_content_type', 'content-type must be application/json')
	}

	// Submissions are keyed to the same weekly IP pseudonym as site statistics, so they need the secret.
	const actorId = await linksActor(request, env)
	if (actorId === null) {
		return failure(503, 'links_unavailable', 'links require STATS_ACTOR_SECRET')
	}
	if (await isRateLimited(env.LINKS_RATE_LIMITER, actorId)) {
		return failure(429, 'rate_limited', 'too many requests', { 'retry-after': '60' })
	}

	let parsed: LinksSubmitRequest
	try {
		parsed = parseSubmitRequest(await readJsonBody(request, MAX_URL_BODY_BYTES))
	} catch (error) {
		return toErrorResponse(error)
	}

	try {
		const metadata = await fetchSiteMetadata(parsed.url)
		return json(await createSubmission(env.STATS_DB, actorId, parsed.url, metadata), 201)
	} catch (error) {
		if (error instanceof LinksProblem && error.retryAfter !== undefined) {
			return failure(error.status, error.code, error.message, { 'retry-after': String(error.retryAfter) })
		}
		return toErrorResponse(error)
	}
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const { pathname } = new URL(request.url)
		if (pathname === '/admin' || pathname === '/admin/') return adminPage()
		if (pathname.startsWith('/api/admin/')) return handleAdmin(request, env, pathname)
		if (pathname === '/api/stats/page') return handlePageStats(request, env)
		if (pathname === '/api/stats/total') return handleTotalStats(request, env)
		if (pathname === '/api/stats/health') return handleHealth(request, env)
		if (pathname === '/api/guestbook') return handleGuestbook(request, env, 'board')
		if (pathname === '/api/guestbook/like') return handleGuestbook(request, env, 'like')
		if (pathname === '/api/guestbook/remove') return handleGuestbook(request, env, 'remove')
		if (pathname === '/api/guestbook/owner-reply') return handleGuestbook(request, env, 'owner-reply')
		const auth = /^\/api\/guestbook\/auth\/(login|register|logout)$/.exec(pathname)?.[1]
		if (auth === 'login' || auth === 'register' || auth === 'logout') return handleGuestbookCredentials(request, env, auth)
		const oauth = /^\/api\/guestbook\/auth\/github(\/callback)?$/.exec(pathname)
		if (oauth) return handleGuestbookOAuth(request, env, !!oauth[1])
		if (pathname === '/api/links/signals') {
			if (request.method !== 'GET') return failure(405, 'method_not_allowed', 'use GET /api/links/signals', { allow: 'GET' })
			if (await isRateLimited(env.LINKS_RATE_LIMITER, await linksActor(request, env))) return failure(429, 'rate_limited', 'too many requests', { 'retry-after': '60' })
			try { return json(await readSignals(env.STATS_DB)) } catch (error) { return toErrorResponse(error) }
		}
		if (pathname === '/api/links') return handleLinks(request, env)
		return env.ASSETS.fetch(request)
	},
}
