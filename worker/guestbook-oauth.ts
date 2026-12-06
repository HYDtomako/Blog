import { Buffer } from 'node:buffer'
import { deriveAnonymousActor, sameSecret } from './actor.ts'
import type { Env } from './env.ts'
import { githubAccount, nowSeconds, randomToken, socialDisplayName, startAccountSession } from './guestbook-accounts.ts'
import { recordAuthFailure } from './guestbook-auth-events.ts'
import { guestbookCookie, readCookie } from './guestbook-identity.ts'
import { clientIp, failure, isRateLimited } from './http.ts'

type Credentials = { id: string, secret: string }
type OAuthFlow = { verifier: string, return_path: string }
type Profile = { subject: string, name: string }

const OAUTH_COOKIE = '__Host-guestbook-oauth'
const FLOW_SECONDS = 10 * 60
const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize'

function credentials(env: Env): Credentials | null {
	const { GUESTBOOK_GITHUB_CLIENT_ID: id, GUESTBOOK_GITHUB_CLIENT_SECRET: secret } = env
	return id && secret ? { id, secret } : null
}

export function guestbookProviders(env: Env): 'github'[] {
	return credentials(env) ? ['github'] : []
}

function redirect(location: string, cookies: string[] = []): Response {
	const headers = new Headers({ location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
	for (const cookie of cookies) headers.append('set-cookie', cookie)
	return new Response(null, { status: 303, headers })
}

function callbackUrl(url: URL): string {
	return new URL('/api/guestbook/auth/github/callback', url).href
}

async function start(request: Request, env: Env, url: URL, client: Credentials, secret: string) {
	if (await isRateLimited(env.GUESTBOOK_AUTH_RATE_LIMITER, await deriveAnonymousActor(clientIp(request), secret))) {
		return failure(429, 'rate_limited', 'too many sign-in attempts', { 'retry-after': '60' })
	}
	const state = randomToken()
	const verifier = randomToken()
	const now = nowSeconds()
	const returnPath = url.searchParams.get('lang') === 'en' ? '/en/guestbook/' : '/guestbook/'
	await env.STATS_DB.batch([
		env.STATS_DB.prepare('DELETE FROM guestbook_oauth_flows WHERE expires <= ?1').bind(now),
		env.STATS_DB.prepare("INSERT INTO guestbook_oauth_flows (state, provider, verifier, return_path, expires) VALUES (?1, 'github', ?2, ?3, ?4)")
			.bind(state, verifier, returnPath, now + FLOW_SECONDS),
	])
	const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
	const target = new URL(AUTHORIZE_URL)
	target.search = new URLSearchParams({
		client_id: client.id,
		redirect_uri: callbackUrl(url),
		response_type: 'code',
		state,
		code_challenge: Buffer.from(challenge).toString('base64url'),
		code_challenge_method: 'S256',
	}).toString()
	return redirect(target.href, [guestbookCookie(OAUTH_COOKIE, state, FLOW_SECONDS, 'Lax')])
}

async function oauthJson(url: string | URL, init: RequestInit = {}): Promise<Record<string, unknown>> {
	// Older Workers compatibility dates support manual mode. Reject 3xx below without following it.
	const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(8000) })
	if (!response.ok) throw new Error('identity provider rejected request')
	const payload: unknown = await response.json()
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid identity provider response')
	return payload as Record<string, unknown>
}

async function githubProfile(parameters: URLSearchParams, verifier: string): Promise<Profile> {
	parameters.set('code_verifier', verifier)
	const token = await oauthJson('https://github.com/login/oauth/access_token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
		body: parameters,
	})
	if (typeof token.access_token !== 'string' || !token.access_token) throw new Error('missing GitHub access token')
	const profile = await oauthJson('https://api.github.com/user', {
		headers: {
			authorization: `Bearer ${token.access_token}`,
			accept: 'application/vnd.github+json',
			'user-agent': 'Refined-X-Guestbook',
		},
	})
	if (typeof profile.id !== 'number' || !Number.isSafeInteger(profile.id) || profile.id <= 0) throw new Error('missing GitHub account id')
	return { subject: String(profile.id), name: socialDisplayName(profile.login, 'GitHub 用户') }
}

async function finish(request: Request, env: Env, url: URL, client: Credentials) {
	const clear = guestbookCookie(OAUTH_COOKIE, '', 0, 'Lax')
	const state = url.searchParams.get('state') ?? ''
	const savedState = readCookie(request, OAUTH_COOKIE)
	if (!/^[0-9a-f]{64}$/.test(state) || !await sameSecret(state, savedState)) {
		// A callback unrelated to the browser's flow must not clear that flow's cookie.
		return redirect('/guestbook/?auth=failed')
	}
	const flow = await env.STATS_DB.prepare(
		`DELETE FROM guestbook_oauth_flows WHERE state = ?1 AND provider = 'github' AND expires > ?2
		RETURNING verifier, return_path`,
	).bind(state, nowSeconds()).first<OAuthFlow>()
	const returnPath = flow?.return_path ?? '/guestbook/'
	const errorLocation = `${returnPath}?auth=failed`
	const code = url.searchParams.get('code')
	if (!flow) return redirect(errorLocation, [clear])
	if (!code || code.length > 1024) {
		const reason = url.searchParams.get('error') === 'access_denied' ? 'oauth_cancelled' : 'oauth_code_missing'
		await recordAuthFailure(env.STATS_DB, 'login', 'github', reason)
		return redirect(errorLocation, [clear])
	}
	const parameters = new URLSearchParams({
		client_id: client.id,
		client_secret: client.secret,
		code,
		redirect_uri: callbackUrl(url),
		grant_type: 'authorization_code',
	})
	let profile: Profile
	try {
		profile = await githubProfile(parameters, flow.verifier)
	} catch {
		await recordAuthFailure(env.STATS_DB, 'login', 'github', 'oauth_failed')
		return redirect(errorLocation, [clear])
	}
	const account = await githubAccount(env.STATS_DB, profile.subject, profile.name)
	return redirect(returnPath, [clear, await startAccountSession(request, env.STATS_DB, account.id)])
}

export async function handleGuestbookOAuth(request: Request, env: Env, callback: boolean): Promise<Response> {
	if (request.method !== 'GET') return failure(405, 'method_not_allowed', 'use GET', { allow: 'GET' })
	const client = credentials(env)
	const secret = env.STATS_ACTOR_SECRET
	if (!secret || !client) return failure(503, 'provider_unavailable', 'this sign-in method is not configured')
	const url = new URL(request.url)
	return callback ? finish(request, env, url, client) : start(request, env, url, client, secret)
}
