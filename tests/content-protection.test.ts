import { describe, expect, test } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/node';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';

const URL_ = 'https://example.com/article';

describe.each(['linkedom', 'jsdom'])('Content protection guard (%s)', implementation => {
	function parse(html: string): Document {
		if (implementation === 'jsdom') {
			return new JSDOM(html, { url: URL_ }).window.document as unknown as Document;
		}
		return parseLinkedomHTML(html, URL_);
	}

	test('preserves a form wrapping the article while removing regular forms', async () => {
		const html = `<!doctype html><html><head><title>WebForms Article</title></head><body>
			<form id="aspnetForm" method="post">
				<article>
					<h1>WebForms Article</h1>
					<p>Legacy server frameworks often wrap the entire document inside a single form element to preserve postback state across controls.</p>
					<p>Protecting an article-wrapping form ensures the document survives exact selector removal while standalone newsletter forms inside the page are still stripped.</p>
					<form class="newsletter"><input type="email" name="email"><button>Subscribe</button></form>
				</article>
			</form>
		</body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).toContain('Legacy server frameworks');
		expect(result.content).toContain('standalone newsletter forms');
		expect(result.content).not.toContain('Subscribe');
	});

	test('still removes hidden elements even when they hold half of the main content words', async () => {
		const visible = 'Visible article text with enough words to remain well above the hidden-content retry threshold and stand as the primary extracted prose for this test case. '.repeat(3);
		const hidden = 'This is hidden duplicate content that should still be removed because it matches the hidden selector even though it contains more than half of the main content words. '.repeat(4);
		const html = `<!doctype html><html><head><title>Hidden Duplicate</title></head><body>
			<article>
				<h1>Hidden Duplicate</h1>
				<p>${visible}</p>
				<div hidden>${hidden}</div>
			</article>
		</body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).toContain('Visible article text');
		expect(result.content).not.toContain('hidden duplicate content');
	});

	test('still removes exact-matched figures and hidden images inside figures', async () => {
		const html = `<!doctype html><html><head><title>Figures</title></head><body>
			<article>
				<h1>Figures</h1>
				<p>This article checks that visible images in figures survive while exact-matched promotional figures and hidden images are still removed.</p>
				<figure class="promo"><img src="https://example.com/promo-banner.jpg" alt="Sponsor promo" width="600" height="300"></figure>
				<figure><img class="hidden" src="https://example.com/media/author-hidden.jpg" alt="Hidden photo" width="600" height="300"></figure>
				<figure><img src="https://example.com/media/author-visible.jpg" alt="Visible photo" width="600" height="300"></figure>
			</article>
		</body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).toContain('author-visible.jpg');
		expect(result.content).not.toContain('promo-banner.jpg');
		expect(result.content).not.toContain('author-hidden.jpg');
	});

	test('still removes link-heavy partial-matched sections', async () => {
		const filler = '<p>Substantial article prose explaining technical methods in enough detail to keep extraction well above the short-article retry threshold across every paragraph.</p>'.repeat(12);
		const html = `<!doctype html><html><head><title>Link Heavy Section</title></head><body>
			<article>
				<h1>Link Heavy Section</h1>
				${filler}
				<section id="related-reading">
					<h2>Related reading</h2>
					<p><a href="https://example.com/one">First related article title with several words</a> and <a href="https://example.com/two">second related article title with several words</a> plus <a href="https://example.com/three">third related article title with several words</a>.</p>
				</section>
			</article>
		</body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).toContain('Substantial article prose');
		expect(result.content).not.toContain('First related article');
	});
});
