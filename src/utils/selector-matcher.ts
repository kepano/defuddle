// Indexed compound-selector matcher used on linkedom HTML documents to avoid per-element css-select scans.

type Test = (el: Element) => boolean;

const LINKEDOM_DOCUMENT = Symbol.for('defuddle.linkedom');

export function markLinkedomDocument(doc: Document): void {
	(doc as unknown as Record<symbol, boolean>)[LINKEDOM_DOCUMENT] = true;
}

export function isLinkedomDocument(doc: Document): boolean {
	return Boolean((doc as unknown as Record<symbol, boolean> | null)?.[LINKEDOM_DOCUMENT]);
}

export interface SelectorMatcher {
	tags: Set<string>;
	ids: Set<string>;
	classes: Set<string>;
	byTag: Map<string, Test[]>;
	byAttribute: Map<string, Test[]>;
	byClass: Map<string, Test[]>;
	matchesByTag: Map<string, string>;
	fallback: string;
	selector: string;
}

const IDENT = /^-?[_a-zA-Z][\w-]*/;
const ATTRIBUTE = /^\[\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"\\]*)"|'([^'\\]*)'|([\w-]+))\s*([isIS])?\s*)?\]/;
const WHITESPACE = /[\t\n\f\r ]+/;
const ASCII_UPPER = /[A-Z]/g;

// HTML attributes whose values selectors match case-insensitively
const CASE_INSENSITIVE_ATTRIBUTES = new Set(('accept accept-charset align alink axis bgcolor charset checked clear ' +
	'codetype color compact declare defer dir direction disabled enctype face frame hreflang http-equiv lang language ' +
	'link media method multiple nohref noresize noshade nowrap readonly rel rev rules scope scrolling selected shape ' +
	'target text type valign valuetype vlink').split(' '));

function asciiLower(value: string): string {
	return value.replace(ASCII_UPPER, c => c.toLowerCase());
}

function hasClass(el: Element, name: string): boolean {
	const className = el.getAttribute('class');
	return Boolean(className) && className!.split(WHITESPACE).includes(name);
}

function attributeTest(name: string, op: string | undefined, value: string, caseInsensitive: boolean): Test {
	if (!op) return el => el.hasAttribute(name);
	const expected = caseInsensitive ? asciiLower(value) : value;
	const read = (el: Element) => {
		const actual = el.getAttribute(name);
		return actual !== null && caseInsensitive ? asciiLower(actual) : actual;
	};
	switch (op) {
		case '=': return el => read(el) === expected;
		case '~=': return el => expected !== '' && !WHITESPACE.test(expected) && (read(el) || '').split(WHITESPACE).includes(expected);
		case '|=': return el => { const v = read(el); return v === expected || (v !== null && v.startsWith(expected + '-')); };
		case '^=': return el => expected !== '' && (read(el) || '').startsWith(expected);
		case '$=': return el => expected !== '' && (read(el) || '').endsWith(expected);
		default: return el => expected !== '' && (read(el) || '').includes(expected);
	}
}

// Returns null for anything outside the supported grammar
function compileCompound(selector: string): Test | null {
	const tests: Test[] = [];
	let i = 0;
	const tag = selector.match(IDENT);
	if (tag) {
		const name = asciiLower(tag[0]);
		tests.push(el => asciiLower(el.localName) === name);
		i = tag[0].length;
	}
	while (i < selector.length) {
		const rest = selector.slice(i);
		let m: RegExpMatchArray | null;
		if (rest[0] === '#' && (m = rest.slice(1).match(IDENT))) {
			const id = m[0];
			tests.push(el => el.getAttribute('id') === id);
			i += 1 + id.length;
		} else if (rest[0] === '.' && (m = rest.slice(1).match(IDENT))) {
			const name = m[0];
			tests.push(el => hasClass(el, name));
			i += 1 + name.length;
		} else if (rest[0] === '[' && (m = rest.match(ATTRIBUTE))) {
			const attrName = asciiLower(m[1]);
			const caseInsensitive = m[6] ? asciiLower(m[6]) === 'i' : CASE_INSENSITIVE_ATTRIBUTES.has(attrName);
			tests.push(attributeTest(attrName, m[2], m[3] ?? m[4] ?? m[5] ?? '', caseInsensitive));
			i += m[0].length;
		} else if (rest.startsWith(':not(')) {
			const end = rest.indexOf(')');
			const inner = end > 0 ? compileCompound(rest.slice(5, end).trim()) : null;
			if (!inner || /[(,]/.test(rest.slice(5, end))) return null;
			tests.push(el => !inner(el));
			i += end + 1;
		} else {
			return null;
		}
	}
	return tests.length > 0 ? el => tests.every(test => test(el)) : null;
}

function hasTopLevelCombinator(selector: string): boolean {
	let outer = selector;
	while (/\([^()]*\)/.test(outer)) outer = outer.replace(/\([^()]*\)/g, '');
	return /[\s>+~,]/.test(outer);
}

function add(map: Map<string, Test[]>, key: string, test: Test) {
	const tests = map.get(key);
	if (tests) tests.push(test);
	else map.set(key, [test]);
}

export function compileSelectors(selectors: string[]): SelectorMatcher {
	const matcher: SelectorMatcher = {
		tags: new Set(), ids: new Set(), classes: new Set(),
		byTag: new Map(), byAttribute: new Map(), byClass: new Map(), matchesByTag: new Map(),
		fallback: '', selector: selectors.join(',')
	};
	const fallback: string[] = [];
	for (const selector of selectors) {
		if (/^[a-z][\w-]*$/i.test(selector)) { matcher.tags.add(asciiLower(selector)); continue; }
		if (/^#[\w-]+$/.test(selector)) { matcher.ids.add(selector.slice(1)); continue; }
		if (/^\.[\w-]+$/.test(selector)) { matcher.classes.add(selector.slice(1)); continue; }
		const test = compileCompound(selector);
		let key: RegExpMatchArray | null;
		if (!test && (key = selector.match(/^[a-z][\w-]*(?=:)/i)) && !hasTopLevelCombinator(selector)) {
			const tag = asciiLower(key[0]);
			const joined = matcher.matchesByTag.get(tag);
			matcher.matchesByTag.set(tag, joined ? `${joined},${selector}` : selector);
		}
		else if (!test) fallback.push(selector);
		else if ((key = selector.match(/^[a-z][\w-]*/i))) add(matcher.byTag, asciiLower(key[0]), test);
		else if ((key = selector.match(/^\[\s*([\w-]+)/))) add(matcher.byAttribute, asciiLower(key[1]), test);
		else if ((key = selector.match(/^\.([\w-]+)/))) add(matcher.byClass, key[1], test);
		else fallback.push(selector);
	}
	matcher.fallback = fallback.join(',');
	return matcher;
}

function matchesCompiled(matcher: SelectorMatcher, el: Element): boolean {
	// Read localName because linkedom tagName applies Unicode toUpperCase().
	const tag = asciiLower(el.localName);
	if (matcher.tags.has(tag)) return true;
	const id = el.getAttribute('id');
	if (id && matcher.ids.has(id)) return true;
	const className = el.getAttribute('class');
	if (className) {
		for (const name of className.split(WHITESPACE)) {
			if (matcher.classes.has(name) || matcher.byClass.get(name)?.some(test => test(el))) return true;
		}
	}
	if (matcher.byTag.get(tag)?.some(test => test(el))) return true;
	const selector = matcher.matchesByTag.get(tag);
	if (selector && el.matches(selector)) return true;
	for (const name of el.getAttributeNames()) {
		if (matcher.byAttribute.get(name)?.some(test => test(el))) return true;
	}
	return false;
}

// Same elements, in the same order, as root.querySelectorAll(selectors.join(','))
export function querySelectorList(root: Document | Element, matcher: SelectorMatcher): Element[] {
	const doc = root.nodeType === 9 ? root as Document : (root as Element).ownerDocument;
	if (!isLinkedomDocument(doc) || (doc.contentType && doc.contentType !== 'text/html')) {
		return Array.from(root.querySelectorAll(matcher.selector));
	}
	const fallback = matcher.fallback ? new Set(root.querySelectorAll(matcher.fallback)) : null;
	const result: Element[] = [];
	let current: Element | null = root.firstElementChild;
	while (current) {
		if (fallback?.has(current) || matchesCompiled(matcher, current)) result.push(current);
		// Linkedom exposes <template> children to firstElementChild while querySelectorAll skips them.
		let next: Element | null = current.localName === 'template' ? null : current.firstElementChild;
		if (!next) {
			let node: Node | null = current;
			while (node && node !== root) {
				const sibling = (node as Element).nextElementSibling;
				if (sibling) {
					next = sibling;
					break;
				}
				node = node.parentNode;
			}
		}
		current = next;
	}
	return result;
}
