function isoWeek(date: Date): string {
	const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
	const weekday = utc.getUTCDay() || 7
	utc.setUTCDate(utc.getUTCDate() + 4 - weekday)
	const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
	const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
	return `${utc.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export async function deriveAnonymousActor(
	clientIp: string,
	secret: string,
	now = new Date(),
): Promise<string> {
	return signActorValue(secret, `${isoWeek(now)}:${clientIp}`)
}

export async function signActorValue(secret: string, value: string): Promise<string> {
	const encoder = new TextEncoder()
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	const signature = new Uint8Array(
		await crypto.subtle.sign('HMAC', key, encoder.encode(value)),
	)
	return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Compares two secrets through their digests so the check does not leak length. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
	const encoder = new TextEncoder()
	const [digestA, digestB] = await Promise.all([
		crypto.subtle.digest('SHA-256', encoder.encode(a)),
		crypto.subtle.digest('SHA-256', encoder.encode(b)),
	])
	const bytesA = new Uint8Array(digestA)
	const bytesB = new Uint8Array(digestB)
	let diff = 0
	for (let i = 0; i < bytesA.length; i += 1) diff |= bytesA[i] ^ bytesB[i]
	return diff === 0
}
