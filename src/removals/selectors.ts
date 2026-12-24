import {
	EXACT_SELECTORS_JOINED,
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
import { textPreview, logDebug, countWords } from '../utils';
import { getClassName, hasResponsiveShowClass } from '../utils/dom';

const SCREEN_READER_LINK_TEXT_SELECTOR = ['sr-only', 'visually-hidden', 'screen-reader-text']
	.map(name => `a [class*="${name}"]`).join(', ');
const LINK_ANNOTATION_REGEX = /^[\s,(–-]*(?:(?:link )?opens in (?:a )?new (?:window|tab)|new (?:window|tab)|external(?: link| site| website)?)[\s).]*$/i;
const NEVER_PROTECT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'TEMPLATE']);

function textAndLinkLength(el: Element): { total: number; link: number } {
	const total = (el.textContent || '').replace(/\s+/g, ' ').trim().length;
	let link = 0;
	for (const a of el.querySelectorAll('a')) {
		link += (a.textContent || '').replace(/\s+/g, ' ').trim().length;
	}
	return { total, link };
}

function countContentWords(el: Element): number {
	let words = countWords(el.textContent || '');
	for (const nonContent of el.querySelectorAll('script, style, noscript, template')) {
		if (!nonContent.parentElement?.closest('script, style, noscript, template')) {
			words -= countWords(nonContent.textContent || '');
		}
	}
	return Math.max(0, words);
}

function isProtectedContent(
	el: Element,
	type: 'exact' | 'partial',
	mainContent: Element | null | undefined,
	mainWords: number,
	skipHiddenExactSelectors: boolean
): boolean {
	const tag = el.tagName;
	if (NEVER_PROTECT_TAGS.has(tag)) return false;

	const isHidden = !skipHiddenExactSelectors && el.matches(HIDDEN_EXACT_SELECTOR) && !hasResponsiveShowClass(getClassName(el));
	if (isHidden) return false;

	// 1. Element holding at least half of the main content's words (when main content has 40+ words)
	if (mainContent && mainWords >= 40 && mainContent.contains(el)) {
		if ((el.textContent || '').length >= mainWords / 2 && countContentWords(el) >= mainWords / 2) {
			return true;
		}
	}

	// 2. A <form> that wraps the article
	if (tag === 'FORM' && el.querySelector('h1, main, article, [role="main"]')) return true;

	// 3. A link inside a prose paragraph (8+ words, 20+ non-link chars), outside nav/header/footer/aside
	if (tag === 'A' && !el.closest('nav, header, footer, aside')) {
		const p = el.closest('p');
		if (p) {
			const { total, link } = textAndLinkLength(p);
			if (countWords(p.textContent || '') >= 8 && total - link >= 20) return true;
		}
	}

	// 4. A visible image inside <p> or <figure>, or a <figure> with an image matched only by a partial rule
	if (tag === 'IMG' && el.closest('p, figure')) return true;
	if (type === 'partial' && tag === 'FIGURE' && el.querySelector('img')) return true;

	// 5. For partial matches only: a headed <section> with paragraphs, or a prose <ul>/<ol>
	if (type === 'partial') {
		if (tag === 'SECTION' && el.querySelector('h1, h2, h3, h4, h5, h6') && el.querySelector('p')) {
			const { total, link } = textAndLinkLength(el);
			if (total > 0 && link < total * 0.5 && countContentWords(el) >= 20) return true;
		}
		if ((tag === 'UL' || tag === 'OL') && el.querySelectorAll('li').length >= 2) {
			const { total, link } = textAndLinkLength(el);
			if (total >= 40 && link < total * 0.4) return true;
		}
	}

	return false;
}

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

function shouldKeepElement(
	el: Element,
	type: 'exact' | 'partial',
	mainContent: Element | null | undefined,
	mainWords: number,
	skipHiddenExactSelectors: boolean
): boolean {
	if (mainContent && el.contains(mainContent)) return true;
	if (isProtectedContent(el, type, mainContent, mainWords, skipHiddenExactSelectors)) return true;
	if (el.tagName === 'A' && el.closest('h1, h2, h3, h4, h5, h6')) return true;
	try {
		if (el.matches(FOOTNOTE_LIST_SELECTORS) || el.querySelector(FOOTNOTE_LIST_SELECTORS)) return true;
		// Protect immediate children of footnote containers (e.g. wikidot div.footnote-footer)
		if (el.parentElement?.matches(FOOTNOTE_LIST_SELECTORS)) return true;
		// Protect footnote backref links generated by standardizeFootnotes
		if (el.classList?.contains('footnote-backref') && el.closest('#footnotes')) return true;
	} catch {}
	return false;
}

export function removeBySelector(root: Document | Element, debug: boolean, removeExact: boolean = true, removePartial: boolean = true, mainContent?: Element | null, debugRemovals?: DebugRemoval[], skipHiddenExactSelectors: boolean = false, guardWordLoss: boolean = false): void {
	const startTime = Date.now();
	let exactSelectorCount = 0;
	let partialSelectorCount = 0;

	// Track all elements to be removed, with their match type
	const elementsToRemove = new Map<Element, { type: 'exact' | 'partial'; selector?: string }>();

	// First collect elements matching exact selectors
	if (removeExact) {
		const exactElements = root.querySelectorAll(EXACT_SELECTORS_JOINED);
		exactElements.forEach(el => {
			if (el?.parentNode) {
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

		const allElements = root.querySelectorAll(TEST_ATTRIBUTES_SELECTOR);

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
		const annotations = new Set<Element>(root.querySelectorAll(SCREEN_READER_LINK_TEXT_SELECTOR));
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

	const mainWords = mainContent && elementsToRemove.size > 0 ? countContentWords(mainContent) : 0;

	// Filter out protected elements before estimating word loss or mutating the DOM
	for (const [el, { type }] of elementsToRemove) {
		if (shouldKeepElement(el, type, mainContent, mainWords, skipHiddenExactSelectors)) {
			elementsToRemove.delete(el);
		}
	}

	if (guardWordLoss && mainContent && elementsToRemove.size > 0) {
		const wordsBefore = countWords(mainContent.textContent || '');
		let droppedWords = 0;
		for (const el of elementsToRemove.keys()) {
			if (el.tagName === 'BUTTON' && el.closest('p, li, td, th, span, h1, h2, h3, h4, h5, h6')) continue;
			let anc = el.parentElement;
			while (anc && anc !== mainContent && !elementsToRemove.has(anc)) anc = anc.parentElement;
			if (!anc || anc === mainContent) droppedWords += countWords(el.textContent || '');
		}
		const remaining = Math.max(0, wordsBefore - droppedWords);
		if (remaining < 200 && wordsBefore > remaining * 2) return;
	}

	// Remove all collected elements in a single pass
	elementsToRemove.forEach(({ type, selector }, el) => {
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
