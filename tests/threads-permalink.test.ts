import { describe, test, expect } from 'vitest';
import { ThreadsExtractor } from '../src/extractors/threads';

function getPermalink(href: string, pageUrl = 'https://www.threads.com/@alice/post/123'): string {
	const mockDoc = {
		querySelector: () => null,
		querySelectorAll: () => [],
	} as unknown as Document;
	const extractor = new ThreadsExtractor(mockDoc, pageUrl);
	const mockContainer = {
		querySelector: (selector: string) =>
			selector === 'a[href*="/post/"]'
				? { getAttribute: (name: string) => (name === 'href' ? href : null) }
				: null,
	} as unknown as Element;
	return (extractor as any).getPermalink(mockContainer);
}

describe('ThreadsExtractor.getPermalink', () => {
	test('resolves root-relative paths against threads.com', () => {
		expect(getPermalink('/@bob/post/456')).toBe(
			'https://www.threads.com/@bob/post/456'
		);
	});

	test('resolves protocol-relative URLs without doubling the host', () => {
		expect(getPermalink('//www.threads.com/@bob/post/456')).toBe(
			'https://www.threads.com/@bob/post/456'
		);
	});

	test('resolves relative paths without a leading slash against the page URL', () => {
		expect(getPermalink('post/456', 'https://www.threads.com/@bob/')).toBe(
			'https://www.threads.com/@bob/post/456'
		);
	});

	test('preserves absolute https URLs', () => {
		expect(getPermalink('https://www.threads.com/@bob/post/456')).toBe(
			'https://www.threads.com/@bob/post/456'
		);
	});

	test('returns empty string for empty href', () => {
		expect(getPermalink('')).toBe('');
	});
});
