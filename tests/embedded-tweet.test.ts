import { describe, expect, test } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/node';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';

const URL_ = 'https://example.com/post';
const PROSE = '<p>This article explores interface patterns for visible hypertext links and parallel documents with enough prose to anchor main content extraction cleanly.</p>';

describe.each(['linkedom', 'jsdom'])('Embedded tweet preservation (%s)', implementation => {
	function parse(html: string): Document {
		if (implementation === 'jsdom') {
			return new JSDOM(html, { url: URL_ }).window.document as unknown as Document;
		}
		return parseLinkedomHTML(html, URL_);
	}

	test('keeps wrapped blockquote.twitter-tweet while removing non-tweet social replies', async () => {
		const html = `<!doctype html><html><head><title>Hypertext Patterns</title></head><body><main><article>
			<h1>Hypertext Patterns</h1>
			${PROSE.repeat(3)}
			<p>Someone built a demo of parallel pages:</p>
			<div class="tweet-embed"><astro-embed-tweet><blockquote class="twitter-tweet"><p lang="en" dir="ltr">&quot;parallel pages, visibly connected&quot; <a href="https://t.co/example">pic.twitter.com/example</a></p>&mdash; Example (@example) <a href="https://twitter.com/example/status/1234567890">June 15, 2020</a></blockquote></astro-embed-tweet></div>
			${PROSE.repeat(2)}
			<div class="reply"><a href="https://twitter.com/reader/status/9876543210">replied</a> <span>Thanks for sharing this post!</span></div>
		</article></main></body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).toContain('> "parallel pages, visibly connected"');
		expect(result.content).toContain('https://twitter.com/example/status/1234567890');
		expect(result.content).not.toContain('Thanks for sharing this post!');
	});
});
