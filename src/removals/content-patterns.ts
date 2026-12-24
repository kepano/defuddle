import { DebugRemoval } from '../types';
import { countWords, normalizeText, textPreview } from '../utils';

export interface ContentPatternOptions {
	url?: string;
	title?: string;
	description?: string;
	debug?: boolean;
	debugRemovals?: DebugRemoval[];
}

const READ_TIME_RE = /^\d+\s*(?:min(?:ute)?s?)\s+read$/i;
const BYLINE_ONLY_RE = /^(?:(?:posted|written|published|updated)\s+)?by(?:\s+[^.!?]{1,120})?$/i;
const STATUS_BADGE_RE = /^(?:pinned|breaking|live|updated|featured|sponsored)$/i;
const BACK_LINK_RE = /^(?:[←<-«‹]\s*)?back(?:\s+to\b.{0,40})?$/i;
const TOC_HEADING_RE = /^(?:table of contents|contents)$/i;
const RELATED_HEADING_RE = /^(?:related(?:\s+(?:stories|articles|posts|reading|news))?|more\s+(?:news|stories|articles))$/i;
const COMMENT_CALLOUT_RE = /^(?:top|featured|highlighted|pinned)\s+comment\b/i;
const TRAILING_PROMPT_RE = /^(?:leave\s+a\s+(?:comment|reply)|subscribe|sign\s+up\s+for\b.*|join\s+the\s+(?:discussion|conversation))$/i;
const TRAILING_THIN_HEADING_RE = /^(?:see\s+also|further\s+reading|related(?:\s+(?:links|reading|articles|stories|posts))?)$/i;
const COPYRIGHT_NOTICE_RE = /\b(?:all\s+rights\s+reserved|(?:non-?commercial|personal)\s+use\s+only)\b/i;
const SUBSCRIBE_CTA_RE = /\bthanks\s+for\s+reading\b[\s\S]*\bsubscribe\b/i;
const BREADCRUMB_SEP_RE = /\s(?:\||>|»|›|\/)\s/;

const cleanText = (el: Element): string => (el.textContent || '').replace(/\s+/g, ' ').trim();

function drop(el: Element, reason: string, options: ContentPatternOptions): void {
	if (options.debug && options.debugRemovals) {
		options.debugRemovals.push({ step: 'contentPatterns', reason, text: textPreview(el) });
	}
	el.remove();
}

function isSubstantialProse(el: Element): boolean {
	if (el.tagName !== 'P' && el.tagName !== 'BLOCKQUOTE') return false;
	const text = (el.textContent || '').trim();
	return countWords(text) >= 12 && /[.!?。！？]["'”’)]?$/.test(text);
}

function collectNodesBeforeFirstProse(root: Element): Set<Element> {
	let firstProse: Element | null = null;
	for (const el of root.querySelectorAll('p, blockquote')) {
		if (isSubstantialProse(el)) { firstProse = el; break; }
	}
	const before = new Set<Element>();
	if (!firstProse) return before;
	for (const el of root.querySelectorAll('*')) {
		if (el === firstProse) break;
		if (!el.contains(firstProse)) before.add(el);
	}
	return before;
}

function isParentPathLink(href: string, pageUrl: URL, pageHost: string, pagePath: string): boolean {
	if (!href || /^(?:#|mailto:|javascript:)/i.test(href)) return false;
	try {
		const resolved = new URL(href, pageUrl);
		if (resolved.hostname.toLowerCase().replace(/^www\./, '') !== pageHost) return false;
		const linkPath = resolved.pathname;
		if (linkPath === '/' || linkPath === pagePath) return false;
		const prefix = linkPath.endsWith('/') ? linkPath : `${linkPath}/`;
		if (pagePath.startsWith(prefix)) return true;
		const file = linkPath.split('/').pop() || '';
		if (/^index\.(?:html?|php)$/i.test(file) && pagePath.startsWith(linkPath.slice(0, -file.length))) return true;
	} catch {}
	return false;
}

function removeLeadingMetadata(root: Element, beforeFirstProse: Set<Element>, options: ContentPatternOptions): void {
	const rawTitle = options.title || '';
	const normTitle = normalizeText(rawTitle);
	const titleParts = rawTitle.split(/\s+(?:\||—|–|-|::)\s+/);
	const normTitlePrefix = titleParts.length > 1 ? normalizeText(titleParts[0]) : '';
	const normDesc = normalizeText(options.description || '');

	// Eyebrow label immediately before H1 (1-4 words, no sentence punctuation or media)
	const prevH1 = root.querySelector('h1')?.previousElementSibling;
	if (prevH1 && !/^H[1-6]$/.test(prevH1.tagName) && !prevH1.querySelector('img, picture, video, pre, code')) {
		const text = (prevH1.textContent || '').trim();
		const words = countWords(text);
		if (words >= 1 && words <= 4 && !/[.!?:;]$/.test(text) && prevH1.querySelectorAll('a').length <= 1) {
			drop(prevH1, 'eyebrow label', options);
		}
	}

	// Duplicate non-semantic article header whose hero image reappears in body
	for (const header of Array.from(root.querySelectorAll('div[class*="header" i], section[class*="header" i]'))) {
		if (!header.parentNode || !beforeFirstProse.has(header) || countWords(header.textContent || '') > 30) continue;
		const keys = Array.from(header.querySelectorAll('img, source'))
			.map(n => (n.getAttribute('srcset') || n.getAttribute('src') || '').split(',')[0]?.trim().split(/\s+/)[0] || '')
			.filter(k => k && !k.startsWith('data:'));
		if (keys.length === 0) continue;
		const dup = Array.from(root.querySelectorAll('img, source')).some(n =>
			!header.contains(n) && keys.some(k => (n.getAttribute('srcset') || n.getAttribute('src') || '').includes(k))
		);
		if (dup) drop(header, 'duplicate hero header', options);
	}

	// Leading read time, standalone <time>, dateline/byline, duplicate title/description, live clock
	for (const el of Array.from(root.querySelectorAll('p, div, span, time'))) {
		if (!el.parentNode || el === root || !beforeFirstProse.has(el)) continue;
		if (el.querySelector('h1, h2, h3, article, main, pre, img, picture, figure')) continue;
		const text = cleanText(el);
		if (!text) continue;
		const words = countWords(text);
		if (
			READ_TIME_RE.test(text) ||
			(el.tagName === 'P' && words <= 6 && (el.querySelector('time')?.textContent || '').trim() === text) ||
			(words <= 15 && BYLINE_ONLY_RE.test(text) && !el.querySelector('p + p')) ||
			(normTitle && el.tagName !== 'SPAN' && words <= 30 && (normalizeText(text) === normTitle || (normTitlePrefix && normalizeText(text) === normTitlePrefix))) ||
			(normDesc && words <= 30 && normalizeText(text) === normDesc) ||
			(words <= 30 && /^current\s+time\s+in\b/i.test(text))
		) {
			drop(el, 'leading metadata', options);
		}
	}

	// Status badge (e.g. "Pinned") directly before a section heading
	for (const h of Array.from(root.querySelectorAll('h2, h3'))) {
		const prev = h.previousElementSibling;
		if (prev && !prev.querySelector('p, a, img') && STATUS_BADGE_RE.test(cleanText(prev))) {
			drop(prev, 'status badge', options);
		}
	}
}

function removeBreadcrumbsAndToc(root: Element, beforeFirstProse: Set<Element>, options: ContentPatternOptions): void {
	let pageUrl: URL | null = null;
	let pageHost = '';
	let pagePath = '';
	if (options.url) {
		try {
			pageUrl = new URL(options.url);
			pageHost = pageUrl.hostname.toLowerCase().replace(/^www\./, '');
			pagePath = pageUrl.pathname;
		} catch {}
	}

	for (const a of Array.from(root.querySelectorAll('a[href]'))) {
		if (!a.parentNode || a.closest('#footnotes, pre, code, table')) continue;
		const href = a.getAttribute('href') || '';
		const aText = cleanText(a);
		if (beforeFirstProse.has(a) && BACK_LINK_RE.test(aText) && countWords(aText) <= 6) {
			const target = a.parentElement && a.parentElement !== root && countWords(a.parentElement.textContent || '') <= 6 ? a.parentElement : a;
			drop(target, 'back nav link', options);
			continue;
		}
		if (pageUrl && pageHost && isParentPathLink(href, pageUrl, pageHost, pagePath)) {
			const parent = a.parentElement;
			if (!parent || (parent.tagName === 'P' && countWords(parent.textContent || '') > 10)) continue;
			const target = parent !== root && countWords(parent.textContent || '') <= 10 && !parent.querySelector('h1, h2, h3, img, figure') ? parent : a;
			if (countWords(target.textContent || '') <= 10) drop(target, 'parent path breadcrumb', options);
		}
	}

	// Delimiter-separated breadcrumb trail (e.g. "Home | Section | Page") before main content
	const firstH1 = root.querySelector('h1');
	const beforeH1 = new Set<Element>();
	if (firstH1) {
		for (const el of root.querySelectorAll('*')) {
			if (el === firstH1) break;
			if (!el.contains(firstH1)) beforeH1.add(el);
		}
	}
	for (const el of Array.from(root.querySelectorAll('p, div'))) {
		if (!el.parentNode || el === root || el.closest('#footnotes, pre, code, table')) continue;
		if (!beforeFirstProse.has(el) && !beforeH1.has(el)) continue;
		if (el.querySelector('p, div, h1, h2, h3, table, pre, img, figure')) continue;
		const links = el.querySelectorAll('a[href]');
		if (links.length < 2) continue;
		const text = cleanText(el);
		if (countWords(text) > 20 || !BREADCRUMB_SEP_RE.test(text)) continue;
		const firstHref = (links[0].getAttribute('href') || '').trim();
		const firstText = cleanText(links[0]);
		if (firstHref === '/' || /^home$/i.test(firstText)) {
			drop(el, 'breadcrumb trail', options);
		}
	}

	// Anchor-link list TOC and orphan TOC headings
	for (const list of Array.from(root.querySelectorAll('ul, ol'))) {
		if (!list.parentNode || list.closest('#footnotes') || list.parentElement?.closest('ul, ol')) continue;
		const links = Array.from(list.querySelectorAll('a[href]'));
		if (links.length < 3) continue;
		const hashLinks = links.filter(a => { const h = (a.getAttribute('href') || '').trim(); return h.startsWith('#') && !/^#(?:fn|cite|ref)/i.test(h); }).length;
		if (hashLinks / links.length >= 0.75 && countWords(list.textContent || '') / links.length <= 12) {
			const prev = list.previousElementSibling;
			const next = list.nextElementSibling;
			if (prev && /^H[1-6]$/.test(prev.tagName) && TOC_HEADING_RE.test(cleanText(prev))) drop(prev, 'TOC heading', options);
			if (prev?.tagName === 'HR' && next?.tagName === 'HR') { prev.remove(); next.remove(); }
			drop(list, 'table of contents', options);
		}
	}
	for (const h of Array.from(root.querySelectorAll('h2, h3, h4, h5, h6'))) {
		if (!h.parentNode || !TOC_HEADING_RE.test(cleanText(h))) continue;
		const p = h.parentElement;
		drop(p && p !== root && countWords(p.textContent || '') <= 5 ? p : h, 'orphan TOC heading', options);
	}
}

function removeBoilerplateSections(root: Element, options: ContentPatternOptions): void {
	const hasOtherProse = (container: Element, skip: Element): boolean =>
		Array.from(container.querySelectorAll('p')).some(p => p !== skip && isSubstantialProse(p));

	const isDivider = (el: Element | null): boolean =>
		Boolean(el && (el.tagName === 'HR' || (el.children.length === 1 && el.children[0].tagName === 'HR' && !cleanText(el))));

	// Inline / block related-story sections, comment callouts, and boilerplate labels
	for (const el of Array.from(root.querySelectorAll('h2, h3, h4, h5, h6, p'))) {
		if (!el.parentNode || el.closest('#footnotes')) continue;
		const text = cleanText(el);
		if (COMMENT_CALLOUT_RE.test(text) && el.tagName !== 'P') {
			const box = el.parentElement;
			if (box && box !== root && countWords(box.textContent || '') < 150 &&
				(box.querySelectorAll('p').length <= 1 || box.querySelector('a[href="#comments"]'))) {
				drop(box, 'comment callout', options);
			}
			continue;
		}
		// Short standalone label left orphaned between two horizontal dividers after an embed was stripped
		if (el.tagName === 'P' && isDivider(el.previousElementSibling) && isDivider(el.nextElementSibling) &&
			countWords(text) <= 6 && !/[.!?:;]$/.test(text) && !el.querySelector('a, img, pre, code')) {
			drop(el, 'orphaned divider label', options);
			continue;
		}
		if (!RELATED_HEADING_RE.test(text)) continue;
		let box: Element | null = el.parentElement;
		while (box && box !== root) {
			if (hasOtherProse(box, el)) { box = null; break; }
			const up = box.parentElement;
			if (!up || up === root || hasOtherProse(up, el)) break;
			box = up;
		}
		if (box && box !== root && countWords(box.textContent || '') < 250) drop(box, 'related section', options);
		else if (el.tagName === 'P' || !el.nextElementSibling || el.nextElementSibling.tagName === 'HR') drop(el, 'related heading', options);
	}

	// Trailing boilerplate sections (descend into single-wrapper containers, skipping #footnotes)
	let tail: Element = root;
	for (let d = 0; d < 6; d++) {
		const kids = Array.from(tail.children).filter(c => c.id !== 'footnotes');
		if (kids.length === 1 && (kids[0].tagName === 'DIV' || kids[0].tagName === 'SECTION')) tail = kids[0];
		else break;
	}
	const trailing = Array.from(tail.children).filter(c => c.id !== 'footnotes');
	for (let i = trailing.length - 1; i >= 0; i--) {
		const el = trailing[i];
		if (!el.parentNode) continue;
		const text = cleanText(el);
		if (!text) continue;
		const words = countWords(text);
		const prev = trailing[i - 1];
		const prevText = prev ? cleanText(prev) : '';
		const prevIsHeading = Boolean(prev && (/^H[1-6]$/.test(prev.tagName) || prev.querySelector('h2, h3, h4')));

		if (words <= 25 && COPYRIGHT_NOTICE_RE.test(text)) { drop(el, 'trailing copyright notice', options); continue; }
		if (words <= 15 && TRAILING_PROMPT_RE.test(text)) {
			drop(el, 'trailing prompt', options);
			if (prev?.tagName === 'HR') { drop(prev, 'trailing prompt divider', options); i--; }
			continue;
		}
		if (words <= 15 && /^(?:sign\s+in|log\s+in|subscribe)\b/i.test(text) && prev && TRAILING_PROMPT_RE.test(prevText)) {
			drop(el, 'trailing prompt follow-up', options); drop(prev, 'trailing prompt', options); i--; continue;
		}
		if (prev && prevIsHeading && TRAILING_THIN_HEADING_RE.test(prevText)) {
			const isLinkList = (el.tagName === 'UL' || el.tagName === 'OL') && el.querySelectorAll('a').length >= 2;
			if (isLinkList || words < 25) { drop(el, 'trailing thin body', options); drop(prev, 'trailing thin heading', options); i--; continue; }
		}
		if (el.tagName === 'DIV' && el.querySelector('h2, h3, h4') && words <= 5 &&
			(TRAILING_PROMPT_RE.test(text) || TRAILING_THIN_HEADING_RE.test(text) || /^references$/i.test(text))) {
			drop(el, 'trailing empty heading', options); continue;
		}
		break;
	}

	for (const p of Array.from(root.querySelectorAll('p'))) {
		if (!p.parentNode || p.closest('#footnotes')) continue;
		const text = cleanText(p);
		const words = countWords(text);
		if (words <= 25 && COPYRIGHT_NOTICE_RE.test(text)) drop(p, 'copyright notice', options);
		else if (words <= 30 && SUBSCRIBE_CTA_RE.test(text)) drop(p, 'subscribe CTA', options);
	}
}

export function removeByContentPattern(mainContent: Element, options: ContentPatternOptions = {}): void {
	const beforeFirstProse = collectNodesBeforeFirstProse(mainContent);
	removeLeadingMetadata(mainContent, beforeFirstProse, options);
	removeBreadcrumbsAndToc(mainContent, beforeFirstProse, options);
	removeBoilerplateSections(mainContent, options);
}
