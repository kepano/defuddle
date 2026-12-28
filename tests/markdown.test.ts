import { describe, test, expect } from 'vitest';
import { createMarkdownContent } from '../src/markdown';
import { Defuddle } from '../src/node';
import { parseDocument } from './helpers';

describe('Markdown conversion', () => {
	describe('links with spaces', () => {
		test('should wrap link destinations containing spaces in angle brackets', () => {
			const markdown = createMarkdownContent(
				'<article><p><a href="myapp:open shared page">Open page</a></p></article>',
				'https://example.com'
			);

			expect(markdown).toContain('[Open page](<myapp:open shared page>)');
		});

		test('should keep normal link destinations unchanged', () => {
			const markdown = createMarkdownContent(
				'<article><p><a href="https://example.com/page">Open page</a></p></article>',
				'https://example.com'
			);

			expect(markdown).toContain('[Open page](https://example.com/page)');
		});

		test('should preserve existing parenthesis escaping for normal link destinations', () => {
			const markdown = createMarkdownContent(
				'<article><p><a href="https://example.com/page(1)">Open page</a></p></article>',
				'https://example.com'
			);

			expect(markdown).toContain('[Open page](https://example.com/page\\(1\\))');
		});

		test('should preserve titles on link destinations containing spaces', () => {
			const markdown = createMarkdownContent(
				'<article><p><a href="myapp:open shared page" title="Shared page">Open page</a></p></article>',
				'https://example.com'
			);

			expect(markdown).toContain('[Open page](<myapp:open shared page> "Shared page")');
		});
	});

	describe('embeds', () => {
		test.each([
			['https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
			['//www.youtube-nocookie.com/embed/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
			['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
			['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
			['https://twitter.com/user/status/123', 'https://x.com/user/status/123'],
			['https://mobile.x.com/user/status/123', 'https://x.com/user/status/123'],
			['https://platform.twitter.com/embed/Tweet.html?dnt=true&amp;id=123', 'https://x.com/i/status/123'],
			['https://web.archive.org/web/20200101000000if_/https://www.youtube.com/embed/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
		])('should convert the embed %s', (src, expected) => {
			const markdown = createMarkdownContent(`<iframe src="${src}"></iframe>`, 'https://example.com');

			expect(markdown.trim()).toBe(`![](${expected})`);
		});

		test('should convert an image tag with a video URL', () => {
			const markdown = createMarkdownContent('<img src="https://www.youtube.com/watch?v=dQw4w9WgXcQ">', 'https://example.com');

			expect(markdown.trim()).toBe('![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)');
		});
	});

	describe('exclamation mark before image', () => {
		test('should add space between ! and image syntax', async () => {
			const html = `<html><head><title>Test</title></head><body><article><p>Yey!<img src="https://example.com/img.png" alt="IMG"></p></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			// The ! from "Yey!" should be separated from ![IMG](...) with a space
			expect(result.contentMarkdown).toContain('! ![IMG]');
			expect(result.contentMarkdown).not.toMatch(/!!\[/);
		});

		test('should add space between ! and linked image', async () => {
			const html = `<html><head><title>Test</title></head><body><article><p>Hello!<a href="https://example.com"><img src="https://example.com/img.png" alt="photo"></a></p></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			expect(result.contentMarkdown).toContain('! [![photo]');
			expect(result.contentMarkdown).not.toMatch(/!\[!\[/);
		});

		test('should not affect normal image syntax', async () => {
			const html = `<html><head><title>Test</title></head><body><article><p>Hello world</p><img src="https://example.com/img.png" alt="photo"></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			// Normal image syntax should remain untouched
			expect(result.contentMarkdown).toContain('![photo](https://example.com/img.png)');
		});

		test('should not add space to ! that is not before image syntax', async () => {
			const html = `<html><head><title>Test</title></head><body><article><p>Hello! This is great!</p></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			expect(result.contentMarkdown).toContain('Hello! This is great!');
		});
	});

	describe('base href resolution', () => {
		test('should resolve relative URLs against base href', async () => {
			const html = `<html><head><title>Test</title><base href="/html/2312.00752v2/"></head><body><article><p>Content</p><img src="x1.png"></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://arxiv.org/html/2312.00752'), 'https://arxiv.org/html/2312.00752', { separateMarkdown: true });

			expect(result.content).toContain('https://arxiv.org/html/2312.00752v2/x1.png');
		});

		test('should fall back to document URL when no base href', async () => {
			const html = `<html><head><title>Test</title></head><body><article><p>Content</p><img src="x1.png"></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://arxiv.org/html/2312.00752'), 'https://arxiv.org/html/2312.00752', { separateMarkdown: true });

			expect(result.content).toContain('https://arxiv.org/html/x1.png');
		});
	});

	describe('wbr tag handling', () => {
		test('should remove wbr tags without adding spaces', async () => {
			const html = `<html><head><title>Test</title></head><body><article><p>Super<wbr>cali<wbr>fragilistic</p></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			expect(result.contentMarkdown).toContain('Supercalifragilistic');
		});

		test('should handle wbr inside links', async () => {
			const html = `<html><head><title>Test</title></head><body><article><p><a href="https://example.com">long<wbr>word</a></p></article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			expect(result.contentMarkdown).toContain('longword');
		});
	});

	describe('ragged table columns', () => {
		test('should preserve trailing columns when body rows are wider than header', async () => {
			const html = `<html><head><title>Test</title></head><body><article>
				<table>
					<tr><th>A</th><th>B</th></tr>
					<tr><td>1</td><td>2</td><td>3</td></tr>
					<tr><td>4</td><td>5</td><td>6</td></tr>
				</table>
			</article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			// The table should expand to 3 columns, padding the header with an empty cell
			expect(result.contentMarkdown).toContain('| A | B |  |');
			expect(result.contentMarkdown).toContain('| --- | --- | --- |');
			expect(result.contentMarkdown).toContain('| 1 | 2 | 3 |');
			expect(result.contentMarkdown).toContain('| 4 | 5 | 6 |');
		});

		test('should pad short rows when header is wider than body', async () => {
			const html = `<html><head><title>Test</title></head><body><article>
				<table>
					<tr><th>A</th><th>B</th><th>C</th></tr>
					<tr><td>1</td><td>2</td></tr>
					<tr><td>3</td></tr>
				</table>
			</article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			// Short rows should be padded with empty cells
			expect(result.contentMarkdown).toContain('| A | B | C |');
			expect(result.contentMarkdown).toContain('| --- | --- | --- |');
			expect(result.contentMarkdown).toContain('| 1 | 2 |  |');
			expect(result.contentMarkdown).toContain('| 3 |  |  |');
		});

		test('should handle tables starting with an empty or narrow row', async () => {
			const html = `<html><head><title>Test</title></head><body><article>
				<table>
					<tr><th></th></tr>
					<tr><td>1</td><td>2</td></tr>
				</table>
			</article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			// The first row should be padded to match the widest row
			expect(result.contentMarkdown).toContain('|  |  |');
			expect(result.contentMarkdown).toContain('| --- | --- |');
			expect(result.contentMarkdown).toContain('| 1 | 2 |');
		});

		test('should not miscount columns when cells contain escaped pipes', async () => {
			// The escaped pipe must live in the header row: the old separator
			// count came from splitting the rendered first row on '|', so only a
			// pipe there triggers the miscount.
			const html = `<html><head><title>Test</title></head><body><article>
				<table>
					<tr><th>A | B</th><th>Example</th></tr>
					<tr><td>OR</td><td>value</td></tr>
				</table>
			</article></body></html>`;
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });

			// The pipe inside "A | B" should be escaped, and the table should have exactly 2 columns
			expect(result.contentMarkdown).toContain('| --- | --- |');
			expect(result.contentMarkdown).toContain('A \\| B');
			// Should NOT have 3 or more separator columns
			expect(result.contentMarkdown).not.toContain('| --- | --- | --- |');
		});
	});

	describe('math conversion', () => {
		test('should prefer MathML over degraded data-latex', () => {
			const markdown = createMarkdownContent(`
				<p>
					Test
					<math data-latex="fan-outfan-in">
						<mrow>
							<msqrt><mi>x</mi></msqrt>
							<mo>&#x2190;</mo>
							<mi>y</mi>
						</mrow>
					</math>
				</p>
			`, 'https://example.com');

			expect(markdown).toContain('\\sqrt');
			expect(markdown).toContain('\\leftarrow');
			expect(markdown).not.toContain('fan-outfan-in');
		});

		test('should prefer complex MathML over rendered text data-latex', () => {
			const markdown = createMarkdownContent(`
				<p>
					<math display="inline" data-latex="rt(θ)=πθ(at|st)πθold(at|st)">
						<mrow>
							<msub><mi>r</mi><mi>t</mi></msub>
							<mo stretchy="false">(</mo><mi>θ</mi><mo stretchy="false">)</mo>
							<mo>=</mo>
							<mfrac>
								<mrow>
									<msub><mi>π</mi><mrow><mi>θ</mi></mrow></msub>
									<mo stretchy="false">(</mo>
									<msub><mi>a</mi><mi>t</mi></msub>
									<mo stretchy="false">|</mo>
									<msub><mi>s</mi><mi>t</mi></msub>
									<mo stretchy="false">)</mo>
								</mrow>
								<mrow>
									<msub>
										<mi>π</mi>
										<mrow><msub><mi>θ</mi><mrow><mtext>old</mtext></mrow></msub></mrow>
									</msub>
									<mo stretchy="false">(</mo>
									<msub><mi>a</mi><mi>t</mi></msub>
									<mo stretchy="false">|</mo>
									<msub><mi>s</mi><mi>t</mi></msub>
									<mo stretchy="false">)</mo>
								</mrow>
							</mfrac>
						</mrow>
					</math>
				</p>
			`, 'https://example.com');

			expect(markdown).toContain('$$');
			expect(markdown).toContain('\\frac');
			expect(markdown).toContain('r_{t}');
			expect(markdown).toContain('\\pi_{\\theta}');
			expect(markdown).toContain('\\theta_{\\text{old}}');
			expect(markdown).not.toContain('rt(θ)=πθ(at|st)πθold(at|st)');
		});

		test('should wrap block aligned MathML in an aligned environment', () => {
			const markdown = createMarkdownContent(`
				<p>
					<math display="block">
						<mtable>
							<mtr>
								<mtd><mi>a</mi></mtd>
								<mtd><mo>=</mo></mtd>
								<mtd><mi>b</mi></mtd>
							</mtr>
							<mtr>
								<mtd><mi>c</mi></mtd>
								<mtd><mo>=</mo></mtd>
								<mtd><mi>d</mi></mtd>
							</mtr>
						</mtable>
					</math>
				</p>
			`, 'https://example.com');

			expect(markdown).toContain('$$');
			expect(markdown).toContain('\\begin{aligned}');
			expect(markdown).toContain('&');
			expect(markdown).toContain('\\\\');
			expect(markdown).toContain('\\end{aligned}');
		});

		test('should treat paragraph-only inline math as block math', () => {
			const markdown = createMarkdownContent(`
				<p><math display="inline" data-latex="x^2">x2</math></p>
			`, 'https://example.com');

			expect(markdown.trim()).toBe('$$\nx^2\n$$');
		});

		test('should preserve valid inline data-latex without MathML', () => {
			const markdown = createMarkdownContent(`
				<p>Value <math data-latex="x^2">x2</math> now.</p>
			`, 'https://example.com');

			expect(markdown).toContain('Value $x^2$ now.');
		});

		test('should not double-wrap existing LaTeX environments', () => {
			const latex = '\\begin{align*}a&=b\\\\c&=d\\end{align*}';
			const markdown = createMarkdownContent(`
				<p><math data-latex="${latex}">${latex}</math></p>
			`, 'https://example.com');

			expect(markdown).toContain('\\begin{align*}');
			expect(markdown).toContain('\\end{align*}');
			expect(markdown).not.toContain('\\begin{aligned}');
		});
	});

	describe('nested lists', () => {
		test('should give sibling items at the same depth the same indentation', () => {
			const markdown = createMarkdownContent(
				'<article><ul><li>A<ul><li>B1</li><li>B2</li><li>B3</li></ul></li></ul></article>',
				'https://example.com'
			);

			expect(markdown).toContain('- A\n\t- B1\n\t- B2\n\t- B3');
		});

		test('should indent by exactly one tab per level of nesting', () => {
			const markdown = createMarkdownContent(
				'<article><ul>' +
					'<li>A1</li>' +
					'<li>A2<ul>' +
						'<li>B1</li>' +
						'<li>B2<ul><li>C1</li><li>C2</li></ul></li>' +
						'<li>B3</li>' +
					'</ul></li>' +
					'<li>A3</li>' +
				'</ul></article>',
				'https://example.com'
			);

			expect(markdown).toContain(
				'- A1\n- A2\n\t- B1\n\t- B2\n\t\t- C1\n\t\t- C2\n\t- B3\n- A3'
			);
		});

		test('should indent nested ordered lists without breaking numbering', () => {
			const markdown = createMarkdownContent(
				'<article><ol start="3"><li>one<ol><li>a</li><li>b</li></ol></li><li>two</li></ol></article>',
				'https://example.com'
			);

			expect(markdown).toContain('3. one\n\t1. a\n\t2. b\n4. two');
		});

		test('should indent an ordered list nested inside an unordered list', () => {
			const markdown = createMarkdownContent(
				'<article><ul><li>bullet<ol><li>first</li><li>second</li></ol></li></ul></article>',
				'https://example.com'
			);

			expect(markdown).toContain('- bullet\n\t1. first\n\t2. second');
		});

		test('should keep indenting continuation paragraphs inside a list item', () => {
			const markdown = createMarkdownContent(
				'<article><ul><li><p>para one</p><p>para two</p></li><li>next</li></ul></article>',
				'https://example.com'
			);

			expect(markdown).toContain('- para one\n\n\tpara two\n- next');
		});

		// Malformed but common markup
		test('should indent a list that is a direct child of another list', () => {
			const markdown = createMarkdownContent(
				'<article><ul><li>A1</li><ul><li>B1</li><li>B2</li></ul><li>A2</li></ul></article>',
				'https://example.com'
			);

			expect(markdown).toContain('- A1\n\t- B1\n\t- B2\n- A2');
		});
	});

	describe('fenced code blocks', () => {
		test('should not escape backticks inside a code block', () => {
			const markdown = createMarkdownContent(
				'<article><pre><code class="language-javascript">res.write(`data: ${payload}`);</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toContain('res.write(`data: ${payload}`);');
			expect(markdown).not.toContain('\\`');
		});

		test('should lengthen the fence when the code contains a fence line', () => {
			const markdown = createMarkdownContent(
				'<article><pre><code class="language-markdown">```js\nconst a = 1;\n```</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toContain('````markdown\n```js\nconst a = 1;\n```\n````');
		});

		test('should size the fence past the longest fence line in the code', () => {
			const markdown = createMarkdownContent(
				'<article><pre><code>a\n`````\nb</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toContain('``````\na\n`````\nb\n``````');
		});

		test.each([1, 2, 3])('should lengthen the fence for a closing fence indented by %i spaces', (indent) => {
			const code = 'before\n' + ' '.repeat(indent) + '```\nafter';
			const markdown = createMarkdownContent(
				'<article><pre><code>' + code + '</code></pre><p>Following paragraph</p></article>',
				'https://example.com'
			);

			expect(markdown).toBe('````\n' + code + '\n````\n\nFollowing paragraph');
		});

		test('should size the fence past the longest indented backtick run', () => {
			const code = 'before\n```\n  `````\nafter';
			const markdown = createMarkdownContent(
				'<article><pre><code>' + code + '</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toBe('``````\n' + code + '\n``````');
		});

		test('should keep the standard fence for code without backticks', () => {
			const markdown = createMarkdownContent(
				'<article><pre><code class="language-python">print("hi")</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toContain('```python\nprint("hi")\n```');
		});

		test('should leave code untouched by the Markdown cleanup', () => {
			const code = 'a = 1\n\n\n\nb = y[](z)\nprint("wow!![a](b)")\n&gt;\n&gt;\n&gt;';
			const markdown = createMarkdownContent(
				'<article><p>Intro</p><pre><code>' + code + '</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toBe('Intro\n\n```\na = 1\n\n\n\nb = y[](z)\nprint("wow!![a](b)")\n>\n>\n>\n```');
		});

		test('should not end a code block at a shorter fence inside it', () => {
			const markdown = createMarkdownContent(
				'<article><pre><code>a\n```\n\n\n\nb</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toBe('````\na\n```\n\n\n\nb\n````');
		});

		test('should not start a code block at inline code that opens a line', () => {
			const markdown = createMarkdownContent(
				'<article><p><code>a`b``c</code> starts the line</p><p>First</p><a href="https://example.com/x"></a><p>Second</p></article>',
				'https://example.com'
			);

			expect(markdown).toBe('```a`b``c``` starts the line\n\nFirst\n\nSecond');
		});

		test('should keep blank lines in code inside a list item', () => {
			const markdown = createMarkdownContent(
				'<article><ul><li>Item<pre><code>a\n\nb</code></pre></li></ul></article>',
				'https://example.com'
			);

			expect(markdown).toBe('- Item\n\t```\n\ta\n\t\n\tb\n\t```');
		});

		test('should keep blank lines in code inside a blockquote', () => {
			const markdown = createMarkdownContent(
				'<article><blockquote><pre><code>a\n\n\nb</code></pre></blockquote></article>',
				'https://example.com'
			);

			expect(markdown).toBe('> ```\n> a\n> \n> \n> b\n> ```');
		});
	});

	describe('empty links', () => {
		test('should keep paragraphs apart when removing an empty link between them', () => {
			const markdown = createMarkdownContent(
				'<article><p>First</p><a href="https://example.com/x"></a><p>Second</p></article>',
				'https://example.com'
			);

			expect(markdown).toBe('First\n\nSecond');
		});

		test('should keep a code fence on its own line after an empty link', () => {
			const markdown = createMarkdownContent(
				'<article><p>First</p><a href="https://example.com/x"></a><pre><code>x</code></pre></article>',
				'https://example.com'
			);

			expect(markdown).toBe('First\n\n```\nx\n```');
		});

		test('should remove an empty heading anchor', () => {
			const markdown = createMarkdownContent(
				'<article><h2><a href="#title"></a>Title</h2><p>Text</p></article>',
				'https://example.com'
			);

			expect(markdown).toBe('## Title\n\nText');
		});
	});

	// The attribute strip removes the task-list-item class before conversion,
	// so the leading checkbox has to be enough.
	describe('task lists', () => {
		const html = `<html><head><title>Release checklist</title></head><body><article>
			<h1>Release checklist</h1>
			<p>Before we ship the next version of the app, we go through every step below and tick them off one at a time so nothing gets missed.</p>
			<ul class="contains-task-list">
				<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked disabled> Bump the version in the manifest and the package file, then tag the commit</li>
				<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> Write the changelog entries for every fix that went in since the last release</li>
			</ul>
			<p>After the checklist is done, the release goes out to the store and we watch the crash reports for a day before announcing it anywhere.</p>
		</article></body></html>`;

		test('keeps checkboxes after the attribute strip', async () => {
			const result = await Defuddle(parseDocument(html, 'https://example.com'), 'https://example.com', { separateMarkdown: true });
			expect(result.contentMarkdown).toContain('- [x] Bump the version');
			expect(result.contentMarkdown).toContain('- [ ] Write the changelog');
		});

		test('converts task list markup directly', () => {
			const markdown = createMarkdownContent(
				'<ul><li class="task-list-item"><input type="checkbox" checked> Ship it</li><li><input type="checkbox"> Announce it</li></ul>',
				'https://example.com'
			);
			expect(markdown).toBe('- [x] Ship it\n- [ ] Announce it');
		});

		test('finds the checkbox in a loose item paragraph', () => {
			const markdown = createMarkdownContent(
				'<ul><li><p><input type="checkbox" checked> Ship it</p></li></ul>',
				'https://example.com'
			);
			expect(markdown).toBe('- [x] Ship it');
		});

		test('leaves a checkbox later in the item alone', () => {
			const markdown = createMarkdownContent(
				'<ul><li>Remember me <input type="checkbox"></li></ul>',
				'https://example.com'
			);
			expect(markdown).not.toContain('[ ]');
		});
	});
});
