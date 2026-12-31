import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index.full';
import { parseDocument } from './helpers';

const PROSE = 'This article walks through architectural components and includes mixed inline graphics and rich figure blocks that must retain all surrounding prose during extraction.';

describe('Mixed content in image spans and figures', () => {
	test('preserves surrounding text inside a span containing an image', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Inline Graphic</title></head>
<body>
	<article>
		<h1>Inline Graphic</h1>
		<p>${PROSE}</p>
		<p><span>Click <img src="https://example.com/button.png" alt="Save button"> to save your work.</span></p>
	</article>
</body>
</html>`;

		const result = new Defuddle(parseDocument(html, 'https://example.com/inline'), {
			url: 'https://example.com/inline',
		}).parse();

		expect(result.content).toContain('Click');
		expect(result.content).toContain('to save your work.');
		expect(result.content).toContain('https://example.com/button.png');
	});

	test('preserves extra prose and tables inside a figure alongside an image and caption', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Rich Figure</title></head>
<body>
	<article>
		<h1>Rich Figure</h1>
		<p>${PROSE}</p>
		<figure>
			<img src="https://example.com/chart.png" alt="Chart">
			<figcaption>Figure 1: Latency overview.</figcaption>
			<p>Additional explanation inside the figure that must not be dropped.</p>
			<table><tbody><tr><td>p50</td><td>12ms</td></tr></tbody></table>
		</figure>
		<p>Closing paragraph.</p>
	</article>
</body>
</html>`;

		const htmlResult = new Defuddle(parseDocument(html, 'https://example.com/figure'), {
			url: 'https://example.com/figure',
		}).parse();
		expect(htmlResult.content).toContain('Additional explanation inside the figure');
		expect(htmlResult.content).toContain('12ms');
		expect(htmlResult.content).toContain('https://example.com/chart.png');

		const mdResult = new Defuddle(parseDocument(html, 'https://example.com/figure'), {
			url: 'https://example.com/figure',
			markdown: true,
		}).parse();
		expect(mdResult.content).toContain('Additional explanation inside the figure');
		expect(mdResult.content).toContain('12ms');
		expect(mdResult.content).toContain('https://example.com/chart.png');
	});

	test('still converts a pure image-and-caption span into a figure', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Captioned Span</title></head>
<body>
	<article>
		<h1>Captioned Span</h1>
		<p>${PROSE}</p>
		<span><img src="https://example.com/harbor.jpg" alt="Harbor"><span class="caption">Morning fog over the harbor.</span></span>
	</article>
</body>
</html>`;

		const result = new Defuddle(parseDocument(html, 'https://example.com/span'), {
			url: 'https://example.com/span',
		}).parse();

		expect(result.content).toContain('<figure>');
		expect(result.content).toContain('<figcaption>Morning fog over the harbor.</figcaption>');
	});
});
