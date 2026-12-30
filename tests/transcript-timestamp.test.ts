import { describe, expect, it } from 'vitest';
import { formatTimestamp, buildTranscript } from '../src/utils/transcript';

describe('formatTimestamp', () => {
	it('formats non-negative timestamps as M:SS or H:MM:SS', () => {
		expect(formatTimestamp(0)).toBe('0:00');
		expect(formatTimestamp(5)).toBe('0:05');
		expect(formatTimestamp(65.9)).toBe('1:05');
		expect(formatTimestamp(3661)).toBe('1:01:01');
	});

	it('clamps negative timestamps to 0:00', () => {
		expect(formatTimestamp(-1)).toBe('0:00');
		expect(formatTimestamp(-65)).toBe('0:00');
		expect(formatTimestamp(-3661)).toBe('0:00');
	});

	it('handles non-finite timestamps safely', () => {
		expect(formatTimestamp(Number.NaN)).toBe('0:00');
		expect(formatTimestamp(Number.POSITIVE_INFINITY)).toBe('0:00');
		expect(formatTimestamp(Number.NEGATIVE_INFINITY)).toBe('0:00');
	});
});

describe('buildTranscript', () => {
	it('does not emit negative or NaN timestamps for invalid segment start times', () => {
		const result = buildTranscript('youtube', [
			{ start: -1, text: 'Intro', speakerChange: false },
			{ start: 12, text: 'Main point', speakerChange: false },
		]);

		expect(result.html).toContain('>0:00</span>');
		expect(result.html).not.toContain('-1:-1');
		expect(result.text).toContain('**0:00** · Intro');
		expect(result.text).toContain('**0:12** · Main point');
	});
});
