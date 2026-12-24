import { describe, expect, test } from 'vitest';
import { BOILERPLATE_FEATURE_NAMES } from '../src/removals/boilerplate-features';
import {
	NUM_BOILERPLATE_FEATURES,
	decodeBoilerplateModel,
	evalBoilerplateForest,
	extractBoilerplateBlocks,
	isBoilerplateModelEnabled,
	removeBoilerplate,
} from '../src/removals/boilerplate-model';
import { parseDocument } from './helpers';

function f32ToF16(val: number): number {
	const u32 = new Uint32Array(new Float32Array([val]).buffer)[0];
	const sign = (u32 >>> 16) & 0x8000;
	let exp = ((u32 >>> 23) & 0xff) - 127 + 15;
	let mant = (u32 >>> 13) & 0x3ff;
	if (exp <= 0) {
		if (exp < -10) return sign;
		return sign | ((mant | 0x400) >>> (1 - exp));
	}
	if (exp >= 31) return sign | 0x7c00;
	if (((u32 >>> 12) & 1) && (((u32 & 0xfff) !== 0) || (mant & 1))) {
		if (++mant === 0x400) { mant = 0; if (++exp >= 31) return sign | 0x7c00; }
	}
	return sign | (exp << 10) | mant;
}

function encodeTestModel(
	trees: Array<{ f: number[]; t: number[]; l: number[]; r: number[]; v: number[] }>,
	threshold = 0.5,
	numFeatures = NUM_BOILERPLATE_FEATURES
): Uint8Array {
	const numTrees = trees.length;
	const topoBits: number[] = [];
	const featArr: number[] = [];
	const threshArr: number[] = [];
	const rawLeaves: number[] = [];

	for (const tr of trees) {
		if (tr.f.length === 0) {
			topoBits.push(0);
			rawLeaves.push(tr.v[0]);
			continue;
		}
		const ser = (node: number): void => {
			if (node < 0) {
				topoBits.push(0);
				rawLeaves.push(tr.v[-1 - node]);
			} else {
				topoBits.push(1);
				featArr.push(tr.f[node]);
				threshArr.push(tr.t[node]);
				ser(tr.l[node]);
				ser(tr.r[node]);
			}
		};
		ser(0);
	}

	const t0Leaves = trees.length ? trees[0].v.length : 0;
	const baseScore = t0Leaves ? rawLeaves.slice(0, t0Leaves).reduce((a, b) => a + b, 0) / t0Leaves : 0;
	const centered = rawLeaves.map((v, i) => (i < t0Leaves ? v - baseScore : v));
	const maxAbs = centered.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
	const leafScale = maxAbs > 0 ? maxAbs / 127 : 1;

	const totalNodes = featArr.length;
	const totalLeaves = rawLeaves.length;
	const topoLen = (topoBits.length + 7) >> 3;
	const featLen = (totalNodes * 6 + 7) >> 3;
	const totalBytes = 28 + topoLen + featLen + totalNodes * 2 + totalLeaves;
	const buf = new Uint8Array(totalBytes);
	const dv = new DataView(buf.buffer);
	dv.setUint32(0, 0x424d4644, true); // 'DFMB'
	dv.setUint8(4, 2);
	dv.setUint8(5, 0);
	dv.setUint16(6, numTrees, true);
	dv.setUint16(8, numFeatures, true);
	dv.setUint16(10, 0, true);
	dv.setFloat32(12, threshold, true);
	dv.setFloat32(16, baseScore, true);
	dv.setFloat32(20, leafScale, true);
	dv.setUint16(24, totalNodes, true);
	dv.setUint16(26, totalLeaves, true);

	let off = 28;
	for (let i = 0; i < topoBits.length; i++) {
		if (topoBits[i]) buf[off + (i >> 3)] |= 1 << (i & 7);
	}
	off += topoLen;
	for (let i = 0; i < totalNodes; i++) {
		const bp = i * 6;
		const bi = off + (bp >> 3);
		const sh = bp & 7;
		buf[bi] |= (featArr[i] << sh) & 0xff;
		if (sh > 2) buf[bi + 1] |= featArr[i] >>> (8 - sh);
	}
	off += featLen;
	for (const x of threshArr) { dv.setUint16(off, f32ToF16(x), true); off += 2; }
	for (const v of centered) {
		const q = Math.max(-127, Math.min(127, Math.round(v / leafScale)));
		buf[off++] = q & 0xff;
	}
	return buf;
}

describe('Boilerplate model runtime', () => {
	test('loads bundled model weights and can be disabled with model: null', () => {
		expect(BOILERPLATE_FEATURE_NAMES.length).toBe(NUM_BOILERPLATE_FEATURES);
		expect(isBoilerplateModelEnabled()).toBe(true);
		const doc = parseDocument('<html><body><article><p>Hello world.</p></article></body></html>');
		expect(removeBoilerplate(doc.querySelector('article')!, { model: null })).toBe(0);
	});

	test('ignores Tailwind arbitrary bracket values when tokenizing classes', () => {
		const doc = parseDocument(`<html><body><article>
			<h2 class="scroll-mt-[calc(var(--marketing-header-height)+var(--article-breadcrumb-height))]">Section</h2>
			<div class="breadcrumb scroll-mt-[var(--breadcrumb-height)]">Navigation trail</div>
			<div class="[&amp;_p]:mt-0" data-testid="article-breadcrumb">Trail two</div>
			<p>Substantial article prose paragraph with enough words and punctuation to anchor the document.</p>
		</article></body></html>`);
		const { blocks } = extractBoilerplateBlocks(doc.querySelector('article')!);
		const idx = BOILERPLATE_FEATURE_NAMES.indexOf('tok_breadcrumb');
		const heading = blocks.find(b => b.el.tagName === 'H2')!;
		const nav1 = blocks.find(b => b.el.textContent === 'Navigation trail')!;
		const nav2 = blocks.find(b => b.el.textContent === 'Trail two')!;
		expect(heading.features[idx]).toBe(0);
		expect(nav1.features[idx]).toBe(2);
		expect(nav2.features[idx]).toBe(2);
	});

	test('decodes binary model and evaluates trees accurately', () => {
		const linkRatioIdx = BOILERPLATE_FEATURE_NAMES.indexOf('link_text_ratio');
		const tokRelatedIdx = BOILERPLATE_FEATURE_NAMES.indexOf('tok_related');
		const bin = encodeTestModel([
			// Tree 0: if link_text_ratio <= 0.6 -> +2.0, else -> -2.0
			{ f: [linkRatioIdx], t: [0.6], l: [-1], r: [-2], v: [2.0, -2.0] },
			// Tree 1: if tok_related <= 0.5 -> +0.5, else -> -1.5
			{ f: [tokRelatedIdx], t: [0.5], l: [-1], r: [-2], v: [0.5, -1.5] },
		], 0.5);

		const model = decodeBoilerplateModel(bin);
		expect(model.numTrees).toBe(2);
		expect(model.numFeatures).toBe(NUM_BOILERPLATE_FEATURES);
		expect(model.threshold).toBeCloseTo(0.5, 5);

		const proseFeat = new Float32Array(NUM_BOILERPLATE_FEATURES);
		proseFeat[linkRatioIdx] = 0.1;
		proseFeat[tokRelatedIdx] = 0;
		expect(evalBoilerplateForest(model, proseFeat)).toBeCloseTo(1 / (1 + Math.exp(-2.5)), 2);

		const relatedFeat = new Float32Array(NUM_BOILERPLATE_FEATURES);
		relatedFeat[linkRatioIdx] = 0.9;
		relatedFeat[tokRelatedIdx] = 2;
		expect(evalBoilerplateForest(model, relatedFeat)).toBeCloseTo(1 / (1 + Math.exp(3.5)), 2);
	});

	test('extracts structural features in one walk and respects protection invariants', () => {
		const html = `<!doctype html><html><head><title>Article Title</title></head><body>
			<nav><a href="/blog">Blog</a></nav>
			<article>
				<div class="post-label"><a href="/blog">Blog</a></div>
				<h1>Article Title</h1>
				<p>This is a substantial opening paragraph with enough words, commas, and punctuation to establish the prose body of the article cleanly.</p>
				<section id="LoopsAndFeedback">
					<h2>Loops and feedback</h2>
					<p>Control loops use feedback signals to remain stable across operating conditions.</p>
				</section>
				<pre><code>const related = true;</code></pre>
				<div class="related-posts">
					<h2>Related Stories</h2>
					<ul>
						<li><a href="/a">First related post</a></li>
						<li><a href="/b">Second related post</a></li>
					</ul>
				</div>
			</article>
		</body></html>`;

		const doc = parseDocument(html, 'https://example.com/blog/post-1');
		const article = doc.querySelector('article')!;
		const { blocks, mainWords } = extractBoilerplateBlocks(article, {
			url: 'https://example.com/blog/post-1',
			title: 'Article Title',
		});

		expect(mainWords).toBeGreaterThan(35);
		const idx = (name: (typeof BOILERPLATE_FEATURE_NAMES)[number]) => BOILERPLATE_FEATURE_NAMES.indexOf(name);

		const eyebrow = blocks.find(b => b.el.className === 'post-label')!;
		expect(eyebrow.features[idx('before_first_prose')]).toBe(1);
		expect(eyebrow.features[idx('parent_path_link')]).toBe(1);
		expect(eyebrow.features[idx('text_repeat_count')]).toBeGreaterThanOrEqual(1);
		expect(eyebrow.features[idx('tok_tag')]).toBe(2);

		const titleH1 = blocks.find(b => b.el.tagName === 'H1')!;
		expect(titleH1.protected).toBe(true);
		expect(titleH1.features[idx('matches_title')]).toBe(1);

		const loopsSection = blocks.find(b => b.el.id === 'LoopsAndFeedback')!;
		expect(loopsSection.features[idx('tok_comment')]).toBe(0);

		const related = blocks.find(b => b.el.className === 'related-posts')!;
		expect(related.features[idx('after_last_prose')]).toBe(1);
		expect(related.features[idx('tok_related')]).toBe(2);
		expect(related.features[idx('li_count')]).toBe(2);
		expect(related.features[idx('h_count')]).toBe(1);
		expect(related.features[idx('has_boilerplate_heading')]).toBe(1);
		expect(related.features[idx('main_prose_ratio')]).toBeGreaterThan(0.3);

		// Verify top-down pruning removes related-posts while keeping prose and pre
		const tokRelatedIdx = idx('tok_related');
		const model = decodeBoilerplateModel(encodeTestModel([
			{ f: [tokRelatedIdx], t: [0.5], l: [-1], r: [-2], v: [2.0, -2.0] },
		], 0.5));
		const removed = removeBoilerplate(article, {
			url: 'https://example.com/blog/post-1',
			title: 'Article Title',
			model,
		});
		expect(removed).toBe(1);
		expect(article.querySelector('.related-posts')).toBeNull();
		expect(article.querySelector('pre')).not.toBeNull();
		expect(article.querySelector('#LoopsAndFeedback')).not.toBeNull();
	});

	test('keeps blockquote children and images between kept prose, and extracts review/upsell/card features', () => {
		const html = `<!doctype html><html><body><main>
			<p>Opening paragraph with enough prose words and punctuation to establish the article body clearly.</p>
			<blockquote>
				<p>A quoted passage with enough words to be kept cleanly in the middle of the article.</p>
				<p class="related"><a href="/c">Attribution link</a></p>
			</blockquote>
			<p>Another body paragraph with enough prose words and punctuation immediately before the book card.</p>
			<div class="book-card">
				<div><img src="/cover.webp" alt="Book Cover" width="220" height="319"></div>
				<p>Closing paragraph with enough prose words and punctuation right after the book cover image.</p>
			</div>
			<div id="customer-reviews">
				<h2>Customer reviews</h2>
				<p>Rated 5.0 out of 5 stars. Verified Purchase. Great product!</p>
			</div>
			<div class="upsell-box">
				<p>Customers also bought these similar items.</p>
			</div>
		</main></body></html>`;

		const doc = parseDocument(html, 'https://example.com/item');
		const main = doc.querySelector('main')!;
		const idx = (name: (typeof BOILERPLATE_FEATURE_NAMES)[number]) => BOILERPLATE_FEATURE_NAMES.indexOf(name);
		const { blocks } = extractBoilerplateBlocks(main, { url: 'https://example.com/item' });

		const rev = blocks.find(b => b.el.id === 'customer-reviews')!;
		expect(rev.features[idx('is_review_container')]).toBe(2);
		expect(rev.features[idx('has_review_rating_text')]).toBe(1);

		const upsell = blocks.find(b => b.el.className === 'upsell-box')!;
		expect(upsell.features[idx('has_upsell_cue')]).toBe(1);

		// Model that drops short blocks (words <= 5), which would otherwise drop the blockquote attribution & image div
		const wordsIdx = idx('words');
		const model = decodeBoilerplateModel(encodeTestModel([
			{ f: [wordsIdx], t: [5], l: [-1], r: [-2], v: [-2.0, 2.0] },
		], 0.5));
		removeBoilerplate(main, { url: 'https://example.com/item', model });
		expect(main.querySelector('blockquote p.related')).not.toBeNull();
		expect(main.querySelector('img[alt="Book Cover"]')).not.toBeNull();
	});

	test('protects clean single-paragraph wrappers, sole-section lists, SVG media, and images before headings', () => {
		const html = `<!doctype html><html><body><article>
			<p>Opening paragraph with enough prose words and punctuation to anchor the article body cleanly.</p>
			<div id="wrapper"><p>Short wrapped sentence.</p></div>
			<div><svg viewBox="0 0 100 100"><text>2.0</text></svg></div>
			<p>Another substantial prose paragraph with enough words and punctuation right before the book card.</p>
			<div class="book-card">
				<div><img src="/book.webp" alt="Cover"></div>
				<h3>Book Title</h3>
				<p>Another substantial prose paragraph with enough words and punctuation right after the heading.</p>
			</div>
			<h3>Section One</h3>
			<ul><li><a href="/a">Single topic link</a></li></ul>
			<h3>See also</h3>
			<ul><li><a href="/b">Boilerplate link</a></li></ul>
			<h3>Section Two</h3>
			<p>Closing paragraph with enough prose words and punctuation to finish the article body cleanly.</p>
		</article></body></html>`;

		const doc = parseDocument(html, 'https://example.com/post');
		const article = doc.querySelector('article')!;
		const idx = (name: (typeof BOILERPLATE_FEATURE_NAMES)[number]) => BOILERPLATE_FEATURE_NAMES.indexOf(name);
		const { blocks } = extractBoilerplateBlocks(article, { url: 'https://example.com/post' });

		const wrapper = blocks.find(b => b.el.id === 'wrapper')!;
		expect(wrapper.protected).toBe(true);
		const svgWrap = blocks.find(b => b.el.querySelector('svg'))!;
		expect(svgWrap.imgCount).toBe(1);
		expect(svgWrap.protected).toBe(true);

		const lists = blocks.filter(b => b.el.tagName === 'UL');
		expect(lists[0].protected).toBe(true);
		expect(lists[1].protected).toBe(false);

		// Drop blocks with <= 5 words except headings/paragraphs: verifies wrapper defers to <p>,
		// sole-section list survives, See also list drops, and image before heading is rescued
		const wordsIdx = idx('words');
		const tagIdx = idx('tag_bucket');
		const model = decodeBoilerplateModel(encodeTestModel([
			{ f: [wordsIdx], t: [5], l: [-1], r: [-2], v: [-2.0, 2.0] },
			{ f: [tagIdx], t: [2.5], l: [-1], r: [-2], v: [2.5, 0.0] },
		], 0.5));
		removeBoilerplate(article, { url: 'https://example.com/post', model });
		expect(article.textContent).toContain('Short wrapped sentence.');
		expect(article.querySelector('svg')).not.toBeNull();
		expect(article.querySelector('img[alt="Cover"]')).not.toBeNull();
		expect(article.textContent).toContain('Single topic link');
		expect(article.textContent).not.toContain('Boilerplate link');
	});

	test('keeps short closing cross-reference paragraphs inside body and drops redundant linked card headings', () => {
		const html = `<!doctype html><html><body><article>
			<p>In their book <a href="https://example.org/book">A Pattern Language</a>, the authors defined architectural patterns for designing towns and buildings.</p>
			<div class="book-card">
				<div><img src="/cover.webp" alt="A Pattern Language"></div>
				<div class="metadata">
					<a href="https://example.org/book"><h3>A Pattern Language</h3></a>
					<span>Author Name</span>
					<div class="description"><p>The book outlined a number of solutions for architecture and urban planning design across many domains.</p></div>
				</div>
			</div>
			<p>Another body paragraph mentioning <a href="https://example.org/tool">Tool X</a> before a real section heading about it.</p>
			<h3><a href="https://example.org/tool">Tool X</a></h3>
			<p>That is what the speaker said, and everyone in the hall was gratified by the closing words.</p>
			<p class="seealso">See also: <a href="/ref/1">Ref 1</a>; <a href="/ref/2">Ref 2</a>; <a href="/ref/3">Ref 3</a></p>
		</article></body></html>`;

		const doc = parseDocument(html, 'https://example.com/post');
		const article = doc.querySelector('article')!;
		const idx = (name: (typeof BOILERPLATE_FEATURE_NAMES)[number]) => BOILERPLATE_FEATURE_NAMES.indexOf(name);
		const { blocks } = extractBoilerplateBlocks(article, { url: 'https://example.com/post' });

		const seeAlso = blocks.find(b => b.el.className === 'seealso')!;
		expect(seeAlso.protected).toBe(true);

		// Model drops short blocks (<= 2 words) and after-prose blocks, while keeping 3-word linked headings
		const wordsIdx = idx('words');
		const afterIdx = idx('after_last_prose');
		const model = decodeBoilerplateModel(encodeTestModel([
			{ f: [wordsIdx], t: [2], l: [-1], r: [-2], v: [-2.0, 2.0] },
			{ f: [afterIdx], t: [0.5], l: [-1], r: [-2], v: [0.5, -3.0] },
		], 0.5));
		removeBoilerplate(article, { url: 'https://example.com/post', model });

		// Closing cross-reference paragraph survives
		expect(article.querySelector('p.seealso')).not.toBeNull();
		// Redundant linked card heading is dropped once card metadata ("Author Name") drops; image & prose survive
		expect(article.querySelector('.book-card h3')).toBeNull();
		expect(article.querySelector('.book-card img')).not.toBeNull();
		expect(article.textContent).toContain('The book outlined');
		// Standalone linked heading outside a card survives
		expect(article.querySelector('h3 a[href="https://example.org/tool"]')).not.toBeNull();
	});
});
