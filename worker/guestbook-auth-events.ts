import type { D1Database } from './env.ts'
import { HttpProblem } from './http.ts'

type AuthAction = 'register' | 'login'
type AuthProvider = 'password' | 'github'
type AuthOutcome = 'success' | 'failed'

type AuthEvent = {
	id: number
	account_id: string | null
	name: string | null
	email: string | null
	action: AuthAction
	provider: string
	outcome: AuthOutcome
	reason: string | null
	created_at: string
}

const PAGE_SIZE = 50

export async function recordAuthFailure(
	db: D1Database,
	action: AuthAction,
	provider: AuthProvider,
	reason: string,
	accountId: string | null = null,
): Promise<void> {
	await db.prepare(
		`INSERT INTO guestbook_auth_events (account_id, action, provider, outcome, reason)
		VALUES (?1, ?2, ?3, 'failed', ?4)`,
	).bind(accountId, action, provider, reason).run()
}

export async function readGuestbookAuthEvents(db: D1Database, query: URLSearchParams) {
	const cursor = query.get('before')
	const action = query.get('action')
	const outcome = query.get('outcome')
	const before = cursor === null ? Number.MAX_SAFE_INTEGER : Number(cursor)
	if (!Number.isSafeInteger(before) || before <= 0 ||
		(action !== null && action !== 'register' && action !== 'login') ||
		(outcome !== null && outcome !== 'success' && outcome !== 'failed')) {
		throw new HttpProblem('invalid_query', 'invalid auth log cursor or filter')
	}

	// Build predicates from fixed column names so SQLite can use the filter indexes.
	const conditions = ['e.id < ?']
	const values: Array<string | number> = [before]
	if (action !== null) {
		conditions.push('e.action = ?')
		values.push(action)
	}
	if (outcome !== null) {
		conditions.push('e.outcome = ?')
		values.push(outcome)
	}
	const { results } = await db.prepare(
		`SELECT e.id, e.account_id, a.display_name AS name,
			CASE WHEN e.outcome = 'success' THEN a.email END AS email,
			e.action, e.provider, e.outcome, e.reason, e.created_at
		FROM guestbook_auth_events e LEFT JOIN guestbook_accounts a ON a.id = e.account_id
		WHERE ${conditions.join(' AND ')}
		ORDER BY e.id DESC LIMIT ?`,
	).bind(...values, PAGE_SIZE + 1).all<AuthEvent>()
	const events = results.slice(0, PAGE_SIZE)
	return { events, nextBefore: results.length > PAGE_SIZE ? events[events.length - 1].id : null }
}
