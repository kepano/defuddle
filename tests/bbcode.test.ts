import { describe, test, expect } from 'vitest';
import { bbcodeToHtml } from '../src/utils/bbcode';

describe('bbcodeToHtml', () => {
	test('strips dangerous URLs in [img] tags', () => {
		expect(bbcodeToHtml('[img]javascript:alert(1)[/img]')).toBe('');
		expect(bbcodeToHtml('[img]data:text/html,<script>alert(1)</script>[/img]')).toBe('');
		expect(bbcodeToHtml('[img]blob:https://evil.example/uuid[/img]')).toBe('');
	});

	test('allows safe image URLs and escapes attribute characters', () => {
		expect(bbcodeToHtml('[img]https://example.com/a.png?x=1&y=2[/img]')).toBe(
			'<img src="https://example.com/a.png?x=1&amp;y=2">'
		);
		expect(bbcodeToHtml('[img]https://example.com/a.png" onerror="alert(1)[/img]')).toBe(
			'<img src="https://example.com/a.png&quot; onerror=&quot;alert(1)">'
		);
	});

	test('strips dangerous URLs in [url] tags and escapes attribute characters', () => {
		expect(bbcodeToHtml('[url=javascript:alert(1)]click[/url]')).toBe('click');
		expect(bbcodeToHtml('[url=https://example.com/?a=1&b=2]link[/url]')).toBe(
			'<a href="https://example.com/?a=1&amp;b=2">link</a>'
		);
	});

	test('escapes video id in [previewyoutube] tags', () => {
		expect(bbcodeToHtml('[previewyoutube="dQw4w9WgXcQ;full"][/previewyoutube]')).toBe(
			'<img src="https://www.youtube.com/watch?v=dQw4w9WgXcQ">'
		);
		expect(bbcodeToHtml('[previewyoutube="abc&def;full"][/previewyoutube]')).toBe(
			'<img src="https://www.youtube.com/watch?v=abc&amp;def">'
		);
	});
});
