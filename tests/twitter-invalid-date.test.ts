import { describe, test, expect } from 'vitest';
import { TwitterExtractor } from '../src/extractors/twitter';

function extractUserInfo(datetime: string | null) {
	const mockDoc = {
		querySelector: () => null,
		querySelectorAll: () => [],
	} as unknown as Document;
	const extractor = new TwitterExtractor(mockDoc, 'https://x.com/alice/status/123456789');

	const mockNameElement = {
		querySelectorAll: () => [],
		children: [{ textContent: 'Alice' }],
	};
	const mockTime = datetime !== null
		? {
			getAttribute: (name: string) => (name === 'datetime' ? datetime : null),
			closest: () => ({ href: 'https://x.com/alice/status/123456789' }),
		}
		: null;
	const mockTweet = {
		querySelector: (selector: string) => {
			if (selector === '[data-testid="User-Name"]') return mockNameElement;
			if (selector === 'time') return mockTime;
			return null;
		},
		querySelectorAll: () => [],
	} as unknown as Element;

	return (extractor as any).extractUserInfo(mockTweet);
}

describe('TwitterExtractor.extractUserInfo date handling', () => {
	test('returns empty date instead of throwing on invalid datetime', () => {
		expect(extractUserInfo('not-a-date').date).toBe('');
		expect(extractUserInfo('   ').date).toBe('');
	});

	test('formats valid ISO datetime as YYYY-MM-DD', () => {
		expect(extractUserInfo('2026-04-12T15:30:00.000Z').date).toBe('2026-04-12');
	});
});
