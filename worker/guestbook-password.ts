import { Buffer } from 'node:buffer'
import { scryptSync } from 'node:crypto'
import type { GuestbookPasswordBinding } from './env.ts'
import { HttpProblem, readJsonBody, toErrorResponse } from './http.ts'

export const PASSWORD_BYTES = 256
export const SALT_BYTES = 16
export const PASSWORD_KEY_BYTES = 32
const SCRYPT_OPTIONS = { N: 2 ** 14, r: 8, p: 5 }

function derivePassword(password: string, salt: string): Buffer {
	return scryptSync(password, Buffer.from(salt, 'hex'), PASSWORD_KEY_BYTES, SCRYPT_OPTIONS)
}

/** This binding runs the expensive derivation with a Durable Object's CPU budget. */
export async function passwordKey(password: string, salt: string, hasher: GuestbookPasswordBinding | undefined): Promise<Buffer> {
	if (!hasher) return derivePassword(password, salt)
	const stub = hasher.get(hasher.idFromName(salt[0]))
	const response = await stub.fetch(new Request('https://guestbook-password.internal/derive', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ password, salt }),
	}))
	if (!response.ok) throw new Error('guestbook password derivation failed')
	const key = Buffer.from(await response.arrayBuffer())
	if (key.length !== PASSWORD_KEY_BYTES) throw new Error('unexpected guestbook password key length')
	return key
}

/** Internal binding only. Passwords and derived keys are never persisted by this object. */
export class GuestbookPasswordHasher {
	async fetch(request: Request): Promise<Response> {
		try {
			if (request.method !== 'POST') throw new HttpProblem('method_not_allowed', 'use POST', 405)
			const body = await readJsonBody(request, 2048) as { password?: unknown, salt?: unknown } | null
			if (typeof body?.password !== 'string' || body.password.length === 0 ||
				Buffer.byteLength(body.password) > PASSWORD_BYTES || typeof body.salt !== 'string' ||
				!/^[0-9a-f]{32}$/.test(body.salt)) {
				throw new HttpProblem('invalid_password', 'invalid password derivation input')
			}
			return new Response(Uint8Array.from(derivePassword(body.password, body.salt)), {
				headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' },
			})
		} catch (error) {
			return toErrorResponse(error)
		}
	}
}
