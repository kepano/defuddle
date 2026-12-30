import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest';
import { fetchPage, DEFAULT_UA, cleanMarkdownContent } from '../src/fetch';

const HTML = '<html><head></head><body>hello</body></html>';

function mockFetch(contentType: string) {
	const buffer = new TextEncoder().encode(HTML).buffer;
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
		ok: true,
		headers: { get: (h: string) => h === 'content-type' ? contentType : null },
		arrayBuffer: () => Promise.resolve(buffer),
	}));
}

beforeEach(() => {
	// Ensure fetchPage uses the mocked global fetch, not a real proxy
	vi.stubEnv('HTTPS_PROXY', undefined as any);
	vi.stubEnv('https_proxy', undefined as any);
	vi.stubEnv('HTTP_PROXY', undefined as any);
	vi.stubEnv('http_proxy', undefined as any);
	vi.stubEnv('ALL_PROXY', undefined as any);
	vi.stubEnv('all_proxy', undefined as any);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe('fetchPage charset handling', () => {
	test('handles trailing comma in charset (charset=utf-8,)', async () => {
		mockFetch('text/html; charset=utf-8,');
		await expect(fetchPage('https://example.com', DEFAULT_UA)).resolves.toContain('hello');
	});

	test('handles quoted charset (charset="utf-8")', async () => {
		mockFetch('text/html; charset="utf-8"');
		await expect(fetchPage('https://example.com', DEFAULT_UA)).resolves.toContain('hello');
	});

	test('accepts uppercase HTML media types (TEXT/HTML, APPLICATION/XHTML+XML)', async () => {
		mockFetch('TEXT/HTML; charset=utf-8');
		await expect(fetchPage('https://example.com', DEFAULT_UA)).resolves.toContain('hello');

		mockFetch('Application/XHTML+XML; charset=utf-8');
		await expect(fetchPage('https://example.com', DEFAULT_UA)).resolves.toContain('hello');
	});

	test('rejects non-HTML content types', async () => {
		mockFetch('application/json; charset=utf-8');
		await expect(fetchPage('https://example.com', DEFAULT_UA)).rejects.toThrow('Not an HTML page');
	});
});

describe('cleanMarkdownContent', () => {
	test('collapses blank lines outside code fences only', () => {
		expect(cleanMarkdownContent('Intro\n\n\n\n```\na\n\n\n\nb\n```')).toBe('Intro\n\n```\na\n\n\n\nb\n```');
	});
});
