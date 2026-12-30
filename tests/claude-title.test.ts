import { describe, test, expect } from 'vitest';
import { ClaudeExtractor } from '../src/extractors/claude';

const makeArticle = (testId: string | null, text: string): Element => ({
	hasAttribute: (name: string) => name === 'data-testid' && testId !== null,
	getAttribute: (name: string) => name === 'data-testid' ? testId : null,
	textContent: text,
	querySelector: () => null,
	classList: { contains: () => false },
} as unknown as Element);

const makeNodeList = (items: Element[]): NodeListOf<Element> => {
	const list: any = [...items];
	list.item = (index: number) => items[index] ?? null;
	return list as NodeListOf<Element>;
};

const getTitle = (articles: Element[], docTitle = 'Claude'): string => {
	const doc = {
		title: docTitle,
		querySelector: () => null,
		querySelectorAll: () => makeNodeList(articles),
	} as unknown as Document;

	const extractor = new ClaudeExtractor(doc, 'https://claude.ai/chat/123');
	return (extractor as any).getTitle();
};

describe('ClaudeExtractor.getTitle fallback', () => {
	test('uses the first user message when it is matched directly in articles', () => {
		const articles = [
			makeArticle('user-message', 'How do I parse HTML safely in TypeScript?'),
		];
		expect(getTitle(articles)).toBe('How do I parse HTML safely in TypeScript?');
	});

	test('truncates long first user messages to 50 characters plus ellipsis', () => {
		const longText = 'This is a very long question about parsing documents cleanly in TypeScript.';
		const articles = [makeArticle('user-message', longText)];
		expect(getTitle(articles)).toBe(`${longText.slice(0, 50)}...`);
	});

	test('finds the first user message even when an earlier article is an assistant message', () => {
		const articles = [
			makeArticle(null, 'Greeting from Claude'),
			makeArticle('user-message', 'Explain URL resolution'),
		];
		expect(getTitle(articles)).toBe('Explain URL resolution');
	});

	test('preserves page title when not generic Claude', () => {
		const articles = [makeArticle('user-message', 'Ignored prompt')];
		expect(getTitle(articles, 'My Chat - Claude')).toBe('My Chat');
	});
});
