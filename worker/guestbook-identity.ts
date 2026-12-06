import { sameSecret, signActorValue } from './actor.ts'
import type { Env } from './env.ts'

const VISITOR_COOKIE = '__Host-guestbook-visitor'
const OWNER_COOKIE = '__Host-guestbook-owner'
const VISITOR_MAX_AGE = 365 * 24 * 60 * 60
const OWNER_MAX_AGE = 7 * 24 * 60 * 60
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const OWNER_SESSION = /^(\d{10})\.([0-9a-f]{64})$/

export function readCookie(request: Request, name: string): string {
	const prefix = `${name}=`
	const entry = request.headers.get('cookie')?.split(';').map((part) => part.trim())
		.find((part) => part.startsWith(prefix))
	return entry?.slice(prefix.length) ?? ''
}

export function guestbookCookie(name: string, value: string, maxAge: number, sameSite = 'Strict'): string {
	return `${name}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=${sameSite}`
}

export async function guestbookVisitor(request: Request, secret: string) {
	const saved = readCookie(request, VISITOR_COOKIE)
	const id = UUID_V4.test(saved) ? saved : crypto.randomUUID()
	return {
		actorId: await signActorValue(secret, `guestbook-visitor:${id}`),
		cookie: guestbookCookie(VISITOR_COOKIE, id, VISITOR_MAX_AGE),
	}
}

function ownerClaim(expires: number, adminToken: string): string {
	return `guestbook-owner:${expires}:${adminToken}`
}

export async function issueGuestbookOwnerCookie(env: Env): Promise<string | null> {
	const { STATS_ACTOR_SECRET: secret, ADMIN_TOKEN: adminToken } = env
	if (!secret || !adminToken) return null
	const expires = Math.floor(Date.now() / 1000) + OWNER_MAX_AGE
	const signature = await signActorValue(secret, ownerClaim(expires, adminToken))
	return guestbookCookie(OWNER_COOKIE, `${expires}.${signature}`, OWNER_MAX_AGE)
}

export function clearGuestbookOwnerCookie(): string {
	return guestbookCookie(OWNER_COOKIE, '', 0)
}

export async function canReplyAsGuestbookOwner(request: Request, env: Env): Promise<boolean> {
	const { STATS_ACTOR_SECRET: secret, ADMIN_TOKEN: adminToken } = env
	if (!secret || !adminToken) return false
	const session = OWNER_SESSION.exec(readCookie(request, OWNER_COOKIE))
	if (!session) return false
	const expires = Number(session[1])
	if (expires <= Math.floor(Date.now() / 1000)) return false
	const expected = await signActorValue(secret, ownerClaim(expires, adminToken))
	return sameSecret(session[2], expected)
}
