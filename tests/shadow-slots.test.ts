import { describe, test, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/node';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';

const PARA = '<p>Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ut enim ad minim veniam quis nostrud exercitation ullamco laboris.</p>';
const URL_ = 'https://example.com/slots';

describe.each([
	['linkedom', 'readable'],
	['linkedom', 'stamped'],
	['jsdom', 'readable'],
	['jsdom', 'stamped'],
])('Shadow DOM slots (%s, %s root)', (implementation, access) => {
	function parse(body: string, shadows: Record<string, string>): Document {
		const html = `<!DOCTYPE html><html><head><title>Slots</title></head><body>${body}</body></html>`;
		const doc: Document = implementation === 'jsdom'
			? new JSDOM(html, { url: URL_ }).window.document
			: parseLinkedomHTML(html, URL_);
		for (const [selector, shadowHtml] of Object.entries(shadows)) {
			const host = doc.querySelector(selector)!;
			const root = host.attachShadow({ mode: 'open' });
			// A content script sees an empty root; a main-world script stamps its HTML.
			if (access === 'stamped') host.setAttribute('data-defuddle-shadow', shadowHtml);
			else root.innerHTML = shadowHtml;
		}
		return doc;
	}

	test('keeps an article shown through a wrapper\'s slot', async () => {
		const result = await Defuddle(parse(
			`<x-provider><article><h1>Slots</h1>${PARA}<p>Slotted text worth keeping.</p>${PARA}</article></x-provider>`,
			{ 'x-provider': '<slot></slot>' }
		), URL_);

		expect(result.content).toContain('Slotted text worth keeping.');
	});

	test('keeps a shadow root inside slotted content', async () => {
		const result = await Defuddle(parse(
			'<x-provider><main><x-article></x-article></main></x-provider>',
			{
				'x-provider': '<slot></slot>',
				'x-article': `<article><h1>Slots</h1>${PARA}<p>Nested shadow text worth keeping.</p>${PARA}</article>`,
			}
		), URL_);

		expect(result.content).toContain('Nested shadow text worth keeping.');
	});

	test('puts children in the slot with their name', async () => {
		const result = await Defuddle(parse(
			`<article><h1>Slots</h1>${PARA}<x-card>Body text.<span slot="lead">Lead text.</span></x-card>${PARA}</article>`,
			{ 'x-card': '<p><slot name="lead">Default lead.</slot></p><p><slot></slot></p><p><slot name="note">Default note.</slot></p>' }
		), URL_);

		const text = result.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
		expect(text).toContain('Lead text. Body text. Default note.');
		expect(text).not.toContain('Default lead.');
	});

	test('puts a child with its own shadow root in the slot with its name', async () => {
		const result = await Defuddle(parse(
			`<article><h1>Slots</h1>${PARA}<x-card>Body text.<x-lead slot="lead"></x-lead></x-card>${PARA}</article>`,
			{ 'x-card': '<div><slot name="lead"></slot></div><p><slot></slot></p>', 'x-lead': '<p>Lead text.</p>' }
		), URL_);

		const text = result.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
		expect(text).toContain('Lead text. Body text.');
	});

	test('drops children no slot shows', async () => {
		const result = await Defuddle(parse(
			`<article><h1>Slots</h1>${PARA}<x-card><p>Unslotted text.</p><p slot="missing">Text for a missing slot.</p></x-card>${PARA}</article>`,
			{ 'x-card': '<p>Shadow text worth keeping.</p>' }
		), URL_);

		expect(result.content).toContain('Shadow text worth keeping.');
		expect(result.content).not.toContain('Unslotted text.');
		expect(result.content).not.toContain('Text for a missing slot.');
	});
});
