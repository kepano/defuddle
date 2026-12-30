import { describe, test, expect } from 'vitest';
import { RedditExtractor } from '../src/extractors/reddit';

const makeOldRedditComment = (opts: {
	author: string;
	datetime: string;
	body: string;
	permalink?: string;
}) => ({
	getAttribute: (name: string) => {
		if (name === 'data-author') return opts.author;
		if (name === 'data-permalink') return opts.permalink ?? '';
		return null;
	},
	querySelector: (selector: string) => {
		if (selector === '.entry .tagline .score.unvoted') return { textContent: '5 points' };
		if (selector === '.entry .tagline time[datetime]') {
			return { getAttribute: (name: string) => name === 'datetime' ? opts.datetime : null };
		}
		if (selector === '.entry .usertext-body .md') return { innerHTML: opts.body };
		return null;
	},
});

const makeNewRedditComment = (opts: {
	author: string;
	created: string;
	body: string;
	score?: string;
}) => ({
	getAttribute: (name: string) => {
		if (name === 'depth') return '0';
		if (name === 'author') return opts.author;
		if (name === 'score') return opts.score ?? '3';
		if (name === 'permalink') return '';
		if (name === 'created') return opts.created;
		return null;
	},
	querySelector: (selector: string) => {
		if (selector === '[slot="comment"]') return { innerHTML: opts.body };
		return null;
	},
});

describe('RedditExtractor comment date parsing', () => {
	test('collectOldRedditComments formats valid timestamps and ignores invalid ones without throwing', () => {
		const comments = [
			makeOldRedditComment({ author: 'alice', datetime: '2026-12-01T10:20:30Z', body: '<p>Valid</p>' }),
			makeOldRedditComment({ author: 'bob', datetime: 'not-a-date', body: '<p>Invalid</p>' }),
			makeOldRedditComment({ author: 'carol', datetime: '   ', body: '<p>Whitespace</p>' }),
		];
		const container = {
			querySelectorAll: (selector: string) => selector === ':scope > .thing.comment' ? comments : [],
		} as unknown as Element;

		const doc = { querySelector: () => null, querySelectorAll: () => [] } as unknown as Document;
		const extractor = new RedditExtractor(doc, 'https://old.reddit.com/r/test/comments/abc/title/');
		const result = (extractor as any).collectOldRedditComments(container) as Array<{ author: string; date: string }>;

		expect(result.map(r => [r.author, r.date])).toEqual([
			['alice', '2026-12-01'],
			['bob', ''],
			['carol', ''],
		]);
	});

	test('processComments formats valid timestamps and ignores invalid ones without throwing', () => {
		const comments = [
			makeNewRedditComment({ author: 'dave', created: '2026-11-15T00:00:00Z', body: '<p>Valid</p>' }),
			makeNewRedditComment({ author: 'eve', created: 'invalid-timestamp', body: '<p>Invalid</p>' }),
		];
		const doc = { querySelector: () => null, querySelectorAll: () => [] } as unknown as Document;
		const extractor = new RedditExtractor(doc, 'https://www.reddit.com/r/test/comments/abc/title/');
		const html = (extractor as any).processComments(comments) as string;

		expect(html).toContain('<span class="comment-date">2026-11-15</span>');
		expect(html).toContain('<strong>eve</strong>');
		expect(html).toContain('<span class="comment-date"></span>');
	});
});
