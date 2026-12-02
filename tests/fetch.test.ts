import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest';
import { fetchPage, DEFAULT_UA, cleanMarkdownContent } from '../src/fetch';
import { createServer } from 'node:http';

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
});

describe('cleanMarkdownContent', () => {
	test('collapses blank lines outside code fences only', () => {
		expect(cleanMarkdownContent('Intro\n\n\n\n```\na\n\n\n\nb\n```')).toBe('Intro\n\n```\na\n\n\n\nb\n```');
	});
});

const OVERSIZED_HEADER_VALUE = 'a'.repeat(20 * 1024);

async function withServer(
	handler: Parameters<typeof createServer>[1],
	run: (origin: string) => Promise<void>
): Promise<void> {
	const server = createServer(handler);
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	try {
		await run(`http://127.0.0.1:${port}`);
	} finally {
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
}

describe('fetchPage response headers', () => {
	// Some sites send more than Node's default 16 KB of response headers
	// (YouTube sends about 18.5 KB, 13.4 KB of it in one
	// connection-allowlist-report-only header).
	test('accepts a response with more than 16 KB of headers', async () => {
		await withServer((_request, response) => {
			response.writeHead(200, { 'Content-Type': 'text/html', 'X-Large': OVERSIZED_HEADER_VALUE });
			response.end(HTML);
		}, async origin => {
			await expect(fetchPage(`${origin}/`, DEFAULT_UA)).resolves.toContain('hello');
		});
	});

	test('follows a redirect between responses with large headers', async () => {
		await withServer((request, response) => {
			if (request.url === '/start') {
				response.writeHead(302, { 'Location': '/end', 'X-Large': OVERSIZED_HEADER_VALUE });
				response.end();
			} else {
				response.writeHead(200, { 'Content-Type': 'text/html', 'X-Large': OVERSIZED_HEADER_VALUE });
				response.end(HTML);
			}
		}, async origin => {
			await expect(fetchPage(`${origin}/start`, DEFAULT_UA)).resolves.toContain('hello');
		});
	});

	test('rejects a non-HTML response with large headers', async () => {
		await withServer((_request, response) => {
			response.writeHead(200, { 'Content-Type': 'application/json', 'X-Large': OVERSIZED_HEADER_VALUE });
			response.end('{}');
		}, async origin => {
			await expect(fetchPage(`${origin}/`, DEFAULT_UA)).rejects.toThrow('Not an HTML page');
		});
	});

	test('rejects a non-2xx response with large headers', async () => {
		await withServer((_request, response) => {
			response.writeHead(503, { 'Content-Type': 'text/html', 'X-Large': OVERSIZED_HEADER_VALUE });
			response.end(HTML);
		}, async origin => {
			await expect(fetchPage(`${origin}/`, DEFAULT_UA)).rejects.toThrow('Failed to fetch: 503');
		});
	});

	test('rejects a response with more than 128 KB of headers', async () => {
		await withServer((_request, response) => {
			response.writeHead(200, { 'Content-Type': 'text/html', 'X-Large': 'a'.repeat(129 * 1024) });
			response.end(HTML);
		}, async origin => {
			await expect(fetchPage(`${origin}/`, DEFAULT_UA)).rejects.toThrow();
		});
	});

	test('accepts a response with small headers', async () => {
		await withServer((_request, response) => {
			response.writeHead(200, { 'Content-Type': 'text/html' });
			response.end(HTML);
		}, async origin => {
			await expect(fetchPage(`${origin}/`, DEFAULT_UA)).resolves.toContain('hello');
		});
	});

	test('accepts a response with large headers through an HTTP proxy', async () => {
		const target = 'http://target.test/page';
		await withServer((request, response) => {
			// A forward proxy receives the absolute target URL as the request path.
			if (request.url !== target) {
				response.writeHead(400);
				response.end();
				return;
			}
			response.writeHead(200, { 'Content-Type': 'text/html', 'X-Large': OVERSIZED_HEADER_VALUE });
			response.end(HTML);
		}, async origin => {
			vi.stubEnv('HTTP_PROXY', origin);
			vi.stubEnv('NO_PROXY', undefined as any);
			vi.stubEnv('no_proxy', undefined as any);
			await expect(fetchPage(target, DEFAULT_UA)).resolves.toContain('hello');
		});
	});
});
