import assert from 'node:assert/strict';
import test from 'node:test';
import { askPublicAgent, consumeNlWebSse, createLiveAskFallback, isLocalAskPreview, PublicAskError } from './ask-agent.ts';
import { findExactAnswer, normalizeAskQuery, rankAskMatches } from './ask-search.ts';

function chunkedStream(chunks: string[]) {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

test('loopback previews do not send live questions to the published Worker', () => {
	const endpoint = 'https://ask.example.com/ask';
	assert.equal(isLocalAskPreview(new URL('http://127.0.0.1:4387'), endpoint), true);
	assert.equal(isLocalAskPreview(new URL('https://example.com'), endpoint), false);
	assert.equal(isLocalAskPreview(new URL('http://localhost:4321'), 'http://127.0.0.1:8787/ask'), false);
});

test('related articles can be found with a complete question', () => {
	const articles = [
		{ title: '博客介绍', excerpt: '这个博客有哪些文章' },
		{ title: 'Transformer 学习笔记', excerpt: '从注意力机制开始' },
		{ title: '随笔', excerpt: '普通的一天' },
	];
	assert.deepEqual(rankAskMatches(
		articles,
		'这个博客有哪些关于 Transformer 和注意力机制的文章？',
		({ title, excerpt }) => [title, excerpt],
	), [articles[1]]);
});

test('does not send a live question when verification finishes after cancellation', async () => {
	const stop = new AbortController();
	await assert.rejects(askPublicAgent('问题', {
		onDelta() {},
		signal: stop.signal,
		getTurnstileToken: async () => {
			stop.abort();
			return 'late-token';
		},
		fetchImpl: async () => assert.fail('A cancelled question should not reach the Worker'),
	}), { name: 'AbortError' });
});

test('matches curated quick questions despite punctuation and spaces', () => {
	const answers = [
		{ url: '/answers/who-is-author/', q: 'Who is the author?', a: 'Identity' },
		{ url: '/answers/ai-practice/', q: 'What AI practices are documented?', a: 'AI notes' },
		{ url: '/answers/open-source/', q: 'What open source projects are featured?', a: 'Projects' },
		{ url: '/answers/collaborate/', q: 'How can I collaborate?', a: 'Collaborate' },
	];
	assert.equal(normalizeAskQuery(' How can I collaborate? '), 'howcanicollaborate');
	for (const answer of answers) assert.equal(findExactAnswer(answers, answer.q)?.url, answer.url);
	assert.equal(findExactAnswer(answers, 'collaborate somehow'), undefined);
});

test('parses fragmented NLWeb v0.55 SSE events', async () => {
	let answer = '';
	await consumeNlWebSse(
		chunkedStream([
			'event: start\ndata: {"_meta":{"response_type":"answer","version":"0.55"}}\n',
			'\nevent: result\ndata: {"index":0,"item":{"@type":"SearchSummary","text":"你好"}}\r\n\r\n',
			'event: complete\ndata: {"_meta":{"response_type":"answer","version":"0.55"}}\n\n',
		]),
		(delta) => {
			answer += delta;
		},
	);
	assert.equal(answer, '你好');
});

test('rejects an empty NLWeb stream as invalid', async () => {
	await assert.rejects(
		() => consumeNlWebSse(chunkedStream([]), () => {}),
		(error: unknown) =>
			error instanceof PublicAskError && error.code === 'invalid_stream',
	);
});

test('rejects a stream that ends without a complete event', async () => {
	let answer = '';
	await assert.rejects(
		() =>
			consumeNlWebSse(
				chunkedStream([
					'event: start\ndata: {"_meta":{"response_type":"answer","version":"0.55"}}\n\n',
					'event: result\ndata: {"index":0,"item":{"@type":"SearchSummary","text":"部分回答"}}\n\n',
				]),
				(delta) => {
					answer += delta;
				},
			),
		(error: unknown) =>
			error instanceof PublicAskError && error.code === 'incomplete_stream',
	);
	assert.equal(answer, '部分回答');
});

test('rejects an explicit error event from the stream', async () => {
	await assert.rejects(
		() =>
			consumeNlWebSse(
				chunkedStream([
					'event: error\ndata: {"error":{"code":"RATE_LIMITED","message":"稍后再试。"}}\n\n',
				]),
				() => {},
			),
		(error: unknown) =>
			error instanceof PublicAskError &&
			error.code === 'RATE_LIMITED' &&
			error.message === '稍后再试。',
	);
});

test('askPublicAgent rejects HTTP 200 SSE with an empty body', async () => {
	await assert.rejects(
		askPublicAgent('问题', {
			onDelta() {},
			fetchImpl: async () =>
				new Response(chunkedStream([]), {
					status: 200,
					headers: { 'content-type': 'text/event-stream' },
				}),
		}),
		(error: unknown) =>
			error instanceof PublicAskError && error.code === 'invalid_stream',
	);
});

test('askPublicAgent rejects a truncated stream without complete', async () => {
	await assert.rejects(
		askPublicAgent('问题', {
			onDelta() {},
			fetchImpl: async () =>
				new Response(
					chunkedStream([
						'event: result\ndata: {"index":0,"item":{"@type":"SearchSummary","text":"截断"}}\n\n',
					]),
					{ headers: { 'content-type': 'text/event-stream' } },
				),
		}),
		(error: unknown) =>
			error instanceof PublicAskError && error.code === 'incomplete_stream',
	);
});

test('sends the structured NLWeb request with a Turnstile token', async () => {
	let captured: RequestInit | undefined;
	let answer = '';
	let capturedUrl = '';
	const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
		capturedUrl = String(input);
		captured = init;
		return new Response(
			chunkedStream([
				'event: result\ndata: {"index":0,"item":{"@type":"SearchSummary","text":"回答"}}\n\n',
				'event: complete\ndata: {"_meta":{"response_type":"answer","version":"0.55"}}\n\n',
			]),
			{ headers: { 'content-type': 'text/event-stream' } },
		);
	};
	await askPublicAgent('问题', {
		endpoint: 'https://ask.example.com/ask',
		fetchImpl,
		language: 'zh-CN',
		getTurnstileToken: async () => 'turnstile-token',
		onDelta: (delta) => (answer += delta),
	});
	const body = JSON.parse(String(captured?.body));
	assert.equal(capturedUrl, 'https://ask.example.com/ask');
	assert.deepEqual(body.query, { text: '问题' });
	assert.equal(body.meta.version, '0.55');
	assert.equal(body.prefer['accept-language'], 'zh-CN');
	assert.equal('remember' in body.meta, false);
	assert.equal(new Headers(captured?.headers).get('cf-turnstile-response'), 'turnstile-token');
	assert.equal(answer, '回答');
});

test('consumes no-reference SearchSummary text through the normal delta callback', async () => {
	const noReference = '我暂时找不到足够材料支撑这个答案。为了保持准确，我不会硬凑结论；可以换个角度继续问。';
	let answer = '';
	await consumeNlWebSse(
		chunkedStream([
			`event: result\ndata: {"index":0,"item":{"@type":"SearchSummary","text":${JSON.stringify(noReference)}}}\n\n`,
			'event: complete\ndata: {"_meta":{"response_type":"answer","version":"0.55"}}\n\n',
		]),
		(delta) => {
			answer += delta;
		},
	);
	assert.equal(answer, noReference);
});

test('refreshes an explicitly expired challenge and retries the full request only once', async () => {
	let challengeCalls = 0;
	let fetchCalls = 0;
	await askPublicAgent('问题', {
		onDelta() {},
		getTurnstileToken: async () => `token-${++challengeCalls}`,
		fetchImpl: async (_input, init) => {
			fetchCalls += 1;
			if (fetchCalls === 1) {
				return Response.json({ error: { code: 'CHALLENGE_EXPIRED', message: 'expired' } }, { status: 403 });
			}
			assert.equal(new Headers(init?.headers).get('cf-turnstile-response'), 'token-2');
			return new Response(chunkedStream([
				'event: complete\ndata: {"_meta":{"response_type":"answer","version":"0.55"}}\n\n',
			]), { headers: { 'content-type': 'text/event-stream' } });
		},
	});
	assert.equal(challengeCalls, 2);
	assert.equal(fetchCalls, 2);
});

test('normalizes NLWeb failure responses', async () => {
	await assert.rejects(
		askPublicAgent('问题', {
			onDelta() {},
			fetchImpl: async () =>
				new Response(
					JSON.stringify({
						_meta: { response_type: 'failure', version: '0.55' },
						error: { code: 'RATE_LIMITED', message: '稍后再试。' },
					}),
					{ status: 429, headers: { 'content-type': 'application/json' } },
				),
		}),
		(error: unknown) =>
			error instanceof PublicAskError && error.code === 'RATE_LIMITED' && error.status === 429,
	);
});

function clickableStub() {
	const listeners: Array<() => void> = [];
	const element = {
		hidden: false,
		addEventListener(type: string, listener: () => void) {
			if (type === 'click') listeners.push(listener);
		},
	} as unknown as HTMLElement;
	return { element, click: () => listeners.forEach((listener) => listener()) };
}

test('offers the live agent for a curated answer and re-runs its own query', () => {
	const container = clickableStub();
	const button = clickableStub();
	const asked: string[] = [];
	const fallback = createLiveAskFallback({
		container: container.element,
		button: button.element,
		onAsk: (query) => asked.push(query),
	});

	assert.equal(container.element.hidden, true);
	button.click();
	assert.deepEqual(asked, []);

	fallback.show(' 如何开始使用？ ');
	assert.equal(container.element.hidden, false);
	button.click();
	assert.deepEqual(asked, ['如何开始使用？']);

	fallback.show('');
	assert.equal(container.element.hidden, true);
	button.click();
	assert.deepEqual(asked, ['如何开始使用？']);

	fallback.show('另一个问题');
	fallback.hide();
	assert.equal(container.element.hidden, true);
	button.click();
	assert.deepEqual(asked, ['如何开始使用？']);
});
