import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index.full';
import { parseDocument } from './helpers';

const PROSE = 'This article embeds vector diagrams with HTML object elements inside figures so browsers can render SVG assets cleanly alongside captions and explanatory prose.';

describe('Image <object> conversion on document copies', () => {
	test('converts safe image <object> elements to <img> without mutating the live document', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Object Diagram</title></head>
<body>
	<article>
		<h1>Object Diagram</h1>
		<p>${PROSE}</p>
		<figure>
			<object type="image/svg+xml" data="/diagrams/arch.svg" aria-label="Architecture diagram"></object>
			<figcaption>System architecture overview.</figcaption>
		</figure>
		<p>Summary paragraph.</p>
	</article>
</body>
</html>`;

		const doc = parseDocument(html, 'https://example.com/post');
		const before = doc.documentElement.outerHTML;

		const htmlResult = new Defuddle(doc, { url: 'https://example.com/post' }).parse();
		expect(htmlResult.content).toContain('https://example.com/diagrams/arch.svg');
		expect(htmlResult.content).toContain('Architecture diagram');
		expect(htmlResult.content).not.toContain('<object');
		expect(doc.documentElement.outerHTML).toBe(before);

		const mdResult = new Defuddle(parseDocument(html, 'https://example.com/post'), {
			url: 'https://example.com/post',
			markdown: true,
		}).parse();
		expect(mdResult.content).toContain('![Architecture diagram](https://example.com/diagrams/arch.svg)');
		expect(mdResult.content).toContain('System architecture overview.');

		const noImgResult = new Defuddle(parseDocument(html, 'https://example.com/post'), {
			url: 'https://example.com/post',
			removeImages: true,
		}).parse();
		expect(noImgResult.content).not.toContain('<img');
		expect(noImgResult.content).not.toContain('<object');
		expect(noImgResult.content).toContain('Summary paragraph.');
	});

	test('strips non-image and dangerous <object> elements without leaking fallback markup', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Unsafe Objects</title></head>
<body>
	<article>
		<h1>Unsafe Objects</h1>
		<p>${PROSE}</p>
		<object type="image/svg+xml" data="javascript:alert(1)"></object>
		<object type="application/pdf" data="/doc.pdf"><img src="https://example.com/fallback.png" alt="Fallback"></object>
		<p>Safe trailing prose.</p>
	</article>
</body>
</html>`;

		const result = new Defuddle(parseDocument(html, 'https://example.com/unsafe'), {
			url: 'https://example.com/unsafe',
		}).parse();

		expect(result.content).not.toContain('<object');
		expect(result.content).not.toContain('javascript:');
		expect(result.content).not.toContain('fallback.png');
		expect(result.content).toContain('Safe trailing prose.');
	});
});
