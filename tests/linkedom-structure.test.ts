import { describe, test, expect } from 'vitest';
import { parseHTML } from 'linkedom';
import { parseLinkedomHTML, normalizeDocumentStructure } from '../src/utils/linkedom-compat';

const ARTICLE =
	'<article><p>First paragraph of the sample article.</p><p>Second paragraph with additional detail.</p></article>';

describe('linkedom document structure normalization', () => {
	test('shape 1: moves metadata elements between </head> and <body> into head', () => {
		const html = `<!DOCTYPE html><html><head><title>Between Head And Body</title></head><script>window.x = 1;</script><style>body{margin:0}</style><link rel="icon" href="/favicon.ico"><body>${ARTICLE}</body></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
		expect(doc.body.textContent).toContain('Second paragraph with additional detail.');
		expect(doc.head.querySelector('title')?.textContent).toBe('Between Head And Body');
		expect(doc.head.querySelector('script')).not.toBeNull();
		expect(doc.head.querySelector('style')).not.toBeNull();
		expect(doc.head.querySelector('link')).not.toBeNull();
	});

	test('shape 1 with content: moves stray content before <body> to start of body in order', () => {
		const html = '<html><head></head><div class="banner">Banner</div><body><p>Text</p></body></html>';
		const doc = parseLinkedomHTML(html);

		expect(doc.body.firstElementChild?.className).toBe('banner');
		expect(doc.body.firstChild).toBe(doc.body.firstElementChild);
		expect(doc.body.textContent).toContain('Banner');
		expect(doc.body.textContent).toContain('Text');
	});

	test('shape 1 with multiple stray content nodes: preserves order at start of body', () => {
		const html = `<html><head><title>Stray Content</title></head><header>Top</header><div class="notice">Notice</div><body>${ARTICLE}</body></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.head.querySelector('title')?.textContent).toBe('Stray Content');
		expect(doc.body.children[0].tagName).toBe('HEADER');
		expect(doc.body.children[1].className).toBe('notice');
		expect(doc.body.children[2].tagName).toBe('ARTICLE');
		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
	});

	test('shape 2: creates head and moves leading metadata elements when <head> is missing', () => {
		const html = `<!DOCTYPE html><html><meta charset="utf-8"><title>No Head Tag</title><link rel="canonical" href="https://example.com/"><body>${ARTICLE}</body></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
		expect(doc.body.textContent).toContain('Second paragraph with additional detail.');
		expect(doc.head.querySelector('title')?.textContent).toBe('No Head Tag');
		expect(doc.head.querySelector('meta[charset="utf-8"]')).not.toBeNull();
		expect(doc.head.querySelector('link[rel="canonical"]')).not.toBeNull();
	});

	test('shape 3: moves elements before <head> into head', () => {
		const html = `<!DOCTYPE html><html><meta charset="utf-8"><head><title>Before Head</title></head><body>${ARTICLE}</body></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
		expect(doc.body.textContent).toContain('Second paragraph with additional detail.');
		expect(doc.head.querySelector('title')?.textContent).toBe('Before Head');
		expect(doc.head.querySelector('meta[charset="utf-8"]')).not.toBeNull();
	});

	test('shape 4a: handles script before <html>', () => {
		const html = `<script>window.boot = true;</script><html><head><title>Script Before Html</title></head><body>${ARTICLE}</body></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.documentElement.tagName).toBe('HTML');
		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
		expect(doc.body.textContent).toContain('Second paragraph with additional detail.');
		expect(doc.head.querySelector('title')?.textContent).toBe('Script Before Html');
		expect(doc.head.querySelector('script')).not.toBeNull();
	});

	test('shape 4b: handles <head> before <html>', () => {
		const html = `<head><title>Head Before Html</title></head><html><body>${ARTICLE}</body></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.documentElement.tagName).toBe('HTML');
		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
		expect(doc.body.textContent).toContain('Second paragraph with additional detail.');
		expect(doc.head.querySelector('title')?.textContent).toBe('Head Before Html');
	});

	test('shape 4c: handles missing <html> wrapper', () => {
		const html = `<head><title>No Html Tag</title></head><body>${ARTICLE}</body>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.documentElement.tagName).toBe('HTML');
		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
		expect(doc.body.textContent).toContain('Second paragraph with additional detail.');
		expect(doc.head.querySelector('title')?.textContent).toBe('No Html Tag');
	});

	test('shape 5: unwraps nested <html>', () => {
		const html = `<html><html><head><title>Nested Html</title></head><body>${ARTICLE}</body></html></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.documentElement.tagName).toBe('HTML');
		expect(doc.documentElement.querySelector('html')).toBeNull();
		expect(doc.body.textContent).toContain('First paragraph of the sample article.');
		expect(doc.body.textContent).toContain('Second paragraph with additional detail.');
		expect(doc.head.querySelector('title')?.textContent).toBe('Nested Html');
	});

	test('leaves a normal html > head, body document untouched', () => {
		const html = `<!DOCTYPE html><html><head><title>Normal Page</title></head><body>${ARTICLE}</body></html>`;
		const { document } = parseHTML(html);
		const bodyBefore = document.body;
		const headBefore = document.head;

		normalizeDocumentStructure(document as unknown as Document);

		expect(document.body).toBe(bodyBefore);
		expect(document.head).toBe(headBefore);
	});

	test('leaves elements after <body> in place', () => {
		const html = `<html><meta charset="utf-8"><head><title>Trailing Script</title></head><body>${ARTICLE}</body><script id="after">1</script></html>`;
		const doc = parseLinkedomHTML(html);

		expect(doc.body.nextElementSibling?.id).toBe('after');
		expect(doc.head.querySelector('#after')).toBeNull();
	});

	test('leaves tree alone after root step when there is no <body>', () => {
		const html = '<html><meta charset="utf-8"><title>No Body</title></html>';
		const doc = parseLinkedomHTML(html);

		expect(Array.from(doc.documentElement.children).map((el) => el.tagName)).toEqual(['META', 'TITLE']);
	});
});
