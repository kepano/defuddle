import { describe, expect, test } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/node';
import { removeBySelector } from '../src/removals/selectors';
import { findSmallImages, removeSmallImages } from '../src/removals/small-images';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';

const URL = 'https://example.com/page';
const PROSE_60 = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');

function parse(dom: 'linkedom' | 'jsdom', html: string): Document {
	if (dom === 'jsdom') {
		return new JSDOM(html, { url: URL }).window.document as unknown as Document;
	}
	return parseLinkedomHTML(html, URL);
}

describe.each(['linkedom', 'jsdom'] as const)('scoped removal parity (%s)', dom => {
	test('hidden mainContent detaches before exact-selector and scoring passes', async () => {
		const html = '<!doctype html><html><body><article style="display:none"><nav>News</nav><p>Body</p></article></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('News\n\nBody');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('hidden mainContent does not trigger schema.org fallback due to extra removals', async () => {
		const html = `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
			'@context': 'https://schema.org',
			'@type': 'Article',
			articleBody: 'Alternate article'
		})}</script></head><body><article style="display:none"><nav>News</nav><p>Body</p></article></body></html>`;
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('News\n\nBody');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('hidden ancestor skips exact and scoring passes while keeping partial pass on mainContent', async () => {
		const html = `<!doctype html><html><body><div style="opacity:0"><article><nav>Nav</nav><div class="related-posts">Related</div><div>Next previous share</div><p>${PROSE_60}</p></article></div></body></html>`;
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toContain('Nav');
		expect(normal.contentMarkdown).toContain('Next previous share');
		expect(normal.contentMarkdown).not.toContain('Related');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('hidden ancestor and hidden mainContent still remove hidden descendants inside mainContent', async () => {
		const ancestorHtml = `<!doctype html><html><body><div style="display:none"><article><div style="display:none">Hidden note</div><div class="hidden">Hidden popover</div><p>${PROSE_60}</p></article></div></body></html>`;
		const ancestorNormal = await Defuddle(parse(dom, ancestorHtml), URL, { separateMarkdown: true });
		const ancestorDebug = await Defuddle(parse(dom, ancestorHtml), URL, { separateMarkdown: true, debug: true });
		expect(ancestorNormal.contentMarkdown).not.toContain('Hidden note');
		expect(ancestorNormal.contentMarkdown).not.toContain('Hidden popover');
		expect(ancestorNormal.contentMarkdown).toContain('word0');
		expect(ancestorNormal.contentMarkdown).toBe(ancestorDebug.contentMarkdown);

		const selfHtml = `<!doctype html><html><body><article style="display:none"><p style="display:none">Hidden inside</p><p>${PROSE_60}</p></article></body></html>`;
		const selfNormal = await Defuddle(parse(dom, selfHtml), URL, { separateMarkdown: true });
		const selfDebug = await Defuddle(parse(dom, selfHtml), URL, { separateMarkdown: true, debug: true });
		expect(selfNormal.contentMarkdown).not.toContain('Hidden inside');
		expect(selfNormal.contentMarkdown).toContain('word0');
		expect(selfNormal.contentMarkdown).toBe(selfDebug.contentMarkdown);
	});

	test('hidden article preserves adopted external footnote exact-selector descendants', async () => {
		const html = '<!doctype html><html><body><article style="display:none"><p>Body</p></article><section class="footnotes"><h2>Footnotes</h2><nav>Notes</nav></section></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('Body\n\n## Footnotes\n\nNotes');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('small-image ancestor detaches before hidden-element pass', async () => {
		const html = '<!doctype html><html><body><svg id="s" width="16"><foreignObject><article><p style="display:none">Hide</p><p>Body</p></article></foreignObject></svg></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('Hide\n\nBody');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('selecting a footnote list protects its immediate children', async () => {
		const html = '<!doctype html><html><body><ol class="references"><li class="author">Cited text</li><li>Other</li></ol></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { contentSelector: 'ol', separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { contentSelector: 'ol', separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('1. Cited text\n2. Other');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);

		const autoHtml = `<!doctype html><html><body><div id="content" role="doc-endnotes"><aside class="footnote-note">Endnote</aside><div class="meta">Meta line</div><p>${PROSE_60}</p></div></body></html>`;
		const autoNormal = await Defuddle(parse(dom, autoHtml), URL, { separateMarkdown: true });
		const autoDebug = await Defuddle(parse(dom, autoHtml), URL, { separateMarkdown: true, debug: true });
		expect(autoNormal.contentMarkdown).toContain('Endnote');
		expect(autoNormal.contentMarkdown).toContain('Meta line');
		expect(autoNormal.contentMarkdown).toBe(autoDebug.contentMarkdown);
	});

	test.each([
		['hidden', '<figcaption class="hidden">Source</figcaption>'],
		['selector', '<figcaption class="ad">Source</figcaption>'],
		['low-scoring', '<div><a href="/a">Share</a> <a href="/b">Subscribe</a> <a href="/c">Login</a> <figcaption>Source</figcaption></div>'],
	])('external %s figcaption in enclosing figure does not block cover-image removal', async (_kind, captionHtml) => {
		const html = `<!doctype html><html><head><meta property="og:image" content="https://example.com/a.jpg"></head><body><figure><article><img src="https://example.com/a.jpg"><p>Text</p></article>${captionHtml}</figure></body></html>`;
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('Text');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('external visible figcaption in enclosing figure still preserves cover image', async () => {
		const html = '<!doctype html><html><head><meta property="og:image" content="https://example.com/a.jpg"></head><body><figure><article><img src="https://example.com/a.jpg"><p>Text</p></article><figcaption>Photo credit</figcaption></figure></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		expect(normal.contentMarkdown).toContain('https://example.com/a.jpg');
	});

	test('hidden external thead does not protect cells inside tbody mainContent', async () => {
		const html = '<!doctype html><html><body><table><thead style="display:none"><tr><th>Head</th></tr></thead><tbody><tr><td class="ad">Amount</td><td>Price</td></tr></tbody></table></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { contentSelector: 'tbody', separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { contentSelector: 'tbody', separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).not.toContain('Amount');
		expect(normal.contentMarkdown).toContain('Price');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('enclosing anchor respects mainContent removal status for screen-reader annotations', async () => {
		const promoHtml = `<!doctype html><html><body><a href="https://example.com"><article class="promo"><p>${PROSE_60}</p><span class="sr-only">New tab</span></article></a></body></html>`;
		const promoNormal = await Defuddle(parse(dom, promoHtml), URL, { contentSelector: 'article', separateMarkdown: true });
		const promoDebug = await Defuddle(parse(dom, promoHtml), URL, { contentSelector: 'article', separateMarkdown: true, debug: true });
		expect(promoNormal.contentMarkdown).toContain('New tab');
		expect(promoNormal.contentMarkdown).toBe(promoDebug.contentMarkdown);

		const plainHtml = `<!doctype html><html><body><a href="https://example.com"><article><p>${PROSE_60}</p><span class="sr-only">New tab</span></article></a></body></html>`;
		const plainNormal = await Defuddle(parse(dom, plainHtml), URL, { contentSelector: 'article', separateMarkdown: true });
		const plainDebug = await Defuddle(parse(dom, plainHtml), URL, { contentSelector: 'article', separateMarkdown: true, debug: true });
		expect(plainNormal.contentMarkdown).not.toContain('New tab');
		expect(plainNormal.contentMarkdown).toBe(plainDebug.contentMarkdown);
	});

	test('scoped exact selector still sees enclosing li ancestor', async () => {
		const html = '<!doctype html><html><body><ul><li><article><span class="ltx_tag ltx_tag_item">Marker</span><p>Body</p></article></li></ul></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('Body');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});

	test('form mainContent with named controls shadowing DOM properties extracts cleanly', async () => {
		const html = '<!doctype html><html><body><form id="post"><nav>Menu</nav><input name="documentElement"><input name="defaultView"><input name="getElementsByTagName"><img src="https://example.com/i.png" width="16" height="16"><p>Body</p></form></body></html>';
		const normal = await Defuddle(parse(dom, html), URL, { contentSelector: '#post', separateMarkdown: true });
		const debug = await Defuddle(parse(dom, html), URL, { contentSelector: '#post', separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('Body');
		expect(normal.contentMarkdown).toBe(debug.contentMarkdown);
	});
});

describe('scoped removal engine workarounds', () => {
	test('linkedom multi-root document matches between normal and debug mode', async () => {
		const html = '<div>other</div><article><nav>Menu</nav><p>Body</p></article>';
		const normal = await Defuddle(parseLinkedomHTML(html, URL), URL, { separateMarkdown: true });
		const debug = await Defuddle(parseLinkedomHTML(html, URL), URL, { separateMarkdown: true, debug: true });
		expect(normal.contentMarkdown).toBe('Body');
		expect(debug.contentMarkdown).toBe('Body');
		expect(debug.debug?.removals.filter(r => r.step === 'removeBySelector').length).toBe(1);
	});

	test('removeSmallImages falls back to Element.prototype when form control shadows getElementsByTagName', () => {
		const dom = new JSDOM('<!doctype html><html><body><form id="f"><input name="getElementsByTagName"><img src="https://example.com/i.png" width="16" height="16"><p>Body</p></form></body></html>', { url: URL });
		const doc = dom.window.document as unknown as Document;
		const smallImages = findSmallImages(doc, false);
		const form = doc.getElementById('f')!;
		const input = form.querySelector('input')!;
		Object.defineProperty(form, 'getElementsByTagName', { value: input, configurable: true });

		removeSmallImages(form, smallImages, false);
		expect(doc.querySelector('img')).toBeNull();
	});

	test('removeBySelector recovers ancestor-combinator matches when element.querySelectorAll ignores ancestors', () => {
		const dom = new JSDOM(
			`<!doctype html><html><body><ul><li><a href="https://example.com"><article data-testid="photoviewer-children-figure"><span>Caption</span><span class="ltx_tag ltx_tag_item">Marker</span><span class="sr-only">New tab</span><p>${PROSE_60}</p></article></a></li></ul></body></html>`,
			{ url: URL }
		);
		const doc = dom.window.document as unknown as Document;
		const article = doc.querySelector('article')!;
		const nativeQsa = article.querySelectorAll.bind(article);
		// Simulate happy-dom's scoped querySelectorAll that cannot match ancestors outside root or root itself.
		article.querySelectorAll = ((selector: string) => {
			if (selector.includes('li span') || selector.includes('photoviewer-children-figure') || selector.includes('a [class*=')) {
				return doc.createElement('div').querySelectorAll('*');
			}
			return nativeQsa(selector);
		}) as typeof article.querySelectorAll;

		removeBySelector(article, false, true, true, article);
		expect(article.textContent).not.toContain('Caption');
		expect(article.textContent).not.toContain('Marker');
		expect(article.textContent).not.toContain('New tab');
		expect(article.textContent).toContain('word0');
	});
});
