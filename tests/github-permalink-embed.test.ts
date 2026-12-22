import { describe, test, expect } from 'vitest';
import { Defuddle } from '../src/node';
import { parseDocument } from './helpers';

const ISSUE_URL = 'https://github.com/example/repo/issues/1';

async function extractEmbed(href: string, rows: string) {
	const html = `<!doctype html><html><head>
		<meta name="expected-hostname" content="github.com">
		<title>Example · Issue #1 · example/repo</title>
	</head><body>
		<div data-testid="issue-title">Example</div>
		<div data-testid="issue-viewer-issue-container">
			<a data-testid="issue-body-header-author" href="/alice">alice</a>
			<relative-time datetime="2026-01-01T00:00:00Z">Jan 1, 2026</relative-time>
			<div data-testid="issue-body-viewer"><div class="markdown-body">
				<div class="Box">
					<div class="Box-header"><p><a href="${href}">file</a></p></div>
					<table class="js-file-line-container"><tbody>${rows}</tbody></table>
				</div>
			</div></div>
		</div>
	</body></html>`;
	return Defuddle(parseDocument(html, ISSUE_URL), ISSUE_URL, { separateMarkdown: true });
}

describe('GitHub code permalink embeds', () => {
	test('renders a multi-line embed as a fenced code block without line numbers', async () => {
		const result = await extractEmbed(
			'https://github.com/example/repo/blob/abc1234/src/util.TS#L10-L12',
			`<tr><td class="blob-num" data-line-number="10">10</td><td class="blob-code"><span class="pl-k">function</span> greet() {</td></tr>
			<tr><td class="blob-num" data-line-number="11">11</td><td class="blob-code">&nbsp;&nbsp;<span class="pl-k">return</span> &quot;&lt;hi&gt;&quot;;</td></tr>
			<tr><td class="blob-num" data-line-number="12">12</td><td class="blob-code">}</td></tr>`
		);

		expect(result.contentMarkdown).toContain('```ts\nfunction greet() {\n  return "<hi>";\n}\n```');
		expect(result.contentMarkdown).not.toContain('11');
		expect(result.contentMarkdown).not.toContain('| --- |');
	});

	test('omits fence language when the file has no extension', async () => {
		const result = await extractEmbed(
			'https://github.com/example/repo/blob/abc1234/Makefile#L1',
			`<tr><td class="blob-num" data-line-number="1">1</td><td class="blob-code">all: build</td></tr>`
		);

		expect(result.contentMarkdown).toContain('```\nall: build\n```');
		expect(result.content).not.toContain('data-lang');
	});
});
