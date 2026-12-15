import { describe, test, expect } from 'vitest';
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

	test('numbers Word export footnotes from 1 when body refs carry named anchors', () => {
		const markdown = footnoteMarkdown(`
			<div class="document">
				<p>First paragraph.<a name="_ftnref1" href="#_ftn1">[1]</a></p>
				<p>Second paragraph.<a name="_ftnref2" href="#_ftn2">[2]</a></p>
				<div>
					<hr />
					<div><p class="MsoFootnoteText"><a name="_ftn1" href="#_ftnref1">[1]</a>&nbsp;First note.</p></div>
					<div><p class="MsoFootnoteText"><a name="_ftn2" href="#_ftnref2">[2]</a>&nbsp;Second note.</p></div>
				</div>
			</div>
		`);

		expect(markdown).toBe('First paragraph.[^1]\n\nSecond paragraph.[^2]\n\n[^1]: First note.\n\n[^2]: Second note.');
	});

	test('picks the validated inner footnote container when body refs also carry named anchors', () => {
		const markdown = footnoteMarkdown(`
			<div class="wrapper">
				<p>Alpha.<a name="ref1" href="#note1">[1]</a></p>
				<p>Beta.<a name="ref2" href="#note2">[2]</a></p>
				<div class="notes">
					<p><a name="note1" href="#ref1">[1]</a> First generic note.</p>
					<p><a name="note2" href="#ref2">[2]</a> Second generic note.</p>
				</div>
			</div>
		`);

		expect(markdown).toBe('Alpha.[^1]\n\nBeta.[^2]\n\n[^1]: First generic note.\n\n[^2]: Second generic note.');
	});

	test('does not collect non-footnote cross-references when generic validation fails', () => {
		const markdown = footnoteMarkdown(`
			<div class="section">
				<p id="eq1">Equation one.</p>
				<p id="eq2">Equation two.</p>
			</div>
			<p>See <a href="#eq1">(1)</a>, <a href="#eq2">(2)</a>, <a href="#eq3">(3)</a>, <a href="#eq4">(4)</a>.</p>
			<p id="eq3">Equation three.</p>
			<p id="eq4">Equation four.</p>
		`);

		expect(markdown).not.toContain('[^1]');
		expect(markdown).toContain('Equation one.');
		expect(markdown).toContain('Equation two.');
	});
});
