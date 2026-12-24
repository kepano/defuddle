import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';
import { headingRules } from '../src/elements/headings';
import { Defuddle } from '../src/defuddle';

describe.each(['linkedom', 'jsdom'])('heading serialization with %s', implementation => {
	it.each([1, 2, 3, 4, 5, 6])('serializes cleaned h%i tags in lowercase', level => {
		const html = `<!doctype html><html><body><h${level} id="section"><a href="#section">#</a> Keep what matters</h${level}></body></html>`;
		const dom = implementation === 'jsdom' ? new JSDOM(html) : null;
		const doc = dom?.window.document ?? parseLinkedomHTML(html);
		const heading = headingRules[0].transform(doc.querySelector(`h${level}`)!);
		expect(heading.outerHTML).toBe(`<h${level}>Keep what matters</h${level}>`);
		dom?.window.close();
	});

	it('removes title heading when issue number formatting differs from page title', () => {
		const html = `<!doctype html><html><head><title>Widget support on Workers · Issue #56 · org/repo</title><meta property="og:site_name" content="GitHub"></head><body><main>
			<h1>Widget support on Workers #56</h1>
			<h2>Description</h2>
			<p>This issue tracks support for running the parser inside edge workers with a lightweight DOM implementation.</p>
		</main></body></html>`;
		const dom = implementation === 'jsdom' ? new JSDOM(html, { url: 'https://example.com/org/repo/issues/56' }) : null;
		const doc = dom?.window.document ?? parseLinkedomHTML(html, 'https://example.com/org/repo/issues/56');
		const res = new Defuddle(doc, { url: 'https://example.com/org/repo/issues/56' }).parse();
		expect(res.title).toBe('Widget support on Workers · Issue #56');
		expect(res.content).not.toContain('Widget support on Workers #56');
		expect(res.content).toContain('<h2>Description</h2>');
		dom?.window.close();
	});

	it('keeps first heading when its issue number differs from the page title', () => {
		const html = `<!doctype html><html><head><title>Widget support on Workers · Issue #56 · org/repo</title><meta property="og:site_name" content="GitHub"></head><body><main>
			<h1>Widget support on Workers #57</h1>
			<p>This issue tracks a different follow-up item for running the parser inside edge workers with a lightweight DOM implementation.</p>
		</main></body></html>`;
		const dom = implementation === 'jsdom' ? new JSDOM(html, { url: 'https://example.com/org/repo/issues/56' }) : null;
		const doc = dom?.window.document ?? parseLinkedomHTML(html, 'https://example.com/org/repo/issues/56');
		const res = new Defuddle(doc, { url: 'https://example.com/org/repo/issues/56' }).parse();
		expect(res.content).toContain('Widget support on Workers #57');
		dom?.window.close();
	});
});
