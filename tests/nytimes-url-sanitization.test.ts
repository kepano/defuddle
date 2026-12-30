import { describe, test, expect } from 'vitest';
import { NytimesExtractor } from '../src/extractors/nytimes';

const makeDoc = (): Document => ({
	querySelectorAll: () => [],
} as unknown as Document);

const renderBlocks = (blocks: any[]): string => {
	const extractor = new NytimesExtractor(makeDoc(), 'https://www.nytimes.com/2026/12/01/test.html');
	return (extractor as any).renderBlocks(blocks);
};

describe('NytimesExtractor URL sanitization', () => {
	test('drops link wrapper for dangerous LinkFormat URLs while keeping text', () => {
		const html = renderBlocks([
			{
				__typename: 'ParagraphBlock',
				content: [
					{
						text: 'Click here',
						formats: [{ __typename: 'LinkFormat', url: 'javascript:alert(1)' }],
					},
					{
						text: ' and safe',
						formats: [{ __typename: 'LinkFormat', url: 'https://www.nytimes.com/' }],
					},
				],
			},
		]);

		expect(html).toBe('<p>Click here<a href="https://www.nytimes.com/"> and safe</a></p>');
	});

	test('skips ImageBlock when image URL uses a dangerous scheme', () => {
		const html = renderBlocks([
			{
				__typename: 'ImageBlock',
				media: {
					altText: 'Bad',
					crops: [{ renditions: [{ name: 'superJumbo', url: 'javascript:alert(1)' }] }],
				},
			},
			{
				__typename: 'ImageBlock',
				media: {
					altText: 'Good',
					crops: [{ renditions: [{ name: 'superJumbo', url: 'https://static01.nyt.com/photo.jpg' }] }],
				},
			},
		]);

		expect(html).toBe('<img src="https://static01.nyt.com/photo.jpg" alt="Good">');
	});
});
