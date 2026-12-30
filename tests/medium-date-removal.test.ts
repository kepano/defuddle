import { describe, test, expect } from 'vitest';
import { MediumExtractor } from '../src/extractors/medium';

function makeEl(text: string) {
	let removed = false;
	return {
		textContent: text,
		remove: () => { removed = true; },
		isRemoved: () => removed,
	};
}

function runCleanArticle(items: Array<ReturnType<typeof makeEl>>) {
	const mockArticle = {
		querySelectorAll: (selector: string) => (selector === 'p, span, div' ? items : []),
	} as unknown as Element;
	const mockDoc = {
		querySelector: () => null,
	} as unknown as Document;
	const extractor = new MediumExtractor(mockDoc, 'https://medium.com/@author/post');
	(extractor as any).cleanArticle(mockArticle);
}

describe('MediumExtractor.cleanArticle date badge removal', () => {
	test('keeps short prose paragraphs that start with a date', () => {
		const prose = makeEl('Jan 1, 2025 was a great day');
		const labeled = makeEl('Mar 12, 2026: Hello!');
		runCleanArticle([prose, labeled]);
		expect(prose.isRemoved()).toBe(false);
		expect(labeled.isRemoved()).toBe(false);
	});

	test('removes standalone date badges and date + middle-dot metadata', () => {
		const dateOnly = makeEl('Jan 1, 2025');
		const dateWithMeta = makeEl('Jan 1, 2025 · 5 min read');
		runCleanArticle([dateOnly, dateWithMeta]);
		expect(dateOnly.isRemoved()).toBe(true);
		expect(dateWithMeta.isRemoved()).toBe(true);
	});
});
