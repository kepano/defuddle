import { describe, test, expect } from 'vitest';
import { BlueskyExtractor } from '../src/extractors/bluesky';

function getPermalink(href: string, pageUrl = 'https://bsky.app/profile/alice.bsky.social/post/123'): string {
	const mockDoc = {
		querySelector: () => null,
	} as unknown as Document;
	const extractor = new BlueskyExtractor(mockDoc, pageUrl);
	const mockItem = {
		querySelector: (selector: string) =>
			selector === 'a[href*="/post/"]'
				? { getAttribute: (name: string) => (name === 'href' ? href : null) }
				: null,
	} as unknown as Element;
	return (extractor as any).getPermalink(mockItem);
}

describe('BlueskyExtractor.getPermalink', () => {
	test('resolves root-relative paths against bsky.app', () => {
		expect(getPermalink('/profile/bob.bsky.social/post/456')).toBe(
			'https://bsky.app/profile/bob.bsky.social/post/456'
		);
	});

	test('resolves protocol-relative URLs without doubling the host', () => {
		expect(getPermalink('//bsky.app/profile/bob.bsky.social/post/456')).toBe(
			'https://bsky.app/profile/bob.bsky.social/post/456'
		);
	});

	test('resolves relative paths without a leading slash against the page URL', () => {
		expect(getPermalink('bob.bsky.social/post/456', 'https://bsky.app/profile/')).toBe(
			'https://bsky.app/profile/bob.bsky.social/post/456'
		);
	});

	test('preserves absolute https URLs', () => {
		expect(getPermalink('https://bsky.app/profile/bob.bsky.social/post/456')).toBe(
			'https://bsky.app/profile/bob.bsky.social/post/456'
		);
	});

	test('returns empty string for empty href', () => {
		expect(getPermalink('')).toBe('');
	});
});
