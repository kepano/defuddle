import { DebugRemoval } from '../types';
import { textPreview, logDebug } from '../utils';
import { hasResponsiveShowClass } from '../utils/dom';

const HIDDEN_STYLE_PATTERN = /(?:^|;\s*)(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0)(?:\s*;|\s*$)/i;
const WHITESPACE_SPLIT_RE = /\s+/;
const ASCII_LOWER_RE = /[a-z]/g;
const MATH_DESCENDANT_SELECTOR = 'math, [data-mathml], .katex-mathml';

function isTemplateElement(el: Element, isXml: boolean): boolean {
	return isXml
		? el.tagName === 'template'
		: el.tagName.replace(ASCII_LOWER_RE, c => c.toUpperCase()) === 'TEMPLATE';
}

function getHiddenReason(element: Element, defaultView: (Window & typeof globalThis) | null, isBrowser: boolean): string {
	// Check inline style for hidden patterns
	const style = element.getAttribute('style');
	if (style && HIDDEN_STYLE_PATTERN.test(style)) {
		return style.includes('display') ? 'display:none' :
			style.includes('visibility') ? 'visibility:hidden' : 'opacity:0';
	}

	// Use getComputedStyle only in real browser environments
	if (isBrowser) {
		try {
			const computedStyle = defaultView!.getComputedStyle(element);
			if (computedStyle.display === 'none') return 'display:none';
			if (computedStyle.visibility === 'hidden') return 'visibility:hidden';
			if (computedStyle.opacity === '0') return 'opacity:0';
		} catch (e) {}
	}

	// Detect CSS framework hidden utilities (e.g. Tailwind's "hidden",
	// "sm:hidden", "not-machine:hidden")
	const className = element.getAttribute('class');
	if (className && (className.includes('hidden') || className.includes('invisible'))) {
		if (hasResponsiveShowClass(className)) return '';
		const tokens = className.split(WHITESPACE_SPLIT_RE);

		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i];
			// empty:hidden only hides elements matching :empty.
			if (token.endsWith(':hidden') && token.split(':').includes('empty') &&
				!element.matches(':empty')) continue;

			// Match exact "hidden"/"invisible" and variant prefixes like
			// "sm:hidden", "lg:invisible". Skip Tailwind arbitrary variants
			// containing "[" (e.g. "[&_.class]:hidden", "group-[.state]:hidden")
			// — those are conditional state selectors, not unconditional hiding.
			const isExact = token === 'hidden' || token === 'invisible';
			const isVariant = !token.includes('[') &&
				(token.endsWith(':hidden') || token.endsWith(':invisible'));

			if (isExact || isVariant) {
				return `class:${token}`;
			}
		}
	}

	return '';
}

// Preserve hidden math wrappers (e.g. Wikipedia accessibility spans) for math extraction.
function containsMath(element: Element): boolean {
	return element.tagName.toLowerCase() === 'math' || Boolean(element.querySelector(MATH_DESCENDANT_SELECTOR));
}

export function hasHiddenAncestor(element: Element, doc: Document): boolean {
	const defaultView = doc.defaultView ?? null;
	const isBrowser = typeof window !== 'undefined' && defaultView === window;
	for (let current: Element | null = element; current; current = current.parentElement) {
		if (getHiddenReason(current, defaultView, isBrowser) && !containsMath(current)) {
			return true;
		}
	}
	return false;
}

export function removeHiddenElements(doc: Document | Element, debug: boolean, debugRemovals?: DebugRemoval[], mainContent?: Element | null) {
	let count = 0;
	const elementsToRemove = new Map<Element, string>();

	// Only use getComputedStyle in browser environments where it's meaningful.
	// In JSDOM/linkedom without stylesheets, it's extremely slow and unreliable.
	const isDoc = doc.nodeType === 9;
	const ownerDoc = (isDoc ? doc : doc.ownerDocument) as Document | null;
	const isXml = Boolean(ownerDoc?.contentType && ownerDoc.contentType !== 'text/html');
	const defaultView = ownerDoc?.defaultView ?? null;
	const isBrowser = typeof window !== 'undefined' && defaultView === window;

	// Hidden ancestors detach mainContent, which is still serialized, so walk into them.
	let mainAncestors: Set<Element> | null = null;
	if (!debug && mainContent) {
		mainAncestors = new Set<Element>();
		for (let cur: Element | null = mainContent; cur; cur = cur.parentElement) {
			mainAncestors.add(cur);
		}
	}

	// Check hiddenness before math protection so visible elements skip the math query.
	const first = isDoc ? (doc as Document).documentElement : doc.firstElementChild;
	const stack: Element[] = first ? [first] : [];
	while (stack.length > 0) {
		const element = stack.pop()!;
		if (element.nextElementSibling) {
			stack.push(element.nextElementSibling);
		}

		let removed = false;
		const reason = getHiddenReason(element, defaultView, isBrowser);
		if (reason && !containsMath(element)) {
			elementsToRemove.set(element, reason);
			count++;
			removed = true;
		}

		// Skip template contents (inert in querySelectorAll) and subtrees removed outside debug mode.
		if ((!removed || debug || mainAncestors?.has(element)) && !isTemplateElement(element, isXml) && element.firstElementChild) {
			stack.push(element.firstElementChild);
		}
	}

	// Batch remove all hidden elements
	elementsToRemove.forEach((reason, el) => {
		if (debug && debugRemovals) {
			debugRemovals.push({
				step: 'removeHiddenElements',
				reason,
				text: textPreview(el)
			});
		}
		el.remove();
	});
	logDebug(debug, 'Removed hidden elements:', count);
}
