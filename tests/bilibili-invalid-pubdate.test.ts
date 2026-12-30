import { describe, test, expect } from 'vitest';
import { BilibiliExtractor } from '../src/extractors/bilibili';

function buildResultWithPubdate(pubdate: unknown) {
	const mockDoc = {
		title: 'Sample Video',
		querySelector: () => null,
		querySelectorAll: () => [],
	} as unknown as Document;
	const extractor = new BilibiliExtractor(mockDoc, 'https://www.bilibili.com/video/BV1xx411c7mD');
	return (extractor as any).buildResult(undefined, {
		title: 'Sample Video',
		pubdate,
	});
}

describe('BilibiliExtractor pubdate handling', () => {
	test('returns empty published string instead of throwing on invalid or out-of-range pubdate', () => {
		expect(buildResultWithPubdate('not-a-timestamp').variables?.published).toBe('');
		expect(buildResultWithPubdate(1e16).variables?.published).toBe('');
	});

	test('formats valid Unix timestamp in seconds as ISO string', () => {
		expect(buildResultWithPubdate(1700000000).variables?.published).toBe('2023-11-14T22:13:20.000Z');
	});
});
