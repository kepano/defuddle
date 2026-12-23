import { describe, expect, test } from 'vitest';
import { Defuddle } from '../src/node';
import { parseDocument } from './helpers';

const URL_ = 'https://example.com/article';
const paragraph = '<p>The library opened its new reading room on Monday after a year of work on the roof and the floor, and the first visitors arrived before the doors were unlocked.</p>';

// A short block with no sentence punctuation, so that only its score decides
async function keeps(attributes: string) {
	const html = `<!DOCTYPE html><html><head><title>Reading room</title></head><body><article><h1>Reading room</h1>
		${paragraph.repeat(4)}<div ${attributes}>Tickets for the evening tour</div>${paragraph.repeat(4)}</article></body></html>`;
	const result = await Defuddle(parseDocument(html, URL_), URL_);
	return result.content.includes('Tickets for the evening tour');
}

describe('Ad words in class and id names', () => {
	test.each([
		'class="lead-time"', 'class="thread-head"', 'class="read-more"', 'class="headshot"', 'class="downloads"',
		'id="road-works"',
	])('keeps a short block with %s', async attributes => {
		expect(await keeps(attributes)).toBe(true);
	});

	test.each([
		'class="ad-slot"', 'class="box ad-unit"', 'class="top_ads"', 'class="adSlot"', 'class="google-ads"',
		'id="ads"',
	])('still removes a short block with %s', async attributes => {
		expect(await keeps(attributes)).toBe(false);
	});
});
