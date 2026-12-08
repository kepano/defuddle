import { describe, expect, test } from 'vitest';
import { Defuddle } from '../src/node';
import { extractLargestUrlFromSrcset, parseSrcsetEntries } from '../src/elements/images';
import { parseDocument } from './helpers';

// The regex parseSrcsetEntries replaced. It finds the same entries, in quadratic time.
function regexEntries(srcset: string, widthsOnly = false): string[] {
	const entryPattern = widthsOnly ? /(.+?)\s+(\d+(?:\.\d+)?)(w)/g : /(.+?)\s+(\d+(?:\.\d+)?)([wx])/g;
	const entries: string[] = [];
	let match;
	let lastIndex = 0;
	while ((match = entryPattern.exec(srcset)) !== null) {
		let url = match[1].trim();
		if (lastIndex > 0) url = url.replace(/^,\s*/, '');
		lastIndex = entryPattern.lastIndex;
		entries.push(`${url} ${match[2]}${match[3]}`);
	}
	return entries;
}

function entries(srcset: string, widthsOnly = false): string[] {
	return parseSrcsetEntries(srcset, widthsOnly).map(({ url, descriptor }) => `${url} ${descriptor}`);
}

const samples = [
	'',
	'a.jpg',
	'a.jpg 1x, b.jpg 2x',
	'a.jpg 1x,b.jpg 2x',
	'  a.jpg   1.5x ,b.jpg 3x',
	'a.jpg 300w, b.jpg 1200w, c.jpg 600w',
	'a.jpg\n800w,\nb.jpg\n1600w',
	'a.jpg, b.jpg 2x',
	'a.jpg 2x b.jpg',
	'a.jpg 1x 2x',
	'a.jpg 100wide',
	' 1x',
	'x 1x',
	'https://substackcdn.com/image/fetch/$s_!YemM!,w_424,c_limit,f_webp/https%3A%2F%2Fa.jpg 424w, https://substackcdn.com/image/fetch/$s_!YemM!,w_848,c_limit,f_webp/https%3A%2F%2Fa.jpg 848w',
	'data:image/svg+xml;base64,AAAA 1x, https://example.com/real.jpg 2x',
	'data:image/png;base64,iVBORw0KGgo=',
];

// Deterministic random srcsets built from separators, descriptors and URL pieces
function randomSamples(count: number): string[] {
	const parts = ['a.jpg', 'b,c.jpg', ' ', '  ', ',', '\t', '\n', '\r\n', '1x', '2x', '300w', '1.5x', '9', 'w', 'x', 'data:image/svg+xml;x'];
	let seed = 1;
	const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
	return Array.from({ length: count }, () => {
		let srcset = '';
		const length = 1 + Math.floor(next() * 12);
		for (let i = 0; i < length; i++) srcset += parts[Math.floor(next() * parts.length)];
		return srcset;
	});
}

describe('parseSrcsetEntries', () => {
	test.each(samples)('finds the same entries as the entry regex for %j', srcset => {
		expect(entries(srcset)).toEqual(regexEntries(srcset));
		expect(entries(srcset, true)).toEqual(regexEntries(srcset, true));
	});

	test('finds the same entries as the entry regex for generated srcsets', () => {
		for (const srcset of randomSamples(20000)) {
			expect(entries(srcset), JSON.stringify(srcset)).toEqual(regexEntries(srcset));
			expect(entries(srcset, true), JSON.stringify(srcset)).toEqual(regexEntries(srcset, true));
		}
	});

	test('keeps commas inside URLs', () => {
		expect(extractLargestUrlFromSrcset('https://cdn.example.com/a,w_424.jpg 424w, https://cdn.example.com/a,w_848.jpg 848w'))
			.toBe('https://cdn.example.com/a,w_848.jpg');
	});
});

describe('long srcset values', () => {
	// Pages saved with SingleFile inline images as data: URIs, often in a srcset
	// with no descriptor. The entry regex took minutes on a few hundred kB.
	const dataUri = `data:image/jpeg;base64,${'A'.repeat(512 * 1024)}`;
	const url = 'https://example.com/article';
	const filler = '<p>This article carries enough surrounding prose that the extractor keeps the images during content extraction.</p>';

	test('parses a descriptor-less data: URI in linear time', () => {
		const start = performance.now();
		expect(parseSrcsetEntries(dataUri)).toEqual([]);
		expect(extractLargestUrlFromSrcset(dataUri)).toBe(dataUri);
		expect(performance.now() - start).toBeLessThan(1000);
	});

	test('parses a page with data: URIs in picture and img srcsets', async () => {
		const doc = parseDocument(`<html><head><title>Saved page</title></head><body><article>${filler}
			<picture><source srcset="${dataUri}"><img src="https://example.com/a.jpg" alt="A photo"></picture>
			<img src="https://example.com/b.jpg" srcset="${dataUri}" alt="Another photo">
			${filler}</article></body></html>`, url);
		const result = await Defuddle(doc, url);
		expect(result.content).toContain('enough surrounding prose');
	}, 10000);
});
