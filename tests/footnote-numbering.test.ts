import { describe, test, expect } from 'vitest';
import { Defuddle } from '../src/node';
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

	test('keeps a paragraph whose only citation repeats an earlier one before a wrapped See also heading', async () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Sample Topic - Encyclopedia</title></head>
<body>
<main id="content">
	<div id="mw-content-text">
		<div class="mw-parser-output">
			<p>The sample topic has been studied across several decades by independent research teams working on theoretical foundations and practical evaluation methods in laboratory settings.</p>
			<p>Subsequent surveys documented how the underlying principles scale across larger domains when careful calibration and validation procedures are applied consistently throughout each study.</p>
			<div class="mw-heading mw-heading2"><h2 id="Applications">Applications</h2></div>
			<p>Recent work extended the method to modeling dynamic networks under resource constraints.<sup id="cite_ref-Author2020_1-0" class="reference"><a href="#cite_note-Author2020-1"><span class="cite-bracket">[</span>1<span class="cite-bracket">]</span></a></sup></p>
			<p>In particular, this approach remains effective when standard estimators fail to converge.<sup id="cite_ref-Author2020_1-1" class="reference"><a href="#cite_note-Author2020-1"><span class="cite-bracket">[</span>1<span class="cite-bracket">]</span></a></sup></p>
			<div class="mw-heading mw-heading2"><h2 id="See_also">See also</h2></div>
			<ul>
				<li><a href="/wiki/Related_A">Related A</a></li>
				<li><a href="/wiki/Related_B">Related B</a></li>
			</ul>
			<div class="mw-heading mw-heading2"><h2 id="References">References</h2></div>
			<div class="reflist">
				<ol class="references">
					<li id="cite_note-Author2020-1"><span class="mw-cite-backlink">^ <a href="#cite_ref-Author2020_1-0"><sup>a</sup></a> <a href="#cite_ref-Author2020_1-1"><sup>b</sup></a></span> <span class="reference-text">Author, A. (2020). "Modeling dynamic networks." <i>Example Journal</i>.</span></li>
				</ol>
			</div>
		</div>
	</div>
</main>
</body>
</html>`;

		const url = 'https://example.org/wiki/Sample_Topic';
		const result = await Defuddle(parseDocument(html, url), url, { separateMarkdown: true });

		expect(result.contentMarkdown).toContain('Recent work extended the method to modeling dynamic networks under resource constraints.[^1]');
		expect(result.contentMarkdown).toContain('In particular, this approach remains effective when standard estimators fail to converge.[^1]');
		expect(result.contentMarkdown).toContain('[^1]: Author, A. (2020). "Modeling dynamic networks." *Example Journal*.');
		expect(result.contentMarkdown).not.toContain('See also');
	});
});
