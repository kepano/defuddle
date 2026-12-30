import { describe, expect, it } from 'vitest';
import { Readable } from 'stream';
import { parseSource } from '../src/cli';

function makeStdin(html: string): NodeJS.ReadStream {
	const stream = Readable.from([html]) as unknown as NodeJS.ReadStream;
	stream.setEncoding = () => stream;
	return stream;
}

describe('CLI parseSource --property lookup', () => {
	it('returns own properties from the parsed result', async () => {
		const { output } = await parseSource('-', { property: 'title' }, makeStdin('<p>Hello world</p>'));
		expect(output).toBe('Sample Title');
	});

	it('rejects inherited prototype properties like toString and constructor', async () => {
		await expect(
			parseSource('-', { property: 'toString' }, makeStdin('<p>Hello world</p>'))
		).rejects.toThrow('Property "toString" not found in response');

		await expect(
			parseSource('-', { property: 'constructor' }, makeStdin('<p>Hello world</p>'))
		).rejects.toThrow('Property "constructor" not found in response');

		await expect(
			parseSource('-', { property: '__proto__' }, makeStdin('<p>Hello world</p>'))
		).rejects.toThrow('Property "__proto__" not found in response');
	});

	it('rejects unknown properties', async () => {
		await expect(
			parseSource('-', { property: 'doesNotExist' }, makeStdin('<p>Hello world</p>'))
		).rejects.toThrow('Property "doesNotExist" not found in response');
	});
});
