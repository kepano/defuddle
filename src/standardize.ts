import {
	BLOCK_ELEMENTS_SET,
	BLOCK_LEVEL_ELEMENTS,
	PRESERVE_ELEMENTS,
	INLINE_ELEMENTS,
	ALLOWED_ATTRIBUTES,
	ALLOWED_ATTRIBUTES_DEBUG,
	ALLOWED_EMPTY_ELEMENTS,
	TAILWIND_COLORS,
	TAILWIND_SPECIAL,
	TW_COLOR_CLASS_RE,
	TW_SPECIAL_CLASS_RE,
	TW_ARBITRARY_RE
} from './constants';

import { DefuddleMetadata } from './types';
import { mathRules, createCleanMathEl } from './elements/math';
import { wrapRawLatexDelimiters, extractLatexFromImageSrc, LOOKS_LIKE_LATEX_RE } from './elements/math.base';
import { codeBlockRules } from './elements/code';
import { headingRules, removePermalinkAnchors, isPermalinkAnchor } from './elements/headings';
import { imageRules } from './elements/images';
import { isElement, isTextNode, isSVGElement, getComputedStyle, logDebug, normalizeText } from './utils';
import { transferContent, isDirectTableChild, getClassName, asciiLower, isBackCompat, walkElements, getElementsByTag, getElementsByTags, hasElementWithTag } from './utils/dom';
import { isExtractorClass } from './utils/comments';

// Module-level debug flag, set by standardizeContent for child functions
let _debug = false;

// Element standardization rules
// Maps selectors to their target HTML element name
interface StandardizationRule {
	selector: string;
	element: string;
	/** Cheap querySelector guard — skip the full selector scan if this returns null */
	fastCheck?: string;
	transform?: (el: Element, doc: Document) => Element;
}

const ELEMENT_STANDARDIZATION_RULES: StandardizationRule[] = [
	...mathRules,
	...codeBlockRules,
	...headingRules,
	...imageRules,

	// Convert divs with paragraph role to actual paragraphs
	{ 
		selector: 'div[data-testid^="paragraph"], div[role="paragraph"]', 
		element: 'p',
		transform: (el: Element, doc: Document): Element => {
			const p = doc.createElement('p');

			transferContent(el, p);

			// Copy allowed attributes
			Array.from(el.attributes).forEach(attr => {
				if (ALLOWED_ATTRIBUTES.has(attr.name)) {
					p.setAttribute(attr.name, attr.value);
				}
			});
			
			return p;
		}
	},
	// Convert divs with list roles to actual lists
	{ 
		selector: 'div[role="list"]', 
		element: 'ul',
		// Custom handler for list type detection and transformation
		transform: (el: Element, doc: Document): Element => {
			// First determine if this is an ordered list
			const firstItem = el.querySelector('div[role="listitem"] .label');
			const label = firstItem?.textContent?.trim() || '';
			const isOrdered = label.match(/^\d+\)/);
			
			// Create the appropriate list type
			const list = doc.createElement(isOrdered ? 'ol' : 'ul');
			
			// Process each list item
			const items = el.querySelectorAll('div[role="listitem"]');
			items.forEach(item => {
				const li = doc.createElement('li');
				const content = item.querySelector('.content');
				
				if (content) {
					// Convert any paragraph divs inside content
					const paragraphDivs = content.querySelectorAll('div[role="paragraph"]');
					paragraphDivs.forEach(div => {
						const p = doc.createElement('p');
						transferContent(div, p);
						div.replaceWith(p);
					});
					
					// Convert any nested lists recursively
					const nestedLists = content.querySelectorAll('div[role="list"]');
					nestedLists.forEach(nestedList => {
						const firstNestedItem = nestedList.querySelector('div[role="listitem"] .label');
						const nestedLabel = firstNestedItem?.textContent?.trim() || '';
						const isNestedOrdered = nestedLabel.match(/^\d+\)/);
						
						const newNestedList = doc.createElement(isNestedOrdered ? 'ol' : 'ul');
						
						// Process nested items
						const nestedItems = nestedList.querySelectorAll('div[role="listitem"]');
						nestedItems.forEach(nestedItem => {
							const nestedLi = doc.createElement('li');
							const nestedContent = nestedItem.querySelector('.content');
							
							if (nestedContent) {
								// Convert paragraph divs in nested items
								const nestedParagraphs = nestedContent.querySelectorAll('div[role="paragraph"]');
								nestedParagraphs.forEach(div => {
									const p = doc.createElement('p');
									transferContent(div, p);
									div.replaceWith(p);
								});
								transferContent(nestedContent, nestedLi);
							}
							
							newNestedList.appendChild(nestedLi);
						});
						
						nestedList.replaceWith(newNestedList);
					});
					
					transferContent(content, li);
				}
				
				list.appendChild(li);
			});
			
			return list;
		}
	},
	{ 
		selector: 'div[role="listitem"]', 
		element: 'li',
		// Custom handler for list item content
		transform: (el: Element, doc: Document): Element => {
			const content = el.querySelector('.content');
			if (!content) return el;
			
			// Convert any paragraph divs inside content
			const paragraphDivs = content.querySelectorAll('div[role="paragraph"]');
			paragraphDivs.forEach(div => {
				const p = doc.createElement('p');
				transferContent(div, p);
				div.replaceWith(p);
			});
			
			return content;
		}
	}
];

/**
 * Cleanup pass for HTML built by a site extractor.
 *
 * Extractor output skips standardizeContent entirely (see _sanitizeExtractorHtml),
 * so without this it keeps everything the site put there: every `style`, `class`,
 * and `id` lifted along with the message body, plus the `<div><br></div>` spacers
 * rich-text composers emit for a paragraph break. A Gmail thread arrives as a stack
 * of divs each repeating the sender's font stack, every other one holding nothing
 * but a line break.
 *
 * This is the subset of standardizeContent's steps that applies to already-built
 * markup, in the same relative order. It lives here rather than at the call site so
 * that "which steps, and in what order" stays with the module that owns them.
 */
export function standardizeExtractorOutput(element: Element, debug: boolean = false): void {
	_debug = debug;

	stripUnwantedAttributes(element, debug, true);
	// standardizeContent likewise skips this in debug mode, to keep the structure
	// inspectable.
	if (!debug) removeEmptyElements(element);
	stripExtraBrElements(element);
}

export function standardizeContent(element: Element, metadata: DefuddleMetadata, doc: Document, debug: boolean = false, subProfile?: Record<string, number>): void {
	_debug = debug;

	const step = subProfile
		? <T>(name: string, fn: () => T): T => {
			const t = performance.now();
			const r = fn();
			subProfile[name] = (subProfile[name] ?? 0) + Math.round(performance.now() - t);
			return r;
		}
		: <T>(_: string, fn: () => T): T => fn();

	step('standardizeDropCaps', () => standardizeDropCaps(element));
	step('standardizeSpaces', () => standardizeSpaces(element));
	step('removeHtmlComments', () => removeHtmlComments(element));
	step('standardizeHeadings', () => standardizeHeadings(element, metadata.title, doc));
	step('wrapPreformattedCode', () => wrapPreformattedCode(element, doc));
	step('standardizeElements', () => standardizeElements(element, doc, subProfile));
	step('resolveSvgColors', () => resolveSvgColors(element, doc));

	if (!debug) {
		step('replaceCustomElements', () => replaceCustomElements(element, doc));
		step('convertDataAsSpans', () => convertDataAsSpans(element, doc));
		step('convertBlockSpans', () => convertBlockSpans(element, doc));
		step('unwrapLayoutTables', () => unwrapLayoutTables(element));
		step('flattenWrapperElements[1]', () => flattenWrapperElements(element, doc));
		step('removePermalinkAnchors', () => removePermalinkAnchors(element));
		step('stripUnwantedAttributes', () => stripUnwantedAttributes(element, debug));
		step('unwrapBareSpans', () => unwrapBareSpans(element));

		step('unwrapSpecialLinks', () => {
			const links = getElementsByTag(element, 'a');
			// 1. Unwrap links inside inline code — markdown can't render links in backtick code
			for (let i = 0; i < links.length; i++) {
				const link = links[i];
				if (!link.parentNode) continue;
				for (let cur = link.parentElement; cur; cur = cur.parentElement) {
					if (asciiLower(cur.tagName) === 'code') {
						unwrapElement(link);
						break;
					}
				}
			}
			// 2. Unwrap javascript: links — keep text, remove the link
			for (let i = 0; i < links.length; i++) {
				const link = links[i];
				if (!link.parentNode) continue;
				const href = link.getAttribute('href');
				if (href && href.startsWith('javascript:')) {
					unwrapElement(link);
				}
			}
			// 3. Restructure links that wrap block content containing a heading (e.g. article cards).
			for (let i = 0; i < links.length; i++) {
				const link = links[i];
				if (!link.parentNode) continue;
				const href = link.getAttribute('href');
				if (!href || href.startsWith('#')) continue;
				let heading: Element | null = null;
				for (let c = link.firstElementChild; c; c = c.nextElementSibling) {
					if (/^H[1-6]$/.test(c.nodeName)) { heading = c; break; }
				}
				if (!heading) continue;
				const innerLink = doc.createElement('a');
				innerLink.setAttribute('href', href);
				while (heading.firstChild) innerLink.appendChild(heading.firstChild);
				heading.appendChild(innerLink);
				unwrapElement(link);
			}
			// 4. Unwrap anchor links that wrap headings (e.g. clickable section headers)
			for (let i = 0; i < links.length; i++) {
				const link = links[i];
				if (!link.parentNode) continue;
				const href = link.getAttribute('href');
				if (href && href.startsWith('#') && link.querySelector('h1, h2, h3, h4, h5, h6')) {
					unwrapElement(link);
				}
			}
		});

		step('removeObsoleteElements', () => {
			for (const el of getElementsByTags(element, OBSOLETE_TAGS)) {
				el.remove();
			}
		});
		step('removeEmptyElements', () => removeEmptyElements(element));
		step('removeTrailingHeadings', () => removeTrailingHeadings(element));
		step('removeOrphanedDividers[1]', () => removeOrphanedDividers(element));
		step('flattenWrapperElements[2]', () => flattenWrapperElements(element, doc));
		step('removeOrphanedDividers[2]', () => removeOrphanedDividers(element));
		step('stripExtraBrElements', () => stripExtraBrElements(element));
		step('removeEmptyLines', () => removeEmptyLines(element, doc, keepsSpaceBeforeHighPunctuation(metadata.language)));
	} else {
		step('stripUnwantedAttributes', () => stripUnwantedAttributes(element, debug));
		step('removeTrailingHeadings', () => removeTrailingHeadings(element));
		step('stripExtraBrElements', () => stripExtraBrElements(element));
		logDebug(_debug, 'Debug mode: Skipping div flattening to preserve structure');
	}
}

const OBSOLETE_TAGS = new Set(['object', 'embed', 'applet']);

/**
 * Wrap <code> elements with preformatted whitespace or explicit line breaks
 * in a <pre> element, so they get treated as code blocks.
 */
function wrapPreformattedCode(element: Element, doc: Document): void {
	const codeElements = getElementsByTag(element, 'code');
	if (codeElements.length === 0) return;
	for (const code of codeElements) {
		// Skip if already inside a <pre>
		let inPre = false;
		for (let cur = code.parentElement; cur; cur = cur.parentElement) {
			if (asciiLower(cur.tagName) === 'pre') { inPre = true; break; }
		}
		if (inPre) continue;

		const style = code.getAttribute('style') || '';
		if (!/white-space\s*:\s*pre/.test(style) && !isLineBrokenCodeBlock(code)) continue;

		// Wrap in <pre>
		const pre = doc.createElement('pre');
		code.parentNode?.insertBefore(pre, code);
		pre.appendChild(code);
	}
}

// <br> marks code lines only when the code stands alone in its block, not inline in prose or a table cell.
function isLineBrokenCodeBlock(code: Element): boolean {
	if (!hasElementWithTag(code, 'br')) return false;
	for (let cur = code.parentElement; cur; cur = cur.parentElement) {
		const t = asciiLower(cur.tagName);
		if (t === 'td' || t === 'th') return false;
	}
	const parent = code.parentElement;
	return !!parent && (parent.textContent || '').trim() === (code.textContent || '').trim();
}

function standardizeSpaces(element: Element): void {
	const processNode = (node: Node) => {
		// Skip pre, code, and SVG elements
		if (isElement(node)) {
			const tag = (node as Element).tagName.toLowerCase();
			if (tag === 'pre' || tag === 'code' || isSVGElement(node as Element)) {
				return;
			}
		}

		// Process text nodes
		if (isTextNode(node)) {
			const text = node.textContent || '';
			// Replace &nbsp; with regular spaces, preserving them between words
			const newText = text.replace(/\xA0/g, ' ');
			
			if (newText !== text) {
				node.textContent = newText;
			}
		}

		// Process children recursively
		if (node.hasChildNodes()) {
			Array.from(node.childNodes).forEach(processNode);
		}
	};

	processNode(element);
}

function removeTrailingHeadings(element: Element): void {
	let removedCount = 0;

	const hasContentAfter = (el: Element): boolean => {
		// Check if there's any meaningful content after this element
		let nextContent = '';
		let sibling = el.nextSibling;

		// First check direct siblings
		while (sibling) {
			if (isTextNode(sibling)) { // TEXT_NODE
				nextContent += sibling.textContent || '';
			} else if (isElement(sibling)) { // ELEMENT_NODE
				// If we find an element sibling, check its content
				nextContent += (sibling as Element).textContent || '';
			}
			sibling = sibling.nextSibling;
		}

		// If we found meaningful content at this level, return true
		if (nextContent.trim()) {
			return true;
		}

		// If no content found at this level and we have a parent,
		// check for content after the parent
		const parent = el.parentElement;
		if (parent && parent !== element) {
			return hasContentAfter(parent);
		}

		return false;
	};

	// Process all headings from bottom to top
	const headings = Array.from(element.querySelectorAll('h1, h2, h3, h4, h5, h6'))
		.reverse();

	for (const heading of headings) {
		if (!hasContentAfter(heading)) {
			heading.remove();
			removedCount++;
		} else {
			// Stop processing once we find a heading with content after it
			break;
		}
	}

	if (removedCount > 0) {
		logDebug(_debug, 'Removed trailing headings:', removedCount);
	}
}

export function removeOrphanedDividers(element: Element): void {
	// Remove leading <hr> elements (skipping whitespace text nodes)
	while (true) {
		let node = element.firstChild;
		while (node && isTextNode(node) && !(node.textContent || '').trim()) {
			node = node.nextSibling;
		}
		if (node && isElement(node) && (node as Element).tagName.toLowerCase() === 'hr') {
			(node as Element).remove();
		} else {
			break;
		}
	}

	// Remove trailing <hr> elements (skipping whitespace text nodes)
	while (true) {
		let node = element.lastChild;
		while (node && isTextNode(node) && !(node.textContent || '').trim()) {
			node = node.previousSibling;
		}
		if (node && isElement(node) && (node as Element).tagName.toLowerCase() === 'hr') {
			(node as Element).remove();
		} else {
			break;
		}
	}

	// Collapse consecutive <hr> elements (skipping whitespace text nodes between them)
	for (const hr of element.querySelectorAll('hr')) {
		if (!hr.parentNode) continue;
		let node: Node | null = hr.nextSibling;
		while (node) {
			if (isTextNode(node) && !(node.textContent || '').trim()) {
				node = node.nextSibling;
				continue;
			}
			if (isElement(node) && (node as Element).tagName === 'HR') {
				const next = node.nextSibling;
				(node as Element).remove();
				node = next;
				continue;
			}
			break;
		}
	}
}

function standardizeHeadings(element: Element, title: string, doc: Document): void {
	const h1s = element.getElementsByTagName('h1');

	Array.from(h1s).forEach(h1 => {
		const h2 = doc.createElement('h2');
		transferContent(h1, h2);
		// Copy allowed attributes
		Array.from(h1.attributes).forEach(attr => {
			if (ALLOWED_ATTRIBUTES.has(attr.name)) {
				h2.setAttribute(attr.name, attr.value);
			}
		});
		h1.parentNode?.replaceChild(h2, h1);
	});

	// Remove first H2 if it matches title
	const h2s = element.getElementsByTagName('h2');
	if (h2s.length > 0) {
		const firstH2 = h2s[0];
		// Subtract permalink anchor text (e.g. ¶, #, §) which hasn't been stripped yet
		let permalinkText = '';
		for (const a of firstH2.querySelectorAll('a')) {
			if (isPermalinkAnchor(a)) permalinkText += a.textContent || '';
		}
		const firstH2Text = normalizeText((firstH2.textContent || '').replace(permalinkText, ''));
		const normalizedTitle = normalizeText(title);
		if (normalizedTitle && normalizedTitle === firstH2Text) {
			firstH2.remove();
		}
	}
}

function removeHtmlComments(element: Element): void {
	let removedCount = 0;
	const doc = element.ownerDocument;

	// Use TreeWalker to find comment nodes directly (O(n) instead of O(n*m))
	const walker = doc.createTreeWalker(element, 128 /* NodeFilter.SHOW_COMMENT */);
	const comments: Node[] = [];
	while (walker.nextNode()) {
		comments.push(walker.currentNode);
	}
	for (const node of comments) {
		node.parentNode?.removeChild(node);
		removedCount++;
	}

	logDebug(_debug, 'Removed HTML comments:', removedCount);
}

// Keep the extractor's own class tokens and drop the page's. Returns the new
// attribute value, or '' when nothing survives.
function filterExtractorClasses(value: string): string {
	return value.split(/\s+/).filter(isExtractorClass).join(' ');
}

/**
 * Strip attributes that carry no meaning once the page's CSS is gone.
 *
 * @param extractorOutput - Set for HTML built by a site extractor, which keeps
 * only the classes the extractor itself emits (see isExtractorClass).
 */
function stripUnwantedAttributes(element: Element, debug: boolean, extractorOutput: boolean = false): void {
	let attributeCount = 0;

	const stripOnElement = (el: Element, tag: string, isSvg: boolean): void => {
		// SVG elements: preserve all rendering attributes but strip class
		// (CSS is no longer available, so classes serve no purpose)
		if (isSvg) {
			if (!debug && el.hasAttribute('class')) {
				el.removeAttribute('class');
				attributeCount++;
			}
			return;
		}

		const attrs = el.attributes;
		if (attrs.length === 0) return;
		const attributes = Array.from(attrs);

		for (let i = 0; i < attributes.length; i++) {
			const attr = attributes[i];
			const attrName = attr.name.toLowerCase();
			const attrValue = attr.value;

			// Special cases for preserving specific attributes
			if (
				// Preserve footnote IDs
				(attrName === 'id' && (
					attrValue.startsWith('fnref:') || // Footnote reference
					attrValue.startsWith('fn:') || // Footnote content
					attrValue === 'footnotes' // Footnotes container
				)) ||
				// Preserve code block language classes, footnote backref class, and callout classes
				(attrName === 'class' && (
					(tag === 'code' && attrValue.startsWith('language-')) ||
					attrValue === 'footnote-backref' ||
					/^callout(?:-|$)/.test(attrValue)
				)) ||
				// Marks the extractor output wrapper (emitted by buildContentHtml).
				(extractorOutput && attrName === 'data-defuddle') ||
				// Transcript start times (emitted by buildTranscript).
				(extractorOutput && attrName === 'data-timestamp' && el.classList.contains('timestamp'))
			) {
				continue;
			}

			// Extractor markup classes survive. The page-authored classes sitting
			// next to them in the same attribute do not. Skipped in debug mode,
			// which keeps every class so the structure stays inspectable.
			if (extractorOutput && !debug && attrName === 'class') {
				const kept = filterExtractorClasses(attrValue);
				if (kept) {
					if (kept !== attrValue) {
						el.setAttribute('class', kept);
						attributeCount++;
					}
					continue;
				}
			}

			// In debug mode, allow debug attributes and data- attributes
			if (debug) {
				if (!ALLOWED_ATTRIBUTES.has(attrName) &&
					!ALLOWED_ATTRIBUTES_DEBUG.has(attrName) &&
					!attrName.startsWith('data-')) {
					el.removeAttribute(attr.name);
					attributeCount++;
				}
			} else {
				// In normal mode, only allow standard attributes
				if (!ALLOWED_ATTRIBUTES.has(attrName)) {
					el.removeAttribute(attr.name);
					attributeCount++;
				}
			}
		}
	};

	let svgTagDepth = 0;
	for (let cur: Element | null = element; cur; cur = cur.parentElement) {
		if (asciiLower(cur.tagName) === 'svg') { svgTagDepth = 1; break; }
	}
	const rootTag = asciiLower(element.tagName);
	stripOnElement(element, rootTag, svgTagDepth > 0 || element.namespaceURI === 'http://www.w3.org/2000/svg');

	if (rootTag !== 'template') {
		let cur: Element | null = element.firstElementChild;
		while (cur) {
			const tagLower = asciiLower(cur.tagName);
			const isSvgTag = tagLower === 'svg';
			const isSvg = svgTagDepth > 0 || isSvgTag || cur.namespaceURI === 'http://www.w3.org/2000/svg';
			stripOnElement(cur, tagLower, isSvg);
			if (tagLower !== 'template' && cur.firstElementChild) {
				if (isSvgTag) svgTagDepth++;
				cur = cur.firstElementChild;
				continue;
			}
			while (cur) {
				const next = cur.nextElementSibling;
				if (next) {
					cur = next;
					break;
				}
				const parent = cur.parentNode;
				if (!parent || parent === element || parent.nodeType !== 1) {
					cur = null;
					break;
				}
				cur = parent as Element;
				if (asciiLower(cur.tagName) === 'svg') svgTagDepth--;
			}
		}
	}

	logDebug(_debug, 'Stripped attributes:', attributeCount);
}

function unwrapElement(el: Element): void {
	while (el.firstChild) {
		el.parentNode?.insertBefore(el.firstChild, el);
	}
	el.remove();
}

/**
 * Replace layout-only tables with their content. After selector removal,
 * some tables end up with only one non-empty cell (e.g. a TOC cell was
 * emptied). If that cell holds a single block element, the table is just
 * a layout wrapper and should be unwrapped.
 */
function unwrapLayoutTables(element: Element): void {
	const tables = getElementsByTag(element, 'table');
	if (tables.length === 0) return;
	let count = 0;

	for (const table of tables) {
		if (!table.parentNode) continue;

		// Skip data tables with explicit structure hints
		if (table.querySelector('thead, tfoot, th, caption')) continue;

		// Only check direct cells to avoid matching nested tables
		const cells = Array.from(table.querySelectorAll(':scope > tbody > tr > td, :scope > tr > td'));
		const nonEmptyCells = cells.filter(td => td.textContent?.trim());

		if (nonEmptyCells.length !== 1) continue;

		const cell = nonEmptyCells[0];
		const children = Array.from(cell.children).filter(
			c => c.textContent?.trim()
		);

		if (children.length === 1 && BLOCK_LEVEL_ELEMENTS.has(children[0].tagName.toLowerCase())) {
			table.replaceWith(children[0]);
			count++;
		}
	}

	logDebug(_debug, 'Unwrapped layout tables:', count);
}

const TW_BLOCK_RE = /(?:^|\s)block(?:\s|$)/;
const DISPLAY_BLOCK_RE = /display\s*:\s*block/i;

/**
 * Replace custom elements (hyphenated tag names) with divs so they
 * participate in block-level flattening instead of being treated as inline.
 */
function replaceCustomElements(element: Element, doc: Document): void {
	for (let cur: Element | null = element; cur; cur = cur.parentElement) {
		if (asciiLower(cur.tagName) === 'svg') return;
	}

	const customElements: Element[] = [];
	walkElements(element, (el, tagLower) => {
		if (tagLower === 'svg') return 'skip';
		if (el.namespaceURI !== 'http://www.w3.org/2000/svg' && tagLower.includes('-') && !INLINE_ELEMENTS.has(tagLower)) {
			customElements.push(el);
		}
	});

	let replacedCount = 0;
	for (let i = customElements.length - 1; i >= 0; i--) {
		const el = customElements[i];
		if (!el.parentNode) continue;
		const div = doc.createElement('div');
		while (el.firstChild) {
			div.appendChild(el.firstChild);
		}
		el.replaceWith(div);
		replacedCount++;
	}
	logDebug(_debug, 'Replaced custom elements with divs:', replacedCount);
}

const DATA_AS_ALLOWED = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote']);

/**
 * Merge drop cap elements into their surrounding text.
 * Sites like The Economist use <span data-caps="initial">T</span><small>HE REST</small>
 * which produces "T HE REST" as text. This merges them into "THE REST".
 */
function standardizeDropCaps(element: Element): void {
	const spans = getElementsByTag(element, 'span');
	if (spans.length === 0) return;
	const caps: Element[] = [];
	for (let i = 0; i < spans.length; i++) {
		if (spans[i].getAttribute('data-caps') === 'initial') caps.push(spans[i]);
	}
	let count = 0;

	for (const span of caps) {
		if (!span.parentNode) continue;
		const next = span.nextElementSibling;

		if (next && next.tagName === 'SMALL') {
			const initial = span.textContent || '';
			const rest = next.textContent || '';
			const merged = span.ownerDocument.createTextNode(initial + rest);
			span.parentNode.insertBefore(merged, span);
			next.remove();
			span.remove();
		} else {
			unwrapElement(span);
		}
		count++;
	}

	if (count > 0) element.normalize();
	logDebug(_debug, 'Standardized drop caps:', count);
}

/**
 * Convert <span data-as="<tag>"> to a real element of that tag.
 * Mintlify/MDX emits these when a logical paragraph contains block-level
 * components, to sidestep HTML's content model. Must run before attribute
 * stripping so data-as is still present.
 */
function convertDataAsSpans(element: Element, doc: Document): void {
	const allSpans = getElementsByTag(element, 'span');
	if (allSpans.length === 0) return;
	const spans: Element[] = [];
	for (let i = 0; i < allSpans.length; i++) {
		if (allSpans[i].hasAttribute('data-as')) spans.push(allSpans[i]);
	}
	let convertedCount = 0;
	for (const span of spans) {
		if (!span.parentNode) continue;
		const target = span.getAttribute('data-as')!.toLowerCase();
		if (!DATA_AS_ALLOWED.has(target)) continue;

		const replacement = doc.createElement(target);
		transferContent(span, replacement);
		span.replaceWith(replacement);
		convertedCount++;
	}
	logDebug(_debug, 'Converted data-as spans:', convertedCount);
}

/**
 * Convert spans styled as block-level paragraphs to <p> elements.
 * Some sites (e.g. Grokipedia) use <span class="block ..."> with Tailwind
 * to render paragraph-like blocks. These lose structure after attribute
 * stripping and bare-span unwrapping.
 */
function convertBlockSpans(element: Element, doc: Document): void {
	const allSpans = getElementsByTag(element, 'span');
	if (allSpans.length === 0) return;
	const spans: Element[] = [];
	for (let i = 0; i < allSpans.length; i++) {
		const s = allSpans[i];
		const cls = s.getAttribute('class');
		const style = s.getAttribute('style');
		if ((cls && cls.includes('block')) || (style && style.includes('block'))) {
			spans.push(s);
		}
	}
	let convertedCount = 0;
	for (const span of spans) {
		if (!span.parentNode) continue;

		const isBlock = TW_BLOCK_RE.test(getClassName(span)) ||
			DISPLAY_BLOCK_RE.test(span.getAttribute('style') || '');
		if (!isBlock) continue;
		if (!span.textContent?.trim()) continue;

		const p = doc.createElement('p');
		transferContent(span, p);
		span.replaceWith(p);
		convertedCount++;
	}
	logDebug(_debug, 'Converted block spans to paragraphs:', convertedCount);
}

function unwrapBareSpans(element: Element): void {
	// Process deepest spans first so nested bare spans collapse in one pass
	const spans = getElementsByTag(element, 'span');
	if (spans.length === 0) return;
	let unwrappedCount = 0;

	for (let i = spans.length - 1; i >= 0; i--) {
		const span = spans[i];
		if (!span.parentNode) continue;
		if (span.attributes.length > 0) continue;

		const parent = span.parentNode;
		if (!parent) continue;

		// Replace span with its children
		while (span.firstChild) {
			parent.insertBefore(span.firstChild, span);
		}
		span.remove();
		unwrappedCount++;
	}

	// Merge adjacent text nodes left behind in one pass
	if (unwrappedCount > 0) {
		element.normalize();
	}

	logDebug(_debug, 'Unwrapped bare spans:', unwrappedCount);
}

const LIGHT_DARK_RE = /light-dark\(\s*([^,]+?)\s*,\s*[^)]+?\)/g;
const CSS_VAR_RE = /var\(--([^,)]+)(?:,\s*([^)]+))?\)/;
const SVG_COLOR_ATTRS = ['fill', 'stroke', 'color', 'stop-color', 'flood-color', 'lighting-color'];

/**
 * Resolve CSS variables in SVG attributes to concrete color values.
 * In browser environments, uses getComputedStyle to resolve variables.
 * In Node/Worker environments (where CSS variables are unavailable),
 * infers colors from variable names so SVGs remain legible outside the page.
 */
function resolveSvgColors(element: Element, doc: Document): void {
	const svgs = getElementsByTag(element, 'svg');
	if (svgs.length === 0) return;

	const defaultView = doc.defaultView;
	const isBrowser = typeof window !== 'undefined' && defaultView === window;
	const resolveCache = new Map<string, string>();

	const resolveVar = (value: string, svgParent: Element | null): string => {
		// Unwrap light-dark(): use the light-mode value
		value = value.replace(LIGHT_DARK_RE, (_match, lightVal) => lightVal.trim());

		if (!value.includes('var(')) return value;

		if (isBrowser) {
			const cached = resolveCache.get(value);
			if (cached) return cached;
			// Append temp div to nearest HTML ancestor (not inside SVG namespace)
			const anchor = svgParent || doc.documentElement;
			try {
				const temp = doc.createElement('div');
				temp.style.color = value;
				anchor.appendChild(temp);
				const computed = defaultView!.getComputedStyle(temp).color;
				temp.remove();
				if (computed && !computed.includes('var(')) {
					resolveCache.set(value, computed);
					return computed;
				}
			} catch (e) {}
		}

		// Parse var() — use CSS fallback value if provided
		const varMatch = value.match(CSS_VAR_RE);
		if (varMatch) {
			const fallback = varMatch[2]?.trim();
			if (fallback && !fallback.includes('var(')) return fallback;

			const name = varMatch[1].toLowerCase();

			// Try to resolve from Tailwind palette (e.g. --color-amber-600)
			const twMatch = name.match(/(?:^|-)([a-z]+)-(\d{2,3})$/);
			if (twMatch) {
				const hex = TAILWIND_COLORS[twMatch[1]]?.[twMatch[2]];
				if (hex) return hex;
			}
			if (name.endsWith('-black')) return '#000';
			if (name.endsWith('-white')) return '#fff';

			// Semantic fallbacks
			if (name.includes('background') || name.includes('card') || name.includes('surface') || name.includes('bg')) return 'Canvas';
			if (name.includes('border') || name.includes('divider') || name.includes('separator')) return '#ccc';
			if (name.includes('muted') || name.includes('subtle') || name.includes('secondary') || name.includes('placeholder')) return '#888';
		}
		return 'currentColor';
	};

	for (const svg of Array.from(svgs)) {
		const svgParent = svg.parentElement;
		const allEls = [svg, ...Array.from(svg.querySelectorAll('*'))];
		for (const el of allEls) {
			for (const attrName of SVG_COLOR_ATTRS) {
				const val = el.getAttribute(attrName);
				if (!val || (!val.includes('var(') && !val.includes('light-dark('))) continue;
				el.setAttribute(attrName, resolveVar(val, svgParent));
			}
			const style = el.getAttribute('style');
			if (style && (style.includes('var(') || style.includes('light-dark('))) {
				let resolved = style.replace(LIGHT_DARK_RE, (_match, lightVal) => lightVal.trim());
				resolved = resolved.replace(/var\(--[^,)]+(?:,\s*[^)]+)?\)/g, match => resolveVar(match, svgParent));
				el.setAttribute('style', resolved);
			}
			resolveTailwindClasses(el);
		}

		applySvgFallbackStyles(svg);
	}
}

const SVG_FILLED_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon']);
const SVG_STROKE_TAGS = new Set(['line', 'polyline']);
const SVG_TEXT_TAGS = new Set(['text', 'tspan']);
const SVG_NON_RENDERED_ANCESTOR = 'defs, clipPath, mask, pattern, marker';
const GRIDLINE_STROKE_OPACITY = '0.2';

/** Check if an inline style attribute sets a specific CSS property. */
function hasStyleProp(el: Element, prop: string): boolean {
	const style = el.getAttribute('style');
	if (!style) return false;
	// Match "fill:" but not "fill-opacity:" or "fill-rule:"
	return new RegExp(`(?:^|;)\\s*${prop}\\s*:`).test(style);
}

/**
 * Apply fallback fill/stroke to SVG elements that have class attributes
 * but lost their CSS-based styling. Only triggers when at least one
 * filled shape element has a class but no fill — indicating CSS was lost.
 * Elements inside <defs>, <clipPath>, etc. are skipped.
 */
function applySvgFallbackStyles(svg: Element): void {
	if (svg.querySelector('style')) return;

	const allEls = Array.from(svg.querySelectorAll('*'));

	// Only apply fallbacks if at least one filled shape has a class but no
	// fill — indicating CSS-based styling was lost.
	let hasUnstyled = false;
	for (const el of allEls) {
		const tag = el.tagName.toLowerCase();
		if (!SVG_FILLED_TAGS.has(tag)) continue;
		if (!el.getAttribute('class')) continue;
		if (el.closest(SVG_NON_RENDERED_ANCESTOR)) continue;
		if (el.hasAttribute('fill') || hasStyleProp(el, 'fill')) continue;
		hasUnstyled = true;
		break;
	}
	if (!hasUnstyled) return;

	for (const el of allEls) {
		const tag = el.tagName.toLowerCase();
		const isFilled = SVG_FILLED_TAGS.has(tag);
		const isStroke = SVG_STROKE_TAGS.has(tag);
		const isText = SVG_TEXT_TAGS.has(tag);
		if (!isFilled && !isStroke && !isText) continue;
		if (!el.getAttribute('class')) continue;
		if (el.closest(SVG_NON_RENDERED_ANCESTOR)) continue;

		if (isText) {
			if (!el.hasAttribute('fill') && !hasStyleProp(el, 'fill')) {
				el.setAttribute('fill', 'currentColor');
			}
			continue;
		}

		const hasFill = el.hasAttribute('fill') && el.getAttribute('fill') !== 'none';
		const hasStrokeAttr = el.hasAttribute('stroke') || hasStyleProp(el, 'stroke');

		if (isFilled && !el.hasAttribute('fill') && !hasStyleProp(el, 'fill')) {
			el.setAttribute('fill', 'none');
		}

		if (!hasStrokeAttr) {
			if (isStroke) {
				el.setAttribute('stroke', 'currentColor');
				if (!el.hasAttribute('stroke-opacity')) {
					el.setAttribute('stroke-opacity', GRIDLINE_STROKE_OPACITY);
				}
			} else if (isFilled && !hasFill) {
				const d = el.getAttribute('d') || '';
				const isClosed = /Z\s*$/i.test(d.trim());
				if (!isClosed) {
					el.setAttribute('stroke', 'currentColor');
				}
			}
		}
	}
}

function resolveTailwindClasses(el: Element): void {
	const className = el.getAttribute('class');
	if (!className) return;

	const tokens = className.split(/\s+/);
	const keep: string[] = [];
	const styles: string[] = [];

	for (const token of tokens) {
		let match = token.match(TW_COLOR_CLASS_RE);
		if (match) {
			const [, prop, color, shade, opacity] = match;
			const hex = TAILWIND_COLORS[color]?.[shade];
			if (hex) {
				if (opacity) {
					const a = parseInt(opacity) / 100;
					const r = parseInt(hex.slice(1, 3), 16);
					const g = parseInt(hex.slice(3, 5), 16);
					const b = parseInt(hex.slice(5, 7), 16);
					el.setAttribute(prop, `rgba(${r},${g},${b},${a})`);
				} else {
					el.setAttribute(prop, hex);
				}
				continue;
			}
		}

		match = token.match(TW_SPECIAL_CLASS_RE);
		if (match) {
			el.setAttribute(match[1], TAILWIND_SPECIAL[match[2]]);
			continue;
		}

		match = token.match(TW_ARBITRARY_RE);
		if (match && !match[1].startsWith('#') && !match[1].startsWith('rgb') && !match[1].startsWith('hsl')) {
			styles.push(`font-size:${match[1]}`);
			continue;
		}

		if (token === 'font-semibold') { styles.push('font-weight:600'); continue; }
		if (token === 'font-bold') { styles.push('font-weight:700'); continue; }
		if (token === 'font-medium') { styles.push('font-weight:500'); continue; }
		if (token === 'font-mono') { styles.push('font-family:monospace'); continue; }

		keep.push(token);
	}

	if (keep.length === tokens.length) return; // nothing changed

	if (keep.length > 0) {
		el.setAttribute('class', keep.join(' '));
	} else {
		el.removeAttribute('class');
	}

	if (styles.length > 0) {
		const existing = el.getAttribute('style') || '';
		const sep = existing && !existing.endsWith(';') ? ';' : '';
		el.setAttribute('style', existing + sep + styles.join(';'));
	}
}

function removeEmptyElements(element: Element): void {
	let removedCount = 0;

	const isEmptyElement = (el: Element, inMath: boolean): boolean => {
		const tagLower = el.tagName.toLowerCase();
		if (ALLOWED_EMPTY_ELEMENTS.has(tagLower)) return false;
		// Empty MathML nodes can be argument slots, spacing or matrix cells
		if (inMath) return false;
		if (tagLower === 'math' && el.getAttribute('data-latex')?.trim()) return false;

		// Special case: divs that only contain spans with commas
		if (el.tagName === 'DIV') {
			const children = el.children;
			if (children.length > 0) {
				let allCommaSpans = true;
				for (let i = 0; i < children.length; i++) {
					const child = children[i];
					if (child.tagName !== 'SPAN') { allCommaSpans = false; break; }
					const content = child.textContent?.trim() || '';
					if (content !== ',' && content !== '' && content !== ' ') { allCommaSpans = false; break; }
				}
				if (allCommaSpans) return true;
			}
		}

		const textContent = el.textContent || '';
		if (textContent.trim().length > 0 || textContent.includes('\u00A0')) return false;

		// Check if element has no meaningful children (no element children, only whitespace text)
		if (!el.hasChildNodes()) return true;
		const childNodes = el.childNodes;
		for (let i = 0; i < childNodes.length; i++) {
			const node = childNodes[i];
			// <br> elements are non-content spacers — treat them as empty
			if (isElement(node) && node.tagName.toLowerCase() === 'br') continue;
			if (!isTextNode(node)) return false;
			const nodeText = node.textContent || '';
			if (nodeText.trim().length > 0 || nodeText.includes('\u00A0')) return false;
		}
		return true;
	};

	// Collect descendants in document order, tracking math ancestry and skipping <template> contents.
	let rootInMath = false;
	for (let cur: Element | null = element; cur; cur = cur.parentElement) {
		if (asciiLower(cur.tagName) === 'math') { rootInMath = true; break; }
	}

	if (asciiLower(element.tagName) !== 'template') {
		const nodes: Element[] = [];
		const inMathFlags: boolean[] = [];
		let mathDepth = rootInMath ? 1 : 0;
		let cur: Element | null = element.firstElementChild;
		while (cur) {
			const tagLower = asciiLower(cur.tagName);
			nodes.push(cur);
			inMathFlags.push(mathDepth > 0);
			if (tagLower !== 'template' && cur.firstElementChild) {
				if (tagLower === 'math') mathDepth++;
				cur = cur.firstElementChild;
				continue;
			}
			while (cur) {
				const next = cur.nextElementSibling;
				if (next) {
					cur = next;
					break;
				}
				const parent = cur.parentNode;
				if (!parent || parent === element || parent.nodeType !== 1) {
					cur = null;
					break;
				}
				cur = parent as Element;
				if (asciiLower(cur.tagName) === 'math') mathDepth--;
			}
		}

		for (let i = nodes.length - 1; i >= 0; i--) {
			const el = nodes[i];
			if (el.parentNode && isEmptyElement(el, inMathFlags[i])) {
				el.remove();
				removedCount++;
			}
		}
	}

	logDebug(_debug, 'Removed empty elements:', removedCount);
}

function stripExtraBrElements(element: Element): void {
	let processedCount = 0;
	const startTime = Date.now();

	// Get all br elements directly
	const brElements = Array.from(element.getElementsByTagName('br'));

	// Keep track of consecutive br elements
	let consecutiveBrs: Element[] = [];

	// Helper to process collected br elements
	const processBrs = () => {
		if (consecutiveBrs.length > 2) {
			// Keep only two br elements
			for (let i = 2; i < consecutiveBrs.length; i++) {
				consecutiveBrs[i].remove();
				processedCount++;
			}
		}
		consecutiveBrs = [];
	};

	brElements.forEach(currentNode => {
		let isConsecutive = false;
		if (consecutiveBrs.length > 0) {
			const lastBr = consecutiveBrs[consecutiveBrs.length - 1];
			if (skipWhitespace(currentNode, 'previous') === lastBr) {
				isConsecutive = true;
			}
		}

		if (isConsecutive) {
			consecutiveBrs.push(currentNode);
		} else {
			processBrs();
			consecutiveBrs = [currentNode];
		}
	});

	processBrs();

	// Remove <br> elements (or groups of <br>) between block-level elements,
	// and trailing <br> inside blocks. CMS editors often insert standalone <br>
	// as spacers between paragraphs, figures, and headings. These are redundant
	// because block elements already produce spacing.
	const remainingBrs = Array.from(element.getElementsByTagName('br'));

	for (const br of remainingBrs) {
		const parent = br.parentElement;
		if (!parent) continue;
		if (br.closest('pre, code')) continue;

		const parentTag = parent.tagName.toLowerCase();

		// Case 1: <br> (or consecutive group) between block-level siblings
		// e.g. </p><br><p>, </figure><br><br><p>, </h2><br><p>
		if (BLOCK_LEVEL_ELEMENTS.has(parentTag) || parentTag === 'body') {
			const group: Element[] = [br];
			let scan = skipWhitespace(br, 'next');
			while (scan && isElement(scan) && scan.tagName.toLowerCase() === 'br') {
				group.push(scan);
				scan = skipWhitespace(scan, 'next');
			}

			const prev = skipWhitespace(group[0], 'previous');
			const next = skipWhitespace(group[group.length - 1], 'next');
			const prevIsBlock = prev && isElement(prev) && BLOCK_LEVEL_ELEMENTS.has(prev.tagName.toLowerCase());
			const nextIsBlock = next && isElement(next) && BLOCK_LEVEL_ELEMENTS.has(next.tagName.toLowerCase());

			if ((prevIsBlock && nextIsBlock) || (prevIsBlock && !next) || !prev) {
				for (const b of group) {
					b.remove();
					processedCount++;
				}
				continue;
			}
		}

		// Case 2: trailing <br> inside a block element
		// e.g. <p>Some text. <br></p>
		if (BLOCK_LEVEL_ELEMENTS.has(parentTag)) {
			if (!skipWhitespace(br, 'next')) {
				br.remove();
				processedCount++;
			}
		}
	}

	const endTime = Date.now();
	logDebug(_debug, 'Standardized br elements:', {
		removed: processedCount,
		processingTime: `${(endTime - startTime).toFixed(2)}ms`
	});
}

/** Walk siblings in one direction, skipping whitespace-only text nodes. */
function skipWhitespace(node: Node, direction: 'previous' | 'next'): Node | null {
	const prop = direction === 'previous' ? 'previousSibling' : 'nextSibling';
	let sibling: Node | null = node[prop];
	while (sibling && isTextNode(sibling) && !sibling.textContent?.trim()) {
		sibling = sibling[prop];
	}
	return sibling;
}

function moveWhitespaceOutside(node: Element, doc: Document, direction: 'leading' | 'trailing'): number {
	const child = direction === 'leading' ? node.firstChild : node.lastChild;
	if (!child || !isTextNode(child)) return 0;

	const text = child.textContent || '';
	const trimmed = direction === 'leading' ? text.replace(/^\s+/, '') : text.replace(/\s+$/, '');
	if (trimmed === text || !node.parentNode) return 0;

	child.textContent = trimmed;

	// Ensure a space exists on the outside
	const neighbor = direction === 'leading' ? node.previousSibling : node.nextSibling;
	const neighborHasSpace = neighbor && isTextNode(neighbor) && (
		direction === 'leading'
			? (neighbor.textContent || '').endsWith(' ')
			: (neighbor.textContent || '').startsWith(' ')
	);

	if (!neighborHasSpace) {
		const insertBefore = direction === 'leading' ? node : node.nextSibling;
		node.parentNode.insertBefore(doc.createTextNode(' '), insertBefore);
	}

	return 1;
}

// Standardized footnote reference (<sup id="fnref:N">) produced by standardizeFootnotes,
// which runs earlier in the pipeline. These markers attach to the preceding word.
function isFootnoteRef(node: Node): boolean {
	return isElement(node) &&
		(node as Element).tagName.toLowerCase() === 'sup' &&
		((node as Element).getAttribute('id') || '').startsWith('fnref:');
}

// sub/sup/code sit tight against neighbours (H<sub>2</sub>O, 10<sup>n</sup>, inline code).
// The space-insertion pass below recovers gaps lost when spans are stripped; these tags
// never wanted that separator. Footnote <sup id="fnref:N"> is not tight: those hug the
// preceding word via isFootnoteRef, but following prose still needs a separator.
const TIGHT_INLINE = new Set(['sub', 'sup', 'code']);

function isTightInline(node: Node): boolean {
	return isElement(node) && TIGHT_INLINE.has(node.tagName.toLowerCase()) && !isFootnoteRef(node);
}

// French typography puts a space before ? ! : ; so the
// space must not be collapsed into the punctuation for French documents.
function keepsSpaceBeforeHighPunctuation(language: string | undefined): boolean {
	return /^fr(?:-|_|$)/i.test((language || '').trim());
}

function removeEmptyLines(element: Element, doc: Document, keepSpaceBeforeHighPunctuation: boolean = false): void {
	const spaceBeforePunctuation = keepSpaceBeforeHighPunctuation ? /\s+([,.])/g : /\s+([,.!?:;])/g;
	let removedCount = 0;
	const startTime = Date.now();

	// First pass: remove empty text nodes
	const removeEmptyTextNodes = (node: Node) => {
		// Skip if inside pre or code
		if (isElement(node)) {
			const tag = (node as Element).tagName.toLowerCase();
			if (tag === 'pre' || tag === 'code') {
				return;
			}
		}

		// Process children first (depth-first)
		const children = Array.from(node.childNodes);
		children.forEach(removeEmptyTextNodes);

		// Then handle this node
		if (isTextNode(node)) {
			const text = node.textContent || '';
			// If it's completely empty or just zero-width/invisible characters, remove it
			// Preserve nodes with regular spaces or &nbsp; as they may separate words
			if (!text || /^[\u200C\u200B\u200D\u200E\u200F\uFEFF]*$/.test(text)) {
				node.parentNode?.removeChild(node);
				removedCount++;
			} else {
				// Clean up the text content while preserving important spaces
				// Collapse newlines to spaces (CSS white-space: normal behavior)
				const newText = text
					.replace(/[\n\r]+/g, ' ') // Newlines -> spaces
					.replace(/\t+/g, ' ') // Tabs -> spaces
					.replace(/ {2,}/g, ' ') // 2+ spaces -> 1 space
					.replace(/^[ ]+$/, ' ') // Multiple spaces between elements -> single space
					.replace(spaceBeforePunctuation, '$1') // Remove spaces before punctuation
					// Clean up zero-width characters (except ZWNJ \u200C used in Farsi) and multiple non-breaking spaces
					.replace(/[\u200B\u200D\u200E\u200F\uFEFF]+/g, '')
					.replace(/(?:\xA0){2,}/g, '\xA0'); // Multiple &nbsp; -> single &nbsp;

				if (newText !== text) {
					node.textContent = newText;
					removedCount += text.length - newText.length;
				}
			}
		}
	};

	// Second pass: clean up empty elements and normalize spacing
	const cleanupEmptyElements = (node: Node) => {
		if (!isElement(node)) return;

		// Skip pre and code elements
		const tag = node.tagName.toLowerCase();
		if (tag === 'pre' || tag === 'code') {
			return;
		}

		// Process children first (depth-first)
		Array.from(node.childNodes)
			.filter(isElement)
			.forEach(cleanupEmptyElements);

		// Merge adjacent direct text children in O(children) instead of O(subtree) node.normalize()
		// (descendants were already normalized bottom-up).
		let childNode = node.firstChild;
		while (childNode) {
			if (childNode.nodeType === 3) {
				let nextNode = childNode.nextSibling;
				if (nextNode && nextNode.nodeType === 3) {
					let merged = childNode.nodeValue || '';
					while (nextNode && nextNode.nodeType === 3) {
						merged += nextNode.nodeValue || '';
						const toRemove = nextNode;
						nextNode = nextNode.nextSibling;
						node.removeChild(toRemove);
					}
					childNode.nodeValue = merged;
				}
				if (!(childNode.nodeValue || '')) {
					const empty = childNode;
					childNode = childNode.nextSibling;
					node.removeChild(empty);
					continue;
				}
			}
			childNode = childNode.nextSibling;
		}

		// Special handling for block elements
		const isBlockElement = getComputedStyle(node)?.display === 'block';
		
		// Remove whitespace-only text nodes at start/end
		const whitespacePattern = isBlockElement ? /^[\n\r\t \u200C\u200B\u200D\u200E\u200F\uFEFF\xA0]*$/ : /^[\n\r\t\u200C\u200B\u200D\u200E\u200F\uFEFF]*$/;

		while (node.firstChild &&
			   isTextNode(node.firstChild) &&
			   (node.firstChild.textContent || '').match(whitespacePattern)) {
			node.removeChild(node.firstChild);
			removedCount++;
		}

		while (node.lastChild &&
			   isTextNode(node.lastChild) &&
			   (node.lastChild.textContent || '').match(whitespacePattern)) {
			node.removeChild(node.lastChild);
			removedCount++;
		}

		// For inline elements, move leading/trailing spaces outside the element
		if (!isBlockElement && INLINE_ELEMENTS.has(tag) && node.parentNode) {
			removedCount += moveWhitespaceOutside(node, doc, 'leading');
			removedCount += moveWhitespaceOutside(node, doc, 'trailing');
		}

		// Ensure there's a space between inline elements if needed
		if (!isBlockElement) {
			const children = Array.from(node.childNodes);
			for (let i = 0; i < children.length - 1; i++) {
				const current = children[i];
				const next = children[i + 1];

				// Only add space between elements or between element and text
				if (isElement(current) || isElement(next)) {
					// sub/sup/code never take an inserted separator
					if (isTightInline(current) || isTightInline(next)) {
						continue;
					}

					// Get the text content
					const nextContent = next.textContent || '';
					const currentContent = current.textContent || '';
					
					// Don't add space if:
					// 1. Next is a footnote reference — markers hug the preceding word
					// 2. Next content starts with punctuation, a closing quote or bracket, or a dash
					// 3. Current content ends with punctuation, an opening quote or bracket, or a dash
					// 4. There's already a space
					const nextIsFootnoteRef = isFootnoteRef(next);
					const nextStartsWithPunctuation = nextContent.match(/^[,.!?:;)\]”’'—–]/);
					const currentEndsWithPunctuation = currentContent.match(/[,.!?:;(\[“‘'—–]\s*$/);

					const hasSpace = (isTextNode(current) &&
									(current.textContent || '').endsWith(' ')) ||
									(isTextNode(next) &&
									(next.textContent || '').startsWith(' '));

					// Only add space if none of the above conditions are true
					if (!nextIsFootnoteRef &&
						!nextStartsWithPunctuation &&
						!currentEndsWithPunctuation &&
						!hasSpace) {
						const space = doc.createTextNode(' ');
						node.insertBefore(space, next);
					}
				}
			}
		}
	};

	// Run both passes
	removeEmptyTextNodes(element);
	cleanupEmptyElements(element);

	const endTime = Date.now();
	logDebug(_debug, 'Removed empty lines:', {
		charactersRemoved: removedCount,
		processingTime: `${(endTime - startTime).toFixed(2)}ms`
	});
}

function standardizeElements(element: Element, doc: Document, subProfile?: Record<string, number>): void {
	let processedCount = 0;
	const stepSE = subProfile
		? <T>(name: string, fn: () => T): T => {
			const t = performance.now();
			const r = fn();
			subProfile['se:' + name] = (subProfile['se:' + name] ?? 0) + Math.round(performance.now() - t);
			return r;
		}
		: <T>(_: string, fn: () => T): T => fn();

	// Wrap raw $...$ and $$...$$ LaTeX delimiters in <math> elements so the
	// math rules below can process them. Only fires when MathJax/KaTeX scripts
	// are present but haven't rendered (no JS execution).
	stepSE('wrapRawLatexDelimiters', () => wrapRawLatexDelimiters(element, doc));

	// Convert images from LaTeX rendering services into <math> elements.
	// Uses URL-based heuristics (not domain allowlists) to detect encoded LaTeX,
	// then falls back to alt text containing LaTeX commands.
	stepSE('convertLatexImages', () => {
		const imgs = getElementsByTag(element, 'img');
		if (imgs.length === 0) return;
		for (const img of imgs) {
			const src = img.getAttribute('src');
			if (!src) continue;

			let latex = extractLatexFromImageSrc(src);

			// Fall back to alt text if it contains LaTeX commands
			if (!latex) {
				const alt = img.getAttribute('alt') || '';
				if (LOOKS_LIKE_LATEX_RE.test(alt)) {
					latex = alt;
				}
			}

			if (!latex) continue;

			const isBlock = /\\begin\{/.test(latex)
				|| (img.parentElement?.tagName.toLowerCase() === 'p'
					&& img.parentElement.childNodes.length === 1);

			const mathEl = createCleanMathEl(null, latex, isBlock, doc);
			img.replaceWith(mathEl);
			processedCount++;
		}
	});

	// Single pure-JS presence scan so rules and post-passes whose tags/classes/attrs
	// are absent from `element` skip querySelectorAll entirely.
	const isQuirks = isBackCompat(element);
	let hasMathHint = false;
	let hasCodeHint = false;
	let hasHeading = false;
	let hasImg = false;
	let hasPicture = false;
	let hasUniImage = false;
	let hasSpan = false;
	let hasFigure = false;
	let hasCaptionClass = false;
	let hasRoleDiv = false;
	let hasCodeTag = false;
	let hasTable = false;
	let hasVideo = false;
	let hasLiteYoutube = false;
	let hasLtxClass = false;

	const scanPresence = (): void => {
		hasMathHint = false;
		hasCodeHint = false;
		hasHeading = false;
		hasImg = false;
		hasPicture = false;
		hasUniImage = false;
		hasSpan = false;
		hasFigure = false;
		hasCaptionClass = false;
		hasRoleDiv = false;
		// `code > pre` can match direct children when the selected root itself is `<code>`.
		hasCodeTag = asciiLower(element.tagName) === 'code';
		hasTable = false;
		hasVideo = false;
		hasLiteYoutube = false;
		hasLtxClass = false;

		walkElements(element, (el, tag) => {
			switch (tag) {
				case 'math':
				case 'mjx-container':
				case 'annotation':
					hasMathHint = true;
					break;
				case 'script':
					if (asciiLower(el.getAttribute('type') || '').startsWith('math/')) hasMathHint = true;
					break;
				case 'pre':
					hasCodeHint = true;
					break;
				case 'code':
					hasCodeTag = true;
					break;
				case 'h1':
				case 'h2':
				case 'h3':
				case 'h4':
				case 'h5':
				case 'h6':
					hasHeading = true;
					break;
				case 'img':
					hasImg = true;
					break;
				case 'picture':
					hasPicture = true;
					break;
				case 'uni-image-full-width':
					hasUniImage = true;
					break;
				case 'span':
					hasSpan = true;
					break;
				case 'figure':
					hasFigure = true;
					break;
				case 'table':
					hasTable = true;
					break;
				case 'video':
					hasVideo = true;
					break;
				case 'lite-youtube':
					hasLiteYoutube = true;
					break;
				case 'div':
					if (!hasRoleDiv && (el.hasAttribute('role') || el.hasAttribute('data-testid'))) {
						hasRoleDiv = true;
					}
					break;
			}

			if (!hasMathHint && (el.hasAttribute('data-math') || el.hasAttribute('data-latex') || el.hasAttribute('data-tex') || el.hasAttribute('data-katex'))) {
				hasMathHint = true;
			}
			const rawCls = el.getAttribute('class');
			if (rawCls) {
				const cls = isQuirks ? asciiLower(rawCls) : rawCls;
				if (!hasMathHint && (cls.includes(isQuirks ? 'mathjax' : 'MathJax') || cls.includes('katex') || cls.includes('mwe-math') || (tag === 'img' && cls.includes('latex')))) {
					hasMathHint = true;
				}
				if (!hasCodeHint && (cls.includes('prismjs') || cls.includes('syntaxhighlighter') || cls.includes('highlight') || cls.includes('wp-block-code') || cls.includes('language-') || cls.includes('code-block') || (tag === 'code' && cls.includes('hl')))) {
					hasCodeHint = true;
				}
				if (!hasCaptionClass && cls.includes('caption')) {
					hasCaptionClass = true;
				}
				if (!hasLtxClass && cls.includes('ltx_')) {
					hasLtxClass = true;
				}
			}
		});
	};
	scanPresence();

	// Convert elements based on standardization rules
	ELEMENT_STANDARDIZATION_RULES.forEach(rule => {
		const selectorKey = rule.selector.substring(0, 30);
		stepSE(selectorKey, () => {
			if (rule.element === 'math' && !hasMathHint) return;
			if (rule.element === 'pre' && !hasCodeHint) return;
			if (rule.element === 'keep' && !hasHeading) return;
			if (rule.selector === 'picture' && !hasPicture) return;
			if (rule.selector === 'uni-image-full-width' && !hasUniImage) return;
			if (rule.element === 'img' && !hasImg) return;
			if (rule.selector === 'span:has(img)' && (!hasSpan || !hasImg)) return;
			if (rule.selector.startsWith('figure') && !hasFigure && !hasCaptionClass) return;
			if (rule.selector.startsWith('div[') && !hasRoleDiv) return;
			if (rule.fastCheck && !element.querySelector(rule.fastCheck)) return;
			let elements: NodeListOf<Element>;
			try {
				elements = element.querySelectorAll(rule.selector);
			} catch (e) {
				// Some selectors use :has() which isn't supported by jsdom/nwsapi.
				// Skip the rule gracefully in those environments.
				return;
			}
			elements.forEach(el => {
				if (rule.transform) {
					// If there's a transform function, use it to create the new element
					const transformed = rule.transform(el, doc);
					el.replaceWith(transformed);
					processedCount++;
				}
			});
			// Rebuild presence flags after rules that can introduce elements matched by later rules.
			if (elements.length > 0 && (
				rule.element === 'math' ||
				rule.selector === 'picture' ||
				rule.selector === 'uni-image-full-width' ||
				rule.selector === 'span:has(img)'
			)) {
				scanPresence();
			}
		});
	});

	// Fix invalid <code><pre> nesting left by sites that wrap <pre> in an outer <code>
	// as a highlight container. After codeBlockRules transforms the inner <pre>, the outer
	// <code> still wraps it, producing <code><pre><code>...</code></pre></code> instead of
	// the standard <pre><code>...</code></pre>.
	if (hasCodeTag) {
		Array.from(element.querySelectorAll('code > pre')).forEach(pre => {
			const outerCode = pre.parentElement;
			if (!outerCode || outerCode.tagName !== 'CODE') return;
			outerCode.replaceWith(pre);
		});
	}

	// arXiv LaTeXML: Convert equation tables to <math> elements before attribute stripping
	if (hasLtxClass) {
		const equationTables = Array.from(element.querySelectorAll('table.ltx_equation, table.ltx_eqn_table, table.ltx_equationgroup'));
		const hasPresentationalMathContent = (mathEl: Element): boolean => {
			const isPresentationalNode = (node: Node): boolean => {
				if (isTextNode(node)) return Boolean(node.textContent?.trim());
				if (!isElement(node)) return false;

				const tag = node.tagName.toLowerCase();
				if (tag === 'annotation' || tag === 'annotation-xml') return false;
				if (tag === 'semantics') {
					return Array.from(node.childNodes).some(isPresentationalNode);
				}

				return true;
			};

			return Array.from(mathEl.childNodes).some(isPresentationalNode);
		};
		equationTables.forEach(table => {
			const mathElements = table.querySelectorAll('math');
			if (mathElements.length === 0) return;

			const fragment = doc.createDocumentFragment();
			mathElements.forEach(mathEl => {
				// Extract LaTeX from alttext or annotation
				const alttext = mathEl.getAttribute('alttext');
				const annotation = mathEl.querySelector('annotation[encoding="application/x-tex"]');
				const latex = alttext || annotation?.textContent?.trim() || '';

				if (!latex) return;

				const isBlock = mathEl.getAttribute('display') === 'block' ||
					table.classList.contains('ltx_equation') ||
					table.classList.contains('ltx_equationgroup');

				const cleanMath = mathEl.cloneNode(true) as Element;
				cleanMath.setAttribute('xmlns', 'http://www.w3.org/1998/Math/MathML');
				cleanMath.setAttribute('display', isBlock ? 'block' : 'inline');
				cleanMath.setAttribute('data-latex', latex);
				if (!hasPresentationalMathContent(cleanMath)) {
					cleanMath.textContent = latex;
				}
				fragment.appendChild(cleanMath);
			});

			if (fragment.childNodes.length > 0) {
				table.replaceWith(fragment);
				processedCount++;
			}
		});

		// arXiv LaTeXML: Remove hidden ltx_note_outer spans (CSS display:none on arxiv.org)
		// These contain duplicated footnote marks and "footnotemark:" text
		const noteOuters = Array.from(element.querySelectorAll('span.ltx_note_outer'));
		noteOuters.forEach(outer => {
			outer.remove();
			processedCount++;
		});

		// arXiv LaTeXML: Unwrap ltx_ref_tag spans so cross-reference numbers are preserved
		// These spans (e.g. <span class="ltx_text ltx_ref_tag">1</span>) get stripped to bare
		// spans during attribute stripping, then unwrapped — but their parent <a> links get
		// removed by the exact selector `a[href^="#"][class*="ref" i]`. Fix by unwrapping the
		// link and keeping the text inline.
		const refLinks = Array.from(element.querySelectorAll('a.ltx_ref'));
		refLinks.forEach(link => {
			const refTag = link.querySelector('span.ltx_ref_tag, span.ltx_text.ltx_ref_tag');
			if (refTag) {
				// Replace the link with just the text content
				const text = doc.createTextNode(link.textContent || '');
				link.replaceWith(text);
				processedCount++;
			}
		});
	}

	if (hasTable) {
		// Remove tables with no text and no media in any cell
		for (const table of getElementsByTag(element, 'table')) {
			if (!table.parentNode) continue;
			const cells = table.querySelectorAll('td, th');
			if (cells.length > 0
				&& Array.from(cells).every(cell => !(cell.textContent || '').trim())
				&& !table.querySelector('img, picture, video, audio, iframe, svg, math')) {
				table.remove();
				processedCount++;
			}
		}

		// Unwrap single-column layout tables (used for styling/positioning, not data)
		const tables = getElementsByTag(element, 'table');
		tables.forEach(table => {
			if (!table.parentNode) return;

			const directCells = Array.from(table.querySelectorAll('td, th'))
				.filter(cell => isDirectTableChild(cell, table));

			// Skip data tables that have direct header cells
			if (directCells.some(cell => cell.tagName === 'TH')) return;

			const directRows = Array.from(table.querySelectorAll('tr'))
				.filter(row => isDirectTableChild(row, table));
			if (directRows.length === 0) return;

			// Check that every row has at most one direct cell
			const isSingleColumn = directRows.every(tr =>
				directCells.filter(cell => cell.parentNode === tr).length <= 1
			);
			if (!isSingleColumn) return;

			const fragment = doc.createDocumentFragment();
			directCells.forEach(cell => {
				while (cell.firstChild) {
					fragment.appendChild(cell.firstChild);
				}
			});
			table.replaceWith(fragment);
			processedCount++;
		});
	}

	// Add controls to video elements that don't have them
	if (hasVideo) {
		for (const el of getElementsByTag(element, 'video')) {
			if (!el.hasAttribute('controls')) el.setAttribute('controls', '');
		}
	}

	// Convert lite-youtube elements
	if (hasLiteYoutube) {
		const liteYoutubeElements = element.querySelectorAll('lite-youtube');
		liteYoutubeElements.forEach(el => {
			const videoId = el.getAttribute('videoid');
			if (!videoId) return;

			const iframe = doc.createElement('iframe');
			iframe.width = '560';
			iframe.height = '315';
			iframe.src = `https://www.youtube.com/embed/${videoId}`;
			iframe.title = el.getAttribute('videotitle') || 'YouTube video player';
			iframe.frameBorder = '0';
			iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
			iframe.setAttribute('allowfullscreen', '');

			el.replaceWith(iframe);
			processedCount++;
		});
	}

	logDebug(_debug, 'Converted embedded elements:', processedCount);

	// Verso (Lean docs) emits many adjacent command/output blocks.
	// Merge contiguous transformed blocks back into one readable block.
	if (hasCodeHint) {
		mergeAdjacentVersoCodeBlocks(element);
	}
}

function mergeAdjacentVersoCodeBlocks(root: Element): void {
	const getCodeNode = (pre: Element): Element | null => {
		let code: Element | null = null;
		for (const child of pre.children) {
			if (child.tagName.toLowerCase() !== 'code') return null;
			if (code) return null;
			code = child;
		}
		return code;
	};

	const getLanguage = (code: Element): string => {
		const dataLang = (code.getAttribute('data-lang') || '').toLowerCase();
		if (dataLang) return dataLang;
		const className = code.getAttribute('class') || '';
		const match = className.match(/(?:^|\s)language-([a-z0-9_+-]+)(?:\s|$)/i);
		return match?.[1]?.toLowerCase() || '';
	};

	// Only visit parents of verso code blocks, not every element in the tree
	const candidates = root.querySelectorAll('pre[data-verso-code="true"]');
	const parents = new Set<Element>();
	for (const candidate of candidates) {
		const parent = candidate.parentElement;
		if (parent) parents.add(parent);
	}

	for (const container of parents) {
		const children = Array.from(container.childNodes);
		for (let i = 0; i < children.length; i++) {
			const startNode = children[i];
			if (!isElement(startNode) || startNode.tagName.toLowerCase() !== 'pre') continue;
			if ((startNode as Element).getAttribute('data-verso-code') !== 'true') continue;

			const startCode = getCodeNode(startNode as Element);
			if (!startCode) continue;
			const language = getLanguage(startCode);
			if (language !== 'lean' && language !== 'lean4') continue;

			const run: { pre: Element; code: Element }[] = [{ pre: startNode as Element, code: startCode }];
			const betweenWhitespace: Node[] = [];
			let j = i + 1;

			while (j < children.length) {
				const node = children[j];
				if (isTextNode(node) && !(node.textContent || '').trim()) {
					betweenWhitespace.push(node);
					j++;
					continue;
				}

				if (!isElement(node) || node.tagName.toLowerCase() !== 'pre') break;
				const pre = node as Element;
				if (pre.getAttribute('data-verso-code') !== 'true') break;
				const code = getCodeNode(pre);
				if (!code || getLanguage(code) !== language) break;

				run.push({ pre, code });
				j++;
			}

			if (run.length <= 1) continue;

			const merged = run
				.map(({ code }) => (code.textContent || '').replace(/\r?\n$/, ''))
				.join('\n')
				.replace(/\n{3,}/g, '\n\n')
				.replace(/^\n+|\n+$/g, '');

			startCode.textContent = merged;

			for (let k = 1; k < run.length; k++) {
				run[k].pre.remove();
			}
			for (const node of betweenWhitespace) {
				node.parentNode?.removeChild(node);
			}

			// Continue scanning after the merged run.
			i = j - 1;
		}
	}
}

function flattenWrapperElements(element: Element, doc: Document): void {
	let processedCount = 0;
	const startTime = Date.now();

	// Process in batches to maintain performance
	let keepProcessing = true;

	// Helper function to check if an element directly contains inline content
	// This helps prevent unwrapping divs that visually act as paragraphs.
	function hasDirectInlineContent(el: Element): boolean {
		for (const child of el.childNodes) {
			// Check for non-empty text nodes
			if (isTextNode(child) && child.textContent?.trim()) {
				return true;
			}
			// Check for element nodes that are considered inline
			if (isElement(child) && INLINE_ELEMENTS.has(child.nodeName.toLowerCase())) {
				return true;
			}
		}
		return false;
	}

	const SEMANTIC_CLASS_RE = /(?:article|main|content|footnote|reference|bibliography)/;
	const SEMANTIC_ROLES = new Set(['article', 'main', 'navigation', 'banner', 'contentinfo']);

	// Check once whether any callout exists in or above `element` so we skip closest('[data-callout]') when absent
	let hasCallouts = false;
	for (let cur: Element | null = element; cur; cur = cur.parentElement) {
		if (cur.hasAttribute('data-callout')) { hasCallouts = true; break; }
	}
	if (!hasCallouts) {
		walkElements(element, el => {
			if (el.hasAttribute('data-callout')) {
				hasCallouts = true;
				return 'stop';
			}
		});
	}

	const hasCalloutAncestor = (el: Element): boolean => {
		if (!hasCallouts) return false;
		for (let cur: Element | null = el; cur; cur = cur.parentElement) {
			if (cur.hasAttribute('data-callout')) return true;
		}
		return false;
	};

	const shouldPreserveElement = (el: Element): boolean => {
		const tagName = el.tagName.toLowerCase();

		// Preserve SVG elements and all their children
		if (isSVGElement(el)) return true;

		// Check if element should be preserved
		if (PRESERVE_ELEMENTS.has(tagName)) return true;

		// Preserve callout structure (div.callout[data-callout] and children)
		if (hasCalloutAncestor(el)) return true;

		// Check for semantic roles
		const role = el.getAttribute('role');
		if (role && SEMANTIC_ROLES.has(role)) {
			return true;
		}
		
		// Check for semantic classes
		const className = getClassName(el);
		if (className && SEMANTIC_CLASS_RE.test(className.toLowerCase())) {
			return true;
		}

		// Check if element contains mixed content types that should be preserved
		for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
			if (
				PRESERVE_ELEMENTS.has(child.tagName.toLowerCase()) ||
				child.getAttribute('role') === 'article'
			) {
				return true;
			}
			const childCls = getClassName(child);
			if (childCls && SEMANTIC_CLASS_RE.test(childCls.toLowerCase())) {
				return true;
			}
		}
		
		return false;
	};

	// Function to process a single element
	const processElement = (el: Element): boolean => {
		// Skip processing if element has been removed or should be preserved
		if (!el.parentNode || shouldPreserveElement(el)) return false;
		const tagName = el.tagName.toLowerCase();

		// Case 1: Element is truly empty (no text content, no child elements) and not self-closing
		if (!ALLOWED_EMPTY_ELEMENTS.has(tagName) && !el.children.length && !el.textContent?.trim()) {
			el.remove();
			processedCount++;
			return true;
		}

		// Case 2: Top-level element - be more aggressive
		if (el.parentElement === element) {
			const children = Array.from(el.children);
			const hasOnlyBlockElements = children.length > 0 && !children.some(child => {
				const tag = child.tagName.toLowerCase();
				return INLINE_ELEMENTS.has(tag);
			});

			if (hasOnlyBlockElements) {
				const fragment = doc.createDocumentFragment();
				while (el.firstChild) {
					fragment.appendChild(el.firstChild);
				}
				el.replaceWith(fragment);
				processedCount++;
				return true;
			}
		}

		// Case 3: Wrapper element - merge up aggressively
		if (!hasDirectInlineContent(el)) {
			const fragment = doc.createDocumentFragment();
			while (el.firstChild) {
				fragment.appendChild(el.firstChild);
			}
			el.replaceWith(fragment);
			processedCount++;
			return true;
		}

		// Case 4: Element only contains text and/or inline elements - convert to paragraph
		const childNodes = Array.from(el.childNodes);
		const hasOnlyInlineOrText = childNodes.length > 0 && childNodes.every(child =>
			(isTextNode(child)) ||
			(isElement(child) && INLINE_ELEMENTS.has(child.nodeName.toLowerCase()))
		);

		if (hasOnlyInlineOrText && el.textContent?.trim()) { // Ensure there's actual content
			const p = doc.createElement('p');
			// Move all children (including inline tags like <font>) to the new <p>
			while (el.firstChild) {
				p.appendChild(el.firstChild);
			}
			el.replaceWith(p);
			processedCount++;
			return true;
		}

		// Case 5: Element has single child - unwrap only if child is block-level
		if (el.children.length === 1) {
			const child = el.firstElementChild!;
			const childTag = child.tagName.toLowerCase();
			
			// Only unwrap if the single child is a block element and not preserved
			if (BLOCK_ELEMENTS_SET.has(childTag) && !shouldPreserveElement(child)) {
				el.replaceWith(child);
				processedCount++;
				return true;
			}
		}

		return false;
	};

	// First pass: Process top-level wrapper elements
	const processTopLevelElements = () => {
		const topElements = Array.from(element.children).filter(
			el => BLOCK_ELEMENTS_SET.has(el.tagName.toLowerCase())
		);
		
		let modified = false;
		topElements.forEach(el => {
			if (processElement(el)) {
				modified = true;
			}
		});
		return modified;
	};

	const collectBlockElementsWithDepth = (root: Element): Array<{ el: Element; depth: number }> => {
		const out: Array<{ el: Element; depth: number }> = [];
		if (asciiLower(root.tagName) === 'template') return out;
		let depth = 0;
		let cur: Element | null = root.firstElementChild;
		while (cur) {
			const tagLower = asciiLower(cur.tagName);
			const isBlock = BLOCK_ELEMENTS_SET.has(tagLower);
			if (isBlock) out.push({ el: cur, depth });
			if (tagLower !== 'template' && cur.firstElementChild) {
				if (isBlock) depth++;
				cur = cur.firstElementChild;
				continue;
			}
			while (cur) {
				const next = cur.nextElementSibling;
				if (next) {
					cur = next;
					break;
				}
				const parent = cur.parentNode;
				if (!parent || parent === root || parent.nodeType !== 1) {
					cur = null;
					break;
				}
				cur = parent as Element;
				if (BLOCK_ELEMENTS_SET.has(asciiLower(cur.tagName))) depth--;
			}
		}
		return out;
	};

	// Second pass: Process remaining wrapper elements from deepest to shallowest
	const processRemainingElements = () => {
		// Collect block elements with precomputed block nesting depth in one walk
		// (avoids querySelectorAll + O(N log N * depth) ancestor walks inside .sort())
		const allElements = collectBlockElementsWithDepth(element)
			.sort((a, b) => b.depth - a.depth);

		let modified = false;
		for (let i = 0; i < allElements.length; i++) {
			if (processElement(allElements[i].el)) {
				modified = true;
			}
		}
		return modified;
	};

	// Final cleanup pass - aggressively flatten remaining wrapper elements
	const finalCleanup = () => {
		const remainingElements = getElementsByTags(element, BLOCK_ELEMENTS_SET);
		let modified = false;
		
		for (let i = 0; i < remainingElements.length; i++) {
			const el = remainingElements[i];
			if (!el.parentNode) continue;
			// Check if element only contains paragraphs
			let hasChild = false;
			let onlyParagraphs = true;
			for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
				hasChild = true;
				if (child.tagName.toLowerCase() !== 'p') { onlyParagraphs = false; break; }
			}
			onlyParagraphs = hasChild && onlyParagraphs;
			
			// Unwrap if it only contains paragraphs OR is a non-preserved wrapper element
			if (onlyParagraphs || (!shouldPreserveElement(el) && !hasDirectInlineContent(el))) {
				const fragment = doc.createDocumentFragment();
				while (el.firstChild) {
					fragment.appendChild(el.firstChild);
				}
				el.replaceWith(fragment);
				processedCount++;
				modified = true;
			}
		}
		return modified;
	};

	// Execute all passes until no more changes
	do {
		keepProcessing = false;
		if (processTopLevelElements()) keepProcessing = true;
		if (processRemainingElements()) keepProcessing = true;
		if (finalCleanup()) keepProcessing = true;
	} while (keepProcessing);

	const endTime = Date.now();
	logDebug(_debug, 'Flattened wrapper elements:', {
		count: processedCount,
		processingTime: `${(endTime - startTime).toFixed(2)}ms`
	});
}
