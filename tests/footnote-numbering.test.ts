import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index';
import { standardizeFootnotes } from '../src/elements/footnotes';
import { createMarkdownContent } from '../src/markdown';
import { parseDocument } from './helpers';

function footnoteMarkdown(body: string): string {
	const doc = parseDocument(`<html><body><article>${body}</article></body></html>`, 'https://example.com/post');
	const article = doc.querySelector('article')!;
	standardizeFootnotes(article);
	return createMarkdownContent(article.outerHTML, 'https://example.com/post');
}

describe('Footnote numbering across styles', () => {
	test('keeps an inline sidenote next to a footnote list', () => {
		const markdown = footnoteMarkdown(`
			<p>Side<span class="sidenote-container"><span class="sidenote">Sidenote text</span></span> and list<sup id="fnref:1"><a href="#fn:1">1</a></sup>.</p>
			<div class="footnotes"><ol><li id="fn:1"><p>List text <a href="#fnref:1">↩</a></p></li></ol></div>
		`);

		expect(markdown).toBe('Side[^1] and list[^2].\n\n[^1]: Sidenote text\n\n[^2]: List text');
	});

	test('keeps every list footnote next to a hidden aside footnote', () => {
		const markdown = footnoteMarkdown(`
			<p>A<span data-definition="note-a"><a href="#">*</a></span> B<sup id="fnref:b"><a href="#fn:b">1</a></sup> C<sup id="fnref:c"><a href="#fn:c">2</a></sup>.</p>
			<aside id="note-a" style="display:none">Aside text</aside>
			<div class="footnotes"><ol><li id="fn:b"><p>Note B</p></li><li id="fn:c"><p>Note C</p></li></ol></div>
		`);

		expect(markdown).toBe('A[^1] B[^2] C[^3].\n\n[^1]: Aside text\n\n[^2]: Note B\n\n[^3]: Note C');
	});

	test('collects a footnote once when two collectors find it', () => {
		const markdown = footnoteMarkdown(`
			<p>Text<sup id="fnref:1"><a href="#fn:1">1</a></sup>.</p>
			<div class="footnotes"><aside><ol start="1"><li id="fn:1">Only note</li></ol></aside></div>
		`);

		expect(markdown).toBe('Text[^1].\n\n[^1]: Only note');
	});

	test('pairs span.footnote-marker[data-id] with div.footnote#footnote-X', () => {
		const markdown = footnoteMarkdown(`
			<p>Our attention span rivals that of a sidewalk pigeon.<span data-id="24d03712-6f3b-497a-82d8-779044674703" class="footnote-marker">1</span></p>
			<div id="footnote-24d03712-6f3b-497a-82d8-779044674703" class="wp-block-perell-footnote footnote">
				<span class="footnote-marker">1</span>
				<p class="wp-block-paragraph">Our culture of abundance may explain this.</p>
			</div>
			<p>Another point.<span data-id="a1b2c3d4-0000-1111-2222-333344445555" class="footnote-marker">2</span></p>
			<div id="footnote-a1b2c3d4-0000-1111-2222-333344445555" class="wp-block-perell-footnote footnote">
				<span class="footnote-marker">2</span>
				<p class="wp-block-paragraph">Second note content.</p>
			</div>
		`);

		expect(markdown).toBe(
			'Our attention span rivals that of a sidewalk pigeon.[^1]\n\nAnother point.[^2]\n\n[^1]: Our culture of abundance may explain this.\n\n[^2]: Second note content.'
		);
	});

	test('extracts span.footnote-marker + div.footnote through full Defuddle parse', () => {
		const doc = parseDocument(`
			<html>
			<head><title>Essay</title></head>
			<body>
				<article>
					<p>First paragraph with enough prose to be selected as main content.<span data-id="24d03712-6f3b-497a-82d8-779044674703" class="footnote-marker">1</span></p>
					<div id="footnote-24d03712-6f3b-497a-82d8-779044674703" class="wp-block-perell-footnote footnote">
						<span class="footnote-marker">1</span>
						<p class="wp-block-paragraph">Our culture of abundance may explain this.</p>
					</div>
				</article>
			</body>
			</html>
		`, 'https://perell.com/essay/example/');

		const result = new Defuddle(doc, { url: 'https://perell.com/essay/example/' }).parse();
		const markdown = createMarkdownContent(result.content, 'https://perell.com/essay/example/');
		expect(markdown).toContain('selected as main content.[^1]');
		expect(markdown).toContain('[^1]: Our culture of abundance may explain this.');
		expect(markdown).not.toContain('footnote-marker');
	});
});
