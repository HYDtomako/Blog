import { deriveAnonymousActor } from './actor.ts'
import type { Env } from './env.ts'
import { readGuestbookAccount } from './guestbook-accounts.ts'
import { canReplyAsGuestbookOwner, guestbookVisitor } from './guestbook-identity.ts'
import { guestbookProviders } from './guestbook-oauth.ts'
import {
	GuestbookProblem,
	MAX_MESSAGE_BYTES,
	parseCreateRequest,
	parseLikeRequest,
	parseListQuery,
	parseRemoveRequest,
} from './guestbook-service.ts'
import { createMessage, createOwnerReply, readThread, removeMessage, toggleMessageLike } from './guestbook-store.ts'
import { clientIp, failure, isRateLimited, json, readJsonBody, toErrorResponse } from './http.ts'
import { isJsonContentType } from './stats-service.ts'

type GuestbookAction = 'board' | 'like' | 'remove' | 'owner-reply'

export async function handleGuestbook(request: Request, env: Env, action: GuestbookAction): Promise<Response> {
	const isRead = action === 'board' && request.method === 'GET'
	if (!isRead && request.method !== 'POST') {
		const allow = action === 'board' ? 'GET, POST' : 'POST'
		return failure(405, 'method_not_allowed', `use ${allow} on this guestbook route`, { allow })
	}
	if (!isRead && !isJsonContentType(request.headers.get('content-type'))) {
		return failure(415, 'invalid_content_type', 'content-type must be application/json')
	}

	const secret = env.STATS_ACTOR_SECRET
	if (!secret) return failure(503, 'guestbook_unavailable', 'guestbook requires STATS_ACTOR_SECRET')

	try {
		if (action === 'owner-reply') return await replyAsOwner(request, env)
		const account = await readGuestbookAccount(request, env.STATS_DB)
		const { actorId, cookie } = account ? { actorId: account.id, cookie: null } : await guestbookVisitor(request, secret)
		const headers: Record<string, string> = cookie ? { 'set-cookie': cookie } : {}
		if (isRead) {
			const query = parseListQuery(new URL(request.url))
			const [thread, canReplyAsOwner] = await Promise.all([
				readThread(env.STATS_DB, actorId, query),
				canReplyAsGuestbookOwner(request, env),
			])
			const providers = guestbookProviders(env)
			return json({
				...thread,
				...(canReplyAsOwner ? { canReplyAsOwner } : {}),
				...(account ? { account: { name: account.name } } : {}),
				...(providers.length ? { providers } : {}),
			}, 200, headers)
		}

		// Resetting the browser identity does not reset the network's request limit.
		const networkId = await deriveAnonymousActor(clientIp(request), secret)
		if (await isRateLimited(env.GUESTBOOK_RATE_LIMITER, networkId)) {
			return failure(429, 'rate_limited', 'too many requests', { 'retry-after': '60' })
		}
		const payload = await readJsonBody(request, MAX_MESSAGE_BYTES)
		if (action === 'like') {
			const { id, liked } = parseLikeRequest(payload)
			return json(await toggleMessageLike(env.STATS_DB, actorId, id, liked), 200, headers)
		}
		if (action === 'remove') {
			const { id } = parseRemoveRequest(payload)
			return json(await removeMessage(env.STATS_DB, actorId, id), 200, headers)
		}
		const { body, parentId } = parseCreateRequest(payload)
		if (!account) return failure(401, 'sign_in_required', 'sign in to post a message')
		return json(await createMessage(env.STATS_DB, account.id, body, parentId, account.name), 201)
	} catch (error) {
		if (error instanceof GuestbookProblem && error.retryAfter !== undefined) {
			return failure(error.status, error.code, error.message, { 'retry-after': String(error.retryAfter) })
		}
		return toErrorResponse(error)
	}
}

async function replyAsOwner(request: Request, env: Env): Promise<Response> {
	if (!(await canReplyAsGuestbookOwner(request, env))) {
		return failure(401, 'owner_session_required', 'sign in to the admin console to reply as the owner')
	}
	const { body, parentId } = parseCreateRequest(await readJsonBody(request, MAX_MESSAGE_BYTES))
	if (parentId === null) return failure(400, 'invalid_parent', 'an owner reply requires a parent message')
	return json(await createOwnerReply(env.STATS_DB, parentId, body), 201)
}
