import { describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { JSDOM } from 'jsdom';
import { findSmallImages } from '../src/removals/small-images';
import { Defuddle } from '../src/node';
import { escapeHtml } from '../src/utils/dom';
import { parseDocument } from './helpers';

const url = 'https://example.com/article';
const text = '<p>This article describes the photograph and provides enough surrounding text to retain the image during extraction.</p>';

async function extractImage(attributes: string) {
	const doc = parseDocument(`<html><head><title>Images</title></head><body><article>${text}<p><img ${attributes} alt="Photo"></p>${text}</article></body></html>`, url);
	const result = await Defuddle(doc, url, { contentSelector: 'article' });
	return parseDocument(`<html><body>${result.content}</body></html>`, url).querySelector('img')!;
}

describe('explicit lazy image sources', () => {
	test.each(['data-src', 'data-original', 'data-lazy-src'])('%s replaces an external preview without inspecting its filename', async attr => {
		const img = await extractImage(`src="/opaque-preview" ${attr}="photo" resource="/wiki/File:wrong.jpg"`);
		expect(img.getAttribute('src')).toBe('https://example.com/photo');
	});

	test.each(['data-srcset', 'data-lazy-srcset'])('%s replaces a preview srcset', async attr => {
		const img = await extractImage(`src="/preview" srcset="/preview 1x" ${attr}="/photo 1x, /large 2x"`);
		expect(img.getAttribute('srcset')).toBe('https://example.com/photo 1x, https://example.com/large 2x');
	});

	test.each([
		'data-original="/second" data-src="/first" data-lazy-src="/third"',
		'data-lazy-src="/third" data-src="/first" data-original="/second"'
	])('source precedence is independent of attribute order: %s', async attrs => {
		expect((await extractImage(attrs)).getAttribute('src')).toBe('https://example.com/first');
	});

	test('uses data-image-loader for inline previews without requiring an extension', async () => {
		const img = await extractImage('src="data:image/svg+xml,%3Csvg/%3E" data-image-loader="/photo" data-image-path="/wrong.jpg"');
		expect(img.getAttribute('src')).toBe('https://example.com/photo');
	});

	test('preserves both Wikipedia-style src and srcset in HTML', async () => {
		const img = await extractImage('resource="https://example.com/wiki/File:photo.jpg" src="//images.example.com/photo.jpg" srcset="//images.example.com/large.jpg 2x" loading="lazy"');
		expect(img.getAttribute('src')).toBe('https://images.example.com/photo.jpg');
		expect(img.getAttribute('srcset')).toBe('https://images.example.com/large.jpg 2x');
	});

	test('does not promote metadata when src is missing', async () => {
		const img = await extractImage('resource="/wiki/File:photo.jpg" data-backup="/wrong.jpg" loading="lazy"');
		expect(img?.getAttribute('src')).toBeFalsy();
	});

	test('does not promote metadata to srcset when only src exists', async () => {
		const img = await extractImage('src="/photo.jpg" data-metadata="/wrong.jpg 2x" loading="lazy"');
		expect(img.getAttribute('src')).toBe('https://example.com/photo.jpg');
		expect(img.hasAttribute('srcset')).toBe(false);
	});

	for (const attr of ['data-src', 'data-original', 'data-lazy-src', 'data-srcset', 'data-lazy-srcset', 'data-image-loader']) {
		test.each(['javascript:alert(1)', 'blob:https://example.com/id', 'data:text/html,<script>alert(1)</script>'])(`${attr} ignores unsafe source %s`, async value => {
			const img = await extractImage(`src="/safe.jpg" srcset="/safe.jpg 2x" ${attr}="${escapeHtml(value)}" onerror="alert(1)"`);
			expect(img.getAttribute('src')).toBe('https://example.com/safe.jpg');
			expect(img.getAttribute('srcset')).toBe('https://example.com/safe.jpg 2x');
			expect(img.hasAttribute('onerror')).toBe(false);
		});
	}
});

function findSmallImagesInBrowser(doc: Document) {
	vi.stubGlobal('window', doc.defaultView);
	try {
		return findSmallImages(doc, false);
	} finally {
		vi.unstubAllGlobals();
	}
}

test.each([
	{ height: 0, small: false },
	{ height: 16, small: true },
])('classifies a pending lazy image with a border and $height px of content', ({ height, small }) => {
	const html = readFileSync(join(__dirname, 'fixtures', 'issues--592-lazy-image-border.html'), 'utf8');
	const { window } = new JSDOM(html, { url });
	const doc = window.document;
	const photo = doc.images[0];
	// JSDOM has no layout. Simulate the content height and the two 1px borders separately.
	Object.defineProperty(photo, 'height', { value: height });
	photo.getBoundingClientRect = () => new window.DOMRect(0, 0, 642, height + 2);
	const images = findSmallImagesInBrowser(doc);
	expect(images.has('src:/river.svg')).toBe(small);
	expect(images.has('src:/marker.svg')).toBe(true);
	expect(images.has('src:/pin.svg')).toBe(true);
});

test('keeps CSS size checks for pending icons without a layout box', () => {
	const { window } = new JSDOM(`
		<style>.off { display: none } img { width: 16px; height: 16px }</style>
		<p class="off"><img src="/child.svg" loading="lazy" alt=""></p>
		<img class="off" src="/hidden.svg" loading="lazy" alt="">
	`, { url });
	const images = findSmallImagesInBrowser(window.document);
	expect(images.has('src:/child.svg')).toBe(true);
	expect(images.has('src:/hidden.svg')).toBe(true);
});

test('uses resolved CSS sizes for pending icons without suppressing the srcset fallback', () => {
	const { window } = new JSDOM(`
		<style>
			img { border: 1px solid }
			.capped { max-height: 16px }
			.fractional { height: 0.4px; border: none }
			.responsive { max-width: 20%; max-height: 600px }
		</style>
		<img class="capped" loading="lazy" src="/capped.svg">
		<img class="fractional" loading="lazy" src="/fractional.svg">
		<img class="responsive" loading="lazy" src="/photo.svg">
		<img class="responsive" loading="lazy" src="/cdn.svg" srcset="/cdn.svg?w=16 1x">
	`, { url });
	const doc = window.document;
	for (const img of doc.images) {
		img.getBoundingClientRect = () => img.classList.contains('fractional')
			? new window.DOMRect(0, 0, 640, 0.4)
			: new window.DOMRect(0, 0, 2, 2);
	}
	expect(findSmallImagesInBrowser(doc)).toEqual(new Set(['src:/capped.svg', 'src:/fractional.svg', 'src:/cdn.svg']));
});

test('a hidden thumbnail with only a size cap does not mark the same article photo as small', () => {
	const { window } = new JSDOM(`
		<style>.thumb { display: none; max-height: 24px }</style>
		<aside><img class="thumb" loading="lazy" src="/river.svg"></aside>
		<article><img src="/river.svg" width="640" height="480"></article>
	`, { url });
	expect(findSmallImagesInBrowser(window.document).has('src:/river.svg')).toBe(false);
});
