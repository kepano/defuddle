import { describe, test, expect } from 'vitest';
import { ExtractorRegistry } from '../src/extractor-registry';

function createStubDocument(selectors: string[] = []): Document {
	const matched = new Set(selectors);
	return {
		querySelector: (selector: string) => (matched.has(selector) ? {} : null),
		querySelectorAll: () => [],
		getElementById: () => null,
		body: null,
		title: '',
		documentElement: { outerHTML: '' },
	} as unknown as Document;
}

describe('ExtractorRegistry host matching', () => {
	test('does not match unrelated hosts containing extractor domains as substrings', () => {
		const doc = createStubDocument(['meta[name="octolytics-url"]', '[data-testid="issue-title"]']);

		expect(ExtractorRegistry.findExtractor(doc, 'https://notyoutube.com/article')).toBeNull();
		expect(ExtractorRegistry.findExtractor(doc, 'https://notyoutube.com/watch?v=abc')).toBeNull();
		expect(ExtractorRegistry.findExtractor(doc, 'https://notyoutu.be/abc')).toBeNull();
		expect(ExtractorRegistry.findExtractor(doc, 'https://example.com/?ref=youtu.be/abc')).toBeNull();
		expect(ExtractorRegistry.findExtractor(doc, 'https://my-github.com/org/repo/issues/1')).toBeNull();
		expect(ExtractorRegistry.findExtractor(doc, 'https://github.com.example.com/org/repo/issues/1')).toBeNull();
		expect(ExtractorRegistry.findExtractor(doc, 'https://dropbox.com/blog/post')).toBeNull();
		expect(ExtractorRegistry.findExtractor(doc, 'https://xbox.com/en-US/games')).toBeNull();
	});

	test('matches exact hosts and subdomains case-insensitively', () => {
		const doc = createStubDocument(['meta[name="octolytics-url"]', '[data-testid="issue-title"]']);

		expect(ExtractorRegistry.findExtractor(doc, 'https://youtube.com/watch?v=abc')?.constructor.name).toBe('YoutubeExtractor');
		expect(ExtractorRegistry.findExtractor(doc, 'https://www.youtube.com/watch?v=abc')?.constructor.name).toBe('YoutubeExtractor');
		expect(ExtractorRegistry.findExtractor(doc, 'https://m.youtube.com/watch?v=abc')?.constructor.name).toBe('YoutubeExtractor');
		expect(ExtractorRegistry.findExtractor(doc, 'https://YOUTUBE.COM/watch?v=abc')?.constructor.name).toBe('YoutubeExtractor');
		expect(ExtractorRegistry.findExtractor(doc, 'https://youtu.be/abc')?.constructor.name).toBe('YoutubeExtractor');
		expect(ExtractorRegistry.findExtractor(doc, 'https://github.com/owner/repo/issues/1')?.constructor.name).toBe('GitHubExtractor');
		expect(ExtractorRegistry.findExtractor(doc, 'https://www.github.com/owner/repo/issues/1')?.constructor.name).toBe('GitHubExtractor');
	});
});
