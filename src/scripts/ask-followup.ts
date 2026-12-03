import { QUERY_TEXT_MAX_CODE_POINTS } from '../../shared/public-ask-contract.ts';

export type AskTurn = { question: string; answer: string };

const prefix = 'Answer only the latest request.\n[Previous question] ';
const answerLabel = '\n[Previous answer] ';
const latestLabel = '\n[Latest request]\n';
const oneLine = (value: string) => value.trim().replace(/\s+/g, ' ');

function clip(value: string, limit: number) {
	if (limit <= 0) return '';
	const characters = Array.from(value);
	return characters.length > limit ? characters.slice(0, limit - 1).join('') + '…' : value;
}

export function rememberAskTurn(question: string, answer: string): AskTurn {
	const plainAnswer = answer
		.replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
		.replace(/https?:\/\/[^\s)>\]]+/g, '');
	// Preserve the order of a shortlist so follow-ups like "the second one" have a reference.
	const items = plainAnswer.split('\n').map(oneLine).filter((line) => /^(?:[-*+]|\d+[.)]) /.test(line));
	const excerpt = items.length > 1
		? items.slice(0, 5).map((item) => clip(item, 55)).join(' ')
		: oneLine(plainAnswer);
	return { question: clip(oneLine(question), 140), answer: clip(excerpt, 280) };
}

export function composeAskFollowup(question: string, previous: AskTurn): string {
	const latest = question.trim();
	const budget = QUERY_TEXT_MAX_CODE_POINTS - Array.from(prefix + answerLabel + latestLabel + latest).length;
	const minQuestion = Math.min(Array.from(previous.question).length, 20);
	const minAnswer = Math.min(Array.from(previous.answer).length, 36);
	if (budget < minQuestion + minAnswer) return latest;

	const questionLimit = Math.max(minQuestion, Math.min(Math.floor(budget / 3), budget - minAnswer));
	const earlierQuestion = clip(previous.question, questionLimit);
	const earlierAnswer = clip(previous.answer, budget - Array.from(earlierQuestion).length);
	return prefix + earlierQuestion + answerLabel + earlierAnswer + latestLabel + latest;
}
