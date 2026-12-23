// Notices left behind by an email form.
//
// Selector removal deletes a form and its controls, but not the field check,
// consent or captcha line printed under it. findFormNotices runs while the
// email fields still exist and remembers those lines; removeFormNotices runs
// after the other removal passes and deletes them if their field is gone.
//
// Only a line worded like a form's own message counts. Headings and other text
// near the form stay: nothing in the markup tells a sign-up pitch from a
// subheading or a sentence of the article.

import { CONTENT_ELEMENT_SELECTOR, INLINE_ELEMENTS } from '../constants';
import { DebugRemoval } from '../types';
import { isElement, isTextNode, textPreview } from '../utils';
import { isNodeBefore } from '../utils/dom';

export interface FormNotice {
	element: Element;
	field: Element;
}

const CONTROL_TAGS = new Set(['button', 'input', 'label', 'select', 'textarea', 'script', 'style', 'noscript', 'template']);
// The only markup a notice may consist of
const NOTICE_TAGS = new Set(['p', 'div', 'span', 'small', 'a', 'strong', 'b', 'em', 'i', 'br']);

const POLICY = '(?:terms(?: of (?:use|service)|(?: and| &) conditions)?|(?:privacy|cookie) (?:policy|notice))';
// Each matches a whole sentence, so a sentence that goes on is not a notice
const NOTICE_PATTERNS = [
	/^please enter a valid e-?mail(?: address)?$/i,
	/^e-?mail(?: address)? is required$/i,
	/^this (?:site|form) is protected by re ?captcha(?:,? and the google privacy policy and terms of service apply)?$/i,
	new RegExp(`^by (?:clicking \\S.{0,30}?|submitting(?: this form)?|subscribing|signing up),? you agree to our ${POLICY}(?:(?:,|,? and|,? &) (?:our )?${POLICY})*$`, 'i'),
];

function isNotice(el: Element): boolean {
	const sentences = (el.textContent || '').replace(/\s+/g, ' ').split(/[.!]/).map(text => text.trim()).filter(Boolean);
	return sentences.length > 0
		&& sentences.every(sentence => NOTICE_PATTERNS.some(pattern => pattern.test(sentence)))
		&& [el, ...Array.from(el.querySelectorAll('*'))].every(node => NOTICE_TAGS.has(node.tagName.toLowerCase()));
}

function isEmailField(input: Element): boolean {
	const type = (input.getAttribute('type') || '').trim().toLowerCase();
	if (type === 'email') return true;
	if (type !== '' && type !== 'text') return false;
	return ['name', 'id', 'placeholder'].some(name => /e-?mail/i.test(input.getAttribute(name) || ''));
}

// Whether text runs on into this node on the same line
function continuesLine(node: ChildNode | null): boolean {
	while (node && !node.textContent?.trim()) node = node.nextSibling;
	return !!node && (isTextNode(node) || (isElement(node) && INLINE_ELEMENTS.has(node.tagName.toLowerCase())));
}

// The notices that come straight after start, with no other content between
function noticesAfter(start: Element, main: Element): Element[] {
	const notices: Element[] = [];
	for (let node: Element | null = start; node && node !== main; node = node.parentElement) {
		for (let next = node.nextSibling; next; next = next.nextSibling) {
			if (isElement(next)) {
				if (CONTROL_TAGS.has(next.tagName.toLowerCase())) continue;
				if (isNotice(next) && !continuesLine(next.nextSibling)) {
					notices.push(next);
					continue;
				}
				if (next.matches(CONTENT_ELEMENT_SELECTOR) || next.querySelector(CONTENT_ELEMENT_SELECTOR)) return notices;
			}
			if (next.nodeType !== 8 && next.textContent?.trim()) return notices;
		}
	}
	return notices;
}

export function findFormNotices(main: Element): FormNotice[] {
	const fields = Array.from(main.querySelectorAll('input')).filter(isEmailField);
	// An article with code may show a form and its messages as an example
	if (fields.length === 0 || main.querySelector('pre, code')) return [];

	return fields.flatMap(field => {
		const form = field.closest('form');
		return [field, ...(form && form !== main && main.contains(form) ? [form] : [])]
			.flatMap(start => noticesAfter(start, main))
			.map(element => ({ element, field }));
	});
}

export function removeFormNotices(notices: FormNotice[], main: Element, debug: boolean, debugRemovals?: DebugRemoval[]) {
	const elements = notices.filter(({ element, field }) => !main.contains(field) && main.contains(element))
		.map(({ element }) => element);
	let left = Array.from(new Set(elements));

	// A heading with no text after it is dropped later on. If notices are all
	// that follows the last heading, they stay so that the heading does.
	const heading = Array.from(main.querySelectorAll('h1, h2, h3, h4, h5, h6')).pop();
	if (heading) {
		const compact = (text: string | null) => (text || '').replace(/\s+/g, '');
		const trailing = left.filter(element => isNodeBefore(heading, element));
		let after = '';
		for (let node: Element = heading; node !== main; node = node.parentElement!) {
			for (let next = node.nextSibling; next; next = next.nextSibling) after += compact(next.textContent);
		}
		if (after === trailing.map(element => compact(element.textContent)).join('')) {
			left = left.filter(element => !trailing.includes(element));
		}
	}

	for (const element of left) {
		if (debug && debugRemovals) {
			debugRemovals.push({ step: 'removeFormNotices', reason: 'notice of a removed email form', text: textPreview(element) });
		}
		element.remove();
	}
}
