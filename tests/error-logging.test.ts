import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseDocument } from './helpers';

const { throwError } = vi.hoisted(() => ({
	throwError: { value: null as Error | null },
}));

vi.mock('../src/standardize', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/standardize')>();
	return {
		...actual,
		standardizeContent: (...args: Parameters<typeof actual.standardizeContent>) => {
			if (throwError.value) {
				throw throwError.value;
			}
			return actual.standardizeContent(...args);
		},
	};
});

const PARA = '<p>This is a substantial paragraph of genuine article body text that a content '
	+ 'extractor should confidently identify as the main content of this page rather than '
	+ 'as surrounding navigation or boilerplate chrome.</p>';

const HTML = `<!doctype html><html><head><title>Test Article</title></head><body>
	<article><h1>Test Article</h1>${PARA.repeat(6)}</article>
</body></html>`;

describe('error logging and profileStep context', () => {
	beforeEach(() => {
		throwError.value = null;
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('does not call console.error when debug is false and a step fails', async () => {
		const { Defuddle } = await import('../src/defuddle');
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		throwError.value = new Error('boom in standardize');

		const doc = parseDocument(HTML, 'https://example.com/');
		const result = new Defuddle(doc, { url: 'https://example.com/' }).parse();

		expect(result.content).toContain('substantial paragraph');
		expect(result.debug).toBeUndefined();
		expect(errorSpy).not.toHaveBeenCalled();
	});

	test('logs error with step name and preserves cause when debug is true (profile: false and true)', async () => {
		const { Defuddle } = await import('../src/defuddle');
		for (const profile of [false, true]) {
			const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			const rootCause = new Error('boom in standardize');
			throwError.value = rootCause;

			const doc = parseDocument(HTML, 'https://example.com/');
			const result = new Defuddle(doc, { url: 'https://example.com/', debug: true, profile }).parse();

			expect(errorSpy).toHaveBeenCalled();
			const loggedError = errorSpy.mock.calls.find(
				call => call[0] === 'Defuddle' && call[1] === 'Error processing document:'
			)?.[2] as (Error & { cause?: unknown }) | undefined;

			expect(loggedError).toBeInstanceOf(Error);
			expect(loggedError!.message).toContain('standardizeContent');
			expect(loggedError!.message).toContain('boom in standardize');
			expect(loggedError!.cause).toBe(rootCause);

			expect(result.debug?.errors).toEqual([
				expect.stringContaining('standardizeContent'),
			]);
			errorSpy.mockRestore();
		}
	});

	test('keeps the error type and reports thrown non-Error values', async () => {
		const { Defuddle } = await import('../src/defuddle');
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const errors = (thrown: any) => {
			throwError.value = thrown;
			const doc = parseDocument(HTML, 'https://example.com/');
			return new Defuddle(doc, { url: 'https://example.com/', debug: true }).parse().debug?.errors;
		};

		expect(errors(new TypeError('boom'))).toEqual(['TypeError: step "standardizeContent" failed: boom']);
		expect(errors('plain string')).toEqual(['Error: step "standardizeContent" failed: plain string']);
	});

	test('profile records the time spent in each step', async () => {
		const { Defuddle } = await import('../src/defuddle');
		vi.spyOn(performance, 'now').mockReturnValue(5000);

		const doc = parseDocument(HTML, 'https://example.com/');
		const result = new Defuddle(doc, { url: 'https://example.com/', profile: true }).parse();

		expect(result.profile?.cloneDocument).toBe(0);
	});

	test('suppresses console.error for invalid schema.org JSON when debug is false and logs when debug is true', async () => {
		const { Defuddle } = await import('../src/defuddle');
		const badSchemaHtml = HTML.replace(
			'</head>',
			'<script type="application/ld+json">{ invalid json }</script></head>'
		);

		const quietSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		new Defuddle(parseDocument(badSchemaHtml, 'https://example.com/'), { url: 'https://example.com/' }).parse();
		expect(quietSpy).not.toHaveBeenCalled();
		quietSpy.mockRestore();

		const debugSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		new Defuddle(parseDocument(badSchemaHtml, 'https://example.com/'), { url: 'https://example.com/', debug: true }).parse();
		expect(debugSpy).toHaveBeenCalled();
		debugSpy.mockRestore();
	});

	test('suppresses console.error for async extractor failures when debug is false and logs when debug is true', async () => {
		const { Defuddle } = await import('../src/defuddle');
		const { ExtractorRegistry } = await import('../src/extractor-registry');
		vi.spyOn(ExtractorRegistry, 'findPreferredAsyncExtractor').mockReturnValue({
			extractAsync: async () => { throw new Error('async boom'); },
		} as any);

		const quietSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const quietVars = await new Defuddle(parseDocument(HTML, 'https://example.com/'), { url: 'https://example.com/' }).fetchAsyncVariables();
		expect(quietVars).toBeNull();
		await new Defuddle(parseDocument(HTML, 'https://example.com/'), { url: 'https://example.com/' }).parseAsync();
		expect(quietSpy).not.toHaveBeenCalled();
		quietSpy.mockRestore();

		const debugSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		await new Defuddle(parseDocument(HTML, 'https://example.com/'), { url: 'https://example.com/', debug: true }).fetchAsyncVariables();
		expect(debugSpy).toHaveBeenCalledWith('Defuddle', 'Error fetching async variables:', expect.any(Error));
		debugSpy.mockClear();
		await new Defuddle(parseDocument(HTML, 'https://example.com/'), { url: 'https://example.com/', debug: true }).parseAsync();
		expect(debugSpy).toHaveBeenCalledWith('Defuddle', 'Error in async extraction:', expect.any(Error));
		debugSpy.mockRestore();
	});

	test('suppresses console.error for media query evaluation and mobile style application when debug is false', async () => {
		const { Defuddle } = await import('../src/defuddle');
		const doc = parseDocument(HTML, 'https://example.com/');
		Object.defineProperty(doc, 'styleSheets', {
			get() {
				throw new Error('stylesheet boom');
			},
			configurable: true,
		});

		const quietSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const quietInstance = new Defuddle(doc, { url: 'https://example.com/' });
		expect((quietInstance as any)._evaluateMediaQueries(doc)).toEqual([]);
		(quietInstance as any).applyMobileStyles(doc, [{ selector: 'div#S:a', styles: 'display:none;' }]);
		expect(quietSpy).not.toHaveBeenCalled();
		quietSpy.mockRestore();

		const debugSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const debugInstance = new Defuddle(doc, { url: 'https://example.com/', debug: true });
		expect((debugInstance as any)._evaluateMediaQueries(doc)).toEqual([]);
		expect(debugSpy).toHaveBeenCalledWith('Defuddle: Error evaluating media queries:', expect.any(Error));
		debugSpy.mockClear();
		(debugInstance as any).applyMobileStyles(doc, [{ selector: 'div#S:a', styles: 'display:none;' }]);
		expect(debugSpy).toHaveBeenCalledWith('Defuddle', 'Error applying styles for selector:', 'div#S:a', expect.any(Error));
		debugSpy.mockRestore();
	});
});
