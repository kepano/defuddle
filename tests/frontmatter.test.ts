import { describe, expect, test } from 'vitest';
import { buildFrontmatter } from '../src/frontmatter';
import type { DefuddleResponse } from '../src/types';

function makeResult(overrides: Partial<DefuddleResponse> = {}): DefuddleResponse {
	return {
		content: '',
		title: '',
		description: '',
		domain: '',
		favicon: '',
		image: '',
		language: '',
		parseTime: 0,
		published: '',
		author: '',
		site: '',
		schemaOrgData: {},
		wordCount: 0,
		...overrides,
	};
}

describe('buildFrontmatter YAML double-quoted escaping', () => {
	test('escapes backslashes before double quotes and normalizes CRLF/CR', () => {
		const output = buildFrontmatter(
			makeResult({
				title: 'Path C:\\Users\\foo\\',
				author: 'Jane "A\\B" Doe',
				description: 'Line 1\r\nLine 2\rLine 3\nLine 4',
				site: 'Docs\\Site',
			}),
			'https://example.com/path?q="a\\b"'
		);

		expect(output).toContain('title: "Path C:\\\\Users\\\\foo\\\\"');
		expect(output).toContain('author: "Jane \\"A\\\\B\\" Doe"');
		expect(output).toContain('description: "Line 1 Line 2 Line 3 Line 4"');
		expect(output).toContain('site: "Docs\\\\Site"');
		expect(output).toContain('source: "https://example.com/path?q=\\"a\\\\b\\""');
	});

	test('preserves normal strings and omits source when undefined', () => {
		const output = buildFrontmatter(
			makeResult({
				title: 'Hello World',
				author: 'Alice',
				published: '2026-12-30',
				wordCount: 42,
			})
		);

		expect(output).toBe(
			'---\n' +
			'title: "Hello World"\n' +
			'author: "Alice"\n' +
			'published: 2026-12-30\n' +
			'word_count: 42\n' +
			'---\n\n'
		);
	});
});
