import { describe, expect, test } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/defuddle';
import { decodeHTMLEntities, walkElements } from '../src/utils/dom';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';
import { parseDocument } from './helpers';

function parseHtml(html: string, url = 'https://example.org/post', options: Record<string, any> = {}) {
	const doc = parseDocument(html, url);
	return new Defuddle(doc, { url, ...options }).parse();
}

function parseJsdom(html: string, url = 'https://example.org/post', options: Record<string, any> = {}, contentType?: string) {
	const dom = new JSDOM(html, { url, ...(contentType ? { contentType } : {}) });
	return new Defuddle(dom.window.document, { url, ...options }).parse();
}

describe('standardize regressions', () => {
	describe('mixed-case math script types', () => {
		test('extracts LaTeX from mixed-case math/TeX script', () => {
			const html = '<!DOCTYPE html><html><body><article><p>A<script type="math/TeX">x+1</script>B</p><p>Enough body prose so extraction keeps the article content intact.</p></article></body></html>';
			const res = parseHtml(html, 'https://example.org/post', { markdown: true });
			expect(res.content).toContain('x+1');

			const debugRes = parseHtml(html, 'https://example.org/post', { debug: true });
			expect(debugRes.content).toContain('data-latex="x+1"');
		});

		test('detects uppercase MATH/TEX; MODE=DISPLAY as block math', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Intro prose for extraction.</p><script type="MATH/TEX; MODE=DISPLAY">x^2</script></article></body></html>';
			const res = parseHtml(html);
			expect(res.content).toContain('display="block"');
			expect(res.content).toContain('data-latex="x^2"');
		});

		test('cleans up mixed-case sibling math scripts', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Intro prose for extraction.</p><p><span class="MathJax">x</span><script type="MATH/TEX">x+2</script><script type="TEXT/JAVASCRIPT" src="/mathjax.js"></script></p></article></body></html>';
			const res = parseHtml(html);
			expect(res.content).toContain('data-latex="x+2"');
			expect(res.content).not.toContain('<script');
		});
	});

	describe('template contents skipped under linkedom', () => {
		test('template math script does not overwrite visible equation', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Answer <math><mi>x</mi></math><template><script type="math/tex">y</script></template>.</p><p>Additional prose for article extraction.</p></article></body></html>';
			const doc = parseLinkedomHTML(html, 'https://example.org/post');
			const res = new Defuddle(doc, { url: 'https://example.org/post' }).parse();
			expect(res.content).toContain('data-latex="x"');
			expect(res.content).not.toContain('data-latex="y"');
		});

		test('template katex script does not enable raw LaTeX delimiter conversion', () => {
			const html = '<!DOCTYPE html><html><body><template><script src="/katex.js"></script></template><article><p>Formula $x_1$ and $x_2$ with enough prose for extraction.</p></article></body></html>';
			const doc = parseLinkedomHTML(html, 'https://example.org/post');
			const res = new Defuddle(doc, { url: 'https://example.org/post' }).parse();
			expect(res.content).not.toContain('<math');
			expect(res.content).toContain('$x_1$');
		});

		test('template children are not emptied before wrapper flattening', () => {
			const html = '<!DOCTYPE html><html><body><main><div><a><p>Item name</p></a><div><span>Select Size</span><div><template><div class="size">10</div></template></div></div></div><p>Enough prose for main extraction to keep the container.</p></main></body></html>';
			const doc = parseLinkedomHTML(html, 'https://example.org/post');
			const res = new Defuddle(doc, { url: 'https://example.org/post' }).parse();
			expect(res.content).toMatch(/<div>\s*Select Size\s*<\/div>/);
			expect(res.content).not.toMatch(/<p>\s*Select Size\s*<\/p>/);
		});

		test('top-level sibling script without html wrapper enables raw LaTeX detection', () => {
			const html = '<article><p>Formula $x^2 + y^2$ with enough prose for extraction.</p></article><script src="/katex.js"></script>';
			const doc = parseLinkedomHTML(html, 'https://example.org/post');
			const res = new Defuddle(doc, { url: 'https://example.org/post' }).parse();
			expect(res.content).toContain('data-latex="x^2 + y^2"');
		});
	});

	describe('presence scan rescans after rules that create elements', () => {
		test('picture creating the first img triggers span:has(img)', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Intro paragraph with enough text for extraction.</p><span><picture><source srcset="https://example.org/pic.jpg 800w"></picture><em class="credit">Image by artist name</em></span></article></body></html>';
			const res = parseHtml(html);
			expect(res.content).toContain('<figure>');
			expect(res.content).toContain('<figcaption>');
			expect(res.content).toContain('Image by artist name');
		});

		test('uni-image-full-width creating the first figure triggers figure caption standardization', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Intro paragraph with enough text for extraction.</p><uni-image-full-width><img src="https://example.org/view.jpg" alt="A view of the sea"></uni-image-full-width></article></body></html>';
			const res = parseHtml(html);
			expect(res.content).toContain('<figure>');
			expect(res.content).toContain('<figcaption>A view of the sea</figcaption>');
		});

		test('uni-image-full-width deduplicates repeated caption text in figure pass', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Intro paragraph with enough text for extraction.</p><uni-image-full-width><img src="https://example.org/a.jpg"><figcaption><div class="rich-text"><p>Repeated long caption text <span>Repeated long caption text</span></p></div></figcaption></uni-image-full-width></article></body></html>';
			const res = parseHtml(html);
			expect(res.content).toContain('<figcaption>Repeated long caption text</figcaption>');
		});

		test('video introduced by data-mathml receives controls', () => {
			const html = `<!DOCTYPE html><html><body><article><p>Intro paragraph with enough text for extraction.</p><span data-latex="x" data-mathml='<math><mtext><video src="https://example.org/a.mp4"></video></mtext></math>'></span></article></body></html>`;
			const res = parseHtml(html);
			expect(res.content).toMatch(/<video[^>]*controls/);
		});
	});

	describe('contentSelector ancestors above the selected root', () => {
		test('unwraps links inside an ancestor code element', () => {
			const html = '<!DOCTYPE html><html><body><code><span id="sel">one <a href="/b">two</a></span></code></body></html>';
			const res = parseHtml(html, 'https://example.org/post', { contentSelector: '#sel' });
			expect(res.content).not.toContain('<a');
			expect(res.content).toContain('one two');
		});

		test('removes permalink anchors inside an ancestor heading', () => {
			const html = '<!DOCTYPE html><html><body><h2><span id="sel">Title <a href="#t">¶</a></span></h2></body></html>';
			const res = parseHtml(html, 'https://example.org/post', { contentSelector: '#sel' });
			expect(res.content).not.toContain('<a');
			expect(res.content).not.toContain('¶');
		});

		test('repairs code > pre when the selected root is code', () => {
			const html = '<!DOCTYPE html><html><body><code id="c"><pre>const x = 1;</pre></code></body></html>';
			const res = parseHtml(html, 'https://example.org/post', { contentSelector: '#c' });
			expect(res.content).toBe('<code></code>');
		});
	});

	describe('quirks-mode class matching in JSDOM', () => {
		test('matches uppercase highlight class without doctype', () => {
			const html = '<html><body><article><p>Intro prose for extraction.</p><div class="HIGHLIGHT">a<br>b</div></article></body></html>';
			const res = parseJsdom(html);
			expect(res.content).toContain('<pre><code>a\nb</code></pre>');
		});

		test('strips uppercase LNT line numbers in code blocks without doctype', () => {
			const html = '<html><body><article><p>Intro prose for extraction.</p><pre>A<span class="LNT">9</span>B</pre></article></body></html>';
			const res = parseJsdom(html);
			expect(res.content).toContain('<pre><code>AB</code></pre>');
		});

		test('removes uppercase LTX_NOTE_OUTER spans without doctype', () => {
			const html = '<html><body><article><p>Intro prose for extraction.</p><p>Keep<span class="LTX_NOTE_OUTER">duplicate</span></p></article></body></html>';
			const res = parseJsdom(html);
			expect(res.content).not.toContain('duplicate');
		});

		test('removes uppercase PERMALINK anchors without doctype', () => {
			const html = '<html><body><article><p>Intro prose for extraction.</p><p>Text <a class="PERMALINK" href="/b">link</a></p></article></body></html>';
			const res = parseJsdom(html);
			expect(res.content).not.toContain('href=');
			expect(res.content).not.toContain('link');
		});

		test('detects uppercase KATEX-DISPLAY block math without doctype', () => {
			const html = '<html><body><article><p>Intro prose for extraction.</p><div class="KATEX-DISPLAY"><span class="KATEX"><span class="katex-mathml"><math><annotation encoding="application/x-tex">x+1</annotation></math></span></span></div></article></body></html>';
			const res = parseJsdom(html);
			expect(res.content).toContain('display="block"');
			expect(res.content).toContain('data-latex="x+1"');
		});
	});

	describe('linkedom programmatically created uppercase elements', () => {
		test('adds controls to createElement("VIDEO")', () => {
			const doc = parseLinkedomHTML('<!DOCTYPE html><html><body><article><p>Intro prose for extraction.</p></article></body></html>', 'https://example.org/post');
			const video = doc.createElement('VIDEO');
			video.setAttribute('src', 'https://example.org/clip.mp4');
			doc.querySelector('article')!.appendChild(video);

			const res = new Defuddle(doc, { url: 'https://example.org/post' }).parse();
			expect(res.content).toMatch(/<video[^>]*controls/i);
		});

		test('wraps preformatted createElement("CODE") and unwraps bare createElement("SPAN")', () => {
			const doc = parseLinkedomHTML('<!DOCTYPE html><html><body><article><p>Intro prose for extraction.</p></article></body></html>', 'https://example.org/post');
			const article = doc.querySelector('article')!;
			const code = doc.createElement('CODE');
			code.setAttribute('style', 'white-space: pre');
			code.textContent = 'const a = 1;';
			article.appendChild(code);

			const p = doc.createElement('p');
			const span = doc.createElement('SPAN');
			span.textContent = 'plain text';
			p.appendChild(span);
			article.appendChild(p);

			const res = new Defuddle(doc, { url: 'https://example.org/post' }).parse();
			expect(res.content).toContain('<pre><code>const a = 1;</code></pre>');
			expect(res.content).toContain('<p>plain text</p>');
		});
	});

	describe('code extraction order and foreign elements', () => {
		test('skips br.hover-info without inserting a newline', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Intro prose for extraction.</p><pre>A<br class="hover-info">B</pre></article></body></html>';
			const res = parseHtml(html);
			expect(res.content).toContain('<pre><code>AB</code></pre>');
		});

		test('preserves SVG style text inside pre in JSDOM', () => {
			const html = '<!DOCTYPE html><html><body><article><p>Intro prose for extraction.</p><pre>A<svg><style>.a{}</style></svg>B</pre></article></body></html>';
			const res = parseJsdom(html);
			expect(res.content).toContain('<pre><code>A.a{}B</code></pre>');
		});

		test('does not turn XHTML lowercase br inside pre into a newline', () => {
			const xhtml = '<html xmlns="http://www.w3.org/1999/xhtml"><body><article><p>Intro prose for extraction.</p><pre>A<br/>B</pre></article></body></html>';
			const res = parseJsdom(xhtml, 'https://example.org/post', {}, 'application/xhtml+xml');
			expect(res.content).toContain('<pre><code>AB</code></pre>');
		});
	});

	describe('decodeHTMLEntities textarea normalization', () => {
		test('normalizes CR, CRLF, and NUL in JSDOM even without ampersands', () => {
			const html = '<!DOCTYPE html><html><head><meta name="description" content="Line 1&#13;&#10;Line 2"><script type="application/ld+json">{"@type":"Article","description":"JSON\\r\\nLine 2"}</script></head><body><article><p>Enough body text for extraction.</p></article></body></html>';
			const dom = new JSDOM(html, { url: 'https://example.org/post' });
			const res = new Defuddle(dom.window.document, { url: 'https://example.org/post' }).parse();
			expect(res.description).toBe('Line 1\nLine 2');
			expect(res.metaTags[0].content).toBe('Line 1\nLine 2');
			expect(res.schemaOrgData[0].description).toBe('JSON\nLine 2');
			expect(decodeHTMLEntities(dom.window.document, 'a\u0000b')).toBe('a\uFFFDb');
		});
	});

	describe('SVG ancestry propagation', () => {
		test('does not treat HTML descendants of a standalone SVG foreignObject as SVG', () => {
			const doc = parseDocument('<!DOCTYPE html><html><body><article><p>Intro prose for extraction.</p></article></body></html>', 'https://example.org/post');
			const fo = doc.createElementNS('http://www.w3.org/2000/svg', 'foreignObject');
			const custom = doc.createElement('x-label');
			custom.setAttribute('id', 'var');
			custom.setAttribute('style', 'color:red');
			custom.textContent = 'Example';
			fo.appendChild(custom);
			doc.querySelector('article')!.appendChild(fo);

			const res = new Defuddle(doc, { url: 'https://example.org/post' }).parse();
			expect(res.content).not.toContain('x-label');
			expect(res.content).not.toContain('id="var"');
			expect(res.content).not.toContain('style="color:red"');
		});
	});

	describe('deep DOM trees', () => {
		test('walkElements handles 5,000-deep trees without stack overflow', () => {
			const doc = parseLinkedomHTML('<!DOCTYPE html><html><body><div id="root"></div></body></html>', 'https://example.org/post');
			const root = doc.getElementById('root')!;
			let cur = root;
			for (let i = 0; i < 5000; i++) {
				const child = doc.createElement('div');
				cur.appendChild(child);
				cur = child;
			}
			const leaf = doc.createElement('span');
			leaf.textContent = 'bottom';
			cur.appendChild(leaf);

			let count = 0;
			let foundLeaf = false;
			walkElements(root, (_el, tag) => {
				count++;
				if (tag === 'span') foundLeaf = true;
			});
			expect(count).toBe(5001);
			expect(foundLeaf).toBe(true);
		});
	});
});
