import { parseHTML } from 'linkedom';

const HEAD_METADATA_TAGS = new Set([
	'META',
	'LINK',
	'SCRIPT',
	'STYLE',
	'TITLE',
	'BASE',
	'NOSCRIPT',
	'TEMPLATE',
]);

/**
 * Rearrange a linkedom document into html > head, body because linkedom's
 * head and body getters are positional and otherwise synthesize empty nodes.
 */
export function normalizeDocumentStructure(doc: Document): void {
	// Skip work when html > head, body is already in positional order.
	const first = doc.firstElementChild;
	if (
		first?.tagName === 'HTML' &&
		first.firstElementChild?.tagName === 'HEAD' &&
		first.firstElementChild.nextElementSibling?.tagName === 'BODY'
	) {
		return;
	}

	let root = first;
	if (!root || root.tagName !== 'HTML') {
		let htmlEl: Element | null = null;
		for (let el = first; el; el = el.nextElementSibling) {
			if (el.tagName === 'HTML') {
				htmlEl = el;
				break;
			}
		}
		if (htmlEl) {
			root = htmlEl;
			const before = root.firstChild;
			let el = doc.firstElementChild;
			while (el && el !== root) {
				const next = el.nextElementSibling;
				root.insertBefore(el, before);
				el = next;
			}
		} else {
			root = doc.createElement('html');
			let el = doc.firstElementChild;
			while (el) {
				const next = el.nextElementSibling;
				root.appendChild(el);
				el = next;
			}
			doc.appendChild(root);
		}
	}

	while (
		root.firstElementChild?.tagName === 'HTML' &&
		!root.firstElementChild.nextElementSibling
	) {
		const nested = root.firstElementChild;
		for (const child of Array.from(nested.childNodes)) {
			root.insertBefore(child, nested);
		}
		nested.remove();
	}

	// Avoid doc.head and doc.body getters because they mutate out-of-order trees.
	let head: Element | null = null;
	let body: Element | null = null;
	for (let el = root.firstElementChild; el; el = el.nextElementSibling) {
		if (!head && el.tagName === 'HEAD') head = el;
		else if (!body && el.tagName === 'BODY') body = el;
		if (head && body) break;
	}
	if (!body) return;

	if (!head) {
		head = doc.createElement('head');
		root.insertBefore(head, root.firstChild);
	} else if (root.firstElementChild !== head) {
		root.insertBefore(head, root.firstChild);
	}

	const bodyFirst = body.firstChild;
	let el = head.nextElementSibling;
	while (el && el !== body) {
		const next = el.nextElementSibling;
		if (HEAD_METADATA_TAGS.has(el.tagName)) {
			head.appendChild(el);
		} else {
			body.insertBefore(el, bodyFirst);
		}
		el = next;
	}
}

/**
 * Parse HTML with linkedom and apply polyfills for missing DOM APIs
 * (styleSheets, getComputedStyle) that defuddle's internals expect.
 */
export function parseLinkedomHTML(html: string, url?: string): Document {
	const { document } = parseHTML(html);
	normalizeDocumentStructure(document as unknown as Document);
	const doc = document as any;
	if (!doc.styleSheets) doc.styleSheets = [];
	if (doc.defaultView && !doc.defaultView.getComputedStyle) {
		doc.defaultView.getComputedStyle = () => ({ display: '' });
	}
	// document.URL is read-only per spec, but linkedom allows mutation.
	// This sets the base URL for relative URL resolution and extractor matching.
	if (url) doc.URL = url;
	return document as unknown as Document;
}

