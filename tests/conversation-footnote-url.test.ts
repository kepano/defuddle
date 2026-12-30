import { describe, expect, it } from 'vitest';
import { ConversationExtractor } from '../src/extractors/_conversation';
import type { ConversationMessage, ConversationMetadata, Footnote } from '../src/types/extractors';

class TestConversationExtractor extends ConversationExtractor {
	canExtract(): boolean {
		return true;
	}

	protected extractMessages(): ConversationMessage[] {
		return [{ author: 'Assistant', content: 'Hello world' }];
	}

	protected getMetadata(): ConversationMetadata {
		return { title: 'Test', site: 'TestSite', url: 'https://example.com' };
	}

	public renderHtml(messages: ConversationMessage[], footnotes: Footnote[]): string {
		return this.createContentHtml(messages, footnotes);
	}
}

describe('ConversationExtractor footnote URL sanitization', () => {
	const extractor = new TestConversationExtractor({} as Document, 'https://example.com');

	it('preserves safe http/https footnote links', () => {
		const html = extractor.renderHtml(
			[{ author: 'Assistant', content: 'See reference' }],
			[{ url: 'https://example.com/ref?a=1&b=2', text: 'Example Ref' }]
		);

		expect(html).toContain('<a href="https://example.com/ref?a=1&amp;b=2" target="_blank">Example Ref</a>');
		expect(html).toContain('class="footnote-backref"');
	});

	it('strips javascript: URLs from footnote links while preserving text', () => {
		const html = extractor.renderHtml(
			[{ author: 'Assistant', content: 'See reference' }],
			[{ url: 'javascript:alert(1)', text: 'Malicious Ref' }]
		);

		expect(html).not.toContain('javascript:');
		expect(html).not.toContain('target="_blank"');
		expect(html).toContain('Malicious Ref');
		expect(html).toContain('class="footnote-backref"');
	});

	it('strips data: and blob: URLs from footnote links', () => {
		const html = extractor.renderHtml(
			[{ author: 'Assistant', content: 'See references' }],
			[
				{ url: 'data:text/html,<script>alert(1)</script>', text: 'Data Ref' },
				{ url: 'data:image/svg+xml,<svg onload=alert(1)>', text: 'SVG Ref' },
				{ url: 'blob:https://example.com/1234', text: 'Blob Ref' },
			]
		);

		expect(html).not.toContain('data:');
		expect(html).not.toContain('blob:');
		expect(html).not.toContain('target="_blank"');
		expect(html).toContain('Data Ref');
		expect(html).toContain('SVG Ref');
		expect(html).toContain('Blob Ref');
	});

	it('allows relative footnote URLs', () => {
		const html = extractor.renderHtml(
			[{ author: 'Assistant', content: 'See reference' }],
			[{ url: '/docs/page#section', text: 'Local Ref' }]
		);

		expect(html).toContain('<a href="/docs/page#section" target="_blank">Local Ref</a>');
	});
});
