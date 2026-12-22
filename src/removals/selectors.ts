import {
	EXACT_SELECTORS,
	HIDDEN_EXACT_SELECTOR,
	HIDDEN_EXACT_SKIP_SELECTOR,
	PARTIAL_SELECTORS,
	PARTIAL_SELECTORS_REGEX,
	PARTIAL_SELECTORS_ANCHORED_REGEX,
	TEST_ATTRIBUTES_SELECTOR,
	FOOTNOTE_LIST_SELECTORS,
	INLINE_ELEMENTS
} from '../constants';
import { DebugRemoval } from '../types';
import { textPreview, logDebug } from '../utils';
import { getClassName, hasResponsiveShowClass } from '../utils/dom';
import { compileSelectors, isLinkedomDocument, querySelectorList } from '../utils/selector-matcher';

const EXACT_SELECTOR_MATCHER = compileSelectors(EXACT_SELECTORS);

const SCREEN_READER_CLASS_SELECTOR = ['sr-only', 'visually-hidden', 'screen-reader-text']
	.map(name => `[class*="${name}"]`).join(', ');
const SCREEN_READER_LINK_TEXT_SELECTOR = ['sr-only', 'visually-hidden', 'screen-reader-text']
	.map(name => `a [class*="${name}"]`).join(', ');
const LINK_ANNOTATION_REGEX = /^[\s,(–-]*(?:(?:link )?opens in (?:a )?new (?:window|tab)|new (?:window|tab)|external(?: link| site| website)?)[\s).]*$/i;

// Layout tables (email newsletters, old sites) put clutter in cells too, so only
// protect cells of tables with header structure
function isTableCellOrRow(el: Element): boolean {
	const tag = el.tagName;
	if (tag !== 'TR' && tag !== 'TD' && tag !== 'TH') return false;
	return Boolean(el.closest('table')?.querySelector(
		':scope > caption, :scope > thead, :scope > tr > th, :scope > tbody > tr > th'
	));
}

function isInsideCodeTable(el: Element): boolean {
	return Boolean(el.closest('table')?.querySelector('pre'));
}

function isLevelSectionHeadingId(el: Element, id: string): boolean {
	if (el.tagName !== 'SECTION' || !id) {
		return false;
	}
	if (!/\blevel\d+\b/i.test(getClassName(el))) {
		return false;
	}
	if (id.startsWith('sec-')) {
		return true;
	}
	const heading = el.querySelector('h1, h2, h3, h4, h5, h6');
	if (!heading) {
		return false;
	}
	const slug = (heading.textContent || '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '');
	return Boolean(slug) && (id === slug || slug.endsWith('-' + id));
}

export function removeBySelector(doc: Document | Element, debug: boolean, removeExact: boolean = true, removePartial: boolean = true, mainContent?: Element | null, debugRemovals?: DebugRemoval[], skipHiddenExactSelectors: boolean = false) {
	const startTime = Date.now();
	let exactSelectorCount = 0;
	let partialSelectorCount = 0;

	// Track all elements to be removed, with their match type
	const elementsToRemove = new Map<Element, { type: 'exact' | 'partial'; selector?: string }>();

	const ownerDoc = doc.nodeType === 9 ? doc as Document : (doc as Element).ownerDocument;
	const isLinkedom = Boolean(ownerDoc && isLinkedomDocument(ownerDoc));

	// First collect elements matching exact selectors
	if (removeExact) {
		const exactElements = querySelectorList(doc, EXACT_SELECTOR_MATCHER);
		// Recover ancestor-combinator exact matches when element.querySelectorAll ignores ancestors (happy-dom).
		if (doc.nodeType === 1 && !isLinkedom) {
			const rootEl = doc as Element;
			if (rootEl.closest('li')) {
				exactElements.push(...Array.from(rootEl.querySelectorAll('span[class*="ltx_tag" i][class*="ltx_tag_item" i]')));
			}
			if (rootEl.getAttribute('data-testid') === 'photoviewer-children-figure') {
				for (const child of Array.from(rootEl.children)) {
					if (child.localName === 'span') exactElements.push(child);
				}
			}
		}
		exactElements.forEach(el => {
			if (el?.parentNode && !elementsToRemove.has(el)) {
				if (skipHiddenExactSelectors) {
					const hiddenAncestor = el.closest(HIDDEN_EXACT_SKIP_SELECTOR);
					const role = (el.getAttribute('role') || '').toLowerCase();
					if (
						el.matches(HIDDEN_EXACT_SELECTOR) ||
						(hiddenAncestor && role === 'dialog')
					) {
						return;
					}
				}
				// Skip elements inside code blocks (e.g. syntax highlighting spans)
				if (el.closest('pre, code')) {
					return;
				}
				// Preserve table rows and cells unless hidden or inside a code block table (e.g. Hexo td.gutter)
				if (isTableCellOrRow(el) && !el.matches(HIDDEN_EXACT_SELECTOR) && !isInsideCodeTable(el)) {
					return;
				}
				// Skip elements with responsive show classes (e.g. "hidden sm:flex")
				if (el.matches(HIDDEN_EXACT_SELECTOR) && hasResponsiveShowClass(getClassName(el))) {
					return;
				}
				elementsToRemove.set(el, { type: 'exact' });
				exactSelectorCount++;
			}
		});
	}

	if (removePartial) {
		// Pre-compile individual regexes for debug pattern identification only
		const individualRegexes = debug
			? PARTIAL_SELECTORS.map(p => ({ pattern: p, regex: new RegExp(p, 'i'), anchored: new RegExp('^(?:' + p + ')$', 'i') }))
			: null;

		// Query both doc and mainContent because linkedom's document-level
		// querySelectorAll can miss elements after prior DOM mutations.
		const docElements = doc.querySelectorAll(TEST_ATTRIBUTES_SELECTOR);
		const allElements = mainContent && mainContent !== doc
			? new Set<Element>([...docElements, ...mainContent.querySelectorAll(TEST_ATTRIBUTES_SELECTOR)])
			: docElements;

		// Process elements for partial matches
		allElements.forEach(el => {
			// Skip if already marked for removal
			if (elementsToRemove.has(el)) {
				return;
			}

			// Skip elements inside defuddle extractor output (e.g. comment trees)
			if (el.closest('[data-defuddle]')) {
				return;
			}

			// Skip code elements and elements containing code blocks
			// where class names indicate language/syntax, not page structure
			const tag = el.tagName;
			if (tag === 'CODE' || tag === 'PRE' || el.querySelector('pre') || el.closest('code, pre')) {
				return;
			}
			// Preserve table rows and cells except in tables holding code (e.g. Hexo td.gutter)
			if (isTableCellOrRow(el) && !isInsideCodeTable(el)) {
				return;
			}

			// Get all relevant attributes and combine into a single string
			// (Hardcoded to match TEST_ATTRIBUTES in constants.ts — avoids array allocation per element)
			// For headings, only check class — IDs are auto-slugs and data-testid
			// values (e.g. "article-header") cause false positives.
			const isHeading = /^H[1-6]$/.test(tag);
			// Tailwind arbitrary values/variants contain CSS, not element labels.
			// For example, scroll-mt-[var(--article-breadcrumb-height)] does not
			// make a section heading a breadcrumb. Keep matching ordinary classes.
			const className = getClassName(el).replace(/\[[^\]]*\]/g, '');
			const attrs = (isHeading
				? className
				: className + ' ' +
					(el.getAttribute('data-component') || '') + ' ' +
					(el.getAttribute('data-test') || '') + ' ' +
					(el.getAttribute('data-testid') || '') + ' ' +
					(el.getAttribute('data-test-id') || '') + ' ' +
					(el.getAttribute('data-qa') || '') + ' ' +
					(el.getAttribute('data-cy') || '')
			).toLowerCase();

			// The id is matched separately. A delimited id (e.g. "feedback-form") is
			// substring-matched like the other attributes, but a delimiter-less id is
			// usually a content anchor concatenated from heading words (e.g.
			// "theroleofthings", "loopsandfeedback") — substring matching would wrongly
			// strip it (hitting 'hero'/'feedback'), so it must equal a selector token
			// outright. Headings skip id entirely (they carry auto-generated slugs), as do
			// inline elements inside paragraphs, which may anchor terms like "term-related-claim".
			const skipId = isHeading || (INLINE_ELEMENTS.has(tag.toLowerCase()) && !!el.closest('p'));
			const rawId = skipId ? '' : (el.id || '').toLowerCase();
			const id = isLevelSectionHeadingId(el, rawId) ? '' : rawId;

			// Skip if nothing to check
			const hasAttrs = attrs.trim() !== '';
			if (!hasAttrs && !id) {
				return;
			}

			// Check for partial match using single regex test
			const attrsMatch = hasAttrs && PARTIAL_SELECTORS_REGEX.test(attrs);
			const idHasDelimiter = id ? /[\s_\-:.]/.test(id) : false;
			const idMatch = id
				? (idHasDelimiter ? PARTIAL_SELECTORS_REGEX.test(id) : PARTIAL_SELECTORS_ANCHORED_REGEX.test(id))
				: false;
			if (attrsMatch || idMatch) {
				// Substring match when it came from attrs or a delimited id;
				// otherwise the id matched a whole selector token (anchored).
				const useSubstring = attrsMatch || idHasDelimiter;
				const matchString = attrsMatch ? attrs : id;
				const matchedPattern = individualRegexes
					? individualRegexes.find(r => (useSubstring ? r.regex : r.anchored).test(matchString))?.pattern
					: undefined;
				elementsToRemove.set(el, { type: 'partial', selector: matchedPattern });
				partialSelectorCount++;
			}
		});

		// Screen-reader text is content, except known link annotations such as
		// "opens in a new window" on links that have visible text of their own.
		const srSelector = doc.nodeType === 1 && (doc as Element).isConnected && (doc as Element).closest('a')
			? SCREEN_READER_CLASS_SELECTOR
			: SCREEN_READER_LINK_TEXT_SELECTOR;
		const docAnnotations = doc.querySelectorAll(srSelector);
		const annotations = mainContent && mainContent !== doc
			? new Set<Element>([...docAnnotations, ...mainContent.querySelectorAll(SCREEN_READER_LINK_TEXT_SELECTOR)])
			: new Set<Element>(docAnnotations);
		annotations.forEach(el => {
			const link = el.closest('a');
			if (!link || elementsToRemove.has(el) || el.closest('code, pre, [data-defuddle]') ||
				!LINK_ANNOTATION_REGEX.test(el.textContent || '') ||
				!hasVisibleText(link, annotations, elementsToRemove)) {
				return;
			}
			elementsToRemove.set(el, { type: 'partial', selector: 'screen-reader link text' });
			partialSelectorCount++;
		});
	}

	// On linkedom, collect footnote lists once so the loop avoids repeating css-select queries.
	let footnoteLists: Set<Element> | null = null;
	let footnoteListAncestors: Set<Element> | null = null;
	if (elementsToRemove.size > 0 && isLinkedom) {
		footnoteLists = new Set<Element>();
		try {
			if (doc.nodeType === 1 && (doc as Element).matches(FOOTNOTE_LIST_SELECTORS)) {
				footnoteLists.add(doc as Element);
			}
			doc.querySelectorAll(FOOTNOTE_LIST_SELECTORS).forEach(list => footnoteLists!.add(list));
			if (mainContent) {
				if (mainContent !== doc && mainContent.matches(FOOTNOTE_LIST_SELECTORS)) {
					footnoteLists.add(mainContent);
				}
				if (mainContent !== doc) {
					mainContent.querySelectorAll(FOOTNOTE_LIST_SELECTORS).forEach(list => footnoteLists!.add(list));
				}
			}
		} catch (e) {}
		footnoteListAncestors = new Set<Element>();
		footnoteLists.forEach(list => {
			for (let parent = list.parentElement; parent && !footnoteListAncestors!.has(parent); parent = parent.parentElement) {
				footnoteListAncestors!.add(parent);
			}
		});
	}

	// Remove all collected elements in a single pass
	// Skip elements that are ancestors of mainContent to avoid disconnecting it
	// Skip footnote list containers, their parents, and immediate children
	// Skip anchor links inside headings - the heading transform handles these
	elementsToRemove.forEach(({ type, selector }, el) => {
		if (mainContent && el.contains(mainContent)) {
			return;
		}
		if (el.tagName === 'A' && el.closest('h1, h2, h3, h4, h5, h6')) {
			return;
		}
		try {
			if (footnoteLists) {
				if (footnoteLists.has(el) || footnoteListAncestors!.has(el)) {
					return;
				}
				// Protect immediate children of footnote containers (e.g. wikidot div.footnote-footer)
				const parent = el.parentElement;
				if (parent && footnoteLists.has(parent)) {
					return;
				}
			} else {
				if (el.matches(FOOTNOTE_LIST_SELECTORS) || el.querySelector(FOOTNOTE_LIST_SELECTORS)) {
					return;
				}
				// Protect immediate children of footnote containers (e.g. wikidot div.footnote-footer)
				const parent = el.parentElement;
				if (parent && parent.matches(FOOTNOTE_LIST_SELECTORS)) {
					return;
				}
			}
			// Protect footnote backref links generated by standardizeFootnotes
			if (el.classList?.contains('footnote-backref') && el.closest('#footnotes')) {
				return;
			}
		} catch (e) {}
		// Buttons that contain media (e.g. Bloomberg image zoom overlays) —
		// extract only the media, discard the button and its non-media children
		// (SVG icons, overlay text) to avoid leaking UI chrome.
		if (el.tagName === 'BUTTON' && el.querySelector('img, picture, video')) {
			const parent = el.parentElement;
			if (parent) {
				for (const media of Array.from(el.querySelectorAll('img, picture, video'))) {
					parent.insertBefore(media, el);
				}
				el.remove();
			}
			return;
		}
		// Unwrap buttons in inline context to preserve text (e.g. LeetCode tooltip terms)
		if (el.tagName === 'BUTTON' && el.closest('p, li, td, th, span, h1, h2, h3, h4, h5, h6')) {
			el.replaceWith(...Array.from(el.childNodes));
			return;
		}
		if (debug && debugRemovals) {
			debugRemovals.push({
				step: 'removeBySelector',
				selector: type === 'exact' ? 'exact' : selector,
				reason: type === 'exact' ? 'exact selector match' : `partial match: ${selector}`,
				text: textPreview(el)
			});
		}
		el.remove();
	});

	const endTime = Date.now();
	logDebug(debug, 'Removed clutter elements:', {
		exactSelectors: exactSelectorCount,
		partialSelectors: partialSelectorCount,
		total: elementsToRemove.size,
		processingTime: `${(endTime - startTime).toFixed(2)}ms`
	});
}

function hasVisibleText(node: Node, hidden: Set<Element>, elementsToRemove: Map<Element, unknown>): boolean {
	return Array.from(node.childNodes).some(child =>
		child.nodeType === 3 ? !!child.textContent?.trim() :
		child.nodeType === 1 && !hidden.has(child as Element) && !elementsToRemove.has(child as Element) &&
			hasVisibleText(child, hidden, elementsToRemove));
}
