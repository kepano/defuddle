import { describe, expect, test } from 'vitest';
import { Defuddle } from '../src/node';
import { parseDocument } from './helpers';

const URL_ = 'https://example.com/article';

const paragraphs = [
	'The library opened its new reading room on Monday after a year of work on the roof and the floor, and the first visitors arrived before the doors were unlocked.',
	'Staff moved about four thousand books by hand, using borrowed trolleys and a great many cardboard boxes, then checked each shelf against the old catalogue.',
	'The long tables came from a school that had closed. They were sanded, oiled and fitted with lamps, and they seat more people than the old desks did.',
	'Opening hours stay the same for now, although the council has said it will look again at Saturday afternoons once the autumn visitor figures are in.',
].map(text => `<p class="body">${text}</p>`);

const form = '<form action="/join"><input type="email" name="email"><button>Join</button></form>';
const box = (inner: string) => `<div class="w1">${inner}</div>`;
const invalid = '<p>Please enter a valid email address.</p>';
const consent = '<p>By clicking Join, you agree to our Terms of Service and Privacy Policy.</p>';

const page = (inner: string) => `<!DOCTYPE html><html><head><title>Reading room</title></head><body><article><h1>Reading room</h1>${inner}</article></body></html>`;

async function extractPage(html: string) {
	const result = await Defuddle(parseDocument(html, URL_), URL_, { debug: true });
	const text = parseDocument(`<!DOCTYPE html><html><body>${result.content}</body></html>`, URL_).body.textContent;
	return { text, removals: result.debug!.removals };
}

// The extra markup sits in the middle of the article
const extract = (extra: string) => extractPage(page(paragraphs[0] + paragraphs[1] + extra + paragraphs[2] + paragraphs[3]));
// The extra markup ends the article
const extractLast = (extra: string) => extractPage(page(paragraphs.join('') + extra));

describe('Notices left by an email form', () => {
	test.each([
		['a field check', box(form + invalid), 'valid email address'],
		['a consent line', box(form + consent), 'you agree to our'],
		['a notice of a form without a wrapper', form + invalid, 'valid email address'],
		['several notices', box(form + invalid + consent), 'you agree to our'],
		['a notice outside the wrapper of the form', box(box(form) + `<div class="w2">${invalid}</div>`), 'valid email address'],
		['a captcha notice', box(`${form}<p>This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.</p>`), 'reCAPTCHA'],
	])('removes %s', async (_name, extra, gone) => {
		for (const run of [extract, extractLast]) {
			const { text, removals } = await run(extra);
			expect(text).not.toContain(gone);
			expect(text).toContain('Saturday afternoons');
			expect(removals.some(removal => removal.step === 'removeFormNotices')).toBe(true);
		}
	});

	// Nothing in the markup tells these from the article's own text
	test.each([
		['a subheading over the form', `<section><h2>Where the money went</h2>${box(form + invalid)}</section>`, 'Where the money went'],
		['a subheading in the wrapper of the form', box(`<h2>Where the money went</h2>${form}${invalid}`), 'Where the money went'],
		['a subheading over a short list', box(`<h2>What to bring</h2><ul><li>Gloves</li><li>A trowel</li></ul>${form}${invalid}`), 'What to bringGlovesA trowel'],
		['a subheading over a list of one', box(`<h2>What to bring</h2><ul><li>Gloves</li></ul>${form}${invalid}`), 'What to bringGloves'],
		['a sentence that says sign up', box(`<p>Residents must sign up before Friday or lose their plot.</p>${form}`), 'Residents must sign up before Friday or lose their plot.'],
		['a sentence that says sign up, after the form', box(`${form}<p>Residents must sign up before Friday or lose their plot.</p>`), 'Residents must sign up before Friday or lose their plot.'],
		['a call to action', box(`<p>Sign up for a plot by email before Friday.</p>${form}${invalid}`), 'Sign up for a plot by email before Friday.'],
		['a call to action in a named wrapper', `<div class="join-signup"><p>Sign up before Friday to keep a plot.</p>${form}${invalid}</div>`, 'Sign up before Friday to keep a plot.'],
		['a short paragraph with a link', box(`<p>The <a href="/rota">watering rota</a> is on the shed door.</p>${form}${invalid}`), 'The watering rota is on the shed door.'],
		['a short paragraph with a link, after the notice', box(`${form}${invalid}<p>The <a href="/rota">watering rota</a> is on the shed door.</p>`), 'The watering rota is on the shed door.'],
		['a sentence about a newsletter', box(`<p>The parish newsletter printed the full plan in May.</p>${form}${invalid}`), 'The parish newsletter printed the full plan in May.'],
		['a sentence about an inbox', box(`<p>Her inbox held forty complaints by noon.</p>${form}`), 'Her inbox held forty complaints by noon.'],
		['a short line outside a paragraph', box(`<div>The roof was never fixed.</div>${form}${invalid}`), 'The roof was never fixed.'],
		['a bold lead-in', box(`<div><strong>Day two.</strong></div>${form}${invalid}`), 'Day two.'],
		['a sentence that opens with a notice', box(`${form}<div><span>Please enter a valid email address</span> was all it said.</div>`), 'Please enter a valid email address was all it said.'],
		['a list item worded like a notice', `<ol><li>${form}</li><li>Please enter a valid email address.</li></ol>`, 'Please enter a valid email address.'],
		['a caption', box(`<div class="c1">The old desks, stacked in the yard.</div>${form}${invalid}`), 'The old desks, stacked in the yard.'],
		['a correction', box(`<p>Correction: an earlier version gave the wrong opening day.</p>${form}${invalid}`), 'Correction: an earlier version'],
		['a sentence that opens like a consent line', box(`${form}<p>By signing up, residents agreed to weed the path.</p>`), 'By signing up, residents agreed to weed the path.'],
		['a consent line that goes on', box(`${form}<p>By signing up, you agree to our terms, which run to nine pages.</p>`), 'which run to nine pages'],
		['a sentence behind a notice in one paragraph', box(`${form}<p>Please enter a valid email address. The fair opens at noon.</p>`), 'The fair opens at noon.'],
		['a notice quoted by the text', box(`${form}<p>For a week the page only said:</p>${invalid}`), 'Please enter a valid email address.'],
		['a notice quoted before the form', box(`<p>For a week the page only said:</p>${invalid}${form}`), 'Please enter a valid email address.'],
		['a notice beside a form without an email field', box(`<form><input type="search" name="q"><button>Go</button></form>${invalid}`), 'Please enter a valid email address.'],
		['a notice shown by an article with code', `<p>The check is <code>input.validity</code>.</p>${box(form + invalid)}`, 'Please enter a valid email address.'],
	])('keeps %s', async (_name, extra, kept) => {
		expect((await extract(extra)).text).toContain(kept);
		expect((await extractLast(extra)).text).toContain(kept);
	});

	test('keeps the last paragraph of a story that ends in a form', async () => {
		const { text } = await extractPage(page(`${paragraphs.join('')}<div><p>Sign up at the desk.</p>${form}${invalid}</div>`));
		expect(text).toContain('Sign up at the desk.');
		expect(text).not.toContain('valid email address');
	});
});
