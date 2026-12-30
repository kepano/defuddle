import { describe, expect, it } from 'vitest';
import { GrokExtractor } from '../src/extractors/grok';
import type { Footnote } from '../src/types/extractors';

class TestableGrokExtractor extends GrokExtractor {
	public runProcessFootnotes(content: string): string {
		return (this as any).processFootnotes(content);
	}

	public getCollectedFootnotes(): Footnote[] {
		return (this as any).footnotes;
	}

	public renderWithConversation(content: string): string {
		const processed = this.runProcessFootnotes(content);
		return this.createContentHtml(
			[{ author: 'Grok', content: processed }],
			this.getCollectedFootnotes()
		);
	}
}

describe('GrokExtractor footnote rendering', () => {
	it('does not produce nested anchor tags in rendered footnote HTML', () => {
		const extractor = new TestableGrokExtractor({ querySelectorAll: () => [] } as unknown as Document, 'https://grok.com/share/test');
		const html = extractor.renderWithConversation(
			'<p>See <a href="https://www.example.com/docs">the docs</a> for details.</p>'
		);

		const footnotes = extractor.getCollectedFootnotes();
		expect(footnotes).toHaveLength(1);
		expect(footnotes[0].url).toBe('https://www.example.com/docs');
		expect(footnotes[0].text).toBe('example.com');
		expect(footnotes[0].text).not.toContain('<a ');

		expect(html).toContain('<a href="https://www.example.com/docs" target="_blank">example.com</a>');
		expect(html).not.toMatch(/<a\b[^>]*>\s*<a\b/i);
	});

	it('escapes fallback URL text when URL parsing fails without emitting an anchor tag', () => {
		const extractor = new TestableGrokExtractor({ querySelectorAll: () => [] } as unknown as Document, 'https://grok.com/share/test');
		const badUrl = 'https://invalid host/<tag>';
		extractor.runProcessFootnotes(`<p><a href="${badUrl}">link</a></p>`);

		const footnotes = extractor.getCollectedFootnotes();
		expect(footnotes).toHaveLength(1);
		expect(footnotes[0].text).toBe('https://invalid host/&lt;tag&gt;');
		expect(footnotes[0].text).not.toContain('<a ');
	});
});
