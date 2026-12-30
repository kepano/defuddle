import { describe, test, expect } from 'vitest';
import { DiscourseExtractor } from '../src/extractors/discourse';

const makeDoc = (href: string): Document => ({
	querySelector: (selector: string) =>
		selector === 'meta[name="generator"]'
			? { getAttribute: () => 'Discourse 3.4.0' }
			: null,
} as unknown as Document);

const makePost = (href: string): Element => ({
	querySelector: (selector: string) =>
		selector === 'a.post-date[href]'
			? { getAttribute: () => href }
			: null,
} as unknown as Element);

const getPermalink = (href: string, baseUrl = 'https://meta.discourse.org/t/example/123'): string => {
	const extractor = new DiscourseExtractor(makeDoc(href), baseUrl);
	return (extractor as any).getPostPermalink(makePost(href));
};

describe('Discourse post permalink resolution', () => {
	test('resolves root-relative href against base URL', () => {
		expect(getPermalink('/t/example/123/2')).toBe('https://meta.discourse.org/t/example/123/2');
	});

	test('preserves absolute href without duplicating origin', () => {
		expect(getPermalink('https://meta.discourse.org/t/example/123/2')).toBe(
			'https://meta.discourse.org/t/example/123/2'
		);
	});

	test('resolves protocol-relative href cleanly', () => {
		expect(getPermalink('//meta.discourse.org/t/example/123/2')).toBe(
			'https://meta.discourse.org/t/example/123/2'
		);
	});

	test('resolves relative path and fragment href against topic URL', () => {
		expect(getPermalink('2', 'https://meta.discourse.org/t/example/123/')).toBe(
			'https://meta.discourse.org/t/example/123/2'
		);
		expect(getPermalink('#post_2', 'https://meta.discourse.org/t/example/123')).toBe(
			'https://meta.discourse.org/t/example/123#post_2'
		);
	});

	test('returns raw href when base URL is invalid', () => {
		expect(getPermalink('/t/example/123/2', 'not a url')).toBe('/t/example/123/2');
	});
});
