import { describe, expect, test } from 'vitest';
import { readFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { DOMParser as LinkedomDOMParser } from 'linkedom';
import { EXACT_SELECTORS, FOOTNOTE_LIST_SELECTORS, FOOTNOTE_INLINE_REFERENCES, HIDDEN_EXACT_SELECTOR, CONTENT_ELEMENT_SELECTOR, TEST_ATTRIBUTES_SELECTOR, ENTRY_POINT_ELEMENTS } from '../src/constants';
import { Defuddle } from '../src/node';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';
import { compileSelectors, isLinkedomDocument, querySelectorList } from '../src/utils/selector-matcher';
import { getFixtures, parseDocument } from './helpers';

const LISTS: Record<string, string[]> = {
	EXACT_SELECTORS,
	FOOTNOTE_LIST_SELECTORS: FOOTNOTE_LIST_SELECTORS.split(',').map(s => s.trim()),
	FOOTNOTE_INLINE_REFERENCES: FOOTNOTE_INLINE_REFERENCES.split(',').map(s => s.trim()),
	HIDDEN_EXACT_SELECTOR: HIDDEN_EXACT_SELECTOR.split(',').map(s => s.trim()),
	CONTENT_ELEMENT_SELECTOR: CONTENT_ELEMENT_SELECTOR.split(',').map(s => s.trim()),
	TEST_ATTRIBUTES_SELECTOR: TEST_ATTRIBUTES_SELECTOR.split(',').map(s => s.trim()),
	ENTRY_POINT_ELEMENTS,
};

const EXACT_MATCHER = compileSelectors(EXACT_SELECTORS);

const EDGE_CASES = `<input type=CHECKBOX class="Sidebar-x"><a rel=TAG href="/Author/x">t</a><a href="#Top">x</a>
<script type="MATH/tex">x</script><div class="AD-box"></div><div class="ad gradient-x"></div><div class="Promo"></div>
<span class="with-ad x-ad"></span><div aria-hidden="true" class="mathjax"></div><svg aria-hidden="true"></svg>
<header><p>a</p><p>b</p></header><audio></audio><video><source></video><template><nav>t</nav></template>
<li><span class="ltx_tag ltx_tag_item">1</span></li><div data-testid="load-more-posts"></div><div>after</div>
<a href="#x" class="ref ltx_ref"></a><div role="NAVIGATION"></div><div class="footnote"><ol><li>f</li></ol></div>
<sup data-fn><a href="#f">1</a></sup><div class="  pagination  "></div><div id="Comments"></div>`;

function expectSameAsQuerySelectorAll(doc: Document) {
	for (const [name, list] of Object.entries(LISTS)) {
		const expected = Array.from(doc.querySelectorAll(list.join(',')));
		expect(querySelectorList(doc, compileSelectors(list)), name).toEqual(expected);
	}
}

describe('selector matcher', () => {
	test('matches querySelectorAll on every fixture', () => {
		for (const { path } of getFixtures()) {
			expectSameAsQuerySelectorAll(parseDocument(readFileSync(path, 'utf-8'), 'https://example.com/page'));
		}
	});

	test('matches querySelectorAll on edge cases in standards and quirks mode', () => {
		expectSameAsQuerySelectorAll(parseDocument(`<!doctype html><html><body>${EDGE_CASES}</body></html>`, 'https://example.com/page'));
		expectSameAsQuerySelectorAll(parseDocument(`<html><body>${EDGE_CASES}</body></html>`, 'https://example.com/page'));
	});

	test('visits all top-level siblings in linkedom when <html> is omitted or preceded by <style>', async () => {
		const noHtml = '<meta charset="utf-8"><main><p>Story</p><nav>Menu</nav><footer>End</footer></main>';
		const doc = parseLinkedomHTML(noHtml, 'https://example.com/page');
		expect(isLinkedomDocument(doc)).toBe(true);
		expectSameAsQuerySelectorAll(doc);

		const result = await Defuddle(doc, 'https://example.com/page', { separateMarkdown: true });
		expect(result.contentMarkdown).toBe('Story');

		const leadingStyle = '<!doctype html><style>.a{color:red}</style><html><body><main><style>.b{color:blue}</style><p>Article</p><div class="copyright">Copy</div></main></body></html>';
		const styleDoc = parseLinkedomHTML(leadingStyle, 'https://example.com/page');
		expectSameAsQuerySelectorAll(styleDoc);

		const styleResult = await Defuddle(styleDoc, 'https://example.com/page', { separateMarkdown: true });
		expect(styleResult.contentMarkdown).toBe('Article');
	});

	test('handles deeply nested linkedom documents without overflowing the call stack', async () => {
		const depth = 12000;
		const html = `<main><p>Story</p></main>${'<div>'.repeat(depth)}<nav>Deep</nav>${'</div>'.repeat(depth)}`;
		const doc = parseLinkedomHTML(html, 'https://example.com/page');
		expect(querySelectorList(doc, EXACT_MATCHER).map(el => el.localName)).toEqual(['nav']);

		const result = await Defuddle(doc, 'https://example.com/page', {
			contentSelector: 'main',
			removeHiddenElements: false,
			removePartialSelectors: false,
			removeLowScoring: false,
			removeContentPatterns: false,
		});
		expect(result.content).toBe('<main><p>Story</p></main>');
	});

	test('uses ASCII-only case folding for tag names and case-insensitive attributes', async () => {
		const html = '<!doctype html><html><body><main><p>Story</p><p aria-label="s&#x212A;ip">Note</p><div data-link-name="s&#x212A;ip">Link</div><div class="clic&#x212A;able-icon">Icon</div><a&#x017F;ide>Long</a&#x017F;ide></main></body></html>';
		const linkedomDoc = parseLinkedomHTML(html, 'https://example.com/page');
		expectSameAsQuerySelectorAll(linkedomDoc);

		const linkedomResult = await Defuddle(linkedomDoc, 'https://example.com/page', { separateMarkdown: true });
		expect(linkedomResult.contentMarkdown).toBe('Story\n\nNote\n\nLink\n\nIcon\n\nLong');

		const jsdomDoc = new JSDOM(html, { url: 'https://example.com/page' }).window.document as unknown as Document;
		expect(isLinkedomDocument(jsdomDoc)).toBe(false);
		expectSameAsQuerySelectorAll(jsdomDoc);
	});

	test('falls back to querySelectorAll for non-linkedom and XHTML documents', () => {
		const nbspDoc = new JSDOM(
			'<!doctype html><html><body><header class="a&#160;fixed"><img src="x"></header><p class="with-ad&#160;x-ad">Article</p><a href="#link" class="ref&#160;reference">Ref</a></body></html>',
			{ url: 'https://example.com/page' }
		).window.document as unknown as Document;
		expectSameAsQuerySelectorAll(nbspDoc);

		const svgTemplateDoc = new JSDOM(
			'<!doctype html><html><body><svg><template><g class="promo">Icon</g></template></svg><template id="t"></template></body></html>',
			{ url: 'https://example.com/page' }
		).window.document as unknown as Document;
		svgTemplateDoc.getElementById('t')!.appendChild(svgTemplateDoc.createElement('nav'));
		svgTemplateDoc.querySelector('svg')!.appendChild(svgTemplateDoc.createElementNS('http://www.w3.org/2000/svg', 'NAV'));
		expectSameAsQuerySelectorAll(svgTemplateDoc);

		const formDoc = new JSDOM(
			'<!doctype html><html><body><form><input name="nextElementSibling"></form><nav>Menu</nav><footer>Footer</footer></body></html>',
			{ url: 'https://example.com/page' }
		).window.document as unknown as Document;
		expectSameAsQuerySelectorAll(formDoc);

		const xhtml = '<html xmlns="http://www.w3.org/1999/xhtml"><body><input type="CHECKBOX"/><a rel="TAG"/><script type="MATH/tex">x</script><NAV>n</NAV><SVG aria-hidden="true"/></body></html>';
		const jsdomXhtml = new JSDOM(xhtml, { contentType: 'application/xhtml+xml' }).window.document as unknown as Document;
		expect(querySelectorList(jsdomXhtml, EXACT_MATCHER)).toEqual(Array.from(jsdomXhtml.querySelectorAll(EXACT_MATCHER.selector)));

		const linkedomXhtml = new LinkedomDOMParser().parseFromString(xhtml, 'application/xhtml+xml') as unknown as Document;
		expect(isLinkedomDocument(linkedomXhtml)).toBe(false);
		expect(querySelectorList(linkedomXhtml, EXACT_MATCHER)).toEqual(Array.from(linkedomXhtml.querySelectorAll(EXACT_MATCHER.selector)));
	});

	test('handles uppercase attribute names, empty :not(), and top-level commas in compileSelectors', () => {
		const doc = parseLinkedomHTML('<!doctype html><html><body><a href="#top">Top</a><input type="checkbox"><header><p>H</p></header><div class="x">X</div></body></html>');
		for (const selectors of [
			['[HREF="#top"]', '[TYPE="checkbox"]'],
			['header:not(.x), div.x'],
		]) {
			const expected = Array.from(doc.querySelectorAll(selectors.join(',')));
			expect(querySelectorList(doc, compileSelectors(selectors))).toEqual(expected);
		}
		expect(compileSelectors([':not()']).fallback).toBe(':not()');
		expect(compileSelectors(['div:not()']).byTag.size).toBe(0);
	});

	test.each(['linkedom', 'jsdom'])('protects children of detached footnote-list mainContent (%s)', async implementation => {
		const filler = Array.from({ length: 210 }, (_, i) => `word${i}`).join(' ');
		const html = `<!doctype html><html><body><ol id="footnotes" style="display:none"><li class="breadcrumb">Note</li><li>${filler}</li></ol></body></html>`;
		const doc = implementation === 'jsdom'
			? new JSDOM(html, { url: 'https://example.com/page' }).window.document as unknown as Document
			: parseLinkedomHTML(html, 'https://example.com/page');
		const result = await Defuddle(doc, 'https://example.com/page', {
			contentSelector: '#footnotes',
			standardize: false,
			removeExactSelectors: false,
			removeLowScoring: false,
			removeContentPatterns: false,
			debug: true,
		});
		expect(result.content).toContain('Note');
		expect(result.debug?.removals.filter(r => r.step === 'removeBySelector')).toEqual([]);
	});
});
