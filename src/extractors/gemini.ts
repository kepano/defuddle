import { ConversationExtractor } from './_conversation';
import { ExtractorOptions } from './_base';
import { ConversationMessage, ConversationMetadata, Footnote } from '../types/extractors';
import { parseHTML, serializeHTML, escapeHtml } from '../utils/dom';
import { HIDDEN_EXACT_SELECTOR } from '../constants';

const LABEL_PREFIX = /^You said\b:?\s*/i;

function normalize(text: string | null | undefined): string {
	return (text || '').replace(/\s+/g, ' ').trim();
}

// Elements hidden by attribute or inline style, which Defuddle removes later.
function isHidden(el: Element): boolean {
	return el.matches(HIDDEN_EXACT_SELECTOR) || el.matches('script, style') ||
		/display\s*:\s*none/i.test(el.getAttribute('style') || '');
}

function removeHidden(el: Element): void {
	Array.from(el.querySelectorAll('*')).forEach(child => {
		if (isHidden(child)) child.remove();
	});
}

// Expects an element with hidden descendants already removed.
function hasContent(el: Element): boolean {
	return !!normalize(el.textContent) || !!el.querySelector('img, picture, video, svg, math, table');
}

function hasVisibleContent(el: Element): boolean {
	if (isHidden(el)) return false;
	const copy = el.cloneNode(true) as Element;
	removeHidden(copy);
	return hasContent(copy);
}

export class GeminiExtractor extends ConversationExtractor {
	private conversationContainers: NodeListOf<Element> | null;
	private footnotes: Footnote[];
	private messages: ConversationMessage[] | null = null;
	private messageCount: number | null = null;

	constructor(document: Document, url: string, schemaOrgData?: any, options?: ExtractorOptions) {
		super(document, url, schemaOrgData, options);
		const shared = new URL(url).pathname.startsWith('/share/');
		this.conversationContainers = document.querySelectorAll(shared ? 'share-turn-viewer' : 'div.conversation-container');
		this.footnotes = [];
	}

	// Without a usable turn, generic extraction handles the page.
	canExtract(): boolean {
		return this.extractMessages().length > 0;
	}

	protected extractMessages(): ConversationMessage[] {
		if (this.messages) return this.messages;
		this.messageCount = 0;
		const messages: ConversationMessage[] = [];

		if (!this.conversationContainers) return messages;

		this.extractSources();

		this.conversationContainers.forEach((container) => {
			const userQuery = container.querySelector('user-query');
			if (userQuery) {
				const queryText = userQuery.querySelector('.query-text');
				const question = queryText && this.cleanQuery(queryText);
				if (question && hasContent(question)) {
					const content = serializeHTML(question);
					messages.push({
						author: 'You',
						content: content.trim(),
						metadata: { role: 'user' }
					});
				}
			}

			const shared = container.matches('share-turn-viewer');
			const modelResponse = container.querySelector(shared ? 'response-container' : 'model-response');
			if (modelResponse) {
				const regularContent = modelResponse.querySelector(shared ? 'message-content .markdown' : '.model-response-text .markdown');
				const extendedContent = modelResponse.querySelector('#extended-response-markdown-content');
				const contentElement = [extendedContent, regularContent].find(el => el && hasVisibleContent(el));

				if (contentElement) {
					let content = serializeHTML(contentElement);
					
					const tempDiv = this.document.createElement('div');
					tempDiv.appendChild(parseHTML(this.document, content));

					tempDiv.querySelectorAll('.table-content').forEach(el => {
						// `table-content` is a PARTIAL selector in defuddle (table of contents, will be removed), but a real table in Gemini (should be kept).
						el.classList.remove('table-content');
					});

					content = serializeHTML(tempDiv);
					
					messages.push({
						author: 'Gemini',
						content: content.trim(),
						metadata: { role: 'assistant' }
					});
				}
			}
		});
		this.messageCount = messages.length;
		this.messages = messages;
		return messages;
	}

	// Gemini adds a screen-reader label ("You said ...", shortened for long
	// questions) before the question lines, and hides short question lines from
	// screen readers. Keep the lines, or the label if no line text survives.
	private cleanQuery(query: Element): Element {
		const copy = query.cloneNode(true) as Element;
		copy.querySelectorAll('.query-text-line').forEach(line => line.removeAttribute('aria-hidden'));
		removeHidden(copy);

		const lines = Array.from(copy.querySelectorAll('.query-text-line'));
		if (normalize(lines.map(line => line.textContent).join(' '))) {
			copy.querySelector('.screen-reader-user-query-label')?.remove();
		}
		return copy;
	}

	private extractSources(): void {
		const browseItems = this.document.querySelectorAll('browse-item');
		
		if (browseItems && browseItems.length > 0) {
			browseItems.forEach(item => {
				const link = item.querySelector('a');
				if (link instanceof HTMLAnchorElement) {
					const url = link.href;
					const domain = link.querySelector('.domain')?.textContent?.trim() || '';
					const title = link.querySelector('.title')?.textContent?.trim() || '';
					
					if (url && (domain || title)) {
						this.footnotes.push({
							url,
							text: escapeHtml(title ? `${domain}: ${title}` : domain)
						});
					}
				}
			});
		}
	}

	protected getFootnotes(): Footnote[] {
		return this.footnotes;
	}

	protected getMetadata(): ConversationMetadata {
		const title = this.getTitle();
		const messageCount = this.messageCount ?? this.extractMessages().length;
		return {
			title,
			site: 'Gemini',
			url: this.url,
			messageCount,
			description: `Gemini conversation with ${messageCount} messages`
		};
	}

	private getTitle(): string {
		const pageTitle = this.document.title?.replace(/\u200e/g, '').trim().replace(/ - Google Gemini$/, '').trim();
		if (pageTitle && pageTitle !== 'Gemini' && pageTitle !== 'Google Gemini') {
			return pageTitle;
		}

		// `.title-text` also matches sidebar items, so prefer the first question.
		for (const queryText of Array.from(this.conversationContainers ?? [])
			.map(container => container.querySelector('user-query .query-text'))) {
			const query = queryText && this.cleanQuery(queryText);
			const lines = Array.from(query?.querySelectorAll('.query-text-line') ?? []);
			const text = normalize(lines.map(line => line.textContent).join(' ')) || normalize(query?.textContent).replace(LABEL_PREFIX, '');
			if (text) {
				return text.length > 50 ? text.slice(0, 50) + '...' : text;
			}
		}

		const researchTitle = this.document.querySelector('.title-text')?.textContent?.trim();
		if (researchTitle) {
			return researchTitle;
		}

		return 'Gemini Conversation';
	}
}
