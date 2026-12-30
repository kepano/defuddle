import { ConversationExtractor } from './_conversation';
import { ExtractorOptions } from './_base';
import { ConversationMessage, ConversationMetadata } from '../types/extractors';
import { serializeHTML } from '../utils/dom';

export class ClaudeExtractor extends ConversationExtractor {
	private articles: NodeListOf<Element> | null;

	constructor(document: Document, url: string, schemaOrgData?: any, options?: ExtractorOptions) {
		super(document, url, schemaOrgData, options);
		// Find all message blocks - both user and assistant messages
		this.articles = document.querySelectorAll('div[data-testid="user-message"], div[data-testid="assistant-message"], div.font-claude-response');
	}

	canExtract(): boolean {
		return !!this.articles && this.articles.length > 0;
	}

	protected extractMessages(): ConversationMessage[] {
		const messages: ConversationMessage[] = [];

		if (!this.articles) return messages;

		this.articles.forEach((article) => {
			let role: string;
			let content: string;

			if (article.hasAttribute('data-testid')) {
				// Handle user messages
				if (article.getAttribute('data-testid') === 'user-message') {
					role = 'you';
					content = serializeHTML(article);
				}
				// Skip non-message elements
				else {
					return;
				}
			} else if (article.classList.contains('font-claude-response')) {
				// Handle Claude messages
				role = 'assistant';
				const assistantBody = (article.querySelector('.standard-markdown') as HTMLElement) || (article as HTMLElement);
				content = serializeHTML(assistantBody);
			} else {
				// Skip unknown elements
				return;
			}

			if (content) {
				// Normalize content similar to ChatGPT extractor
				content = content.replace(/\u200B/g, '').replace(/<p[^>]*>\s*<\/p>/g, '');
				messages.push({
					author: role === 'you' ? 'You' : 'Claude',
					content: content.trim(),
					metadata: {
						role: role
					}
				});
			}
		});

		return messages;
	}

	protected getMetadata(): ConversationMetadata {
		const title = this.getTitle();
		const messages = this.extractMessages();

		return {
			title,
			site: 'Claude',
			url: this.url,
			messageCount: messages.length,
			description: `Claude conversation with ${messages.length} messages`
		};
	}

	private getTitle(): string {
		// Try to get the page title first
		const pageTitle = this.document.title?.trim();
		if (pageTitle && pageTitle !== 'Claude') {
			// Remove ' - Claude' suffix if present
			return pageTitle.replace(/ - Claude$/, '');
		}

		// Try to get title from header
		const headerTitle = this.document.querySelector('header .font-tiempos')?.textContent?.trim();
		if (headerTitle) {
			return headerTitle;
		}

		// Fall back to first user message
		const firstUserMessage = this.articles
			? Array.from(this.articles).find(el => el.getAttribute('data-testid') === 'user-message')
				?? this.articles.item(0)?.querySelector('[data-testid="user-message"]')
			: null;
		if (firstUserMessage) {
			const text = (firstUserMessage.textContent || '').trim();
			if (text) {
				// Truncate to first 50 characters if longer
				return text.length > 50 ? text.slice(0, 50) + '...' : text;
			}
		}

		return 'Claude Conversation';
	}
} 