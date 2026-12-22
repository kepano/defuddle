import { describe, test, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/node';
import { findContentStart } from '../src/content-boundary';
import { standardizeCallouts } from '../src/elements/callouts';
import { standardizeFootnotes } from '../src/elements/footnotes';
import { removeByContentPattern } from '../src/removals/content-patterns';
import { createMarkdownContent } from '../src/markdown';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';
import { toAsciiLower, toAsciiUpper } from '../src/utils/dom';

const URL_ = 'https://example.com/blog/my-post';
const FILLER = '<p>' + 'Ordinary prose words fill this article body cleanly so extraction never falls back to short-page retries. '.repeat(15) + '</p>';

function parse(domImpl: 'linkedom' | 'jsdom', html: string, url = URL_): Document {
	if (domImpl === 'jsdom') return new JSDOM(html, { url }).window.document as unknown as Document;
	return parseLinkedomHTML(html, url);
}

describe.each(['linkedom', 'jsdom'] as const)('Content patterns and footnotes parity (%s)', domImpl => {
	test('refreshes hash links after inline sidenote insertion so generic footnote detection keeps non-footnote sections', async () => {
		const html = `<!DOCTYPE html><html><head><title>Footnotes</title></head><body><article>
			<p>A<span class="inline-footnote"><span class="footnote">Aside</span></span> B<a href="#x">1</a> C<a href="#y">2</a></p>
			<section>
				<p id="x">First.</p>
				<p id="y">Second.</p>
				<p id="more">Keep this paragraph.</p>
			</section>
			${FILLER}
		</article></body></html>`;

		const result = await Defuddle(parse(domImpl, html), URL_, { separateMarkdown: true });
		expect(result.contentMarkdown).toContain('Keep this paragraph.');
		expect(result.contentMarkdown).toContain('[^1]: Aside');
		expect(result.contentMarkdown).toContain('[^2]: First.');
		expect(result.contentMarkdown).toContain('[^3]: Second.');
	});

	test('keeps pre-content audio when hero header removal detaches contentStart', async () => {
		const html = `<!DOCTYPE html><html><head><title>Interview</title></head><body><article>
			<audio controls src="/interview.mp3"></audio>
			<div>
				<h1>Heading</h1>
				<time>Today</time>
				<p>This first short paragraph has plenty of words.</p>
			</div>
			${FILLER}
		</article></body></html>`;

		const result = await Defuddle(parse(domImpl, html), URL_, { debug: true });
		expect(result.content).toContain('/interview.mp3');
		const patternReasons = (result.debug?.removals || [])
			.filter(r => r.step === 'removeByContentPattern')
			.map(r => r.reason);
		expect(patternReasons).toEqual(['hero header block']);
	});

	test('keeps pre-content read time when an audio widget detaches contentStart', async () => {
		const html = `<!DOCTYPE html><html><head><title>Audio</title></head><body><article>
			<p>5 min read</p>
			<div class="listen-widget">
				<audio src="tts.mp3"></audio>
				<p>Listen to this article narrated by our studio team today.</p>
			</div>
			${FILLER}
		</article></body></html>`;

		const result = await Defuddle(parse(domImpl, html), URL_);
		expect(result.content).toContain('5 min read');
	});

	test('skips inert template contents during content pattern and boundary walks', async () => {
		const boilerplateHtml = `<!DOCTYPE html><html><head><title>Templates</title></head><body><article>
			${FILLER}
			<template><p>Comments</p></template>
			<p>Second half of the article must survive extraction.</p>
		</article></body></html>`;
		const boilerplateRes = await Defuddle(parse(domImpl, boilerplateHtml), URL_, { separateMarkdown: true });
		expect(boilerplateRes.content).toContain('Second half of the article must survive extraction.');

		const relatedHtml = `<!DOCTYPE html><html><head><title>Templates</title></head><body><article>
			<h1>Real Article</h1>
			${FILLER}
			<template><h2>Related Posts</h2><ul><li><a href="/other">Other</a></li></ul></template>
			<p>Important trailing prose stays intact.</p>
		</article></body></html>`;
		const relatedRes = await Defuddle(parse(domImpl, relatedHtml), URL_);
		expect(relatedRes.content).toContain('Important trailing prose stays intact.');

		const boundaryHtml = `<!DOCTYPE html><html><head><title>Boundary</title></head><body><article>
			<p>Here is a sentence with eight ordinary words.<template><span role="dialog">X</span></template></p>
			<p>5 min read</p>
			${FILLER}
		</article></body></html>`;
		const boundaryRes = await Defuddle(parse(domImpl, boundaryHtml), URL_);
		expect(boundaryRes.content).toContain('5 min read');

		const scriptTemplateDoc = parse(domImpl, `<!DOCTYPE html><html><body><article>
			<p>First real prose paragraph with more than seven words here.<template><script>var x = 1;</script></template></p>
			<p>Second real prose paragraph with more than seven words here.</p>
		</article></body></html>`);
		const contentStart = findContentStart(scriptTemplateDoc.querySelector('article')!, '');
		expect(contentStart?.textContent).toContain('First real prose paragraph');

		const calloutDoc = parse(domImpl, `<!DOCTYPE html><html><body><article>
			<template><aside class="callout-tip"><p>Inert</p></aside></template>
		</article></body></html>`);
		const article = calloutDoc.querySelector('article')!;
		standardizeCallouts(article);
		expect(article.innerHTML).not.toContain('data-callout');
	});

	test('does not collect footnotes from removed sidenote columns or detached asides', () => {
		const detachedAsideDoc = parse(domImpl, `<!DOCTYPE html><html><body><article>
			<p>Body text.</p>
			<aside class="sidenotes-column"><ol start="1"><li>Detached note</li></ol></aside>
		</article></body></html>`);
		const detachedArticle = detachedAsideDoc.querySelector('article')!;
		standardizeFootnotes(detachedArticle);
		expect(detachedArticle.querySelector('#footnotes')).toBeNull();

		const columnWithAsideDoc = parse(domImpl, `<!DOCTYPE html><html><body><article>
			<p>Body with ref <a href="#sn1">1</a>.</p>
			<div class="sidenotes-column">
				<div class="sidenote" id="sn1"><span class="sidenote__id">1</span>Real sidenote</div>
				<aside><ol start="2"><li>Removed with column</li></ol></aside>
			</div>
		</article></body></html>`);
		const columnArticle = columnWithAsideDoc.querySelector('article')!;
		standardizeFootnotes(columnArticle);
		expect(columnArticle.querySelectorAll('#footnotes li').length).toBe(1);

		const nestedLatexmlDoc = parse(domImpl, `<!DOCTYPE html><html><body><article>
			<p>Body<sup>1</sup>.</p>
			<aside><ol start="1"><li>Aside note with <span class="ltx_note ltx_role_footnote" id="n1"><span class="ltx_note_mark">a</span><span class="ltx_note_content">Inner LaTeX note</span></span></li></ol></aside>
		</article></body></html>`);
		const latexmlArticle = nestedLatexmlDoc.querySelector('article')!;
		standardizeFootnotes(latexmlArticle);
		expect(latexmlArticle.querySelectorAll('#footnotes li').length).toBe(1);
	});

	test('keeps content moved into the new footnote list when cleaning up source lists', async () => {
		const html = `<!DOCTYPE html><html><head><title>Footnotes</title></head><body><article>
			<p>Body text<sup><a href="#fn1">1</a></sup>.</p>
			<ol class="footnotes"><li id="fn1">A <span id="footnotes">part of note</span></li></ol>
			${FILLER}
		</article></body></html>`;

		const result = await Defuddle(parse(domImpl, html), URL_, { separateMarkdown: true });
		expect(result.contentMarkdown).toContain('[^1]: A part of note');
	});

	test('matches base behavior on nested candidates within a single pass', async () => {
		const pinnedHtml = `<!DOCTYPE html><html><head><title>Pinned</title></head><body><article>
			<div><span>Pinned</span></div>
			${FILLER}
		</article></body></html>`;
		const pinnedRes = await Defuddle(parse(domImpl, pinnedHtml), URL_, { debug: true });
		const pinnedReasons = (pinnedRes.debug?.removals || [])
			.filter(r => r.reason === 'pinned label')
			.map(r => r.reason);
		expect(pinnedReasons).toEqual(['pinned label', 'pinned label']);

		const breadcrumbHtml = `<!DOCTYPE html><html><head><title>Crumb</title></head><body><article>
			<div><a href="/blog">Blog</a></div>
			${FILLER}
		</article></body></html>`;
		const breadcrumbRes = await Defuddle(parse(domImpl, breadcrumbHtml), URL_, { debug: true });
		const breadcrumbReasons = (breadcrumbRes.debug?.removals || [])
			.filter(r => r.reason === 'section breadcrumb')
			.map(r => r.reason);
		expect(breadcrumbReasons).toEqual(['section breadcrumb', 'section breadcrumb']);

		const nestedRelatedDoc = parse(domImpl, `<!DOCTYPE html><html><body><article>
			${FILLER}
			<div class="inline-related">
				<h2>Related Posts</h2>
				<div><h3>Read More</h3></div>
			</div>
			${FILLER}
			<section class="bottom-related">
				<h2>More Articles</h2>
				<ul>
					<li><a href="/a">Understanding browser rendering pipelines and layout engines in detail</a></li>
					<li><a href="/b">How incremental DOM parsers handle malformed HTML documents reliably</a></li>
					<li><a href="/c">Measuring memory usage across server-side JavaScript DOM implementations</a></li>
				</ul>
			</section>
		</article></body></html>`);
		const nestedArticle = nestedRelatedDoc.querySelector('article')!;
		removeByContentPattern(nestedArticle, false, URL_, 'Related', '');
		expect(nestedArticle.innerHTML).toContain('More Articles');
	});
});

describe('Quirks-mode class matching and ASCII case folding', () => {
	test('matches callouts and sidenote columns case-insensitively in quirks mode under JSDOM', async () => {
		const calloutHtml = `<html><head><title>Quirks</title></head><body><article>
			<div class="CALLOUT IS-COLLAPSED" data-callout="note">
				<div class="callout-content" style="display:none">Keep</div>
			</div>
			${FILLER}
		</article></body></html>`;
		const calloutRes = await Defuddle(parse('jsdom', calloutHtml), URL_);
		expect(calloutRes.content).toContain('Keep');

		const standardsHtml = `<!DOCTYPE html><html><head><title>Standards</title></head><body><article>
			<div class="CALLOUT IS-COLLAPSED" data-callout="note">
				<div class="callout-content" style="display:none">Hidden</div>
			</div>
			${FILLER}
		</article></body></html>`;
		const standardsRes = await Defuddle(parse('jsdom', standardsHtml), URL_);
		expect(standardsRes.content).not.toContain('Hidden');

		const sidenoteDoc = parse('jsdom', `<html><body><article>
			<p>Body <a href="#sn1">1</a>.</p>
			<aside class="SIDENOTES-COLUMN"><div class="sidenote" id="sn1"><span class="sidenote__id">1</span>Quirks note</div></aside>
		</article></body></html>`);
		const article = sidenoteDoc.querySelector('article')!;
		standardizeFootnotes(article);
		const md = createMarkdownContent(article.outerHTML, URL_);
		expect(md).toContain('[^1]: Quirks note');

		const attrDoc = parse('jsdom', `<html><body><article>
			<aside class="CALLOUT-TIP"><p>Keep aside</p></aside>
			<div class="ALERT alert-info"><p>Bootstrap body</p></div>
			<div class="ALERT ALERT-INFO"><p>Upper attr</p></div>
		</article></body></html>`);
		const attrArticle = attrDoc.querySelector('article')!;
		standardizeCallouts(attrArticle);
		expect(attrArticle.querySelectorAll('[data-callout]').length).toBe(1);
		expect(attrArticle.querySelector('[data-callout="info"]')?.textContent).toContain('Bootstrap body');
	});

	test('uses ASCII-only case folding', () => {
		expect(toAsciiUpper('div')).toBe('DIV');
		expect(toAsciiUpper('ſpan')).toBe('ſPAN');
		expect(toAsciiLower('CALLOUT')).toBe('callout');
		expect(toAsciiLower('İ')).toBe('İ');
	});

	test('handles deeply nested markup without overflowing the call stack under linkedom', async () => {
		const depth = 6500;
		const nested = '<i>'.repeat(depth) + 'deep' + '</i>'.repeat(depth);
		const html = `<!DOCTYPE html><html><head><title>Deep</title></head><body><article>${FILLER}<p>${nested}</p></article></body></html>`;

		const result = await Defuddle(parse('linkedom', html), URL_, { debug: true, standardize: false });
		expect(result.content).toContain('deep');
		expect(result.debug?.errors || []).toEqual([]);

		// Exercise all four iterative walkers on a 10,000-deep tree directly.
		const deepDoc = parse('linkedom', '<!DOCTYPE html><html><body><article></article></body></html>');
		const article = deepDoc.querySelector('article')!;
		let cur: Element = article;
		for (let i = 0; i < 10000; i++) {
			const el = deepDoc.createElement('i');
			cur.appendChild(el);
			cur = el;
		}
		cur.textContent = 'bottom';
		expect(findContentStart(article, 'Title')).toBeNull();
		standardizeCallouts(article);
		standardizeFootnotes(article);
		removeByContentPattern(article, false, URL_, 'Title', '');
		expect(article.textContent).toContain('bottom');
	});
});
