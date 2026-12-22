import { describe, test, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/defuddle';
import { removeHiddenElements } from '../src/removals/hidden';
import { ContentScorer } from '../src/removals/scoring';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';

const URL_ = 'https://example.com/article';
const PROSE_210 = Array.from({ length: 210 }, (_, i) => `word${i}`).join(' ');

function parse(dom: 'linkedom' | 'jsdom', html: string): Document {
	if (dom === 'jsdom') return new JSDOM(html, { url: URL_ }).window.document;
	return parseLinkedomHTML(html, URL_);
}

describe.each(['linkedom', 'jsdom'] as const)('Hidden elements and scoring parity (%s)', dom => {
	test('hidden math protection only self-matches <math>, not [data-mathml] or .katex-mathml', () => {
		const html = `<!DOCTYPE html><html><body><article>
			<p>${PROSE_210}</p>
			<span style="display:none" aria-hidden="true" class="katex-mathml">SELF_KATEX</span>
			<span style="display:none" data-mathml="<math><mi>x</mi></math>">SELF_DATA</span>
			<span style="display:none"><span class="katex-mathml">DESC_KATEX</span></span>
		</article></body></html>`;

		const result = new Defuddle(parse(dom, html), { url: URL_, standardize: false }).parse();
		expect(result.content).not.toContain('SELF_KATEX');
		expect(result.content).not.toContain('SELF_DATA');
		expect(result.content).toContain('DESC_KATEX');
	});

	test('scoreAndRemove preserves blocks inside a footnote container above the removal root', () => {
		const html = `<!DOCTYPE html><html><body>
			<section role="doc-endnotes">
				<article>
					<p>${PROSE_210}</p>
					<div>Privacy terms MARK</div>
				</article>
			</section>
		</body></html>`;

		const result = new Defuddle(parse(dom, html), { url: URL_, contentSelector: 'article' }).parse();
		expect(result.content).toContain('MARK');
	});

	test('scoreAndRemove preserves blocks inside an <ol> when a footnote wrapper is above the removal root', () => {
		const html = `<!DOCTYPE html><html><body>
			<div class="footnotes">
				<article>
					<p>${PROSE_210}</p>
					<ol><li><div>Privacy terms MARK</div></li></ol>
				</article>
			</div>
		</body></html>`;

		const doc = parse(dom, html);
		const article = doc.querySelector('article')!;
		ContentScorer.scoreAndRemove(article, false);
		expect(article.textContent).toContain('MARK');
	});

	test('scoreElement with footnoteContext matches unscoped scoreElement', () => {
		const html = `<!DOCTYPE html><html><body>
			<article>ALPHA ${Array.from({ length: 65 }, (_, i) => `a${i}`).join(' ')}</article>
			<div class="footnotes">
				<article>BETA ${Array.from({ length: 60 }, (_, i) => `b${i}`).join(' ')}<ol><li>note</li></ol></article>
			</div>
		</body></html>`;
		const doc = parse(dom, html);
		const articles = Array.from(doc.querySelectorAll('article'));
		const listAncestors = new Set<Element>(articles);
		const context = { footnoteRefAncestors: new Set<Element>(), footnoteListAncestors: listAncestors };

		for (const article of articles) {
			expect(ContentScorer.scoreElement(article, context)).toBe(ContentScorer.scoreElement(article));
		}

		// Simulate a scoped querySelector engine (happy-dom) where an ancestor
		// outside the candidate does not qualify `div.footnotes ol`.
		const beta = articles[1];
		const origQuerySelector = beta.querySelector;
		beta.querySelector = (() => null) as typeof beta.querySelector;
		try {
			const scopedContext = {
				footnoteRefAncestors: new Set<Element>([beta]),
				footnoteListAncestors: new Set<Element>([beta]),
			};
			expect(ContentScorer.scoreElement(beta, scopedContext)).toBe(ContentScorer.scoreElement(beta));
		} finally {
			beta.querySelector = origQuerySelector;
		}
	});
});

describe('Linkedom-specific traversal parity', () => {
	test('hidden removal skips <template> contents and does not treat template math as math', () => {
		const html = `<!DOCTYPE html><html><body><article>
			<p>${PROSE_210}</p>
			<div style="display:none">HIDDEN_JUNK<template><math><mi>x</mi></math></template></div>
			<template><div style="display:none">TPL_HIDDEN</div></template>
		</article></body></html>`;

		const result = new Defuddle(parseLinkedomHTML(html, URL_), { url: URL_ }).parse();
		expect(result.content).not.toContain('HIDDEN_JUNK');

		const debugResult = new Defuddle(parseLinkedomHTML(html, URL_), { url: URL_, debug: true }).parse();
		const tplRemoval = debugResult.debug?.removals.find(r => r.step === 'removeHiddenElements' && r.text.includes('TPL_HIDDEN'));
		expect(tplRemoval).toBeUndefined();
	});

	test('scoring ignores protected tags, headings, and images inside <template>', () => {
		const protectedHtml = `<!DOCTYPE html><html><body><article>
			<p>${PROSE_210}</p>
			<div>Privacy terms MARK<template><pre>x</pre></template></div>
		</article></body></html>`;
		const protectedResult = new Defuddle(parseLinkedomHTML(protectedHtml, URL_), { url: URL_ }).parse();
		expect(protectedResult.content).not.toContain('MARK');

		const cardGridHtml = `<!DOCTYPE html><html><body><article>
			<p>${PROSE_210}</p>
			<div>
				<h2>MARK first</h2>
				<h3>next item</h3>
				<h4>last item</h4>
				<template><img src="a.png"><img src="b.png"></template>
			</div>
			<p>Closing paragraph.</p>
		</article></body></html>`;
		const cardGridResult = new Defuddle(parseLinkedomHTML(cardGridHtml, URL_), { url: URL_ }).parse();
		expect(cardGridResult.content).toContain('MARK');

		const templateHeadingsHtml = `<!DOCTYPE html><html><body><article>
			<p>${PROSE_210}</p>
			<div class="blk">
				<p>KEEP_PROSE ${Array.from({ length: 35 }, (_, i) => `prose${i}`).join(' ')}</p>
				<template><h3>A</h3><h3>B</h3><h3>C</h3><img src="1.png"><img src="2.png"></template>
			</div>
			<p>Closing paragraph.</p>
		</article></body></html>`;
		const templateHeadingsResult = new Defuddle(parseLinkedomHTML(templateHeadingsHtml, URL_), { url: URL_ }).parse();
		expect(templateHeadingsResult.content).toContain('KEEP_PROSE');
	});

	test('debug mode visits all top-level sibling elements in linkedom fragments', () => {
		const html = `<div>Site</div><article>
			<p>${PROSE_210}</p>
			<span style="display:none">HID</span>
			<div>Privacy terms SCORE</div>
		</article>`;

		const result = new Defuddle(parseLinkedomHTML(html, URL_), { url: URL_, debug: true }).parse();
		expect(result.content).not.toContain('HID');
		expect(result.content).not.toContain('SCORE');
		expect(result.debug?.removals.some(r => r.step === 'removeHiddenElements' && r.text.includes('HID'))).toBe(true);
		expect(result.debug?.removals.some(r => r.step === 'scoreAndRemove' && r.text.includes('SCORE'))).toBe(true);
	});

	test('iterative walks do not overflow the stack on 12,000-deep trees', () => {
		const deep = '<span>'.repeat(12000) + 'deep' + '</span>'.repeat(12000);
		const html = `<!DOCTYPE html><html><body>
			<article>
				<p>${PROSE_210}</p>
				<span style="display:none">HID</span>
				<div>Privacy terms MARK</div>
			</article>
			${deep}
		</body></html>`;

		const result = new Defuddle(parseLinkedomHTML(html, URL_), {
			url: URL_,
			debug: true,
			contentSelector: 'article',
			removeExactSelectors: false,
			removePartialSelectors: false,
			removeContentPatterns: false,
			standardize: false,
		}).parse();

		expect(result.content).not.toContain('HID');
		expect(result.content).not.toContain('MARK');
	});
});

describe('JSDOM quirks mode, form property shadowing, and XHTML parity', () => {
	test('quirks mode matches .katex-mathml case-insensitively', () => {
		const html = `<html><body><article>
			<p>${PROSE_210}</p>
			<span style="display:none"><span class="KATEX-MATHML">CASE</span></span>
		</article></body></html>`;

		const result = new Defuddle(parse('jsdom', html), { url: URL_, standardize: false }).parse();
		expect(result.content).toContain('CASE');
	});

	test('empty:hidden delegates to element.matches(":empty")', () => {
		const doc = parse('jsdom', '<!DOCTYPE html><html><body><div><span id="a" class="empty:hidden"></span><span id="b" class="empty:hidden">text</span><span id="c" class="empty:hidden"></span></div></body></html>');
		const c = doc.getElementById('c')!;
		c.appendChild(doc.createTextNode(''));
		expect(c.matches(':empty')).toBe(false);

		removeHiddenElements(doc, false);
		expect(doc.getElementById('a')).toBeNull();
		expect(doc.getElementById('b')).not.toBeNull();
		expect(doc.getElementById('c')).not.toBeNull();
	});

	test('form controls named documentElement or defaultView do not trick root detection', () => {
		const doc = parse('jsdom', `<!DOCTYPE html><html><body>
			<form id="f">
				<input name="documentElement">
				<input name="defaultView">
				<span style="display:none">HID</span>
				<div>Privacy terms MARK</div>
			</form>
		</body></html>`);
		const form = doc.getElementById('f')!;

		removeHiddenElements(form, false);
		ContentScorer.scoreAndRemove(form, false);

		expect(form.textContent).not.toContain('HID');
		expect(form.textContent).not.toContain('MARK');
	});

	test('XHTML documents match block and protected tags case-sensitively', () => {
		const dom = new JSDOM(
			`<html xmlns="http://www.w3.org/1999/xhtml"><body>
				<div id="keep">Privacy terms KEEP<pre>code</pre></div>
				<div id="drop">Privacy terms DROP<PRE>not html pre</PRE></div>
			</body></html>`,
			{ contentType: 'application/xhtml+xml' }
		);
		const doc = dom.window.document;
		ContentScorer.scoreAndRemove(doc, false);

		expect(doc.getElementById('keep')).not.toBeNull();
		expect(doc.getElementById('drop')).toBeNull();
	});
});
