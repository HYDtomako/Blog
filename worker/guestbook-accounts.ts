import { timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { deriveAnonymousActor, signActorValue } from './actor.ts'
import type { D1Database, Env } from './env.ts'
import { recordAuthFailure } from './guestbook-auth-events.ts'
import { guestbookCookie, readCookie } from './guestbook-identity.ts'
import { PASSWORD_BYTES, PASSWORD_KEY_BYTES, SALT_BYTES, passwordKey } from './guestbook-password.ts'
import { clientIp, failure, HttpProblem, isRateLimited, json, readJsonBody, toErrorResponse } from './http.ts'
import { isJsonContentType } from './stats-service.ts'

const ACCOUNT_COOKIE = '__Host-guestbook-account'
const SESSION_SECONDS = 30 * 24 * 60 * 60
const RANDOM_TOKEN = /^[0-9a-f]{64}$/
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/
const USERNAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{1,29}$/u
const RESERVED_NAMES = new Set(['博主', '站长', '管理员', 'admin', 'owner', 'blogowner'])
const DUMMY_SALT = '652482927cc7c4f0b2f1bca0417be59a'

export type GuestbookAccount = { id: string, name: string }
type PasswordAccount = GuestbookAccount & { password_hash: string }

export function randomToken(): string {
	return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
}

export function nowSeconds(): number {
	return Math.floor(Date.now() / 1000)
}

function normalized(value: string): string {
	return value.trim().normalize('NFKC').toLowerCase()
}

function reserved(name: string): boolean {
	return RESERVED_NAMES.has(normalized(name).replace(/[^\p{L}\p{N}]/gu, ''))
}

export function socialDisplayName(value: unknown, fallback: string): string {
	if (typeof value !== 'string') return fallback
	const name = [...value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 32).join('')
	return name && !reserved(name) ? name : fallback
}

function passwordFrom(value: unknown): string {
	if (typeof value !== 'string' || value.length === 0 || new TextEncoder().encode(value).length > PASSWORD_BYTES) {
		throw new HttpProblem('invalid_password', 'password must be within the supported length')
	}
	return value
}

async function register(env: Env, { email, username, password: rawPassword }: Record<string, unknown>): Promise<Response> {
	if (typeof email !== 'string' || email.length > 254 || !EMAIL.test(normalized(email))) {
		throw new HttpProblem('invalid_email', 'enter a valid email address')
	}
	const name = typeof username === 'string' ? username.trim().normalize('NFKC') : ''
	if (!USERNAME.test(name) || reserved(name)) {
		throw new HttpProblem('invalid_username', 'choose a username with 2–30 supported characters')
	}
	const password = passwordFrom(rawPassword)
	if ([...password].length < 8) throw new HttpProblem('invalid_password', 'use at least 8 characters')
	const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(SALT_BYTES))).toString('hex')
	const hash = await passwordKey(password, salt, env.GUESTBOOK_PASSWORD_HASHER)
	const inserted = await env.STATS_DB.prepare(
		`INSERT INTO guestbook_accounts (id, provider, subject, display_name, email, password_hash)
		VALUES (?1, 'password', ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING RETURNING id`,
	).bind(`account:${crypto.randomUUID()}`, normalized(name), name, normalized(email), `scrypt:${salt}:${hash.toString('hex')}`).first<{ id: string }>()
	if (!inserted) throw new HttpProblem('account_exists', 'username or email is already registered', 409)
	return json({ ok: true }, 201)
}

async function login(request: Request, env: Env, secret: string, { identifier, password }: Record<string, unknown>): Promise<Response> {
	const identifierKey = typeof identifier === 'string' ? normalized(identifier) : ''
	if (!identifierKey || identifierKey.length > 254) {
		throw new HttpProblem('invalid_credentials', 'invalid username, email or password', 401)
	}
	const supplied = passwordFrom(password)
	const account = await env.STATS_DB.prepare(
		`SELECT id, display_name AS name, password_hash FROM guestbook_accounts
		WHERE provider = 'password' AND (subject = ?1 OR email = ?1)`,
	).bind(identifierKey).first<PasswordAccount>()
	const key = await signActorValue(secret, `guestbook-login:${account?.id ?? identifierKey}`)
	if (await isRateLimited(env.GUESTBOOK_AUTH_RATE_LIMITER, key)) return authRateLimit()

	const stored = account?.password_hash.match(/^scrypt:([0-9a-f]{32}):([0-9a-f]{64})$/)
	const actual = await passwordKey(supplied, stored?.[1] ?? DUMMY_SALT, env.GUESTBOOK_PASSWORD_HASHER)
	const expected = stored ? Buffer.from(stored[2], 'hex') : Buffer.alloc(PASSWORD_KEY_BYTES)
	if (!timingSafeEqual(actual, expected) || !account || !stored) {
		await recordAuthFailure(env.STATS_DB, 'login', 'password', 'invalid_credentials', account?.id)
		return failure(401, 'invalid_credentials', 'invalid username, email or password')
	}
	return json({ name: account.name }, 200, { 'set-cookie': await startAccountSession(request, env.STATS_DB, account.id) })
}

async function sessionHash(token: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
	return Buffer.from(digest).toString('hex')
}

async function accountSessionHash(request: Request): Promise<string | null> {
	const token = readCookie(request, ACCOUNT_COOKIE)
	return RANDOM_TOKEN.test(token) ? sessionHash(token) : null
}

export async function readGuestbookAccount(request: Request, db: D1Database): Promise<GuestbookAccount | null> {
	const hash = await accountSessionHash(request)
	if (!hash) return null
	return db.prepare(
		`SELECT a.id, a.display_name AS name FROM guestbook_sessions s
		JOIN guestbook_accounts a ON a.id = s.account_id
		WHERE s.token_hash = ?1 AND s.expires > ?2`,
	).bind(hash, nowSeconds()).first<GuestbookAccount>()
}

export async function startAccountSession(request: Request, db: D1Database, accountId: string): Promise<string> {
	const token = randomToken()
	const [hash, previous] = await Promise.all([sessionHash(token), accountSessionHash(request)])
	const now = nowSeconds()
	await db.batch([
		db.prepare('DELETE FROM guestbook_sessions WHERE expires <= ?1').bind(now),
		db.prepare('DELETE FROM guestbook_sessions WHERE token_hash = ?1').bind(previous),
		db.prepare('INSERT INTO guestbook_sessions (token_hash, account_id, expires) VALUES (?1, ?2, ?3)')
			.bind(hash, accountId, now + SESSION_SECONDS),
	])
	return guestbookCookie(ACCOUNT_COOKIE, token, SESSION_SECONDS)
}

export async function githubAccount(db: D1Database, subject: string, name: string): Promise<GuestbookAccount> {
	await db.prepare(
		`INSERT INTO guestbook_accounts (id, provider, subject, display_name)
		VALUES (?1, 'github', ?2, ?3) ON CONFLICT (provider, subject) DO NOTHING`,
	).bind(`account:${crypto.randomUUID()}`, subject, name).run()
	const account = await db.prepare("SELECT id, display_name AS name FROM guestbook_accounts WHERE provider = 'github' AND subject = ?1")
		.bind(subject).first<GuestbookAccount>()
	if (!account) throw new Error('guestbook account not found after insert')
	return account
}

function authRateLimit(): Response {
	return failure(429, 'rate_limited', 'too many sign-in attempts', { 'retry-after': '60' })
}

export async function handleGuestbookCredentials(request: Request, env: Env, action: 'login' | 'register' | 'logout'): Promise<Response> {
	if (request.method !== 'POST') return failure(405, 'method_not_allowed', 'use POST', { allow: 'POST' })
	if (!isJsonContentType(request.headers.get('content-type'))) {
		return failure(415, 'invalid_content_type', 'content-type must be application/json')
	}
	const secret = env.STATS_ACTOR_SECRET
	if (!secret) return failure(503, 'guestbook_unavailable', 'guestbook requires STATS_ACTOR_SECRET')

	if (action === 'logout') {
		const hash = await accountSessionHash(request)
		if (hash) await env.STATS_DB.prepare('DELETE FROM guestbook_sessions WHERE token_hash = ?1').bind(hash).run()
		return json({ ok: true }, 200, { 'set-cookie': guestbookCookie(ACCOUNT_COOKIE, '', 0) })
	}
	if (await isRateLimited(env.GUESTBOOK_AUTH_RATE_LIMITER, await deriveAnonymousActor(clientIp(request), secret))) {
		return authRateLimit()
	}
	try {
		const payload = await readJsonBody(request, 2048)
		if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
			throw new HttpProblem('invalid_body', 'body must be a JSON object')
		}
		const fields = payload as Record<string, unknown>
		return action === 'register' ? await register(env, fields) : await login(request, env, secret, fields)
	} catch (error) {
		if (error instanceof HttpProblem) {
			await recordAuthFailure(env.STATS_DB, action, 'password', error.code)
		}
		return toErrorResponse(error)
	}
}
