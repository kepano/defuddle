import { describe, test, expect } from 'vitest';
import { SubstackExtractor } from '../src/extractors/substack';

function makeExtractor(ogImage: string | null, imgAttrs: Record<string, string> = {}) {
	const mockImg = {
		getAttribute: (name: string) => imgAttrs[name] ?? null,
	};
	const mockNoteImage = {
		getAttribute: () => 'imageGrid',
		querySelector: (selector: string) => (selector === 'img' ? mockImg : null),
	};
	const mockNoteText = {
		outerHTML: '<div class="ProseMirror FeedProseMirror"><p>Hello</p></div>',
		closest: () => ({ nextElementSibling: mockNoteImage }),
	};
	const mockDoc = {
		querySelector: (selector: string) => {
			if (selector === 'div.ProseMirror.FeedProseMirror') return mockNoteText;
			if (selector === 'meta[property="og:image"]' && ogImage !== null) {
				return { getAttribute: (name: string) => (name === 'content' ? ogImage : null) };
			}
			return null;
		},
		querySelectorAll: () => [],
	} as unknown as Document;

	return new SubstackExtractor(mockDoc, 'https://example.substack.com/note/c-123');
}

describe('SubstackExtractor image URL sanitization', () => {
	test('falls back to safe note image when og:image uses a dangerous scheme', () => {
		const extractor = makeExtractor('javascript:alert(1)', {
			src: 'https://substackcdn.com/image/fetch/note.jpg',
		});
		expect((extractor as any).buildImageHtml()).toBe(
			'<img src="https://substackcdn.com/image/fetch/note.jpg" alt="" />'
		);
	});

	test('drops note image when src or srcset uses a dangerous scheme', () => {
		const extractor = makeExtractor(null, {
			src: 'javascript:alert(2)',
			srcset: 'data:text/html,<script>alert(1)</script> 800w',
		});
		expect((extractor as any).buildImageHtml()).toBe('');
	});

	test('keeps safe https og:image URLs', () => {
		const extractor = makeExtractor('https://substackcdn.com/image/fetch/og.jpg');
		expect((extractor as any).buildImageHtml()).toBe(
			'<img src="https://substackcdn.com/image/fetch/og.jpg" alt="" />'
		);
	});
});
