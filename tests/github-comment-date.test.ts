import { describe, test, expect } from 'vitest';
import { GitHubExtractor } from '../src/extractors/github';

const makeElement = (opts: {
	author?: string;
	datetime?: string | null;
	bodyHtml?: string;
	commentId?: string;
	commentSelector?: string;
	bodySelector?: string;
}) => {
	const author = opts.author ?? 'octocat';
	const datetime = opts.datetime === undefined ? '2026-12-01T10:20:30Z' : opts.datetime;
	const bodyHtml = opts.bodyHtml ?? '<p>Hello</p>';

	const bodyEl = {
		cloneNode: () => ({
			querySelectorAll: () => [],
			innerHTML: bodyHtml,
		}),
	};

	const timeEl = datetime === null ? null : { getAttribute: (name: string) => name === 'datetime' ? datetime : null };
	const authorEl = {
		textContent: author,
		getAttribute: (name: string) => name === 'href' ? `/${author}` : null,
	};

	const commentNode = {
		querySelector: (selector: string) => {
			if (selector === 'relative-time') return timeEl;
			if (selector === (opts.bodySelector ?? '.markdown-body')) return bodyEl;
			if (selector === '.author' || selector.includes('AuthorLink') || selector.includes('avatar-link')) return authorEl;
			return null;
		},
	};

	return {
		getAttribute: (name: string) => name === 'data-wrapper-timeline-id' ? (opts.commentId ?? 'c1') : null,
		querySelector: (selector: string) => {
			if (selector === (opts.commentSelector ?? '.react-issue-comment')) return commentNode;
			return commentNode.querySelector(selector);
		},
	};
};

describe('GitHubExtractor comment date parsing', () => {
	test('extractComments formats valid timestamps and ignores invalid ones without throwing', () => {
		const issueComments = [
			makeElement({ commentId: 'c1', datetime: '2026-12-01T10:20:30Z', author: 'alice', bodyHtml: '<p>Valid</p>' }),
			makeElement({ commentId: 'c2', datetime: 'not-a-date', author: 'bob', bodyHtml: '<p>Invalid</p>' }),
			makeElement({ commentId: 'c3', datetime: '   ', author: 'carol', bodyHtml: '<p>Whitespace</p>' }),
		];
		const doc = {
			querySelectorAll: (selector: string) => selector === '[data-wrapper-timeline-id]' ? issueComments : [],
		} as unknown as Document;

		const extractor = new GitHubExtractor(doc, 'https://github.com/kepano/defuddle/issues/1');
		const html = (extractor as any).extractComments() as string;

		expect(html).toContain('<span class="comment-date">2026-12-01</span>');
		expect(html).toContain('<strong>bob</strong>');
		expect(html).toContain('<strong>carol</strong>');
		expect(html).toContain('<span class="comment-date"></span>');
	});

	test('extractPRComments formats valid timestamps and ignores invalid ones without throwing', () => {
		const prComments = [
			makeElement({ datetime: '2026-11-15T00:00:00Z', author: 'dave', bodySelector: '.comment-body.markdown-body', bodyHtml: '<p>PR valid</p>' }),
			makeElement({ datetime: 'invalid-timestamp', author: 'eve', bodySelector: '.comment-body.markdown-body', bodyHtml: '<p>PR invalid</p>' }),
		];
		const doc = {
			querySelectorAll: (selector: string) => selector === '.timeline-comment, .review-comment' ? prComments : [],
		} as unknown as Document;

		const extractor = new GitHubExtractor(doc, 'https://github.com/kepano/defuddle/pull/2');
		const html = (extractor as any).extractPRComments(null) as string;

		expect(html).toContain('<span class="comment-date">2026-11-15</span>');
		expect(html).toContain('<strong>eve</strong>');
		expect(html).toContain('<span class="comment-date"></span>');
	});
});
