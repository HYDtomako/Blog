import assert from 'node:assert/strict';
import test from 'node:test';
import { createTurnstileChallenge, TurnstileVerificationError, waitForTurnstile, type TurnstileApi } from './turnstile-client.ts';

test('renders the public-ask action and resets for a fresh token per request', async () => {
	let callback: ((token: string) => void) | undefined;
	let resetCalls = 0;
	const challenge = createTurnstileChallenge({
		container: {} as HTMLElement,
		siteKey: 'site-key',
		api: {
			render(_container, options) {
				assert.equal(options.sitekey, 'site-key');
				assert.equal(options.action, 'public-ask');
				assert.equal(options.size, 'compact');
				callback = options.callback;
				queueMicrotask(() => callback?.('token-1'));
				return 'widget-id';
			},
			reset() {
				resetCalls += 1;
				queueMicrotask(() => callback?.('token-2'));
			},
		},
	});
	assert.equal(await challenge.getToken(), 'token-1');
	assert.equal(await challenge.getToken(), 'token-2');
	assert.equal(resetCalls, 1);
});

test('stopping verification settles immediately and the next request gets a fresh challenge', async () => {
	let callbacks: Parameters<TurnstileApi['render']>[1] | undefined;
	let resets = 0;
	const challenge = createTurnstileChallenge({
		container: {} as HTMLElement,
		siteKey: 'test',
		api: {
			render(_container, options) {
				callbacks = options;
				return 'widget-id';
			},
			reset() {
				resets += 1;
				callbacks?.callback('fresh-token');
			},
		},
	});
	const stop = new AbortController();
	const pending = challenge.getToken(stop.signal);
	stop.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	callbacks?.callback('late-token');
	assert.equal(await challenge.getToken(), 'fresh-token');
	assert.equal(resets, 1);
});

test('transient widget errors can recover, and missing callbacks time out', async () => {
	let callbacks: Parameters<TurnstileApi['render']>[1] | undefined;
	const challenge = createTurnstileChallenge({
		container: {} as HTMLElement,
		siteKey: 'test',
		timeoutMs: 25,
		api: {
			render(_container, options) {
				callbacks = options;
				return 'widget-id';
			},
			reset() {},
		},
	});
	const waiting = challenge.getToken();
	callbacks?.['error-callback']('200500');
	callbacks?.callback('retried-token');
	assert.equal(await waiting, 'retried-token');
	await assert.rejects(challenge.getToken(), (error) =>
		error instanceof TurnstileVerificationError && error.reason === 'timeout',
	);
});

test('retry reloads the Turnstile script after a load failure', async () => {
	class Script extends EventTarget {
		dataset: Record<string, string> = {};
		remove() { attached = undefined; }
	}
	let attached: Script | undefined;
	let attempts = 0;
	const browser: { turnstile?: object } = {};
	const api = {};
	const mockDocument = {
		querySelector: () => attached,
		createElement: () => new Script(),
		head: {
			append(script: Script) {
				attached = script;
				attempts += 1;
				if (attempts === 1) script.dispatchEvent(new Event('error'));
				else browser.turnstile = api;
			},
		},
	};
	Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
	Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDocument });
	try {
		await assert.rejects(waitForTurnstile(), /failed to load/);
		assert.equal(await waitForTurnstile(), api);
		assert.equal(attempts, 2);
	} finally {
		Reflect.deleteProperty(globalThis, 'window');
		Reflect.deleteProperty(globalThis, 'document');
	}
});
