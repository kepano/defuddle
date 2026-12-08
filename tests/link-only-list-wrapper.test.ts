import { describe, expect, test } from 'vitest';
import { JSDOM } from 'jsdom';
import { Defuddle } from '../src/node';
import { parseLinkedomHTML } from '../src/utils/linkedom-compat';

const URL_ = 'https://example.com/help';

describe.each(['linkedom', 'jsdom'])('Link-only lists in wrapper divs (%s)', implementation => {
	function parse(html: string): Document {
		if (implementation === 'jsdom') {
			return new JSDOM(html, { url: URL_ }).window.document as unknown as Document;
		}
		return parseLinkedomHTML(html, URL_);
	}

	const prose = '<div class="el-p"><p>Each project keeps its own files, settings and history, so you can try a change in one project without touching the others. You can rename a project, move it to another folder or share it with someone else, and the app keeps track of every change, so an earlier version is never lost.</p></div>'.repeat(3);

	test('preserves link-only <ol> and <ul> inside wrapper divs', async () => {
		const html = `<!doctype html><html><head><title>Help</title></head><body><main><article>
			<div class="el-h1"><h1>Help</h1></div>
			${prose}
			<div class="el-h2"><h2>Get started</h2></div>
			<div class="el-p"><p>Learn the basics:</p></div>
			<div class="el-ol"><ol>
				<li><a href="/install">Install the app</a></li>
				<li><a href="/first-project">Create a project</a></li>
				<li><a href="/settings">Settings</a></li>
				<li><a href="/sharing">Sharing</a></li>
			</ol></div>
			<div class="el-h2"><h2>Support</h2></div>
			<div class="el-ul"><ul>
				<li><a href="/discussions">Discussions</a></li>
				<li><a href="/issues">Report bugs</a></li>
				<li><a href="/contributing">Contribute</a></li>
				<li><a href="/sponsor">Sponsor</a></li>
			</ul></div>
		</article></main></body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).toContain('Get started');
		expect(result.content).toContain('Install the app');
		expect(result.content).toContain('Create a project');
		expect(result.content).toContain('Support');
		expect(result.content).toContain('Discussions');
		expect(result.content).toContain('Sponsor');
	});

	test('preserves link-only list inside nested wrapper divs', async () => {
		const html = `<!doctype html><html><head><title>Nested</title></head><body><main><article>
			<h1>Guide</h1>
			${prose}
			<h2>Topics</h2>
			<div class="block-outer"><div class="el-ul"><ul>
				<li><a href="/alpha">Alpha</a></li>
				<li><a href="/beta">Beta</a></li>
				<li><a href="/gamma">Gamma</a></li>
				<li><a href="/delta">Delta</a></li>
			</ul></div></div>
		</article></main></body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).toContain('Topics');
		expect(result.content).toContain('Alpha');
		expect(result.content).toContain('Delta');
	});

	test('still removes wrapped link-only lists with non-content signals', async () => {
		const html = `<!doctype html><html><head><title>Help</title></head><body><main><article>
			<h1>Help</h1>
			${prose}
			<div class="related-links"><ul>
				<li><a href="/one">One</a></li>
				<li><a href="/two">Two</a></li>
				<li><a href="/three">Three</a></li>
				<li><a href="/four">Four</a></li>
			</ul></div>
			<div><ul>
				<li><a href="/login">Login</a></li>
				<li><a href="/signup">Sign up</a></li>
				<li><a href="/privacy">Privacy</a></li>
				<li><a href="/terms">Terms</a></li>
			</ul></div>
			<div><ul>
				<li><a href="https://x.com/example">Follow</a></li>
				<li><a href="/contact">Contact</a></li>
				<li><a href="/about">About</a></li>
				<li><a href="/rss">RSS</a></li>
			</ul></div>
		</article></main></body></html>`;

		const result = await Defuddle(parse(html), URL_, { markdown: true });
		expect(result.content).not.toContain('One');
		expect(result.content).not.toContain('Login');
		expect(result.content).not.toContain('Follow');
	});
});
