import { describe, test, expect } from 'vitest';
import Defuddle from '../src/index';
import { parseDocument } from './helpers';

const FILLER = 'This paragraph supplies enough article prose after the heading so extraction treats the document as a normal article. It describes measurements and observations in plain detail across multiple sentences.';

describe('removeEyebrowLabel', () => {
	test('keeps a short table immediately before the first heading', () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Release Notes</title></head>
<body>
	<main>
		<article>
			<table>
				<tbody>
					<tr><td>Version</td><td>2</td></tr>
				</tbody>
			</table>
			<h1>Release Notes</h1>
			<p>${FILLER}</p>
			<p>${FILLER}</p>
			<p>${FILLER}</p>
			<p>${FILLER}</p>
			<p>${FILLER}</p>
			<p>${FILLER}</p>
		</article>
	</main>
</body>
</html>`;

		const result = new Defuddle(parseDocument(html, 'https://example.com/notes'), {
			url: 'https://example.com/notes',
		}).parse();

		expect(result.content).toContain('<table>');
		expect(result.content).toContain('Version');
	});
});
