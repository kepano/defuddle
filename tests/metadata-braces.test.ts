import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index';
import { parseDocument } from './helpers';

describe('Metadata literal braces vs template placeholders', () => {
	test('preserves literal braces in title and description metadata', () => {
		const html = `<!DOCTYPE html>
<html>
<head>
	<title>Understanding {foo} and Set {1, 2, 3}</title>
	<meta property="og:title" content="Understanding {foo} and Set {1, 2, 3}">
	<meta name="description" content="How destructuring {a, b} works in practice.">
</head>
<body>
	<article>
		<h1>Understanding {foo} and Set {1, 2, 3}</h1>
		<p>This article explains how destructuring syntax works with object literals and sets in everyday programming.</p>
	</article>
</body>
</html>`;

		const result = new Defuddle(parseDocument(html, 'https://example.com/braces'), {
			url: 'https://example.com/braces',
		}).parse();

		expect(result.title).toBe('Understanding {foo} and Set {1, 2, 3}');
		expect(result.description).toBe('How destructuring {a, b} works in practice.');
	});

	test('still skips unresolved template placeholders', () => {
		const html = `<!DOCTYPE html>
<html>
<head>
	<title>Real Article Title</title>
	<meta property="og:title" content="{{page.title}}">
	<meta name="description" content="\${article.summary}">
	<meta property="og:description" content="#{article.description}">
	<meta name="twitter:description" content="Actual article summary.">
	<meta name="author" content="#author.fullName}">
	<meta property="article:author" content="#author.fullName">
	<meta name="byl" content="Jane Doe">
</head>
<body>
	<article>
		<h1>Real Article Title</h1>
		<p>Body paragraph with enough words for normal extraction.</p>
	</article>
</body>
</html>`;

		const result = new Defuddle(parseDocument(html, 'https://example.com/placeholders'), {
			url: 'https://example.com/placeholders',
		}).parse();

		expect(result.title).toBe('Real Article Title');
		expect(result.description).toBe('Actual article summary.');
		expect(result.author).toBe('Jane Doe');
	});
});
