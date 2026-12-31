import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index.full';
import { createMarkdownContent } from '../src/markdown';
import { parseDocument } from './helpers';

const PROSE = 'This section introduces a commutative diagram rendered by LaTeXML inside an equation table so the main content scorer retains the article body.';

describe('LaTeXML equation table drawings', () => {
	test('unwraps a single image drawing inside a LaTeXML equation table and keeps it in Markdown', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Diagram Paper</title></head>
<body>
	<article>
		<h1>Diagram Paper</h1>
		<p>${PROSE}</p>
		<table class="ltx_equation ltx_eqn_table">
			<tbody>
				<tr class="ltx_equation ltx_eqn_row">
					<td class="ltx_eqn_cell"><img src="https://example.com/diagram.png" alt="Commutative diagram"></td>
					<td class="ltx_eqn_cell ltx_eqn_eqno">(1)</td>
				</tr>
			</tbody>
		</table>
		<p>Discussion after the diagram.</p>
	</article>
</body>
</html>`;

		const htmlResult = new Defuddle(parseDocument(html, 'https://example.com/paper'), {
			url: 'https://example.com/paper',
		}).parse();
		expect(htmlResult.content).toContain('<img');
		expect(htmlResult.content).not.toContain('<table');

		const mdResult = new Defuddle(parseDocument(html, 'https://example.com/paper'), {
			url: 'https://example.com/paper',
			markdown: true,
		}).parse();
		expect(mdResult.content).toContain('![Commutative diagram](https://example.com/diagram.png)');
		expect(mdResult.content).toContain('Discussion after the diagram.');

		const noImgResult = new Defuddle(parseDocument(html, 'https://example.com/paper'), {
			url: 'https://example.com/paper',
			removeImages: true,
		}).parse();
		expect(noImgResult.content).not.toContain('<img');
		expect(noImgResult.content).toContain('Discussion after the diagram.');
	});

	test('unwraps a single inline SVG drawing inside a LaTeXML equation table', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>SVG Diagram Paper</title></head>
<body>
	<article>
		<h1>SVG Diagram Paper</h1>
		<p>${PROSE}</p>
		<table class="ltx_equation ltx_eqn_table">
			<tbody>
				<tr>
					<td><svg width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100"/><text x="10" y="20">Node A</text></svg></td>
					<td class="ltx_eqn_eqno">(2)</td>
				</tr>
			</tbody>
		</table>
		<p>Following prose.</p>
	</article>
</body>
</html>`;

		const result = new Defuddle(parseDocument(html, 'https://example.com/svg-paper'), {
			url: 'https://example.com/svg-paper',
		}).parse();

		expect(result.content).toContain('<svg');
		expect(result.content).toContain('Node A');
		expect(result.content).not.toContain('<table');
	});

	test('keeps equation tables with drawings intact in Markdown instead of dropping them as nested equations', () => {
		const md = createMarkdownContent(
			`<table class="ltx_eqn_table"><tbody><tr>
				<td><img src="https://example.com/left.png" alt="Left"></td>
				<td><img src="https://example.com/right.png" alt="Right"></td>
			</tr></tbody></table>`,
			'https://example.com/dual'
		);

		expect(md).toContain('https://example.com/left.png');
		expect(md).toContain('https://example.com/right.png');
	});
});
