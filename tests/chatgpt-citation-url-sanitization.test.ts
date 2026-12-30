import { describe, test, expect } from 'vitest';
import { ChatGPTExtractor } from '../src/extractors/chatgpt';

function makeExtractorWithHtml(html: string) {
	const mockTurn = {
		querySelector: (selector: string) => {
			if (selector === 'h4.sr-only, h5.sr-only, h6.sr-only') return { textContent: 'ChatGPT:' };
			return null;
		},
		querySelectorAll: () => [],
		innerHTML: html,
	};
	const mockTurns = Object.assign([mockTurn], {
		item: (i: number) => (i === 0 ? mockTurn : null),
	});
	const mockDoc = {
		title: 'Test Chat',
		querySelectorAll: (selector: string) =>
			selector === '[data-testid^="conversation-turn-"]' ? mockTurns : [],
		createElement: () => ({
			innerHTML: '',
			appendChild: function (node: any) { this.innerHTML = node; },
			querySelectorAll: () => [],
		}),
	} as unknown as Document;

	return new ChatGPTExtractor(mockDoc, 'https://chatgpt.com/c/123');
}

describe('ChatGPTExtractor citation URL sanitization', () => {
	test('skips dangerous citation URLs instead of emitting unsafe footnote links', () => {
		const html = '<span><a href="javascript:alert(1)" target="_blank" rel="noopener">x</a></span>';
		const extractor = makeExtractorWithHtml(html);
		(extractor as any).extractMessages();
		expect((extractor as any).getFootnotes()).toEqual([]);
	});

	test('keeps safe https citation URLs as footnotes', () => {
		const html = '<span><a href="https://example.com/article" target="_blank" rel="noopener">example</a></span>';
		const extractor = makeExtractorWithHtml(html);
		(extractor as any).extractMessages();
		expect((extractor as any).getFootnotes().length).toBe(1);
		expect((extractor as any).getFootnotes()[0].url).toBe('https://example.com/article');
	});
});
