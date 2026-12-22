import { DebugRemoval } from '../types';
import { textPreview, logDebug } from '../utils';
import { hasResponsiveShowClass } from '../utils/dom';

const HIDDEN_STYLE_PATTERN = /(?:^|;\s*)(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0)(?:\s*;|\s*$)/i;

function getHiddenReason(element: Element, defaultView: (Window & typeof globalThis) | null, isBrowser: boolean): string | null {
	let reason: string | null = null;

	// Check inline style for hidden patterns
	const style = element.getAttribute('style');
	if (style && HIDDEN_STYLE_PATTERN.test(style)) {
		reason = style.includes('display') ? 'display:none' :
			style.includes('visibility') ? 'visibility:hidden' : 'opacity:0';
	}

	// Use getComputedStyle only in real browser environments
	if (!reason && isBrowser) {
		try {
			const computedStyle = defaultView!.getComputedStyle(element);
			if (computedStyle.display === 'none') reason = 'display:none';
			else if (computedStyle.visibility === 'hidden') reason = 'visibility:hidden';
			else if (computedStyle.opacity === '0') reason = 'opacity:0';
		} catch (e) {}
	}

	// Detect CSS framework hidden utilities (e.g. Tailwind's "hidden",
	// "sm:hidden", "not-machine:hidden")
	if (!reason) {
		const className = element.getAttribute('class') || '';
		if (className && !hasResponsiveShowClass(className)) {
			const tokens = className.split(/\s+/);
			for (const token of tokens) {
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
					reason = `class:${token}`;
					break;
				}
			}
		}
	}

	if (!reason) return null;

	// Skip elements that contain math — sites like Wikipedia wrap MathML
	// in display:none spans for accessibility (the visible version is an
	// image/SVG fallback). We need to preserve these for math extraction.
	if (element.tagName.toLowerCase() === 'math' ||
		element.querySelector('math, [data-mathml], .katex-mathml')) {
		return null;
	}

	return reason;
}

export function hasHiddenAncestor(element: Element, doc: Document): boolean {
	const defaultView = doc.defaultView ?? null;
	const isBrowser = typeof window !== 'undefined' && defaultView === window;
	for (let current: Element | null = element; current; current = current.parentElement) {
		if (getHiddenReason(current, defaultView, isBrowser)) {
			return true;
		}
	}
	return false;
}

export function removeHiddenElements(doc: Document | Element, debug: boolean, debugRemovals?: DebugRemoval[]) {
	let count = 0;
	const elementsToRemove = new Map<Element, string>();

	// Only use getComputedStyle in browser environments where it's meaningful.
	// In JSDOM/linkedom without stylesheets, it's extremely slow and unreliable.
	const ownerDoc = doc.nodeType === 9 ? doc as Document : (doc as Element).ownerDocument;
	const defaultView = ownerDoc?.defaultView ?? null;
	const isBrowser = typeof window !== 'undefined' && defaultView === window;

	const allElements = doc.querySelectorAll('*');
	for (const element of allElements) {
		const reason = getHiddenReason(element, defaultView, isBrowser);
		if (reason) {
			elementsToRemove.set(element, reason);
			count++;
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
