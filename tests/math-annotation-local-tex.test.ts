import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index.full';
import { getBasicLatexFromElement } from '../src/elements/math.base';
import { parseDocument } from './helpers';

const PROSE = 'This article presents mathematical notation with embedded MathML annotations and formula wrappers to test extraction fidelity across HTML and Markdown outputs.';

describe('Math annotation encoding and formula-local TeX sources', () => {
	test('preserves annotation encoding and multiline TeX inside math elements', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Multiline Math</title></head>
<body>
	<article>
		<h1>Multiline Math</h1>
		<p>${PROSE}</p>
		<math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
			<semantics>
				<mi>x</mi>
				<annotation encoding="application/x-tex">\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}</annotation>
			</semantics>
		</math>
		<p>Concluding sentence.</p>
	</article>
</body>
</html>`;

		const htmlResult = new Defuddle(parseDocument(html, 'https://example.com/math'), {
			url: 'https://example.com/math',
		}).parse();
		const out = parseDocument(htmlResult.content, 'https://example.com/math');
		const annotation = out.querySelector('math annotation[encoding="application/x-tex"]');
		expect(annotation).not.toBeNull();
		expect(annotation?.textContent).toContain('a &= 1 \\\\\nb &= 2');

		const mdResult = new Defuddle(parseDocument(html, 'https://example.com/math'), {
			url: 'https://example.com/math',
			markdown: true,
		}).parse();
		expect(mdResult.content).toContain('a &= 1 \\\\\nb &= 2');
	});

	test('keeps prose and formula-local TeX when an outer container carries data-latex', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Formula Wrapper</title></head>
<body>
	<article>
		<h1>Formula Wrapper</h1>
		<p>${PROSE}</p>
		<div data-latex="stale-outer">
			<p>Before formula <math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><msup><mi>y</mi><mn>2</mn></msup><annotation encoding="application/x-tex">y^2</annotation></semantics></math> after formula.</p>
		</div>
	</article>
</body>
</html>`;

		const mdResult = new Defuddle(parseDocument(html, 'https://example.com/wrapper'), {
			url: 'https://example.com/wrapper',
			markdown: true,
		}).parse();

		expect(mdResult.content).toContain('Before formula');
		expect(mdResult.content).toContain('after formula');
		expect(mdResult.content).toContain('$y^2$');
		expect(mdResult.content).not.toContain('stale-outer');
	});

	test('transfers data-latex from a pure wrapper onto an unlabeled math child', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Pure Wrapper</title></head>
<body>
	<article>
		<h1>Pure Wrapper</h1>
		<p>${PROSE}</p>
		<p>Value <span data-latex="z^3"><math xmlns="http://www.w3.org/1998/Math/MathML"><msup><mi>z</mi><mn>3</mn></msup></math></span> ends here.</p>
	</article>
</body>
</html>`;

		const mdResult = new Defuddle(parseDocument(html, 'https://example.com/pure'), {
			url: 'https://example.com/pure',
			markdown: true,
		}).parse();

		expect(mdResult.content).toContain('$z^3$');
	});

	test('does not flatten structured MathML to plain textContent in getBasicLatexFromElement', () => {
		const doc = parseDocument('<html><body><math><mfrac><mi>a</mi><mi>b</mi></mfrac></math></body></html>');
		const math = doc.querySelector('math')!;
		expect(getBasicLatexFromElement(math)).toBeNull();
	});
});
