import { describe, test, expect } from 'vitest';
import { HackerNewsExtractor } from '../src/extractors/hackernews';

const makeDoc = (href: string): Document => {
	const link = { getAttribute: (name: string) => name === 'href' ? href : null };
	const titleRow = { querySelector: (selector: string) => selector === '.titleline a' ? link : null };
	const mainPost = {
		querySelector: (selector: string) => {
			if (selector === 'tr.athing') return titleRow;
			return null;
		},
	};
	return {
		querySelector: (selector: string) => selector === '.fatitem' ? mainPost : null,
		querySelectorAll: () => [],
	} as unknown as Document;
};

const getPostContent = (href: string): string => {
	const extractor = new HackerNewsExtractor(makeDoc(href), 'https://news.ycombinator.com/item?id=123');
	return (extractor as any).getPostContent();
};

describe('HackerNewsExtractor.getPostContent URL escaping and sanitization', () => {
	test('escapes HTML special characters in story URLs', () => {
		const url = 'https://example.com/page?a=1&b=2" onclick="alert(1)';
		const html = getPostContent(url);
		expect(html).toBe(
			'<p><a href="https://example.com/page?a=1&amp;b=2&quot; onclick=&quot;alert(1)" target="_blank">https://example.com/page?a=1&amp;b=2&quot; onclick=&quot;alert(1)</a></p>'
		);
	});

	test('drops dangerous URL schemes from story link', () => {
		expect(getPostContent('javascript:alert(1)')).toBe('');
		expect(getPostContent('data:text/html,<script>alert(1)</script>')).toBe('');
	});

	test('keeps normal https story URLs intact', () => {
		expect(getPostContent('https://news.ycombinator.com/')).toBe(
			'<p><a href="https://news.ycombinator.com/" target="_blank">https://news.ycombinator.com/</a></p>'
		);
	});
});
