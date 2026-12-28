import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, test, expect } from 'vitest';
import { Defuddle } from '../src/node';
import { parseDocument } from './helpers';

const URL = 'https://example.com/case-note';
const FIXTURE = readFileSync(join(__dirname, 'fixtures/issues--445-comment-analysis.html'), 'utf-8');
const ANALYSIS = 'The court appeared to have little difficulty';
const CONCLUSION = 'There are benefits to this approach';

async function extract(html: string) {
	return Defuddle(parseDocument(html, URL), URL);
}

describe('Comment analysis sections (#445)', () => {
	test.each(['Comment', 'comment', 'COMMENT'])('preserves the label %s and following prose', async label => {
		const html = FIXTURE.replace('<strong>Comment</strong>', `<strong>${label}</strong>`);
		const result = await extract(html);

		expect(result.content).toContain(`<strong>${label}</strong>`);
		expect(result.content).toContain(ANALYSIS);
		expect(result.content).toContain(CONCLUSION);
	});

	test('still removes an explicitly marked comments section', async () => {
		const html = FIXTURE.replace('</article>', `
			<div id="comments">
				<p>Comments</p>
				<p>A reader response that should not be included.</p>
			</div>
		</article>`);
		const result = await extract(html);

		expect(result.content).toContain(ANALYSIS);
		expect(result.content).toContain(CONCLUSION);
		expect(result.content).not.toContain('Comments');
		expect(result.content).not.toContain('A reader response');
	});

	test.each(['Leave a comment', 'Leave a reply'])('still removes the trailing %s prompt', async prompt => {
		const html = FIXTURE.replace('</article>', `
			<p>${prompt}</p>
			<p>Sign in to join the discussion.</p>
		</article>`);
		const result = await extract(html);

		expect(result.content).toContain(ANALYSIS);
		expect(result.content).toContain(CONCLUSION);
		expect(result.content).not.toContain(prompt);
		expect(result.content).not.toContain('Sign in');
	});
});

describe('"Comments" in a sentence or a table', () => {
	// Long enough that Defuddle doesn't retry without content patterns
	const prose = '<h1>Guide</h1>' + '<p>The template holds placeholders, and each of them is replaced by a value when it is rendered. A placeholder can hold a variable, a filter or an expression. The rest of the text is copied to the output without any change, including its spaces and its line breaks.</p>'.repeat(5);
	const page = (body: string) => `<!doctype html><html><head><title>Guide</title></head><body><main>${prose}${body}</main></body></html>`;

	test.each([
		['list item', '<ul><li><p><code>{# #}</code> for <a href="#notes"><span>Comments</span></a> not included in the text</p></li></ul>'],
		['paragraph', '<p>See <a href="#notes"><em><span>Comments</span></em></a>.</p>'],
		['definition', '<dl><dt>Notes</dt><dd>Read <span>Comments</span> before you start.</dd></dl>'],
		['table header', '<table><thead><tr><th><p>Option</p></th><th><p>Comments</p></th></tr></thead><tbody><tr><td><p>trim</p></td><td><p>Off by default</p></td></tr></tbody></table>'],
		['table cell', '<table><thead><tr><th>Element</th><th>Section</th></tr></thead><tbody><tr><td><p>Note</p></td><td><p><a href="#notes"><span>Comments</span></a></p></td></tr></tbody></table>'],
	])('keeps the text after it in a %s', async (_name, sentence) => {
		const result = await extract(page(`${sentence}<h2>Variables</h2><p>A variable that does not exist is printed as an empty string.</p>`));

		expect(result.content).toContain('Comments');
		expect(result.content).toContain('printed as an empty string');
	});

	test.each([
		['alone in a paragraph', '<p><strong><span>Comments</span></strong></p>'],
		['with a counter', '<div><span>Comments</span> (3)</div>'],
		['in a layout table', '<table><tr><td><p>Comments</p></td></tr></table>'],
		['in a row of links', '<div><a href="#share"><span>Share</span></a> <a href="#talk"><span>Comments</span></a></div>'],
	])('still removes what follows a label %s', async (_name, label) => {
		const result = await extract(page(`${label}<div><p>Great post, thanks for sharing it with us.</p></div>`));

		expect(result.content).toContain('replaced by a value');
		expect(result.content).not.toContain('Great post');
	});
});
