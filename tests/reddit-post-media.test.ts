import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index';
import { parseDocument } from './helpers';

const REDDIT_URL = 'https://www.reddit.com/r/test/comments/abc123/test_post/';

describe('Reddit link posts and rendered galleries', () => {
	test('preserves link post destination when not already in text-body', () => {
		const html = `<html><body>
			<h1>Link Post</h1>
			<shreddit-post author="poster" post-type="link" content-href="https://example.com/article?a=1&amp;b=2">
				<div slot="text-body"><p>Short commentary.</p></div>
			</shreddit-post>
		</body></html>`;

		const result = new Defuddle(parseDocument(html, REDDIT_URL), { url: REDDIT_URL }).parse();
		const out = parseDocument(result.content, REDDIT_URL);
		const link = out.querySelector('a[href]');

		expect(link?.getAttribute('href')).toBe('https://example.com/article?a=1&b=2');
		expect(link?.textContent).toBe('https://example.com/article?a=1&b=2');
		expect(result.content).toContain('Short commentary.');
	});

	test('does not duplicate link destination already present in text-body', () => {
		const html = `<html><body>
			<h1>Link Post</h1>
			<shreddit-post author="poster" post-type="link" content-href="https://example.com/article">
				<div slot="text-body"><p>See <a href="https://example.com/article">the article</a>.</p></div>
			</shreddit-post>
		</body></html>`;

		const result = new Defuddle(parseDocument(html, REDDIT_URL), { url: REDDIT_URL }).parse();
		const matches = result.content.match(/https:\/\/example\.com\/article/g) || [];

		expect(matches).toHaveLength(1);
	});

	test('ignores non-http(s) content-href values', () => {
		const html = `<html><body>
			<h1>Link Post</h1>
			<shreddit-post author="poster" post-type="link" content-href="javascript:alert(1)">
				<div slot="text-body"><p>Body text.</p></div>
			</shreddit-post>
		</body></html>`;

		const result = new Defuddle(parseDocument(html, REDDIT_URL), { url: REDDIT_URL }).parse();

		expect(result.content).not.toContain('javascript:');
		expect(result.content).toContain('Body text.');
	});

	test('preserves rendered gallery-carousel images in post content', () => {
		const html = `<html><body>
			<h1>Gallery Post</h1>
			<shreddit-post author="poster" post-type="gallery">
				<div slot="text-body"><p>Gallery caption.</p></div>
				<gallery-carousel>
					<ul>
						<li><figure><img src="https://i.redd.it/slide1.jpg" alt="Slide 1"></figure></li>
						<li><figure><img src="https://i.redd.it/slide2.jpg" alt="Slide 2"></figure></li>
					</ul>
				</gallery-carousel>
			</shreddit-post>
		</body></html>`;

		const result = new Defuddle(parseDocument(html, REDDIT_URL), { url: REDDIT_URL }).parse();

		expect(result.content).toContain('https://i.redd.it/slide1.jpg');
		expect(result.content).toContain('https://i.redd.it/slide2.jpg');
		expect(result.content).toContain('Gallery caption.');
	});
});
