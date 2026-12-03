import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAskRequest, QUERY_TEXT_MAX_CODE_POINTS } from '../../shared/public-ask-contract.ts';
import { composeAskFollowup, rememberAskTurn } from './ask-followup.ts';

test('follow-up keeps the latest request intact and includes a one-line prior exchange', () => {
	const previous = rememberAskTurn('有什么项目适合我？', '你是刚开始编程，\n还是已有项目经验？');
	const latest = '我刚开始。\n想找一个 Python 项目。';
	const query = composeAskFollowup(latest, previous);
	assert.equal(query,
		'Answer only the latest request.\n[Previous question] 有什么项目适合我？\n'
		+ '[Previous answer] 你是刚开始编程， 还是已有项目经验？\n[Latest request]\n' + latest);
	assert.equal(normalizeAskRequest({ query: { text: query } }).query.text, query);
});

test('reference to a ranked item retains item names and order without URLs', () => {
	const previous = rememberAskTurn('有哪些项目？',
		'- [第一个](https://example.test/a) ' + '长介绍'.repeat(80)
		+ '\n- [第二个](https://example.test/b) ' + '长介绍'.repeat(80)
		+ '\n- [第三个](https://example.test/c) ' + '长介绍'.repeat(80));
	assert.match(previous.answer, /第一个.*第二个.*第三个/);
	assert.doesNotMatch(previous.answer, /https:\/\//);
});

test('trims older context by code point and keeps a long current question whole', () => {
	const previous = rememberAskTurn('上一个问题'.repeat(100), '🐱'.repeat(400));
	const latest = '🙂'.repeat(320);
	const query = composeAskFollowup(latest, previous);
	assert.ok(query.endsWith('\n[Latest request]\n' + latest));
	assert.equal(Array.from(query).length, QUERY_TEXT_MAX_CODE_POINTS);
	assert.equal(normalizeAskRequest({ query: { text: query } }).query.text, query);
});

test('at the request limit the current question is submitted on its own', () => {
	const latest = '问'.repeat(QUERY_TEXT_MAX_CODE_POINTS);
	const previous = rememberAskTurn('原问题', '原回答');
	assert.equal(composeAskFollowup(latest, previous), latest);
});
