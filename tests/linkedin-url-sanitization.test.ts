import { describe, test, expect } from 'vitest';
import { LinkedInExtractor } from '../src/extractors/linkedin';

const makeImg = (src: string, alt = '') => ({
	getAttribute: (name: string) => {
		if (name === 'src') return src;
		if (name === 'alt') return alt;
		return null;
	},
});

const makeVideo = (poster: string) => ({
	getAttribute: (name: string) => name === 'poster' ? poster : null,
});

describe('LinkedInExtractor media URL sanitization', () => {
	test('extractImages skips dangerous image URLs while keeping safe ones', () => {
		const imgs = [
			makeImg('javascript:alert(1)', 'Bad'),
			makeImg('data:text/html,<script>alert(1)</script>', 'Bad data'),
			makeImg('https://media.licdn.com/photo.jpg', 'Good'),
		];
		const postArticle = {
			querySelectorAll: () => imgs,
			querySelector: () => null,
		};
		const doc = { querySelector: () => postArticle } as unknown as Document;

		const extractor = new LinkedInExtractor(doc, 'https://www.linkedin.com/posts/test');
		expect((extractor as any).extractImages()).toBe('<img src="https://media.licdn.com/photo.jpg" alt="Good" />');
	});

	test('extractVideo returns empty string for dangerous or empty poster URLs', () => {
		for (const poster of ['', 'javascript:alert(1)', 'data:text/html,hi']) {
			const postArticle = {
				querySelector: () => makeVideo(poster),
				querySelectorAll: () => [],
			};
			const doc = { querySelector: () => postArticle } as unknown as Document;
			const extractor = new LinkedInExtractor(doc, 'https://www.linkedin.com/posts/test');
			expect((extractor as any).extractVideo()).toBe('');
		}
	});

	test('extractVideo keeps safe poster URLs', () => {
		const postArticle = {
			querySelector: () => makeVideo('https://media.licdn.com/thumb.jpg'),
			querySelectorAll: () => [],
		};
		const doc = { querySelector: () => postArticle } as unknown as Document;
		const extractor = new LinkedInExtractor(doc, 'https://www.linkedin.com/posts/test');
		expect((extractor as any).extractVideo()).toBe('<img src="https://media.licdn.com/thumb.jpg" alt="Video thumbnail" />');
	});
});
