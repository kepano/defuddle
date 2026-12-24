import { DebugRemoval } from '../types';
import { textPreview, logDebug } from '../utils';
import { hasResponsiveShowClass } from '../utils/dom';

const SR_ONLY_TOKENS = new Set(['sr-only', 'visually-hidden', 'screen-reader-text', 'screen-reader-only']);

function isSrOnlyOnlyLinkLabel(el: Element): boolean {
	const link = el.closest('a');
	if (!link) return false;
	const hasVisible = (node: Node): boolean => {
		if (node === el) return false;
		if (node.nodeType === 3) return Boolean((node.nodeValue || '').trim());
		if (node.nodeType !== 1) return false;
		const child = node as Element;
		if (child.getAttribute('aria-hidden') === 'true') return false;
		const cls = child.getAttribute('class') || '';
		if (cls && cls.split(/\s+/).some(t => SR_ONLY_TOKENS.has(t))) return false;
		return Array.from(child.childNodes).some(hasVisible);
	};
	return !hasVisible(link);
}

export function removeHiddenElements(root: Document | Element, debug: boolean, debugRemovals?: DebugRemoval[]) {
	let count = 0;
	const elementsToRemove = new Map<Element, string>();

	// Check inline styles and CSS class-based hidden patterns.
	const hiddenStylePattern = /(?:^|;\s*)(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0)(?:\s*;|\s*$)/i;

	// Only use getComputedStyle in browser environments where it's meaningful.
	// In JSDOM/linkedom without stylesheets, it's extremely slow and unreliable.
	const defaultView = (root.ownerDocument ?? root as Document).defaultView;
	const isBrowser = typeof window !== 'undefined' && defaultView === window;

	const allElements = root.querySelectorAll('*');
	for (const element of allElements) {
		// Skip elements that contain math — sites like Wikipedia wrap MathML
		// in display:none spans for accessibility (the visible version is an
		// image/SVG fallback). We need to preserve these for math extraction.
		if (element.querySelector('math, [data-mathml], .katex-mathml') ||
			element.tagName.toLowerCase() === 'math') {
			continue;
		}

		// Check inline style for hidden patterns
		const style = element.getAttribute('style');
		if (style && hiddenStylePattern.test(style)) {
			const reason = style.includes('display') ? 'display:none' :
				style.includes('visibility') ? 'visibility:hidden' : 'opacity:0';
			elementsToRemove.set(element, reason);
			count++;
			continue;
		}

		// Use getComputedStyle only in real browser environments
		if (isBrowser) {
			try {
				const computedStyle = defaultView!.getComputedStyle(element);
				let reason = '';
				if (computedStyle.display === 'none') reason = 'display:none';
				else if (computedStyle.visibility === 'hidden') reason = 'visibility:hidden';
				else if (computedStyle.opacity === '0') reason = 'opacity:0';
				if (reason) {
					elementsToRemove.set(element, reason);
					count++;
					continue;
				}
			} catch (e) {}
		}

		// Detect CSS framework hidden utilities (e.g. Tailwind's "hidden",
		// "sm:hidden", "not-machine:hidden")
		const className = element.getAttribute('class') || '';
		if (className) {
			const tokens = className.split(/\s+/);
			if (hasResponsiveShowClass(className)) continue;

			for (const token of tokens) {
				// empty:hidden only hides elements matching :empty.
				if (token.endsWith(':hidden') && token.split(':').includes('empty') &&
					!element.matches(':empty')) continue;

				// Match exact "hidden"/"invisible"/"w-condition-invisible" and variant prefixes like
				// "sm:hidden", "lg:invisible". Skip Tailwind arbitrary variants
				// containing "[" (e.g. "[&_.class]:hidden", "group-[.state]:hidden")
				// — those are conditional state selectors, not unconditional hiding.
				const isExact = token === 'hidden' || token === 'invisible' || token === 'w-condition-invisible';
				const isVariant = !token.includes('[') &&
					(token.endsWith(':hidden') || token.endsWith(':invisible'));
				const isSrOnly = SR_ONLY_TOKENS.has(token) && Boolean(element.closest('a')) && !isSrOnlyOnlyLinkLabel(element);

				if (isExact || isVariant || isSrOnly) {
					elementsToRemove.set(element, `class:${token}`);
					count++;
					break;
				}
			}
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
