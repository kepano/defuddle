import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';
import { headingRules } from '../src/elements/headings';
import { Defuddle } from '../src/defuddle';

describe.each(['linkedom', 'jsdom'])('heading serialization with %s', implementation => {
	const parseDoc = (html: string) => {
		const dom = implementation === 'jsdom' ? new JSDOM(html) : null;
		const doc = dom?.window.document ?? parseLinkedomHTML(html);
		return { doc, close: () => dom?.window.close() };
	};

	it.each([1, 2, 3, 4, 5, 6])('serializes cleaned h%i tags in lowercase', level => {
		const html = `<!doctype html><html><body><h${level} id="section"><a href="#section">#</a> Keep what matters</h${level}></body></html>`;
		const { doc, close } = parseDoc(html);
		const heading = headingRules[0].transform(doc.querySelector(`h${level}`)!);
		expect(heading.outerHTML).toBe(`<h${level}>Keep what matters</h${level}>`);
		close();
	});

	it('preserves non-permalink links in headings while removing permalink anchors and empty links', () => {
		const cases: [string, string][] = [
			[
				'<h2><a href="https://example.com/a">Link heading</a></h2>',
				'<h2><a href="https://example.com/a">Link heading</a></h2>',
			],
			[
				'<h2>Mixed <a href="https://example.com/a">link</a> text</h2>',
				'<h2>Mixed <a href="https://example.com/a">link</a> text</h2>',
			],
			[
				'<h2 id="s"><a href="#s" title="Permalink">¶</a> <a href="https://example.com/target">Real link</a></h2>',
				'<h2><a href="https://example.com/target">Real link</a></h2>',
			],
			[
				'<h2><a href="https://example.com/empty">   </a>Real text</h2>',
				'<h2>Real text</h2>',
			],
		];

		for (const [input, expected] of cases) {
			const { doc, close } = parseDoc(`<!doctype html><html><body>${input}</body></html>`);
			const heading = headingRules[0].transform(doc.querySelector('h2')!);
			expect(heading.outerHTML).toBe(expected);
			close();
		}
	});

	it('strips dangerous URLs and event handlers from preserved heading links', () => {
		const body = `<p>${'Intro text for the article. '.repeat(30)}</p>`;
		const html = `<!doctype html><html><head><title>t</title></head><body><article>${body}<h2><a href="https://example.com/a" onclick="alert(1)">Click safe</a></h2><h2><a href="javascript:alert(1)">JS link</a></h2><p>after</p>${body}</article></body></html>`;
		const { doc, close } = parseDoc(html);
		if (implementation === 'linkedom') {
			(doc as unknown as { styleSheets: unknown[] }).styleSheets = [];
		}
		const content = new Defuddle(doc, { url: 'https://example.com/post' }).parse().content;
		expect(content).toContain('<h2><a href="https://example.com/a">Click safe</a></h2>');
		expect(content).toContain('<h2>JS link</h2>');
		expect(content).not.toContain('onclick');
		expect(content).not.toContain('javascript:');
		close();
	});
});
