import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index';
import { parseDocument } from './helpers';

const TEST_URL = 'https://example.com/blog/sample-post/';

function parseAuthor(head: string, bodyExtra: string): string {
	const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Sample Article</title>
  ${head}
</head>
<body>
  <main>
    <article>
      <h1>Sample Article</h1>
      ${bodyExtra}
      <p>This opening paragraph provides enough context for the article extractor to recognize the main body cleanly without relying on external layout cues.</p>
      <p>A second paragraph adds ordinary prose so the document resembles a real blog post rather than a minimal stub.</p>
      <p>The closing paragraph rounds out the article body and ensures consistent extraction behavior across DOM implementations.</p>
    </article>
  </main>
</body>
</html>`;
	const doc = parseDocument(html, TEST_URL);
	const result = new Defuddle(doc, { url: TEST_URL }).parse();
	return result.author;
}

describe('Author label and link-text filtering', () => {
	test('falls through from URL-only article:author meta to name="author"', () => {
		const author = parseAuthor(
			`<meta property="article:author" content="https://www.facebook.com/someone/">
			 <meta name="author" content="Jane Smith">`,
			''
		);
		expect(author).toBe('Jane Smith');
	});

	test('reads <meta itemprop="author" content="..."> in the body', () => {
		const author = parseAuthor(
			'',
			`<meta itemprop="author" content="Jane Smith">`
		);
		expect(author).toBe('Jane Smith');
	});

	test('reads itemprop="name" content and skips Written by prefix span', () => {
		const author = parseAuthor(
			'',
			`<span itemprop="author" itemscope><span itemprop="name" content="Jane Smith"></span></span>
			 <div class="author"><span>Written by</span> <a href="/team/jane/">Jane Smith</a></div>`
		);
		expect(author).toBe('Jane Smith');
	});

	test('strips leading By from multi-author byline', () => {
		const author = parseAuthor(
			'',
			`<span class="author">By Jane Smith with Alex Lee</span>`
		);
		expect(author).toBe('Jane Smith with Alex Lee');
	});

	test('strips leading By: prefix', () => {
		const author = parseAuthor(
			'',
			`<span class="author">By: Jane Smith</span>`
		);
		expect(author).toBe('Jane Smith');
	});

	test('deduplicates rel="author" links after stripping By prefix', () => {
		const author = parseAuthor(
			'',
			`<a rel="author" href="/author/jane/">By Jane Smith</a>
			 <a rel="author" href="/author/jane/">Jane Smith</a>`
		);
		expect(author).toBe('Jane Smith');
	});

	test('skips See Full Bio link text on author URL', () => {
		const author = parseAuthor(
			'',
			`<span class="author">Jane Smith</span>
			 <a href="/author/jane/">See Full Bio</a>`
		);
		expect(author).toBe('Jane Smith');
	});

	test('skips nested By prefix span and View more posts rel="author" link', () => {
		const author = parseAuthor(
			'',
			`<a href="/author/jane/"><span class="post-info-item"><span class="post-info-prefix">By</span> Jane Smith</span></a>
			 <a rel="author" href="/author/jane/">View more posts</a>
			 <a href="/author/jane/">View all posts by Jane Smith →</a>`
		);
		expect(author).toBe('Jane Smith');
	});
});
