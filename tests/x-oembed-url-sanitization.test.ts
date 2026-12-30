import { describe, test, expect } from 'vitest';
import { XOembedExtractor } from '../src/extractors/x-oembed';

function makeExtractor() {
	const mockDoc = {
		querySelector: () => null,
		querySelectorAll: () => [],
	} as unknown as Document;
	return new XOembedExtractor(mockDoc, 'https://x.com/alice/status/123456789');
}

describe('XOembedExtractor URL sanitization', () => {
	test('omits dangerous cover image URL in renderArticle()', () => {
		const extractor = makeExtractor();
		const html = (extractor as any).renderArticle(
			[],
			[],
			{ media_info: { original_img_url: 'javascript:alert(1)' } },
			[]
		);
		expect(html).not.toContain('javascript:');
	});

	test('skips dangerous LINK entity and url data in renderInlineContent()', () => {
		const extractor = makeExtractor();
		const html = (extractor as any).renderInlineContent(
			{
				text: 'click and visit',
				inlineStyleRanges: [],
				entityRanges: [{ key: 0, offset: 0, length: 5 }],
				data: { urls: [{ text: 'javascript:alert(2)', fromIndex: 10, toIndex: 15 }] },
			},
			[{ key: '0', value: { type: 'LINK', data: { url: 'javascript:alert(1)' } } }]
		);
		expect(html).not.toContain('javascript:');
		expect(html).toBe('click and visit');
	});

	test('preserves safe https LINK entity URLs', () => {
		const extractor = makeExtractor();
		const html = (extractor as any).renderInlineContent(
			{
				text: 'docs',
				inlineStyleRanges: [],
				entityRanges: [{ key: 0, offset: 0, length: 4 }],
			},
			[{ key: '0', value: { type: 'LINK', data: { url: 'https://example.com/docs' } } }]
		);
		expect(html).toBe('<a href="https://example.com/docs">docs</a>');
	});
});
