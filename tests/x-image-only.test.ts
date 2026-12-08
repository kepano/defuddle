import { describe, test, expect, vi } from 'vitest';
import { Defuddle } from '../src/node';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';

const IMAGE_URL = 'https://pbs.twimg.com/media/ExampleImage123.jpg?format=jpg&name=large';
const TWEET_URL = 'https://x.com/examplename/status/2076667648432328800';

const IMAGE_ONLY_TWEET_HTML = `<!doctype html><html><body>
	<div aria-label="Timeline: Conversation">
		<div data-testid="cellInnerDiv">
			<article data-testid="tweet">
				<div data-testid="User-Name">
					<a href="/examplename"><span>Example Name</span></a>
					<a href="/examplename"><span>@examplename</span></a>
					<a href="/examplename/status/2076667648432328800"><time datetime="2026-01-02T03:04:05.000Z">Jan 2</time></a>
				</div>
				<div data-testid="tweetPhoto">
					<img src="${IMAGE_URL}" alt="Image" />
				</div>
			</article>
		</div>
	</div>
</body></html>`;

describe('X image-only posts', () => {
	test('parseAsync keeps sync TwitterExtractor result with image when wordCount is 0', async () => {
		const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes('publish.twitter.com/oembed')) {
				return new Response(JSON.stringify({
					html: '<blockquote><p><a href="https://t.co/abc">pic.twitter.com/lxmUfO897U</a></p></blockquote>',
					author_name: 'Example Name',
					author_url: 'https://twitter.com/examplename',
					provider_name: 'Twitter',
				}), { status: 200, headers: { 'Content-Type': 'application/json' } });
			}
			return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
		});

		const doc = parseLinkedomHTML(IMAGE_ONLY_TWEET_HTML, TWEET_URL);
		const result = await Defuddle(doc, TWEET_URL, {
			markdown: false,
			fetch: fetchSpy as unknown as typeof fetch,
		});

		expect(result.wordCount).toBe(0);
		expect(result.content).toContain('<img');
		expect(result.content).toContain('ExampleImage123.jpg');
		expect(result.content).not.toContain('pic.twitter.com/lxmUfO897U');
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test('XOembedExtractor uses FxTwitter media when tweet has photos and no text', async () => {
		const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes('api.fxtwitter.com')) {
				return new Response(JSON.stringify({
					code: 200,
					tweet: {
						url: TWEET_URL,
						id: '2076667648432328800',
						text: '',
						raw_text: {
							text: '',
							facets: [],
						},
						author: {
							name: 'Example Name',
							screen_name: 'examplename',
						},
						created_at: '2026-01-02T03:04:05.000Z',
						media: {
							photos: [
								{
									type: 'photo',
									id: '123',
									url: IMAGE_URL,
									width: 1200,
									height: 900,
								},
							],
						},
					},
				}), { status: 200, headers: { 'Content-Type': 'application/json' } });
			}
			return new Response(JSON.stringify({
				html: '<blockquote><p><a href="https://t.co/abc">pic.twitter.com/lxmUfO897U</a></p></blockquote>',
				author_name: 'Example Name',
				author_url: 'https://twitter.com/examplename',
				provider_name: 'Twitter',
			}), { status: 200, headers: { 'Content-Type': 'application/json' } });
		});

		const emptyShell = '<!doctype html><html><head><title>X</title></head><body></body></html>';
		const doc = parseLinkedomHTML(emptyShell, TWEET_URL);
		const result = await Defuddle(doc, TWEET_URL, {
			markdown: false,
			fetch: fetchSpy as unknown as typeof fetch,
		});

		expect(result.wordCount).toBe(0);
		expect(result.content).toContain('<img');
		expect(result.content).toContain('ExampleImage123.jpg');
		expect(result.content).not.toContain('pic.twitter.com/lxmUfO897U');
	});
});
