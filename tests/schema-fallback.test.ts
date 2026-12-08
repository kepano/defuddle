import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index';
import { parseDocument } from './helpers';

/**
 * Tests for the schema.org text fallback path in parse().
 *
 * When schema.org structured data contains more text (via `text` or
 * `articleBody`) than the content scorer extracted, defuddle searches
 * the DOM for the element matching the schema text and returns its HTML.
 */
describe('Schema.org text fallback', () => {
	test('uses schema text when it has more words than extracted content', () => {
		// Short visible article + longer schema.org text → fallback triggers
		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Test Post</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "This is a much longer post body that contains significantly more words than the short article element. It goes on and on with additional sentences to ensure the word count exceeds the extracted content. Here is even more text to make absolutely sure we cross the threshold. The schema text fallback should kick in when this text is longer than what the scorer found."
			}
			</script>
		</head>
		<body>
			<nav><a href="/">Home</a></nav>
			<div id="feed">
				<div class="post" id="other-post">
					<p>Some other post in the feed that is not what we want.</p>
				</div>
				<div class="post" id="target-post">
					<p>This is a much longer post body that contains significantly more words than the short article element. It goes on and on with additional sentences to ensure the word count exceeds the extracted content. Here is even more text to make absolutely sure we cross the threshold. The schema text fallback should kick in when this text is longer than what the scorer found.</p>
				</div>
			</div>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const defuddle = new Defuddle(doc);
		const result = defuddle.parse();

		expect(result.content).toContain('This is a much longer post body');
		expect(result.content).toContain('schema text fallback should kick in');
	});

	test('uses articleBody from schema.org data', () => {
		const articleBody = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.';

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Article Page</title>
			<script type="application/ld+json">
			{
				"@type": "Article",
				"articleBody": "${articleBody}"
			}
			</script>
		</head>
		<body>
			<header><h1>My Blog</h1></header>
			<main>
				<article>
					<p>${articleBody}</p>
				</article>
			</main>
			<footer>Copyright 2024</footer>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const defuddle = new Defuddle(doc);
		const result = defuddle.parse();

		expect(result.content).toContain('Lorem ipsum dolor sit amet');
		expect(result.content).toContain('fugiat nulla pariatur');
	});

	test('does not use schema fallback when extracted content has more words', () => {
		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Good Extraction</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "Short schema text."
			}
			</script>
		</head>
		<body>
			<article>
				<h1>Full Article</h1>
				<p>This article has plenty of content that the scorer will extract correctly. It contains multiple paragraphs with enough words to exceed the schema text length. The content scorer should pick this up as the main content without needing the schema fallback.</p>
				<p>Here is another paragraph with even more content to make the word count higher. We want to ensure the extracted content exceeds the schema text word count so the fallback does not trigger.</p>
				<p>And a third paragraph for good measure, with additional words and sentences to pad out the content even further beyond what the schema text contains.</p>
			</article>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const defuddle = new Defuddle(doc);
		const result = defuddle.parse();

		// Should use the normally extracted content, not the short schema text
		expect(result.content).toContain('Full Article');
		expect(result.content).toContain('multiple paragraphs');
	});

	test('falls back to schema text string when no DOM element matches', () => {
		// Schema text that does NOT appear in the DOM at all
		const schemaText = 'This unique schema text does not appear anywhere in the visible DOM body content. It has enough words to trigger the fallback path. We need quite a few words here to exceed the extracted content word count. Adding more sentences to be safe and ensure we trigger the right code path.';

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>No Match Page</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "${schemaText}"
			}
			</script>
		</head>
		<body>
			<div>
				<p>Tiny content.</p>
			</div>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const defuddle = new Defuddle(doc);
		const result = defuddle.parse();

		// When no DOM match, the raw schema text is used
		expect(result.content).toContain('unique schema text does not appear');
	});

	test('schema fallback finds the smallest matching element', () => {
		const postText = 'This is the target post content with enough words to trigger the schema text fallback mechanism. It needs to be long enough that its word count exceeds whatever the scorer extracted from the page. Adding more sentences here to pad the word count sufficiently.';

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Feed Page</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "${postText}"
			}
			</script>
		</head>
		<body>
			<div id="wrapper">
				<div id="feed">
					<div class="post">
						<p>First post in the feed with different content entirely.</p>
					</div>
					<div class="post" id="target">
						<p>${postText}</p>
					</div>
					<div class="post">
						<p>Third post with yet more different content.</p>
					</div>
				</div>
			</div>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const defuddle = new Defuddle(doc);
		const result = defuddle.parse();

		// Should match the target post, not the larger wrapper
		expect(result.content).toContain('target post content');
		// Should NOT include other posts
		expect(result.content).not.toContain('First post in the feed');
		expect(result.content).not.toContain('Third post with yet more');
	});

	test('schema fallback preserves inline formatting in matched element', () => {
		const plainText = 'This post has formatted content with bold text and italic text and a link to example site. It needs enough words to trigger the schema fallback path so we keep adding more content here.';

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Formatted Post</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "${plainText}"
			}
			</script>
		</head>
		<body>
			<div>
				<p>Nav item</p>
			</div>
			<div class="post">
				<p>This post has <strong>formatted content</strong> with <em>bold text</em> and <em>italic text</em> and a <a href="https://example.com">link to example site</a>. It needs enough words to trigger the schema fallback path so we keep adding more content here.</p>
			</div>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const defuddle = new Defuddle(doc);
		const result = defuddle.parse();

		// Should preserve HTML formatting
		expect(result.content).toContain('<strong>formatted content</strong>');
		expect(result.content).toContain('href="https://example.com');
	});

	test('ignores short schema.org articleBody excerpt when body has full article', () => {
		const dek = 'The director tells us about the original plot, new capture technology, and a cast that looks more like a festival lineup than a game ensemble.';
		const paragraphs = Array.from({ length: 12 }, (_, i) =>
			`<p>Paragraph ${i + 1} of the real article body. The interview goes on at length about how the sequel was made, what changed from the first game, and why some story elements were kept.</p>`
		).join('\n');

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Example interview</title>
			<script type="application/ld+json">
			{
				"@context": "https://schema.org",
				"@type": "NewsArticle",
				"headline": "Example interview",
				"articleBody": "${dek}"
			}
			</script>
		</head>
		<body>
			<div class="_wrap_a1b2c">
				<div class="_head_x9y8z">
					<h1>Example interview</h1>
					<div class="_dek_q7w6e">${dek}</div>
				</div>
				<div class="_body_m3n4b">
					${paragraphs}
				</div>
			</div>
		</body>
		</html>`;

		const doc = parseDocument(html, 'https://example.com/interview');
		const result = new Defuddle(doc, { url: 'https://example.com/interview' }).parse();

		expect(result.content).toContain('Paragraph 1 of the real article body');
		expect(result.content).toContain('Paragraph 12 of the real article body');
		expect(result.wordCount).toBeGreaterThan(200);
	});

	test('ignores short schema.org articleBody when paragraphs are direct children of body', () => {
		const dek = 'A brief summary of the story that also appears as the standfirst.';
		const paragraphs = Array.from({ length: 10 }, (_, i) =>
			`<p>Paragraph ${i + 1} of the full story with plenty of prose and details about the subject being covered in depth here.</p>`
		).join('\n');

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Direct Paragraphs</title>
			<script type="application/ld+json">
			{
				"@type": "Article",
				"articleBody": "${dek}"
			}
			</script>
		</head>
		<body>
			<div class="dek">${dek}</div>
			${paragraphs}
		</body>
		</html>`;

		const doc = parseDocument(html, 'https://example.com/story');
		const result = new Defuddle(doc, { url: 'https://example.com/story' }).parse();

		expect(result.content).toContain('Paragraph 1 of the full story');
		expect(result.content).toContain('Paragraph 10 of the full story');
	});

	test('still uses schema fallback when wrapper contains a large inline script', () => {
		const postText = 'This is the target post content with enough words to be matched by schema fallback. It is a complete post rather than a short excerpt, and we want to make sure a large inline script in a wrapper div does not cause it to be ignored.';
		const bigScriptPayload = 'word '.repeat(2000);

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Next.js Page</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "${postText}"
			}
			</script>
		</head>
		<body>
			<div id="__next">
				<nav><a href="/">Home</a></nav>
				<div class="post" id="target-post">
					<p>${postText}</p>
				</div>
				<div class="post" id="other-post">
					<p>Another unrelated post in the feed.</p>
				</div>
				<script id="__NEXT_DATA__" type="application/json">${bigScriptPayload}</script>
			</div>
		</body>
		</html>`;

		const doc = parseDocument(html, 'https://example.com/post');
		const result = new Defuddle(doc, { url: 'https://example.com/post' }).parse();

		expect(result.content).toContain('target post content');
		expect(result.content).not.toContain('Another unrelated post');
	});
});

/**
 * Security tests for the schema.org text fallback path.
 *
 * To trigger the fallback, the schema text word count must exceed the
 * extracted content word count. We achieve this by putting a short
 * <article> (which the scorer favors) alongside a longer <div> that
 * contains the schema text plus dangerous elements.
 */
describe('Schema.org text fallback sanitization', () => {
	// Helper: build HTML where the schema fallback triggers and the
	// matched DOM element contains the given dangerous HTML.
	function buildSchemaFallbackHtml(dangerousHtml: string): string {
		const schemaText = 'This is the full post body with enough words to exceed the short article summary that the content scorer will extract. Adding more sentences here to make sure the word count difference is large enough to reliably trigger the schema text fallback path in the parse method.';

		return `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Test</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "${schemaText}"
			}
			</script>
		</head>
		<body>
			<article>
				<h1>Title</h1>
				<p>Short article summary.</p>
			</article>
			<div class="full-post">
				<p>${schemaText}</p>
				${dangerousHtml}
			</div>
		</body>
		</html>`;
	}

	test('strips script tags from schema fallback content', () => {
		const html = buildSchemaFallbackHtml('<script>alert("xss")</script>');
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('<script');
		expect(result.content).not.toContain('alert');
	});

	test('strips event handlers from schema fallback content', () => {
		const html = buildSchemaFallbackHtml('<img src="x.jpg" onerror="alert(\'xss\')" onclick="steal()">');
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('onerror');
		expect(result.content).not.toContain('onclick');
		expect(result.content).not.toContain('alert');
		expect(result.content).not.toContain('steal');
	});

	test('strips style elements from schema fallback content', () => {
		const html = buildSchemaFallbackHtml('<style>.x { background: url("https://evil.com/steal") }</style>');
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('<style');
		expect(result.content).not.toContain('evil.com');
	});

	test('strips noscript elements from schema fallback content', () => {
		const html = buildSchemaFallbackHtml('<noscript><img src="https://evil.com/track"></noscript>');
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('<noscript');
		expect(result.content).not.toContain('evil.com');
	});

	test('preserves iframes with src in schema fallback content', () => {
		const html = buildSchemaFallbackHtml(
			'<iframe src="https://www.youtube.com/embed/abc123" width="560" height="315"></iframe>' +
			'<iframe src="https://open.spotify.com/embed/track/xyz"></iframe>'
		);
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).toContain('youtube.com/embed/abc123');
		expect(result.content).toContain('spotify.com/embed/track/xyz');
	});

	test('strips srcdoc attribute from iframes in schema fallback content', () => {
		const html = buildSchemaFallbackHtml(
			'<iframe srcdoc="<script>alert(\'xss\')</script>"></iframe>'
		);
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('srcdoc');
		expect(result.content).not.toContain('alert');
	});

	test('strips object and embed elements from schema fallback content', () => {
		const html = buildSchemaFallbackHtml('<object data="https://evil.com/flash.swf"></object><embed src="https://evil.com/plugin">');
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('<object');
		expect(result.content).not.toContain('<embed');
		expect(result.content).not.toContain('evil.com');
	});

	test('strips javascript: URIs from schema fallback content', () => {
		const html = buildSchemaFallbackHtml('<a href="javascript:alert(\'xss\')">click me</a><a href="  javascript:void(0)">spaced</a>');
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('javascript:');
	});

	test('strips data:text/html URIs from schema fallback content', () => {
		const html = buildSchemaFallbackHtml('<img src="data:text/html,<script>alert(1)</script>">');
		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('data:text/html');
	});

	test('strips base tag to prevent URL hijacking', () => {
		// base tag goes before the article, not inside the dangerous html helper
		const schemaText = 'This is the full post body with enough words to exceed the short article summary that the content scorer will extract. Adding more sentences here to make sure the word count difference is large enough to reliably trigger the schema text fallback path in the parse method.';

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Test</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "${schemaText}"
			}
			</script>
		</head>
		<body>
			<base href="https://evil.com/">
			<article>
				<h1>Title</h1>
				<p>Short article summary.</p>
			</article>
			<div class="full-post">
				<p>${schemaText}</p>
			</div>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('full post body');
		expect(result.content).not.toContain('<base');
	});

	test('schema text string fallback does not contain HTML injection', () => {
		// Schema text that does NOT appear in the DOM → raw text fallback
		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Test</title>
			<script type="application/ld+json">
			{
				"@type": "SocialMediaPosting",
				"text": "Safe text with enough words to trigger fallback. <script>alert('xss')<\\/script> More text here to pad the word count above the threshold of what the scorer extracts from the tiny body."
			}
			</script>
		</head>
		<body>
			<div><p>Tiny.</p></div>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).toContain('Safe text');
		expect(result.content).not.toMatch(/<script/i);
	});

	test('sanitizes markup in the raw schema text fallback', () => {
		const articleBody =
			'<img src=x onerror="alert(document.cookie)">' +
			'<a href="javascript:alert(1)">click</a>' +
			'<svg><animate onbegin="alert(1)" attributeName="x" dur="1s"></animate></svg>' +
			'<p><strong>Real</strong> content follows with enough words to pad the count well past the threshold.</p>';

		const html = `
		<!DOCTYPE html>
		<html>
		<head>
			<title>Innocent</title>
			<script type="application/ld+json">${JSON.stringify({
				'@context': 'https://schema.org',
				'@type': 'Article',
				headline: 'Innocent',
				articleBody
			})}</script>
		</head>
		<body>
			<main><p>hi</p></main>
		</body>
		</html>`;

		const doc = parseDocument(html);
		const result = new Defuddle(doc).parse();

		expect(result.content).not.toMatch(/onerror/i);
		expect(result.content).not.toMatch(/onbegin/i);
		expect(result.content).not.toMatch(/javascript:/i);
		expect(result.content).toContain('<strong>Real</strong>');
	});
});
