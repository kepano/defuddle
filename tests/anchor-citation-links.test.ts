import { describe, test, expect } from 'vitest';
import { Defuddle } from '../src/node';
import { parseDocument } from './helpers';

/**
 * The exact selector a[href^="#"][class*="anchor"] exists to drop heading permalinks, but it
 * also matched in-text citations whose class contains "anchor" (ScienceDirect's
 * a.anchor-primary), leaving "()" where "(Abascal et al., 2022)" belonged. Links that carry
 * text inside prose must survive; permalinks in headings and icon-only links must not.
 */

const FILLER = '<p>Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ut enim ad minim veniam quis nostrud exercitation.</p>';

function page(body: string): string {
	return `<!DOCTYPE html><html><head><title>Article</title></head><body><article>
		<h1>Article</h1>${FILLER}${body}${FILLER}</article></body></html>`;
}

async function run(body: string): Promise<string> {
	const doc = parseDocument(page(body), 'https://example.com/article');
	const result = await Defuddle(doc, 'https://example.com/article', { markdown: true });
	return result.content;
}

describe('same-page links whose class contains "anchor"', () => {
	test('keeps the text of an in-prose citation link', async () => {
		const out = await run(`<p>The effect was reported earlier (<a class="anchor anchor-primary" href="#bib1"><span class="anchor-text-container"><span class="anchor-text">Abascal et al., 2022</span></span></a>) and replicated.</p>`);
		expect(out).toContain('Abascal et al., 2022');
	});

	test('still removes a heading permalink', async () => {
		const out = await run(`<h2 id="intro">Introduction<a class="anchor" href="#intro">#</a></h2><p>Section text follows here.</p>`);
		expect(out).toContain('Introduction');
		expect(out).not.toContain('#intro');
	});

	test('still removes an icon-only anchor inside a paragraph', async () => {
		const out = await run(`<p>Paragraph with a permalink<a class="anchor" href="#p1"><svg width="8" height="8"></svg></a> at its end.</p>`);
		expect(out).toContain('Paragraph with a permalink');
		expect(out).not.toContain('#p1');
	});
});
