import assert from 'node:assert/strict'
import test from 'node:test'
import type { Env } from './env.ts'
import { GuestbookPasswordHasher } from './guestbook-password.ts'
import worker from './index.ts'
import { createStatsDatabase } from './test/d1-sqlite.ts'

const ORIGIN = 'https://example.com'
const AUTH = '/api/guestbook/auth'
const BOARD = '/api/guestbook'
const PASSWORD = 'Read8r!?'

function environment(): Env {
	return {
		STATS_ACTOR_SECRET: 'test-secret',
		ADMIN_TOKEN: 'test-admin-token',
		STATS_DB: createStatsDatabase(),
		ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
	}
}

function request(env: Env, path: string, init?: RequestInit) {
	return worker.fetch(new Request(ORIGIN + path, init), env)
}

function post(env: Env, path: string, body: unknown, cookie = '') {
	return request(env, path, {
		method: 'POST',
		headers: { 'content-type': 'application/json', cookie },
		body: JSON.stringify(body),
	})
}

function cookieOf(response: Response, name: string) {
	const entry = response.headers.getSetCookie().find((cookie) => cookie.startsWith(name + '='))
	assert.ok(entry)
	return entry.split(';')[0]
}

async function audit(env: Env) {
	const response = await request(env, '/api/admin/auth-events', {
		headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` },
	})
	assert.equal(response.status, 200)
	return (await response.json() as { events: Array<{
		action: string, outcome: string, provider: string, reason: string | null,
		account_id: string | null, name: string | null, email: string | null, created_at: string,
	}> }).events
}

test('registers a local account, finds it by username or email, and revokes the session on logout', async () => {
	const env = environment()
	const derived: string[] = []
	env.GUESTBOOK_PASSWORD_HASHER = {
		idFromName: (shard) => shard,
		get(shard) {
			assert.match(String(shard), /^[0-9a-f]$/)
			derived.push(String(shard))
			return new GuestbookPasswordHasher()
		},
	}
	const fields = { username: '读者_Name', email: 'reader@personal.example', password: PASSWORD }
	const tooShort = await post(env, AUTH + '/register', { ...fields, password: PASSWORD.slice(0, 7) })
	assert.equal(tooShort.status, 400)
	assert.equal((await tooShort.json() as { error: { code: string } }).error.code, 'invalid_password')
	const registered = await post(env, AUTH + '/register', fields)
	assert.equal(registered.status, 201)
	assert.equal(derived.length, 1)
	assert.equal(registered.headers.get('set-cookie'), null)
	assert.equal((await post(env, AUTH + '/register', { ...fields, username: 'Other' })).status, 409)
	assert.equal((await post(env, AUTH + '/register', { ...fields, username: '博主' })).status, 400)

	const privateRow = await env.STATS_DB.prepare('SELECT id, email, password_hash FROM guestbook_accounts')
		.first<{ id: string, email: string, password_hash: string }>()
	assert.ok(privateRow)
	assert.match(privateRow.password_hash, /^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/)
	assert.equal(privateRow.password_hash.includes(PASSWORD), false)
	const wrong = await post(env, AUTH + '/login', { identifier: fields.username, password: 'wrong-password' })
	const unknown = await post(env, AUTH + '/login', { identifier: 'missing@personal.example', password: PASSWORD })
	assert.equal(wrong.status, 401)
	assert.deepEqual(await wrong.json(), await unknown.json())

	const firstLogin = await post(env, AUTH + '/login', { identifier: '读者_name', password: PASSWORD })
	const secondLogin = await post(env, AUTH + '/login', { identifier: 'READER@personal.example', password: PASSWORD })
	assert.equal(firstLogin.status, 200)
	assert.equal(secondLogin.status, 200)
	assert.deepEqual(await secondLogin.json(), { name: fields.username })
	const first = cookieOf(firstLogin, '__Host-guestbook-account')
	const second = cookieOf(secondLogin, '__Host-guestbook-account')
	assert.notEqual(first, second)
	const posted = await post(env, BOARD, { body: 'signed-in message' }, first)
	assert.equal(posted.status, 201)
	const message = await posted.json() as { id: number, handle: string, named: boolean, owner: boolean }
	assert.equal(message.handle, fields.username)
	assert.equal(message.named, true)
	assert.equal(message.owner, false)

	const list = await request(env, BOARD, { headers: { cookie: second, 'cf-connecting-ip': '203.0.113.8' } })
	const data = await list.json() as { messages: Array<{ mine: boolean }>, account: { name: string } }
	assert.equal(data.messages[0].mine, true)
	assert.deepEqual(data.account, { name: fields.username })
	assert.equal(JSON.stringify(data).includes(fields.email), false)
	assert.equal(JSON.stringify(data).includes(privateRow.id), false)

	const logout = await post(env, AUTH + '/logout', {}, first)
	assert.equal(logout.status, 200)
	assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/)
	assert.equal((await post(env, BOARD + '/remove', { id: message.id }, first)).status, 403)
	assert.equal((await post(env, BOARD + '/remove', { id: message.id }, second)).status, 200)

	const events = await audit(env)
	assert.deepEqual(events.map((event) => [event.action, event.outcome, event.reason]), [
		['login', 'success', null],
		['login', 'success', null],
		['login', 'failed', 'invalid_credentials'],
		['login', 'failed', 'invalid_credentials'],
		['register', 'failed', 'invalid_username'],
		['register', 'failed', 'account_exists'],
		['register', 'success', null],
		['register', 'failed', 'invalid_password'],
	])
	assert.equal(events[0].email, fields.email)
	assert.equal(events[0].name, fields.username)
	assert.equal(events[2].account_id, null)
	assert.equal(events[3].account_id, privateRow.id)
	assert.equal(events[3].email, null)
	for (const event of events) assert.match(event.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
	const serialized = JSON.stringify(events)
	assert.equal(serialized.includes(PASSWORD), false)
	assert.equal(serialized.includes(privateRow.password_hash), false)
	assert.equal(serialized.includes('missing@personal.example'), false)
	assert.equal(serialized.includes(second.split('=')[1]), false)
})

test('GitHub verifies OAuth state, reuses its account, and rejects callback replay', async () => {
	const env = environment()
	env.GUESTBOOK_GITHUB_CLIENT_ID = 'github-client'
	env.GUESTBOOK_GITHUB_CLIENT_SECRET = 'test-github-secret'
	const fetchBefore = globalThis.fetch
	const called: Array<{ url: URL, body: unknown }> = []
	globalThis.fetch = async (input, init) => {
		const url = new URL(String(input))
		assert.equal(init?.redirect, 'manual')
		called.push({ url, body: init?.body })
		if (url.hostname === 'github.com' && (init?.body as URLSearchParams).get('code') === 'upstream-redirect') {
			return Response.redirect('https://example.invalid/', 302)
		}
		if (url.hostname === 'github.com') return Response.json({ access_token: 'github-test-access' })
		if (url.hostname === 'api.github.com') return Response.json({ id: 12345, login: 'octocat' })
		throw new Error(`Unexpected OAuth host: ${url.hostname}`)
	}
	try {
		const github = AUTH + '/github'
		const start = await request(env, `${github}?lang=en`)
		assert.equal(start.status, 303)
		const authorize = new URL(start.headers.get('location')!)
		const state = authorize.searchParams.get('state')
		assert.ok(state)
		assert.equal(authorize.searchParams.get('redirect_uri'), `${ORIGIN}${github}/callback`)
		assert.ok(authorize.searchParams.get('code_challenge'))
		assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
		const flowCookie = cookieOf(start, '__Host-guestbook-oauth')
		assert.match(start.headers.get('set-cookie') ?? '', /SameSite=Lax/)
		const callback = `${github}/callback?state=${state}&code=test-code`
		assert.equal((await request(env, callback)).headers.get('location'), '/guestbook/?auth=failed')

		const signedIn = await request(env, callback, { headers: { cookie: flowCookie } })
		assert.equal(signedIn.headers.get('location'), '/en/guestbook/')
		const account = cookieOf(signedIn, '__Host-guestbook-account')
		const board = await request(env, BOARD, { headers: { cookie: account } })
		const data = await board.json() as { account: { name: string }, providers: string[] }
		assert.equal(data.account.name, 'octocat')
		assert.deepEqual(data.providers, ['github'])
		const replayed = await request(env, callback, { headers: { cookie: flowCookie } })
		assert.equal(replayed.headers.get('location'), '/guestbook/?auth=failed')
		assert.equal(replayed.headers.getSetCookie().some((cookie) => cookie.startsWith('__Host-guestbook-account=')), false)
		assert.equal(called.length, 2)
		assert.ok((called[0].body as URLSearchParams).get('code_verifier'))

		const retry = await request(env, github)
		const retryState = new URL(retry.headers.get('location')!).searchParams.get('state')
		const retryCookie = cookieOf(retry, '__Host-guestbook-oauth')
		const signedInAgain = await request(env, `${github}/callback?state=${retryState}&code=another-code`, { headers: { cookie: retryCookie } })
		assert.equal(signedInAgain.headers.get('location'), '/guestbook/')

		const cancelled = await request(env, github)
		const cancelState = new URL(cancelled.headers.get('location')!).searchParams.get('state')
		const cancelCookie = cookieOf(cancelled, '__Host-guestbook-oauth')
		const cancelCallback = `${github}/callback?state=${cancelState}&error=access_denied`
		assert.equal((await request(env, cancelCallback, { headers: { cookie: cancelCookie } })).headers.get('location'), '/guestbook/?auth=failed')
		await request(env, cancelCallback, { headers: { cookie: cancelCookie } })

		const redirected = await request(env, github)
		const redirectedState = new URL(redirected.headers.get('location')!).searchParams.get('state')
		const redirectedCookie = cookieOf(redirected, '__Host-guestbook-oauth')
		const rejectedRedirect = await request(env, `${github}/callback?state=${redirectedState}&code=upstream-redirect`, {
			headers: { cookie: redirectedCookie },
		})
		assert.equal(rejectedRedirect.headers.get('location'), '/guestbook/?auth=failed')
		assert.equal(rejectedRedirect.headers.getSetCookie().some((cookie) => cookie.startsWith('__Host-guestbook-account=')), false)
		assert.equal(called.length, 5)
		const events = await audit(env)
		assert.deepEqual(events.map((event) => [event.action, event.provider, event.outcome, event.reason]), [
			['login', 'github', 'failed', 'oauth_failed'],
			['login', 'github', 'failed', 'oauth_cancelled'],
			['login', 'github', 'success', null],
			['login', 'github', 'success', null],
			['register', 'github', 'success', null],
		])
		assert.equal(JSON.stringify(events).includes('github-test-access'), false)
		const external = await env.STATS_DB.prepare('SELECT email, password_hash FROM guestbook_accounts ORDER BY provider')
			.all<{ email: null, password_hash: null }>()
		assert.deepEqual(external.results, [{ email: null, password_hash: null }])
	} finally {
		globalThis.fetch = fetchBefore
	}
})

test('requires both provider credentials and throttles password attempts before hashing', async () => {
	const env = environment()
	env.GUESTBOOK_GITHUB_CLIENT_ID = 'only-id'
	env.GUESTBOOK_AUTH_RATE_LIMITER = { limit: async () => ({ success: false }) }
	assert.equal((await request(env, AUTH + '/github')).status, 503)
	assert.equal((await request(env, AUTH + '/qq')).status, 404)
	assert.equal((await request(env, AUTH + '/qq/callback')).status, 404)
	const limited = await post(env, AUTH + '/login', { identifier: 'attempt', password: PASSWORD })
	assert.equal(limited.status, 429)
	assert.equal(limited.headers.get('retry-after'), '60')
	assert.deepEqual(await audit(env), [])
})
