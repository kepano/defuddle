import { describe, test, expect } from 'vitest';
import { createMarkdownContent } from '../src/markdown';
import { Defuddle } from '../src/node';
import { parseDocument } from './helpers';

describe('Media removal', () => {
	test('preserves video elements that use source children', async () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Video With Source</title></head>
<body>
<article>
<h1>Video With Source</h1>
<p>This article includes a real video element that uses nested source tags instead of a src attribute on the video element itself.</p>
<video controls poster="https://example.com/poster.jpg">
	<source src="https://example.com/video.mp4" type="video/mp4">
</video>
<p>The video should remain in the extracted HTML because it has a valid media source.</p>
</article>
</body>
</html>`;

		const result = await Defuddle(
			parseDocument(html, 'https://example.com/video-with-source'),
			'https://example.com/video-with-source',
			{ separateMarkdown: true }
		);

		expect(result.content).toContain('<video');
		expect(result.content).toContain('poster="https://example.com/poster.jpg"');
		expect(result.content).toContain('<source');
		expect(result.content).toContain('https://example.com/video.mp4');
	});

	test('keeps a video alongside an independent image but skips its duplicate poster', () => {
		const markdown = createMarkdownContent(`<figure>
			<video poster="/still.jpg"><source src="/demo.mp4" type="video/mp4"></video>
			<img src="/still.jpg" alt="Preview">
			<img src="/diagram.jpg" alt="Diagram">
			<figcaption>Model comparison</figcaption>
		</figure>`, 'https://example.com/article');

		expect(markdown).toContain('<source src="/demo.mp4"');
		expect(markdown).not.toContain('![Preview]');
		expect(markdown).toContain('![Diagram](/diagram.jpg)');
		expect(markdown).toContain('Model comparison');
	});

	test('keeps other images in a captioned video figure during extraction', async () => {
		const url = 'https://example.com/article';
		const doc = parseDocument(`<html><body><article>
			<p>Watch how the model changes, then compare it with the diagram below.</p>
			<figure>
				<video src="/demo.mp4" poster="/still.jpg"></video>
				<img src="/still.jpg" alt="Preview">
				<img src="/diagram.jpg" alt="Diagram">
				<figcaption>Two views of the same model</figcaption>
			</figure>
		</article></body></html>`, url);
		const result = await Defuddle(doc, url, { separateMarkdown: true });
		expect(result.content).toContain('src="https://example.com/demo.mp4"');
		expect(result.content).not.toContain('src="https://example.com/still.jpg"');
		expect(result.contentMarkdown).toContain('![Diagram](https://example.com/diagram.jpg)');
		expect(result.contentMarkdown).toContain('Two views of the same model');
	});

	test.each([
		'src="blob:temporary"',
		'src="ftp://example.com/demo.mp4"',
		'hidden src="/demo.mp4"',
		'style="display:none" src="/demo.mp4"'
	])('keeps the still when the video cannot be shown (%s)', attributes => {
		const markdown = createMarkdownContent(
			`<figure><video ${attributes} poster="/still.jpg"></video><img src="/still.jpg" alt="Preview"></figure>`,
			'https://example.com/article'
		);
		expect(markdown).toBe('![Preview](/still.jpg)');
	});

	test('strips unsafe poster URLs from retained videos', () => {
		const markdown = createMarkdownContent(
			'<video src="/demo.mp4" poster="javascript:alert(1)"></video>',
			'https://example.com/article'
		);
		expect(markdown).toBe('<video src="/demo.mp4"></video>');
	});
});
