import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { ADMIN_SCRIPT } from './admin-page.ts'
import type { D1Database, Env } from './env.ts'
import worker from './index.ts'
import { createStatsDatabase } from './test/d1-sqlite.ts'

const BASE = 'https://example.com'
const ADMIN_PAGE = `${BASE}/admin`
const TOKEN = 'test-admin-token'
const OTHER_TOKEN = 'not-the-token'

function createEnv(options: { db?: D1Database, adminToken?: string | null } = {}): Env {
	const env: Env = {
		STATS_DB: options.db ?? createStatsDatabase(),
		ASSETS: {
			async fetch() {
				return new Response('asset', { status: 200 })
			},
		},
	}
	if (options.adminToken !== null) env.ADMIN_TOKEN = options.adminToken ?? TOKEN
	return env
}

function adminRequest(path: string, init: RequestInit = {}, token: string = TOKEN): Request {
	return new Request(BASE + path, {
		...init,
		headers: { authorization: `Bearer ${token}`, ...init.headers },
	})
}

const getAdmin = (env: Env, path: string, token = TOKEN) =>
	worker.fetch(adminRequest(path, {}, token), env)

const postAdmin = (env: Env, path: string, body: unknown, token = TOKEN) =>
	worker.fetch(
		adminRequest(path, {
			method: 'POST',
			body: JSON.stringify(body),
			headers: { 'content-type': 'application/json' },
		}, token),
		env,
	)

const json = async (response: Response) => (await response.json()) as Record<string, unknown>

async function seedPage(db: D1Database, path: string, views: number, likes: number) {
	await db.prepare('INSERT INTO page_stats (path, views, likes) VALUES (?1, ?2, ?3)').bind(path, views, likes).run()
}

async function seedMessage(db: D1Database, parentId: number | null, body: string): Promise<number> {
	const row = await db
		.prepare('INSERT INTO guestbook_messages (parent_id, body, actor_id) VALUES (?1, ?2, ?3) RETURNING id')
		.bind(parentId, body, 'actor-x')
		.first<{ id: number }>()
	return row?.id ?? 0
}

async function seedLike(db: D1Database, messageId: number, actor: string) {
	await db.prepare('INSERT INTO guestbook_likes (message_id, actor_id) VALUES (?1, ?2)').bind(messageId, actor).run()
}

async function seedLink(db: D1Database, url: string, status = 'pending'): Promise<number> {
	const row = await db
		.prepare(`INSERT INTO link_submissions (url, domain, name, description, icon, depth, status, actor_id)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING id`)
		.bind(url, 'example.com', 'Example', 'A site', null, 0, status, 'actor-x')
		.first<{ id: number }>()
	return row?.id ?? 0
}

async function countRows(db: D1Database, table: string): Promise<number> {
	const row = await db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first<{ total: number }>()
	return row?.total ?? 0
}

test('serves the admin console without a token and without caching', async () => {
	const env = createEnv()
	const response = await worker.fetch(new Request(ADMIN_PAGE), env)

	assert.equal(response.status, 200)
	assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
	assert.equal(response.headers.get('cache-control'), 'no-store')
	const html = await response.text()
	assert.match(html, /refined-x 后台/)
	assert.match(html, /\/api\/admin\//)
	assert.match(html, /站点概况/)
	assert.match(html, /color-scheme:light/)
	assert.match(html, /后台口令/)

	// The trailing slash reaches the same console.
	const slashed = await worker.fetch(new Request(`${ADMIN_PAGE}/`), env)
	assert.equal(slashed.status, 200)
})

test('every admin api route refuses a request without the token', async () => {
	const env = createEnv()
	for (const route of ['/api/admin/overview', '/api/admin/pages', '/api/admin/daily', '/api/admin/guestbook', '/api/admin/guestbook/reply', '/api/admin/auth-events', '/api/admin/links']) {
		const missing = await worker.fetch(new Request(BASE + route), env)
		assert.equal(missing.status, 401, route)
		assert.equal(missing.headers.get('www-authenticate'), 'Bearer')

		const wrong = await worker.fetch(new Request(BASE + route, { headers: { authorization: `Bearer ${OTHER_TOKEN}` } }), env)
		assert.equal(wrong.status, 401, route)

		const bare = await worker.fetch(new Request(BASE + route, { headers: { authorization: TOKEN } }), env)
		assert.equal(bare.status, 401, route)
	}
})

test('admin stays locked when no token is configured at all', async () => {
	const unset = createEnv({ adminToken: null })
	assert.equal((await getAdmin(unset, '/api/admin/overview')).status, 401)
	const empty = createEnv({ adminToken: '' })
	assert.equal((await getAdmin(empty, '/api/admin/overview')).status, 401)
})

test('the auth log pages by id and keeps operation and outcome filters on the next page', async () => {
	const db = createStatsDatabase()
	await db.exec(`
		WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 55)
		INSERT INTO guestbook_auth_events (action, provider, outcome, reason)
		SELECT 'login', 'password', 'failed', 'invalid_credentials' FROM numbers;
		INSERT INTO guestbook_accounts (id, provider, subject, display_name, email)
		VALUES ('account:example', 'password', 'reader', 'Reader', 'reader@example.test');
	`)
	const env = createEnv({ db })
	const path = '/api/admin/auth-events'
	const filters = '?action=login&outcome=failed'
	const first = await getAdmin(env, path + filters)
	assert.equal(first.headers.get('cache-control'), 'no-store')
	const page = await first.json() as { events: Array<{ id: number }>, nextBefore: number }
	assert.equal(page.events.length, 50)
	assert.equal(page.events[0].id, 55)
	assert.equal(page.nextBefore, 6)
	const remaining = await (await getAdmin(env, path + filters + '&before=' + page.nextBefore)).json() as typeof page
	assert.deepEqual(remaining.events.map((event) => event.id), [5, 4, 3, 2, 1])
	assert.equal(remaining.nextBefore, null)
	assert.equal((await getAdmin(env, path + '?outcome=bad')).status, 400)
	assert.equal((await getAdmin(env, path + '?before=0')).status, 400)
	assert.equal((await postAdmin(env, path, {})).status, 405)
})

test('the overview aggregates stats and counts every table', async () => {
	const db = createStatsDatabase()
	await seedPage(db, '/a', 10, 2)
	await seedPage(db, '/b', 5, 0)
	await seedMessage(db, null, 'hello')
	await seedLink(db, 'https://one.example.com/', 'approved')
	await seedLink(db, 'https://two.example.com/', 'pending')

	const env = createEnv({ db })
	const response = await getAdmin(env, '/api/admin/overview')
	assert.equal(response.status, 200)
	assert.equal(response.headers.get('cache-control'), 'no-store')
	assert.deepEqual(await json(response), {
		views: 15,
		likes: 2,
		pages: 2,
		guestbook: 1,
		links: 2,
		pendingLinks: 1,
	})
})

test('the pages list is sorted by views', async () => {
	const db = createStatsDatabase()
	await seedPage(db, '/quiet', 1, 0)
	await seedPage(db, '/busy', 40, 3)

	const payload = (await json(await getAdmin(createEnv({ db }), '/api/admin/pages'))) as {
		pages: { path: string, views: number, likes: number }[]
	}
	assert.deepEqual(payload.pages.map((page) => page.path), ['/busy', '/quiet'])
	assert.equal(payload.pages[0].views, 40)
})

const utcDay = (offset: number) =>
	new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10)

test('the daily endpoint merges views, likes, messages and links into zero-filled days', async () => {
	const db = createStatsDatabase()
	const today = utcDay(0)
	const yesterday = utcDay(1)
	await db.prepare('INSERT INTO daily_views (day, views) VALUES (?1, ?2)').bind(today, 7).run()
	await db.prepare('INSERT INTO daily_views (day, views) VALUES (?1, ?2)').bind(yesterday, 3).run()
	await db.prepare("INSERT INTO page_likes (path, actor_id, created_at) VALUES ('/a', 'x', ?1)").bind(`${today} 08:00:00`).run()
	await db.prepare("INSERT INTO page_likes (path, actor_id, created_at) VALUES ('/b', 'y', ?1)").bind(`${today} 09:00:00`).run()
	await seedMessage(db, null, 'hello')
	await seedLink(db, 'https://example.com/', 'approved')

	const payload = (await json(await getAdmin(createEnv({ db }), '/api/admin/daily'))) as {
		days: { day: string, views: number, likes: number, messages: number, links: number }[]
	}
	assert.equal(payload.days.length, 30)
	assert.equal(payload.days[0].day, utcDay(29))
	assert.equal(payload.days[0].views, 0)
	assert.equal(payload.days[0].likes, 0)

	const previous = payload.days[payload.days.length - 2]
	assert.equal(previous.day, yesterday)
	assert.deepEqual(
		{ views: previous.views, likes: previous.likes, messages: previous.messages, links: previous.links },
		{ views: 3, likes: 0, messages: 0, links: 0 },
	)

	const last = payload.days[payload.days.length - 1]
	assert.equal(last.day, today)
	assert.deepEqual(
		{ views: last.views, likes: last.likes, messages: last.messages, links: last.links },
		{ views: 7, likes: 2, messages: 1, links: 1 },
	)
})

test('the guestbook list carries the like count for each message', async () => {
	const db = createStatsDatabase()
	const root = await seedMessage(db, null, 'first')
	const reply = await seedMessage(db, root, 'reply')
	await seedLike(db, root, 'visitor-a')
	await seedLike(db, root, 'visitor-b')
	await seedLike(db, reply, 'visitor-a')

	const payload = (await json(await getAdmin(createEnv({ db }), '/api/admin/guestbook'))) as {
		messages: { id: number, parent_id: number | null, body: string, likes: number }[]
	}
	assert.deepEqual(payload.messages.map((message) => message.body), ['reply', 'first'])
	assert.deepEqual(payload.messages.map((message) => message.likes), [1, 2])
	assert.equal(payload.messages[1].parent_id, null)
})

test('the links list shows the moderation status of every submission', async () => {
	const db = createStatsDatabase()
	await seedLink(db, 'https://approved.example.com/', 'approved')
	await seedLink(db, 'https://pending.example.com/', 'pending')

	const payload = (await json(await getAdmin(createEnv({ db }), '/api/admin/links'))) as {
		links: { url: string, status: string }[]
	}
	assert.deepEqual(payload.links.map((link) => [link.url, link.status]), [
		['https://pending.example.com/', 'pending'],
		['https://approved.example.com/', 'approved'],
	])
})

test('deleting a guestbook message takes its replies and every like with it', async () => {
	const db = createStatsDatabase()
	const root = await seedMessage(db, null, 'root')
	const reply = await seedMessage(db, root, 'reply')
	const untouched = await seedMessage(db, null, 'keep me')
	await seedLike(db, root, 'visitor-a')
	await seedLike(db, reply, 'visitor-b')
	await seedLike(db, untouched, 'visitor-c')

	const env = createEnv({ db })
	const response = await postAdmin(env, '/api/admin/guestbook/delete', { id: root })
	assert.equal(response.status, 200)
	assert.deepEqual(await json(response), { ok: true, id: root })

	assert.equal(await countRows(db, 'guestbook_messages'), 1)
	assert.equal(await countRows(db, 'guestbook_likes'), 1)
	const left = await db.prepare('SELECT body FROM guestbook_messages').first<{ body: string }>()
	assert.equal(left?.body, 'keep me')
})

test('a link status can be flipped between the allowed states only', async () => {
	const db = createStatsDatabase()
	const id = await seedLink(db, 'https://example.com/')

	const env = createEnv({ db })
	const approved = await postAdmin(env, '/api/admin/links/status', { id, status: 'approved' })
	assert.equal(approved.status, 200)
	assert.deepEqual(await json(approved), { ok: true, id, status: 'approved' })
	assert.equal((await db.prepare('SELECT status FROM link_submissions WHERE id = ?1').bind(id).first<{ status: string }>())?.status, 'approved')

	const rejected = await postAdmin(env, '/api/admin/links/status', { id, status: 'rejected' })
	assert.equal(rejected.status, 200)
	assert.equal((await db.prepare('SELECT status FROM link_submissions WHERE id = ?1').bind(id).first<{ status: string }>())?.status, 'rejected')

	const bogus = await postAdmin(env, '/api/admin/links/status', { id, status: 'published' })
	assert.equal(bogus.status, 400)

	const noId = await postAdmin(env, '/api/admin/links/status', { status: 'approved' })
	assert.equal(noId.status, 400)

	const badBody = await postAdmin(env, '/api/admin/links/status', ['nope'])
	assert.equal(badBody.status, 400)
})

test('a link submission can be deleted outright', async () => {
	const db = createStatsDatabase()
	const id = await seedLink(db, 'https://example.com/')
	const env = createEnv({ db })

	const response = await postAdmin(env, '/api/admin/links/delete', { id })
	assert.equal(response.status, 200)
	assert.deepEqual(await json(response), { ok: true, id })
	assert.equal(await countRows(db, 'link_submissions'), 0)

	const missing = await postAdmin(env, '/api/admin/links/delete', { id: 0 })
	assert.equal(missing.status, 400)
})

test('admin routes reject the wrong method and unknown paths', async () => {
	const env = createEnv()

	const wrongMethod = await postAdmin(env, '/api/admin/overview', {})
	assert.equal(wrongMethod.status, 405)
	assert.equal(wrongMethod.headers.get('allow'), 'GET')

	const unknown = await getAdmin(env, '/api/admin/does-not-exist')
	assert.equal(unknown.status, 404)
	assert.equal(await responseCode(unknown), 'not_found')
})

test('the admin console leaves every other path to the assets', async () => {
	const env = createEnv()
	const response = await worker.fetch(new Request(`${BASE}/about/`), env)
	assert.equal(response.status, 200)
	assert.equal(await response.text(), 'asset')
})

async function responseCode(response: Response): Promise<string> {
	const body = await json(response)
	return (body.error as { code: string }).code
}

class ConsoleElement {
	tagName: string
	children: ConsoleElement[] = []
	className = ''
	textContent = ''
	value = ''
	hidden = false
	disabled = false
	style: Record<string, string> = {}
	attributes: Record<string, string> = {}
	onclick?: () => unknown
	oninput?: () => unknown
	onchange?: () => unknown
	onfocus?: () => unknown
	onblur?: () => unknown
	onpointerenter?: () => unknown
	onpointerleave?: () => unknown
	onkeydown?: (event: { key: string, preventDefault(): void }) => unknown
	getBoundingClientRect() { return { width: 720, height: 260 } }
	onsubmit?: (event: { preventDefault(): void }) => unknown
	constructor(tag = 'div') { this.tagName = tag }
	appendChild(child: ConsoleElement) {
		this.children.push(child)
		if (this.tagName === 'select' && this.children.length === 1) this.value = child.value
		return child
	}
	replaceChildren() { this.children = [] }
	setAttribute(key: string, value: string) { this.attributes[key] = value }
	getAttribute(key: string) { return this.attributes[key] ?? null }
	focus() { this.onfocus?.() }
	querySelectorAll(tag: string): ConsoleElement[] {
		return this.children.flatMap((child) => [...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(tag)])
	}
	get text(): string { return this.textContent + this.children.map((child) => child.text).join(' ') }
}

function consoleHarness(fetcher: typeof fetch, storageBlocked = false) {
	const nodes = new Map<string, ConsoleElement>()
	const node = (id: string) => {
		if (!nodes.has(id)) nodes.set(id, new ConsoleElement())
		return nodes.get(id)!
	}
	const confirmations: string[] = []
	let confirmed = true
	const context = {
		document: { getElementById: node, createElement: (tag: string) => new ConsoleElement(tag), createElementNS: (_ns: string, tag: string) => new ConsoleElement(tag) },
		localStorage: {
			getItem() { if (storageBlocked) throw new Error('blocked'); return null },
			setItem() { if (storageBlocked) throw new Error('blocked') },
			removeItem() { if (storageBlocked) throw new Error('blocked') },
		},
		fetch: fetcher, URL,
		confirm(text: string) { confirmations.push(text); return confirmed },
	}
	runInNewContext(ADMIN_SCRIPT, context)
	return {
		node, confirmations, cancel() { confirmed = false },
		async login(token = TOKEN) { node('token').value = token; await node('login-form').onsubmit!({ preventDefault() {} }) },
		async tab(text: string, wait = true) {
			await node('tabs').querySelectorAll('button').find((b) => b.textContent === text)!.onclick!()
			if (wait) {
				const deadline = Date.now() + 2000
				while (node('panel').attributes['aria-busy'] === 'true') {
					assert.ok(Date.now() < deadline, 'console navigation did not finish')
					await new Promise((resolve) => setTimeout(resolve, 5))
				}
			} else await settle()
		},
	}
}

async function settle() { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)) }
const workerFetcher = (env: Env): typeof fetch => async (url, init) => worker.fetch(new Request(BASE + url, init), env)

test('the console renders auth events and filters them on the server', async () => {
	const db = createStatsDatabase()
	await db.exec(`
		INSERT INTO guestbook_accounts (id, provider, subject, display_name, email)
		VALUES ('account:example', 'password', 'reader', 'Reader', 'reader@example.test');
		INSERT INTO guestbook_auth_events (action, provider, outcome, reason)
		VALUES ('login', 'github', 'failed', 'oauth_cancelled');
	`)
	const ui = consoleHarness(workerFetcher(createEnv({ db })))
	await ui.login()
	await ui.tab('登录与注册')
	const panel = ui.node('panel')
	assert.match(panel.text, /reader@example.test/)
	assert.match(panel.text, /GitHub.*失败.*访客取消授权/)
	const resultFilter = panel.querySelectorAll('select')[1]
	resultFilter.value = 'failed'
	await resultFilter.onchange!()
	assert.doesNotMatch(panel.text, /reader@example.test/)
	assert.match(panel.text, /GitHub.*失败/)
})

test('console script logs in with unavailable storage, navigates and renders empty data', async () => {
	const ui = consoleHarness(workerFetcher(createEnv()), true)
	await ui.login(OTHER_TOKEN)
	assert.match(ui.node('login-error').textContent, /口令错误/)
	assert.equal(ui.node('shell').hidden, true)
	await ui.login()
	assert.equal(ui.node('login').hidden, true)
	assert.match(ui.node('panel').text, /累计浏览（PV）.*0/)
	await ui.tab('访问统计')
	assert.match(ui.node('panel').text, /还没有页面数据/)
	assert.match(ui.node('panel').text, /UTC 日期/)
	await ui.tab('友链申请')
	assert.match(ui.node('panel').text, /还没有友链申请/)
	await ui.tab('留言管理')
	assert.match(ui.node('panel').text, /还没有留言/)
	await ui.node('logout').onclick!()
	assert.equal(ui.node('login').hidden, false)
})

test('console filters, changes status, recovers from operation failure and confirms deletion', async () => {
	const db = createStatsDatabase(), env = createEnv({ db })
	await seedLink(db, 'https://one.example/')
	await seedLink(db, 'https://two.example/', 'approved')
	const root = await seedMessage(db, null, '<script>not markup</script>')
	await seedMessage(db, root, 'reply')
	let fail = false
	const ui = consoleHarness(async (url, init) => fail && init?.method === 'POST'
		? new Response('{}', { status: 500 }) : workerFetcher(env)(url, init))
	await ui.login()
	await ui.tab('友链申请')
	assert.match(ui.node('panel').text, /显示 1 条/)
	const approve = ui.node('panel').querySelectorAll('button').find((b) => b.textContent === '通过')!
	fail = true
	await approve.onclick!()
	await settle()
	assert.equal(approve.disabled, false)
	assert.match(ui.node('status').textContent, /操作失败/)
	assert.equal((await db.prepare('SELECT status FROM link_submissions WHERE id = 1').first<{ status: string }>())?.status, 'pending')
	fail = false
	await approve.onclick!()
	await settle()
	assert.match(ui.node('panel').text, /没有符合筛选条件/)
	const select = ui.node('panel').querySelectorAll('select')[0]
	select.value = 'approved'; select.onchange!()
	assert.match(ui.node('panel').text, /显示 2 条/)
	const search = ui.node('panel').querySelectorAll('input')[0]
	search.value = 'missing'; search.oninput!()
	assert.match(ui.node('panel').text, /没有符合筛选条件/)
	await ui.tab('留言管理')
	assert.match(ui.node('panel').text, /<script>not markup<\/script>/)
	const filter = ui.node('panel').querySelectorAll('select')[0]
	filter.value = 'root'; filter.onchange!()
	assert.match(ui.node('panel').text, /显示 1 条/)
	await ui.node('panel').querySelectorAll('button').find((b) => b.textContent === '删除留言')!.onclick!()
	assert.match(ui.confirmations[0], /全部回复及相关点赞/)
	assert.equal(await countRows(db, 'guestbook_messages'), 0)
	assert.match(ui.node('panel').text, /还没有留言/)
})

test('the guestbook reply route posts as 博主 and the console refreshes the list', async () => {
	const db = createStatsDatabase()
	const root = await seedMessage(db, null, 'hello there')
	const visitorReply = await seedMessage(db, root, 'visitor reply')
	const env = createEnv({ db })
	env.STATS_ACTOR_SECRET = 'actor-secret'

	const missing = await worker.fetch(new Request(`${BASE}/api/admin/guestbook/reply`, {
		method: 'POST',
		body: JSON.stringify({ body: 'nope', parent_id: root }),
		headers: { 'content-type': 'application/json' },
	}), env)
	assert.equal(missing.status, 401)

	const wrongMethod = await getAdmin(env, '/api/admin/guestbook/reply')
	assert.equal(wrongMethod.status, 405)

	const empty = await postAdmin(env, '/api/admin/guestbook/reply', { body: '   ', parent_id: root })
	assert.equal(empty.status, 400)
	assert.equal(await responseCode(empty), 'invalid_message')

	const noParent = await postAdmin(env, '/api/admin/guestbook/reply', { body: 'hi' })
	assert.equal(noParent.status, 400)
	assert.equal(await responseCode(noParent), 'invalid_body')

	const orphan = await postAdmin(env, '/api/admin/guestbook/reply', { body: 'hi', parent_id: 404 })
	assert.equal(orphan.status, 400)
	assert.equal(await responseCode(orphan), 'invalid_parent')

	const posted = await postAdmin(env, '/api/admin/guestbook/reply', { body: '  thanks for coming  ', parent_id: root })
	assert.equal(posted.status, 200)
	const created = await json(posted) as { ok: boolean, id: number }
	assert.equal(created.ok, true)

	const again = await postAdmin(env, '/api/admin/guestbook/reply', { body: 'and under the reply', parent_id: visitorReply })
	assert.equal(again.status, 200)

	const rows = await db.prepare(
		'SELECT id, parent_id, body, actor_id, is_owner FROM guestbook_messages WHERE is_owner = 1 ORDER BY id ASC',
	).all<{ id: number, parent_id: number, body: string, actor_id: string, is_owner: number }>()
	assert.deepEqual(rows.results.map((row) => [row.parent_id, row.body, row.actor_id, row.is_owner]), [
		[root, 'thanks for coming', 'guestbook-owner', 1],
		[visitorReply, 'and under the reply', 'guestbook-owner', 1],
	])
	for (const row of rows.results) {
		assert.equal(row.actor_id.includes(TOKEN), false)
		assert.equal(row.actor_id.includes('actor-secret'), false)
	}

	const listed = await worker.fetch(new Request(`${BASE}/api/guestbook`, {
		headers: { 'cf-connecting-ip': '203.0.113.8' },
	}), env)
	assert.equal(listed.status, 200)
	const board = await json(listed) as {
		messages: { handle: string, owner: boolean, replies: { handle: string, owner: boolean, body: string }[] }[]
	}
	assert.equal(board.messages.length, 1)
	assert.equal(board.messages[0].handle, 'acto')
	assert.equal(board.messages[0].owner, false)
	assert.equal(board.messages[0].handle.includes('博主'), false)
	assert.deepEqual(
		board.messages[0].replies.map((reply) => [reply.body, reply.handle, reply.owner]),
		[
			['visitor reply', 'acto', false],
			['thanks for coming', '博主', true],
			['and under the reply', '博主', true],
		],
	)
	assert.equal(JSON.stringify(board).includes('guestbook-owner'), false)
	assert.equal(JSON.stringify(board).includes('匿名'), false)

	const removed = await postAdmin(env, '/api/admin/guestbook/delete', { id: root })
	assert.equal(removed.status, 200)
	assert.equal(await countRows(db, 'guestbook_messages'), 0)

	const fresh = createStatsDatabase()
	await seedMessage(fresh, null, 'leave a note')
	const consoleEnv = createEnv({ db: fresh })
	const screen = consoleHarness(workerFetcher(consoleEnv))
	await screen.login()
	await screen.tab('留言管理')
	assert.match(screen.node('panel').text, /回复/)
	const open = screen.node('panel').querySelectorAll('button').find((button) => button.textContent === '回复')!
	await open.onclick!()
	const area = screen.node('panel').querySelectorAll('textarea')[0]
	area.value = '   '
	const send = screen.node('panel').querySelectorAll('button').find((button) => button.textContent === '发送回复')!
	await send.onclick!()
	assert.match(screen.node('status').textContent, /回复不能为空/)
	assert.equal(await countRows(fresh, 'guestbook_messages'), 1)
	area.value = 'see you on the board'
	await send.onclick!()
	await settle()
	assert.match(screen.node('panel').text, /see you on the board/)
	assert.match(screen.node('panel').text, /博主/)
	const owner = await fresh.prepare(
		'SELECT actor_id, is_owner, parent_id FROM guestbook_messages WHERE body = ?1',
	).bind('see you on the board').first<{ actor_id: string, is_owner: number, parent_id: number }>()
	assert.equal(owner?.actor_id, 'guestbook-owner')
	assert.equal(owner?.is_owner, 1)
	assert.equal(owner?.parent_id, 1)
})

test('late requests cannot overwrite a newer navigation; errors offer retry', async () => {
	const env = createEnv()
	let release: (() => void) | undefined, delayed = false, broken = false
	const ui = consoleHarness(async (url, init) => {
		if (delayed && String(url).endsWith('/daily')) await new Promise<void>((resolve) => { release = resolve })
		if (broken) throw new Error('network unavailable')
		return workerFetcher(env)(url, init)
	})
	await ui.login()
	delayed = true
	await ui.tab('访问统计', false)
	await ui.tab('留言管理')
	release!(); await settle()
	assert.match(ui.node('panel').text, /留言管理/)
	assert.doesNotMatch(ui.node('panel').text, /页面排行榜/)
	broken = true
	await ui.tab('友链申请')
	assert.match(ui.node('panel').text, /暂时无法加载/)
	broken = false
	await ui.node('panel').querySelectorAll('button')[0].onclick!()
	assert.match(ui.node('panel').text, /还没有友链申请/)
})

test('submitted links only allow http(s), and cancelled deletion makes no request', async () => {
	const db = createStatsDatabase()
	await seedLink(db, 'javascript:alert(1)')
	const ui = consoleHarness(workerFetcher(createEnv({ db })))
	await ui.login(); await ui.tab('友链申请')
	assert.equal(ui.node('panel').querySelectorAll('a').length, 0)
	ui.cancel()
	ui.node('panel').querySelectorAll('button').find((b) => b.textContent === '删除')!.onclick!()
	await settle()
	assert.equal(await countRows(db, 'link_submissions'), 1)
})

test('chart defaults to rounded bars, switches area/metrics and floats accessible zero/spike tooltips', async () => {
	const db = createStatsDatabase()
	await db.prepare('INSERT INTO daily_views (day, views) VALUES (?1, 9999)').bind(utcDay(0)).run()
	const ui = consoleHarness(workerFetcher(createEnv({ db })))
	await ui.login()
	const panel = ui.node('panel')
	const svg = panel.querySelectorAll('svg')[0]
	assert.equal(svg.attributes.viewBox, '0 0 720 260')
	assert.equal(svg.querySelectorAll('path').length, 30)
	assert.match(svg.querySelectorAll('path')[29].attributes.d, / Q /)
	const targets = svg.querySelectorAll('rect').filter((n) => n.attributes.role === 'img')
	assert.equal(targets.length, 30)
	assert.equal(targets.filter((n) => n.attributes.tabindex === '0').length, 1)
	assert.match(targets[0].attributes['aria-label'], /浏览（PV） 0/)
	assert.match(targets[29].attributes['aria-label'], /9,999/)
	const tip = panel.querySelectorAll('div').find((n) => n.className === 'chart-tip')!
	assert.equal(tip.hidden, true)
	targets[29].onfocus!()
	assert.equal(tip.hidden, false)
	assert.match(tip.text, /UTC.*浏览（PV）.*9,999/)
	assert.match(tip.style.left, /px$/)
	assert.ok(Number.parseFloat(tip.style.left) <= 522)
	targets[29].onkeydown!({ key: 'Home', preventDefault() {} })
	assert.match(tip.text, new RegExp(utcDay(29)))
	assert.match(tip.text, /浏览（PV）.*0/)
	targets[0].onkeydown!({ key: 'Escape', preventDefault() {} })
	assert.equal(tip.hidden, true)
	targets[0].onclick!()
	assert.equal(tip.hidden, false)
	targets[0].onblur!()
	assert.equal(tip.hidden, true)
	panel.querySelectorAll('button').find((b) => b.textContent === '趋势图')!.onclick!()
	assert.equal(panel.querySelectorAll('svg')[0].querySelectorAll('path').length, 2)
	const select = panel.querySelectorAll('select')[0]
	for (const metric of ['likes', 'messages', 'links']) {
		select.value = metric; select.onchange!()
		assert.match(panel.text, /合计 0 · 暂无记录/)
		panel.querySelectorAll('path').forEach((path) => assert.doesNotMatch(path.attributes.d, /NaN|Infinity/))
	}
	panel.querySelectorAll('button').find((b) => b.textContent === '柱状图')!.onclick!()
	assert.equal(panel.querySelectorAll('svg')[0].querySelectorAll('path').length, 30)
	await ui.tab('访问统计')
	assert.equal(panel.querySelectorAll('svg')[0].querySelectorAll('path').length, 30)
})
