import { describe, test, expect } from 'vitest';
import { MastodonExtractor } from '../src/extractors/mastodon';

const makeDoc = (): Document => ({
	querySelector: () => null,
	querySelectorAll: () => [],
} as unknown as Document);

const makeWrapper = (href: string): Element => ({
	querySelector: (selector: string) =>
		selector === 'a.status__relative-time[href]'
			? { getAttribute: () => href }
			: null,
} as unknown as Element);

const getPermalink = (href: string, baseUrl = 'https://mastodon.social/@user/123'): string => {
	const extractor = new MastodonExtractor(makeDoc(), baseUrl);
	return (extractor as any).getReplyPermalink(makeWrapper(href));
};

describe('MastodonExtractor reply permalink resolution', () => {
	test('resolves root-relative href against instance origin', () => {
		expect(getPermalink('/@other/456')).toBe('https://mastodon.social/@other/456');
	});

	test('preserves absolute href', () => {
		expect(getPermalink('https://hachyderm.io/@other/456')).toBe('https://hachyderm.io/@other/456');
	});

	test('resolves protocol-relative href cleanly', () => {
		expect(getPermalink('//hachyderm.io/@other/456')).toBe('https://hachyderm.io/@other/456');
	});

	test('resolves relative path and fragment href against status URL', () => {
		expect(getPermalink('456', 'https://mastodon.social/@user/')).toBe('https://mastodon.social/@user/456');
		expect(getPermalink('#reply', 'https://mastodon.social/@user/123')).toBe('https://mastodon.social/@user/123#reply');
	});

	test('returns raw href when base URL is invalid', () => {
		expect(getPermalink('/@other/456', 'not a url')).toBe('/@other/456');
	});
});
