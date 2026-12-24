import { describe, expect, test } from 'vitest';
import {
	BOILERPLATE_FEATURE_NAMES,
	NUM_BOILERPLATE_FEATURES,
	decodeBoilerplateModel,
	evalBoilerplateForest,
	extractBoilerplateBlocks,
	isBoilerplateModelEnabled,
	removeBoilerplate,
} from '../src/removals/boilerplate-model';
import { parseDocument } from './helpers';

function encodeTestModel(
	trees: Array<{ f: number[]; t: number[]; l: number[]; r: number[]; v: number[] }>,
	threshold = 0.5,
	numFeatures = NUM_BOILERPLATE_FEATURES
): Uint8Array {
	const numTrees = trees.length;
	const nodeCounts = new Uint8Array(numTrees);
	const leafCounts = new Uint8Array(numTrees);
	let totalNodes = 0;
	let totalLeaves = 0;
	for (let k = 0; k < numTrees; k++) {
		nodeCounts[k] = trees[k].f.length;
		leafCounts[k] = trees[k].v.length;
		totalNodes += trees[k].f.length;
		totalLeaves += trees[k].v.length;
	}
	const preFloat = 24 + numTrees * 2 + totalNodes * 3;
	const pad = (4 - (preFloat & 3)) & 3;
	const totalBytes = preFloat + pad + totalNodes * 4 + totalLeaves * 4;
	const buf = new Uint8Array(totalBytes);
	const dv = new DataView(buf.buffer);
	dv.setUint32(0, 0x424d4644, true); // 'DFMB'
	dv.setUint8(4, 1);
	dv.setUint8(5, 0);
	dv.setUint16(6, numTrees, true);
	dv.setUint16(8, numFeatures, true);
	dv.setUint16(10, 0, true);
	dv.setFloat32(12, threshold, true);
	dv.setUint32(16, totalNodes, true);
	dv.setUint32(20, totalLeaves, true);

	let off = 24;
	buf.set(nodeCounts, off); off += numTrees;
	buf.set(leafCounts, off); off += numTrees;
	for (const tr of trees) {
		for (const x of tr.f) buf[off++] = x;
	}
	for (const tr of trees) {
		for (const x of tr.l) buf[off++] = x & 0xff;
	}
	for (const tr of trees) {
		for (const x of tr.r) buf[off++] = x & 0xff;
	}
	off += pad;
	for (const tr of trees) {
		for (const x of tr.t) { dv.setFloat32(off, x, true); off += 4; }
	}
	for (const tr of trees) {
		for (const x of tr.v) { dv.setFloat32(off, x, true); off += 4; }
	}
	return buf;
}

describe('Boilerplate model runtime', () => {
	test('loads bundled model weights and can be disabled with model: null', () => {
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
		expect(evalBoilerplateForest(model, proseFeat)).toBeCloseTo(1 / (1 + Math.exp(-2.5)), 5);

		const relatedFeat = new Float32Array(NUM_BOILERPLATE_FEATURES);
		relatedFeat[linkRatioIdx] = 0.9;
		relatedFeat[tokRelatedIdx] = 2;
		expect(evalBoilerplateForest(model, relatedFeat)).toBeCloseTo(1 / (1 + Math.exp(3.5)), 5);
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
});
