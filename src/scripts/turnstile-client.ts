type TurnstileRenderOptions = {
	sitekey: string;
	action: string;
	size?: 'normal' | 'compact' | 'flexible';
	callback: (token: string) => void;
	'expired-callback': () => void;
	'error-callback': (code?: string) => void;
	'timeout-callback': () => void;
};

export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export type TurnstileApi = {
	render(container: HTMLElement, options: TurnstileRenderOptions): string;
	reset(widgetId: string): void;
};

type ChallengeOptions = {
	container: HTMLElement;
	siteKey: string;
	api: TurnstileApi;
	size?: TurnstileRenderOptions['size'];
	timeoutMs?: number;
};

export class TurnstileVerificationError extends Error {
	readonly reason: 'failed' | 'expired' | 'timeout';

	constructor(reason: TurnstileVerificationError['reason']) {
		super(`Turnstile verification ${reason}`);
		this.reason = reason;
	}
}

const retryableError = /^(?:11060[0]|110620|200500|[36]\d{5})$/;

export function createTurnstileChallenge({
	container,
	siteKey,
	api,
	size = 'compact',
	timeoutMs = 45_000,
}: ChallengeOptions) {
	let token: string | null = null;
	let pending: { resolve: (value: string) => void; reject: (reason: unknown) => void } | undefined;
	let needsReset = false;
	const fail = (reason: TurnstileVerificationError['reason']) => {
		token = null;
		needsReset = true;
		pending?.reject(new TurnstileVerificationError(reason));
	};
	const widgetId = api.render(container, {
		sitekey: siteKey,
		action: 'public-ask',
		size,
		callback(value) {
			if (pending) {
				pending.resolve(value);
				return;
			}
			if (needsReset) return;
			token = value;
		},
		'expired-callback': () => fail('expired'),
		'error-callback': (code) => {
			// Turnstile retries these errors. Keep waiting for its next result.
			if (!code || !retryableError.test(code)) fail('failed');
		},
		'timeout-callback': () => fail('timeout'),
	});

	return {
		async getToken(signal?: AbortSignal) {
			signal?.throwIfAborted();
			if (token) {
				const value = token;
				token = null;
				needsReset = true;
				return value;
			}
			pending?.reject(new DOMException('A newer verification started.', 'AbortError'));
			return new Promise<string>((resolve, reject) => {
				const cleanup = () => {
					pending = undefined;
					needsReset = true;
					clearTimeout(timer);
					signal?.removeEventListener('abort', abort);
				};
				const rejectAttempt = (reason: unknown) => {
					cleanup();
					reject(reason);
				};
				const abort = () => rejectAttempt(signal?.reason);
				const timer = setTimeout(() => fail('timeout'), timeoutMs);
				pending = {
					resolve(value) {
						cleanup();
						resolve(value);
					},
					reject: rejectAttempt,
				};
				signal?.addEventListener('abort', abort, { once: true });
				if (needsReset) {
					needsReset = false;
					try {
						api.reset(widgetId);
					} catch (error) {
						rejectAttempt(error);
					}
				}
			});
		},
	};
}

export async function waitForTurnstile(timeoutMs = 18_000, signal?: AbortSignal): Promise<TurnstileApi> {
	const readApi = () => (window as typeof window & { turnstile?: TurnstileApi }).turnstile;
	signal?.throwIfAborted();
	const existingApi = readApi();
	if (existingApi) return existingApi;

	const existingScript = document.querySelector<HTMLScriptElement>('script[data-ask-turnstile-script]');
	const script = existingScript ?? document.createElement('script');
	let failed = false;
	const markFailed = () => { failed = true; };
	script.addEventListener('error', markFailed);
	if (!existingScript) {
		script.dataset.askTurnstileScript = '';
		script.src = TURNSTILE_SCRIPT_URL;
		script.async = true;
		document.head.append(script);
	}
	try {
		const started = Date.now();
		while (!failed && Date.now() - started < timeoutMs) {
			signal?.throwIfAborted();
			const api = readApi();
			if (api) return api;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		signal?.throwIfAborted();
		script.remove();
		throw new Error('Turnstile failed to load');
	} finally {
		script.removeEventListener('error', markFailed);
		if (failed) script.remove();
	}
}
