import { describe, test, expect } from 'vitest';
import { BbcodeDataExtractor } from '../src/extractors/bbcode-data';

function extractWithPosttime(posttime: unknown) {
	const eventStore = JSON.stringify([
		{
			event_name: 'Release Notes',
			announcement_body: {
				headline: 'Update',
				body: 'Hello world',
				posttime,
			},
		},
	]);
	const mockDoc = {
		querySelector: (selector: string) => {
			if (selector === '#application_config') {
				return {
					getAttribute: (name: string) => (name === 'data-partnereventstore' ? eventStore : null),
				};
			}
			return null;
		},
	} as unknown as Document;

	return new BbcodeDataExtractor(mockDoc, 'https://store.steampowered.com/news/app/123').extract();
}

describe('BbcodeDataExtractor posttime handling', () => {
	test('returns empty published string instead of throwing on invalid or out-of-range posttime', () => {
		expect(extractWithPosttime('not-a-timestamp').variables?.published).toBe('');
		expect(extractWithPosttime(1e16).variables?.published).toBe('');
	});

	test('formats valid Unix timestamp in seconds as ISO string', () => {
		expect(extractWithPosttime(1700000000).variables?.published).toBe('2023-11-14T22:13:20.000Z');
	});
});
