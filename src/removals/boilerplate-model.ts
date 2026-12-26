import {
	EXACT_SELECTORS_JOINED,
	HIDDEN_EXACT_SELECTOR,
	HIDDEN_EXACT_SKIP_SELECTOR,
	FOOTNOTE_LIST_SELECTORS,
	COMMENT_CONTAINER_SELECTOR,
} from '../constants';
import { DebugRemoval } from '../types';
import { countWords, normalizeText, logDebug, isCJK, TITLE_SEP_RE } from '../utils';
import { getClassName, hasResponsiveShowClass } from '../utils/dom';
import { BOILERPLATE_MODEL_B64 } from './boilerplate-model-data';

// TreeNode.f bits: 1=exact, 2=hiddenExact, 4=hiddenSkip, 8=footnoteList, 16=math, 32=protAttr, 64=respShow, 128=mathDesc,
// 256=pre/code, 512=hidSkipAnc, 1024=landmark, 2048=p/figure, 4096=heading, 8192=#footnotes, 16384=inlineBtn, 32768=inLink, 65536=table, 131072=list
// TreeNode.r codes: 0=alive, 1=hidden, 2=exact, 3=btnUnwrap, 4=btnMedia, 5=pattern, 6=boilerplate; 16=subtreeBit
interface TreeNode {
	e: Element;
	i: number;
	z: number;
	p: number;
	t: string;
	id: string;
	c: string;
	ro: string;
	h: string;
	s: (number | string)[];
	f: number;
	r: number;
}

export interface RemovalContext {
	removeHiddenElements: boolean;
	removeExactSelectors: boolean;
	removeContentPatterns: boolean;
	removePartialSelectors: boolean;
	removeLowScoring: boolean;
}

const SR_ONLY_TOKENS = new Set(['sr-only', 'visually-hidden', 'screen-reader-text', 'screen-reader-only']);
const HIDDEN_STYLE_RE = /(?:^|;\s*)(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0)(?:\s*;|\s*$)/i;

function isSrOnlyOnlyLinkLabel(el: Element): boolean {
	const link = el.closest('a');
	if (!link) return false;
	const hasVis = (node: Node): boolean => {
		if (node === el) return false;
		if (node.nodeType === 3) return !!(node.nodeValue || '').trim();
		if (node.nodeType !== 1) return false;
		const c = node as Element;
		if (c.getAttribute('aria-hidden') === 'true') return false;
		const cls = c.getAttribute('class') || '';
		if (cls && cls.split(/\s+/).some(t => SR_ONLY_TOKENS.has(t))) return false;
		for (let ch = c.firstChild; ch; ch = ch.nextSibling) if (hasVis(ch)) return true;
		return false;
	};
	return !hasVis(link);
}

const tagIn = (list: string, t: string) => list.includes(` ${t} `);
const anyDesc = (nodes: TreeNode[], i: number, fn: (n: TreeNode) => boolean): boolean => {
	for (let k = i + 1, end = nodes[i].z; k <= end; k++) if (!nodes[k].r && fn(nodes[k])) return true;
	return false;
};
const aliveSib = (nodes: TreeNode[], i: number, dir: -1 | 1): number => {
	const p = nodes[i].p;
	if (p < 0) return -1;
	const slots = nodes[p].s;
	for (let s = slots.indexOf(i) + dir; s >= 0 && s < slots.length; s += dir) {
		const slot = slots[s];
		if (typeof slot === 'number' && !nodes[slot].r) return slot;
	}
	return -1;
};

function aliveText(nodes: TreeNode[], idx: number, skipNonContent?: boolean): string {
	let out = '';
	const walk = (i: number): void => {
		const n = nodes[i];
		if (skipNonContent && SKIP_TAGS.has(n.t)) return;
		for (const slot of n.s) {
			if (typeof slot === 'string') out += slot;
			else if (!nodes[slot].r) walk(slot);
		}
	};
	walk(idx);
	return out;
}

const descLinks = (nodes: TreeNode[], i: number, withHref: boolean = true): TreeNode[] => {
	const out: TreeNode[] = [];
	for (let k = i + 1, end = nodes[i].z; k <= end; k++) {
		const d = nodes[k];
		if (!d.r && d.t === 'A' && (!withHref || d.e.hasAttribute('href'))) out.push(d);
	}
	return out;
};

function markRemoved(nodes: TreeNode[], idx: number, code: number): void {
	const n = nodes[idx];
	n.r = code;
	const sub = code | 16;
	for (let k = idx + 1; k <= n.z; k++) if (!nodes[k].r) nodes[k].r = sub;
}

const isList = (t: string) => t === 'UL' || t === 'OL';
const ancBitsFor = (t: string, id: string) =>
	(t === 'PRE' || t === 'CODE' ? 256 : 0) | (LANDMARK_TAGS.has(t) ? 1024 : 0) |
	(t === 'P' || t === 'FIGURE' ? 2048 : 0) | (HEADING_TAGS.has(t) ? 4096 : 0) |
	(id === 'footnotes' ? 8192 : 0) | (HEADING_TAGS.has(t) || tagIn(' P LI TD TH SPAN ', t) ? 16384 : 0) |
	(t === 'A' ? 32768 : 0) | (t === 'TABLE' ? 65536 : 0) | (isList(t) ? 131072 : 0);

// buildContentTree mode bits: 1=exact, 2=skipHiddenExact, 4=footnoteLists, 8=math, 16=protAttrs
function buildContentTree(root: Element, mode: number): { nodes: TreeNode[]; exactCount: number } {
	const qsa = (s: string) => new Set(root.querySelectorAll(s));
	const exactSet = (mode & 1) ? qsa(EXACT_SELECTORS_JOINED) : null;
	const hasExact = !!(exactSet && exactSet.size);
	const hiddenExactSet = hasExact ? qsa(HIDDEN_EXACT_SELECTOR) : null;
	const hiddenSkipSet = hasExact && (mode & 2) ? qsa(HIDDEN_EXACT_SKIP_SELECTOR) : null;
	const footnoteListSet = (hasExact || (mode & 4)) ? qsa(FOOTNOTE_LIST_SELECTORS) : null;
	const mathSet = (mode & 8) ? qsa('math, [data-mathml], .katex-mathml') : null;
	const nodes: TreeNode[] = [];

	let rootAnc = (hasExact && (mode & 2) && root.closest(HIDDEN_EXACT_SKIP_SELECTOR)) ? 512 : 0;
	for (let a = root.parentElement; a; a = a.parentElement) rootAnc |= ancBitsFor(a.tagName.toUpperCase(), a.id || '');

	function visit(el: Element, parent: number, anc: number): number {
		const idx = nodes.length;
		const tag = el.tagName.toUpperCase();
		const id = el.id || '';
		const cls = getClassName(el);
		const nextAnc = anc | ancBitsFor(tag, id) | (hiddenSkipSet && hiddenSkipSet.has(el) ? 512 : 0);
		let flags = (exactSet && exactSet.has(el) ? 1 : 0) | (hiddenExactSet && hiddenExactSet.has(el) ? 2 : 0)
			| ((mathSet && mathSet.has(el)) || tag === 'MATH' ? 16 : 0)
			| (cls && cls.includes(':') && hasResponsiveShowClass(cls) ? 64 : 0)
			| nextAnc;
		if (footnoteListSet) {
			if (idx > 0) { if (footnoteListSet.has(el)) flags |= 8; }
			else { try { if (el.matches(FOOTNOTE_LIST_SELECTORS)) flags |= 8; } catch {} }
		}
		if ((mode & 16) && (el.hasAttribute('data-callout') || el.hasAttribute('data-defuddle') || el.hasAttribute('data-mathml'))) flags |= 32;

		const slots: (number | string)[] = [];
		const node: TreeNode = {
			e: el, i: idx, z: idx, p: parent, t: tag, id, c: cls,
			ro: (el.getAttribute('role') || '').toLowerCase(),
			h: tag === 'A' ? (el.getAttribute('href') || '') : '',
			s: slots, f: flags, r: 0,
		};
		nodes.push(node);

		for (let child = el.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === 3) {
				if (child.nodeValue) slots.push(child.nodeValue);
			} else if (child.nodeType === 1) {
				const cIdx = visit(child as Element, idx, nextAnc);
				slots.push(cIdx);
				if (nodes[cIdx].f & 144) node.f |= 128;
			}
		}
		node.z = nodes.length - 1;
		return idx;
	}

	visit(root, -1, rootAnc);
	return { nodes, exactCount: exactSet ? exactSet.size : 0 };
}

// Keep in sync with BOILERPLATE_FEATURE_NAMES in boilerplate-features.ts
export const NUM_BOILERPLATE_FEATURES = 58;

const MAGIC = 0x424d4644; // 'DFMB' little-endian
const MODEL_VERSION = 2;

export interface CompiledBoilerplateModel {
	numTrees: number;
	numFeatures: number;
	threshold: number;
	baseScore: number;
	nodeOffsets: Int32Array;
	leafOffsets: Int32Array;
	feat: Uint8Array;
	left: Int8Array;
	right: Int8Array;
	thresh: Float32Array;
	leaf: Float32Array;
}

export interface BoilerplateBlock {
	el: Element;
	nodeIdx?: number;
	index: number;
	parentIndex: number;
	isLeaf: boolean;
	protected: boolean;
	protectDescendants?: boolean;
	words: number;
	imgCount: number;
	features: Float32Array;
}

export interface BoilerplateOptions {
	debug?: boolean;
	debugRemovals?: DebugRemoval[];
	url?: string;
	title?: string;
	model?: CompiledBoilerplateModel | null;
}

const tagSet = (s: string) => new Set(s.split(' '));
const HEADING_STR = 'H1 H2 H3 H4 H5 H6';
const LANDMARK_STR = 'ASIDE NAV HEADER FOOTER';
const CONTAINER_STR = `DIV SECTION ARTICLE MAIN ${LANDMARK_STR}`;
const SKIP_TAGS = tagSet('SCRIPT STYLE NOSCRIPT TEMPLATE');
const HEADING_TAGS = tagSet(HEADING_STR);
const MEDIA_TAGS = tagSet('IMG PICTURE VIDEO SVG');
const INPUT_TAGS = tagSet('INPUT SELECT TEXTAREA');
const PROSE_LEAF_TAGS = tagSet(`P LI TD TH BLOCKQUOTE FIGCAPTION ${HEADING_STR}`);
const CONTAINER_TAGS = tagSet(CONTAINER_STR);
const CANDIDATE_BLOCK_TAGS = tagSet(`${CONTAINER_STR} P ${HEADING_STR} UL OL LI DL DT DD BLOCKQUOTE FIGURE FIGCAPTION TABLE FORM FIELDSET DETAILS ADDRESS`);
const LANDMARK_TAGS = tagSet(LANDMARK_STR);
const LANDMARK_ROLES = tagSet('complementary navigation banner contentinfo');
const CLUTTER_TOKEN_MASK = 0xff; // bits 0..7: ad, nav, related, social, comment, newsletter, author, breadcrumb
const REVIEW_CONTAINER_RE = /(?:^|[^a-z])(?:(?:customer|product|global|individual|tab|woocommerce)[-_]?reviews?|reviews?[-_](?:list|section|container|wrapper|panel|col|preview|content|widget))(?:$|[^a-z])/i;
const REVIEW_TEXT_RE = /\b(?:out of 5|verified purchase|found this (?:review )?helpful|(?:customer|global) ratings?|reviewed in\b|reviews? for this item)/i;
const UPSELL_TEXT_RE = /\b(?:products? related to|customers? (?:also|frequently) (?:bought|viewed)|people who viewed|similar (?:items|products|books)|you may also (?:like|enjoy)|sponsored products|frequently bought together|accessories & matching)\b/i;
const BOILERPLATE_HEADING_RE = /^(?:related(?: (?:stories|articles|posts|reading|news|links|content|items|products|books|insights))?|explore related\b.*|more (?:news|stories|articles|posts|like this|from\b.*)|recommended(?: (?:for you|products|items))?|read (?:more|next)|further reading|about the author|editorial (?:contact|reviews?)|subscribe|newsletter|leave a (?:comment|reply)|jump to|(?:table of )?contents|latest on\b.*|top comment\b.*|see also|share\b.*|tags?|categories|trending|(?:\d+ )?customer reviews?|customers say\b.*|(?:\d+ )?reviews? for\b.*|most helpful\b.*|sort (?:and|&) filter|this is what customers\b.*)$/i;

// Stored 1-indexed so missing tags default to 9 via (TAG_BUCKET_MAP[tag] || 10) - 1
const TAG_BUCKET_MAP: Record<string, number> = {};
['P', 'H1 H2', 'H3 H4 H5 H6', 'UL OL DL', 'LI DT DD', 'BLOCKQUOTE FIGURE FIGCAPTION', 'TABLE TR TD', 'DIV SECTION ARTICLE MAIN', LANDMARK_STR]
	.forEach((grp, idx) => grp.split(' ').forEach(t => { TAG_BUCKET_MAP[t] = idx + 1; }));

const TOKEN_GROUPS: readonly string[] = [
	'ad ads advert advertisement advertising sponsor sponsored promo promotion promotional banner commercial affiliate',
	'nav navbar navigation menu menubar submenu dropdown toolbar topbar header footer sidebar rail toc pagination pager skip',
	'related recommend recommended recommendations trending popular more suggested recirc further readnext upnext outbrain taboola card cards teaser tile tiles',
	'share sharing social follow tweet facebook twitter linkedin bookmark like reactions emoji',
	'comment comments reply replies disqus respond responses discussion feedback',
	'newsletter subscribe subscription signup signin login cta paywall cookie consent modal popup overlay upsell donate',
	'author byline bio minibio avatar meta metadata dateline date timestamp published updated readtime reading eyebrow kicker subtitle hero info infoline',
	'breadcrumb breadcrumbs crumb crumbs bcrumb backlink backlinks',
	'tag tags category categories topic topics taxonomy label labels badge badges pill',
	'content article post entry body main story prose markdown text editorial docs documentation figure caption gallery',
	'review reviews rating ratings filter filters facet facets sort widget side cart checkout wishlist shipping warranty faq accordion carousel slider swatch',
];

const TOKEN_BIT_MAP = new Map<string, number>();
for (let g = 0; g < TOKEN_GROUPS.length; g++) {
	const bit = 1 << g;
	for (const tok of TOKEN_GROUPS[g].split(' ')) {
		TOKEN_BIT_MAP.set(tok, (TOKEN_BIT_MAP.get(tok) || 0) | bit);
	}
}

const codeSet = (s: string) => new Set(Array.from(s, c => c.charCodeAt(0)));
const PUNCT_CODES = codeSet('!"#%&\'()*,-./:;?@[\\]_{}。，！？…—–');
const SENTENCE_END_CODES = codeSet('.!?。！？…');
const CLOSING_QUOTE_CODES = codeSet('"\')]”’」』');

const decodeBase64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64), c => c.charCodeAt(0));

function f16ToF32(h: number): number {
	const sign = h & 0x8000 ? -1 : 1;
	const exp = (h >>> 10) & 0x1f;
	const mant = h & 0x3ff;
	if (exp === 0) return sign * mant * 2 ** -24;
	if (exp === 31) return mant ? NaN : sign * Infinity;
	return sign * 2 ** (exp - 15) * (1 + mant / 1024);
}

export function decodeBoilerplateModel(bytes: Uint8Array): CompiledBoilerplateModel {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 28 || dv.getUint32(0, true) !== MAGIC || dv.getUint8(4) !== MODEL_VERSION) {
		throw new Error('Invalid DFMB');
	}
	const numTrees = dv.getUint16(6, true);
	const numFeatures = dv.getUint16(8, true);
	const threshold = dv.getFloat32(12, true);
	const baseScore = dv.getFloat32(16, true);
	const leafScale = dv.getFloat32(20, true);
	const totalNodes = dv.getUint16(24, true);
	const totalLeaves = dv.getUint16(26, true);

	let off = 28;
	const topoOff = off;
	off += (totalNodes + totalLeaves + 7) >> 3;

	const nodeOffsets = new Int32Array(numTrees + 1);
	const leafOffsets = new Int32Array(numTrees + 1);
	const left = new Int8Array(totalNodes);
	const right = new Int8Array(totalNodes);
	let bitPos = 0, nSum = 0, lSum = 0;

	for (let k = 0; k < numTrees; k++) {
		nodeOffsets[k] = nSum;
		leafOffsets[k] = lSum;
		let localNodes = 0, localLeaves = 0;
		const build = (): number => {
			const bit = (bytes[topoOff + (bitPos >> 3)] >> (bitPos & 7)) & 1;
			bitPos++;
			if (bit === 0) return -1 - localLeaves++;
			const idx = localNodes++;
			left[nSum + idx] = build();
			right[nSum + idx] = build();
			return idx;
		};
		build();
		nSum += localNodes;
		lSum += localLeaves;
	}
	nodeOffsets[numTrees] = nSum;
	leafOffsets[numTrees] = lSum;

	const feat = new Uint8Array(totalNodes);
	for (let i = 0; i < totalNodes; i++) {
		const bp = i * 6, bi = off + (bp >> 3), sh = bp & 7;
		feat[i] = ((bytes[bi] >>> sh) | (sh > 2 ? bytes[bi + 1] << (8 - sh) : 0)) & 63;
	}
	off += (totalNodes * 6 + 7) >> 3;

	const thresh = new Float32Array(totalNodes);
	for (let i = 0; i < totalNodes; i++) { thresh[i] = f16ToF32(dv.getUint16(off, true)); off += 2; }
	const leaf = new Float32Array(totalLeaves);
	for (let i = 0; i < totalLeaves; i++) leaf[i] = dv.getInt8(off++) * leafScale;

	return { numTrees, numFeatures, threshold, baseScore, nodeOffsets, leafOffsets, feat, left, right, thresh, leaf };
}

let cachedModel: CompiledBoilerplateModel | null | undefined;

function getBoilerplateModel(): CompiledBoilerplateModel | null {
	if (cachedModel !== undefined) return cachedModel;
	return (cachedModel = BOILERPLATE_MODEL_B64 ? decodeBoilerplateModel(decodeBase64(BOILERPLATE_MODEL_B64)) : null);
}

export function isBoilerplateModelEnabled(): boolean {
	const m = getBoilerplateModel();
	return !!(m && m.numTrees > 0);
}

export function evalBoilerplateForest(model: CompiledBoilerplateModel, features: Float32Array): number {
	const { numTrees, baseScore, nodeOffsets, leafOffsets, feat, left, right, thresh, leaf } = model;
	let margin = baseScore;
	for (let k = 0; k < numTrees; k++) {
		const nOff = nodeOffsets[k], lOff = leafOffsets[k];
		if (nOff === nodeOffsets[k + 1]) { margin += leaf[lOff]; continue; }
		let node = 0;
		while (node >= 0) {
			const idx = nOff + node;
			node = features[feat[idx]] <= thresh[idx] ? left[idx] : right[idx];
		}
		margin += leaf[lOff + (-1 - node)];
	}
	return 1 / (1 + Math.exp(-margin));
}

function tokenizeAttributeIntoMask(str: string | null, mask: number): number {
	if (!str) return mask;
	for (const tok of str.split(/[^a-zA-Z0-9]+/)) {
		const bit = TOKEN_BIT_MAP.get(tok.toLowerCase());
		if (bit) mask |= bit;
	}
	return mask;
}

const EXTRA_TOKEN_ATTRS = ['data-component', 'data-testid', 'data-test', 'data-test-id', 'data-block'];

function computeAttrTokenMask(n: TreeNode, isHeading: boolean): number {
	let mask = 0;
	if (n.c) mask = tokenizeAttributeIntoMask(n.c.includes('[') ? n.c.replace(/\[[^\]]*\]/g, ' ') : n.c, mask);
	if (n.ro) mask = tokenizeAttributeIntoMask(n.ro, mask);
	if (!isHeading) {
		if (n.id) mask = tokenizeAttributeIntoMask(n.id, mask);
		if (n.e.attributes.length > 0) for (const attr of EXTRA_TOKEN_ATTRS) mask = tokenizeAttributeIntoMask(n.e.getAttribute(attr), mask);
	}
	return mask;
}

function checkTableStructure(nodes: TreeNode[], idx: number, maxBodyRows: number): number {
	// returns bit 1=hasHeader, bit 2=hasMultiCol (>=2 rows with >=3 TDs)
	let multi = 0;
	const checkRow = (rIdx: number): boolean => {
		let td = 0;
		for (const slot of nodes[rIdx].s) {
			if (typeof slot !== 'number' || nodes[slot].r) continue;
			if (nodes[slot].t === 'TH') return true;
			if (nodes[slot].t === 'TD') td++;
		}
		if (td >= 3) multi++;
		return false;
	};
	for (const slot of nodes[idx].s) {
		if (typeof slot !== 'number' || nodes[slot].r) continue;
		const ch = nodes[slot];
		if (ch.t === 'CAPTION' || ch.t === 'THEAD' || (ch.t === 'TR' && checkRow(slot))) return 1;
		if (ch.t === 'TBODY') {
			let seen = 0;
			for (const ts of ch.s) {
				if (typeof ts !== 'number' || nodes[ts].r) continue;
				if (seen++ >= maxBodyRows) break;
				if (nodes[ts].t === 'TR' && checkRow(ts)) return 1;
			}
		}
	}
	return multi >= 2 ? 2 : 0;
}

function buildTitleVariants(title: string): string[] {
	const out: string[] = [];
	const norm = normalizeText(title);
	if (!norm) return out;
	out.push(norm);
	const parts = title.split(TITLE_SEP_RE);
	if (parts.length > 1) {
		const first = normalizeText(parts[0]);
		if (first && first !== norm) out.push(first);
	}
	return out;
}

function textMatchesTitle(normText: string, titleVariants: string[]): boolean {
	if (!normText || titleVariants.length === 0) return false;
	for (let i = 0; i < titleVariants.length; i++) {
		const tv = titleVariants[i];
		if (normText === tv) return true;
		if (normText.length >= 12 && tv.length >= 12 && (tv.startsWith(normText) || normText.startsWith(tv)) &&
			Math.min(normText.length, tv.length) / Math.max(normText.length, tv.length) >= 0.7) return true;
	}
	return false;
}

function collectOutsideTextKeys(mainContent: Element, textCounts: Map<string, number>): void {
	const body = mainContent.ownerDocument && mainContent.ownerDocument.body;
	if (!body || body === mainContent) return;
	let visited = 0;
	const stack: Element[] = [];
	for (let c = body.lastElementChild; c; c = c.previousElementSibling) stack.push(c);
	while (stack.length && visited < 2500) {
		const el = stack.pop()!, tag = el.tagName.toUpperCase();
		if (el === mainContent || SKIP_TAGS.has(tag) || tag === 'SVG') continue;
		visited++;
		const last = el.lastElementChild;
		if (!last) {
			const raw = el.textContent;
			if (raw && raw.length <= 160) {
				const key = normalizeText(raw);
				if (key && key.length <= 120) textCounts.set(key, (textCounts.get(key) || 0) + 1);
			}
		} else {
			for (let c: Element | null = last; c; c = c.previousElementSibling) stack.push(c);
		}
	}
}

// Compact subtree counters: [0:words, 1:chars, 2:linkChars, 3:linkCount, 4:hashLinkCount,
// 5:sameHostLinkCount, 6:punctCount, 7:commaCount, 8:sentenceEndCount, 9:digitChars,
// 10:pCount, 11:imgCount, 12:hCount, 13:liCount, 14:formCount, 15:buttonCount, 16:inputCount]
// Flags (fl): 1=parentPathLink, 2=time, 4=code, 8=protected, 16=candDesc, 32=formArtDesc, 64=reviewText, 128=upsellText
interface SubtreeStats {
	c: Int32Array;
	fl: number;
	h: string | null;
	lc: number;
	plc: number;
	sn: string | null;
}

// bf bits: 1=isH, 2=inL, 4=inHash, 8=inArt, 16=cleanP, 32=phc
interface RawBlockRecord {
	nIdx: number;
	pIdx: number;
	d: number;
	sc: number;
	ec: number;
	tb: number;
	bf: number;
	sm: number;
	am: number;
	ss: number;
	sgw: number;
	psw: number;
	nsw: number;
	ps: SubtreeStats | null;
	st: SubtreeStats;
	tk: string;
}

// Bitmask: 1=hash, 2=sameHost, 4=parentPath
function classifyLinkHref(href: string, pageUrl: URL | null, pageHost: string, pagePath: string): number {
	const trimmed = href.trim();
	if (!trimmed) return 0;
	if (trimmed.startsWith('#')) return 3;
	if (!pageUrl || !pageHost) return 0;
	try {
		const resolved = new URL(trimmed, pageUrl);
		if (resolved.hostname.toLowerCase().replace(/^www\./, '') !== pageHost) return 0;
		const linkPath = resolved.pathname;
		const isHash = !!resolved.hash && linkPath === pagePath;
		const linkDir = linkPath.replace(/\/[^/]*$/, '/');
		const isParentIndex = /^index\.(html?|php)$/i.test(linkPath.split('/').pop() || '') && pagePath.startsWith(linkDir);
		const parentPrefix = linkPath.endsWith('/') ? linkPath : `${linkPath}/`;
		const isParentPath = linkPath !== '/' && linkPath !== pagePath && (pagePath.startsWith(parentPrefix) || isParentIndex);
		return 2 | (isHash ? 1 : 0) | (isParentPath ? 4 : 0);
	} catch {
		return 0;
	}
}

function parsePageUrl(url?: string): [URL | null, string, string] {
	if (url) {
		try {
			const parsed = new URL(url);
			return [parsed, parsed.hostname.toLowerCase().replace(/^www\./, ''), parsed.pathname];
		} catch {}
	}
	return [null, '', ''];
}

function extractBoilerplateBlocksFromTree(
	nodes: TreeNode[],
	options: { url?: string; title?: string } = {}
): { blocks: BoilerplateBlock[]; mainWords: number; mainChars: number } {
	const mainContent = nodes[0].e;
	const [parsedUrl, pageHost, pagePath] = parsePageUrl(options.url);
	const titleVariants = buildTitleVariants(options.title || '');

	const textCounts = new Map<string, number>();
	collectOutsideTextKeys(mainContent, textCounts);
	for (let i = 0; i < titleVariants.length; i++) {
		textCounts.set(titleVariants[i], (textCounts.get(titleVariants[i]) || 0) + 1);
	}

	const rawBlocks: RawBlockRecord[] = [];
	let runningChars = 0, firstProseStart = -1, lastProseEnd = -1, mainProseWords = 0;
	const rootInHashLink = !!mainContent.closest('a[href^="#"]');

	function walk(
		nodeIdx: number, depth: number, parentBlockIdx: number, parentTag: string,
		ctx: number, // bits: 1=inLink, 2=inHash, 4=inArt, 8=inProt, 16=inDataTable, 32=inProseLeaf, 64=inLandmark
		ancMask1: number, ancMask2: number, sameSigSiblings: number,
		parentStats: SubtreeStats | null
	): SubtreeStats {
		const n = nodes[nodeIdx], tag = n.t;
		const sc = new Int32Array(17);
		if (tag === 'P') sc[10] = 1;
		else if (MEDIA_TAGS.has(tag)) sc[11] = 1;
		else if (HEADING_TAGS.has(tag)) sc[12] = 1;
		else if (tag === 'LI' || tag === 'DD') sc[13] = 1;
		else if (tag === 'FORM') sc[14] = 1;
		else if (tag === 'BUTTON') sc[15] = 1;
		else if (INPUT_TAGS.has(tag)) sc[16] = 1;
		const stats: SubtreeStats = {
			c: sc,
			fl: (tag === 'TIME' ? 2 : 0) | (tag === 'CODE' ? 4 : 0) |
				(tag === 'H1' || tag === 'MAIN' || tag === 'ARTICLE' || n.ro === 'main' ? 32 : 0),
			h: null, lc: 0, plc: 0, sn: '',
		};
		if (SKIP_TAGS.has(tag)) return stats;

		const isDataTable = tag === 'TABLE' && (
			(n.p >= 0 && nodes[n.p].t === 'FIGURE') ||
			anyDesc(nodes, nodeIdx, d => d.t === 'PRE' || d.t === 'CODE') ||
			checkTableStructure(nodes, nodeIdx, 4) !== 0
		);
		const selfProtected = depth > 0 && (
			tag === 'PRE' || tag === 'MATH' || tag === 'MJX-CONTAINER' || tag === 'CODE' || isDataTable ||
			n.id === 'footnotes' || !!(n.f & 40) || !!(n.c && /(?:callout|katex|MathJax)/.test(n.c))
		);
		if (selfProtected && tag !== 'CODE') stats.fl |= 8;
		const childProt = !!(ctx & 8) || selfProtected;

		const isHeading = HEADING_TAGS.has(tag);
		const nextInL = !!(ctx & 64) || (depth > 0 && (LANDMARK_TAGS.has(tag) || LANDMARK_ROLES.has(n.ro)));
		const nextDT = tag === 'TABLE' ? (!!(ctx & 16) || isDataTable) : !!(ctx & 16);
		const nextArt = !!(ctx & 4) || (depth > 0 && tag === 'ARTICLE');

		let nextLink = !!(ctx & 1), nextHash = !!(ctx & 2);
		if (tag === 'A') {
			nextLink = true;
			sc[3] = 1;
			if (n.h) {
				if (n.h.startsWith('#')) nextHash = true;
				const info = classifyLinkHref(n.h, parsedUrl, pageHost, pagePath);
				if (info & 1) sc[4] = 1;
				if (info & 2) sc[5] = 1;
				if (info & 4) stats.fl |= 1;
			}
		}

		const isCandidate = depth > 0 && !childProt && (
			CANDIDATE_BLOCK_TAGS.has(tag) ||
			((tag === 'TR' || tag === 'TD') && !(ctx & 16)) ||
			(tag === 'TIME' && !(ctx & 32)) ||
			((tag === 'SPAN' || tag === 'A') && !(ctx & 33) && CONTAINER_TAGS.has(parentTag))
		);

		const selfMask = depth > 0 ? computeAttrTokenMask(n, isHeading) : 0;
		const ancMask = depth > 0 ? (ancMask1 | ancMask2) : 0;

		const elChildIdxs: number[] = [];
		let hasDirectText = false;
		const slots = n.s;
		for (let i = 0; i < slots.length; i++) {
			const s = slots[i];
			if (typeof s === 'number') { if (!nodes[s].r) elChildIdxs.push(s); }
			else if (!hasDirectText && s.trim()) hasDirectText = true;
		}

		const startChar = runningChars;
		let myBlockIdx = parentBlockIdx;
		let myRecord: RawBlockRecord | null = null;
		if (isCandidate) {
			myBlockIdx = rawBlocks.length;
			const cleanP = elChildIdxs.length === 1 && nodes[elChildIdxs[0]].t === 'P' && !hasDirectText;
			myRecord = {
				nIdx: nodeIdx, pIdx: parentBlockIdx, d: depth, sc: startChar, ec: startChar,
				tb: (TAG_BUCKET_MAP[tag] || 10) - 1,
				bf: (isHeading ? 1 : 0) | (nextInL ? 2 : 0) | (nextHash ? 4 : 0) | (nextArt ? 8 : 0) | (cleanP ? 16 : 0),
				sm: selfMask, am: ancMask, ss: sameSigSiblings,
				sgw: 0, psw: 0, nsw: 0, ps: parentStats, st: stats, tk: '',
			};
			rawBlocks.push(myRecord);
		}

		let sigCounts: Map<string, number> | null = null;
		const childSigs: string[] = [];
		if (elChildIdxs.length >= 2) {
			sigCounts = new Map<string, number>();
			for (let i = 0; i < elChildIdxs.length; i++) {
				const cn = nodes[elChildIdxs[i]];
				const sig = cn.t + '|' + cn.c.trim();
				childSigs.push(sig);
				sigCounts.set(sig, (sigCounts.get(sig) || 0) + 1);
			}
		}

		const childCtx = (nextLink ? 1 : 0) | (nextHash ? 2 : 0) | (nextArt ? 4 : 0) | (childProt ? 8 : 0)
			| (nextDT ? 16 : 0) | ((!!(ctx & 32) || PROSE_LEAF_TAGS.has(tag)) ? 32 : 0) | (nextInL ? 64 : 0);
		const childAnc1 = depth > 0 ? selfMask : 0;
		const childAnc2 = depth > 0 ? ancMask1 : 0;
		const childRecords: Array<{ st: SubtreeStats; br: RawBlockRecord | null; hh: boolean }> = [];
		let elChildPos = 0;

		for (let i = 0; i < slots.length; i++) {
			const slot = slots[i];
			if (typeof slot === 'string') {
				let inWord = false, prevSpace = sc[1] === 0, localChars = 0;
				for (let j = 0; j < slot.length; j++) {
					const code = slot.charCodeAt(j);
					if (code <= 32) {
						inWord = false;
						if (!prevSpace) { localChars++; prevSpace = true; }
					} else {
						prevSpace = false;
						localChars++;
						if (isCJK(code)) { sc[0]++; inWord = false; }
						else if (!inWord) { sc[0]++; inWord = true; }
						if (code >= 48 && code <= 57) sc[9]++;
						else if (PUNCT_CODES.has(code)) {
							sc[6]++;
							if (code === 44 || code === 0xff0c) sc[7]++;
							if (SENTENCE_END_CODES.has(code)) sc[8]++;
						}
						stats.plc = stats.lc;
						stats.lc = code;
					}
				}
				if (localChars > 0) {
					sc[1] += localChars;
					runningChars += localChars;
					if (nextLink) sc[2] += localChars;
					if (localChars >= 8) {
						if (!(stats.fl & 64) && REVIEW_TEXT_RE.test(slot)) stats.fl |= 64;
						if (!(stats.fl & 128) && UPSELL_TEXT_RE.test(slot)) stats.fl |= 128;
					}
					if (stats.sn !== null) {
						if (stats.sn.length + slot.length <= 220) stats.sn += slot;
						else stats.sn = null;
					}
				}
			} else if (!nodes[slot].r) {
				const sibSame = sigCounts ? (sigCounts.get(childSigs[elChildPos]) || 1) - 1 : 0;
				elChildPos++;
				const beforeLen = rawBlocks.length;
				const cStats = walk(slot, depth + 1, myBlockIdx, tag, childCtx, childAnc1, childAnc2, sibSame, stats);
				const cc = cStats.c;
				const childBlockRec = rawBlocks.length > beforeLen && rawBlocks[beforeLen].nIdx === slot ? rawBlocks[beforeLen] : null;
				childRecords.push({ st: cStats, br: childBlockRec, hh: HEADING_TAGS.has(nodes[slot].t) || (cc[12] > 0 && cc[0] <= 25) });

				for (let k = 0; k < 17; k++) sc[k] += cc[k];
				if (nextLink) sc[2] += cc[1] - cc[2];
				stats.fl |= cStats.fl | (childBlockRec ? 16 : 0);
				if (stats.h === null && cStats.h !== null) stats.h = cStats.h;
				if (cStats.lc !== 0) { stats.plc = cStats.plc || stats.lc; stats.lc = cStats.lc; }
				if (stats.sn !== null) {
					if (cStats.sn !== null && stats.sn.length + cStats.sn.length + 1 <= 220) {
						if (stats.sn && cStats.sn) stats.sn += ' ';
						stats.sn += cStats.sn;
					} else stats.sn = null;
				}
			}
		}

		const sigGroupWords = sigCounts ? new Map<string, number>() : null;
		if (sigGroupWords) {
			for (let i = 0; i < childRecords.length; i++) {
				const sig = childSigs[i];
				if ((sigCounts!.get(sig) || 0) >= 3) sigGroupWords.set(sig, (sigGroupWords.get(sig) || 0) + childRecords[i].st.c[0]);
			}
		}
		for (let i = 0; i < childRecords.length; i++) {
			const rec = childRecords[i].br;
			if (!rec) continue;
			if (sigGroupWords) rec.sgw = sigGroupWords.get(childSigs[i]) || 0;
			if (i > 0) {
				const prev = childRecords[i - 1];
				rec.psw = prev.st.c[0];
				if (prev.hh || prev.st.lc === 58) rec.bf |= 32;
			}
			if (i + 1 < childRecords.length) rec.nsw = childRecords[i + 1].st.c[0];
		}

		if (isHeading && stats.h === null && sc[0] >= 1 && sc[0] <= 15 && stats.sn) stats.h = normalizeText(stats.sn);
		if (myRecord) {
			myRecord.ec = runningChars;
			if (sc[0] >= 1 && sc[0] <= 20 && stats.sn) {
				const key = normalizeText(stats.sn);
				if (key && key.length <= 120) {
					myRecord.tk = key;
					if (!(stats.fl & 16)) textCounts.set(key, (textCounts.get(key) || 0) + 1);
				}
			}
			if (!(stats.fl & 16) && !nextInL) {
				const linkRatio = sc[2] / Math.max(1, sc[1]);
				if ((tag === 'P' && sc[0] >= 10 && sc[8] >= 1 && linkRatio < 0.5) ||
					(tag === 'P' && sc[0] >= 15 && linkRatio < 0.5) ||
					(sc[0] >= 20 && sc[8] >= 1 && linkRatio < 0.4)) {
					mainProseWords += sc[0];
					if (firstProseStart === -1) firstProseStart = startChar;
					if (runningChars > lastProseEnd) lastProseEnd = runningChars;
				}
			}
		}
		return stats;
	}

	const rootStats = walk(0, 0, -1, '', rootInHashLink ? 2 : 0, 0, 0, 0, null);
	const mainWords = rootStats.c[0], mainChars = Math.max(1, runningChars);
	const totalBlocks = Math.max(1, rawBlocks.length);
	const mainProseRatio = Math.min(1, mainProseWords / Math.max(1, mainWords));

	const isListingPage = rawBlocks.filter(
		rb => nodes[rb.nIdx].t === 'ARTICLE' && !(rb.bf & 2) && ((rb.sm | rb.am) & CLUTTER_TOKEN_MASK) === 0
	).length >= 3;

	const blocks: BoilerplateBlock[] = [];
	const idxRemap = new Int32Array(rawBlocks.length).fill(-1);

	for (let i = 0; i < rawBlocks.length; i++) {
		const r = rawBlocks[i], st = r.st, c = st.c;
		const noForm = c[14] + c[15] + c[16] === 0;
		if (noForm && c[0] + c[11] === 0) continue;

		const newIdx = blocks.length;
		idxRemap[i] = newIdx;
		const mappedParent = r.pIdx >= 0 ? idxRemap[r.pIdx] : -1;
		const tn = nodes[r.nIdx], tag = tn.t;
		const isH = !!(r.bf & 1), inL = !!(r.bf & 2);

		const charsDenom = Math.max(1, c[1]), wordsDenom = Math.max(1, c[0]);
		const linkDenom = Math.max(1, c[3]), subBlockDenom = Math.max(1, c[10] + c[13] + c[12]);
		const endsSentence = SENTENCE_END_CODES.has(st.lc) || (CLOSING_QUOTE_CODES.has(st.lc) && SENTENCE_END_CODES.has(st.plc)) ? 1 : 0;
		const matchesTitle = r.tk && textMatchesTitle(r.tk, titleVariants) ? 1 : 0;
		const repeatCount = r.tk ? Math.max(0, (textCounts.get(r.tk) || 0) - 1) : 0;
		const parentLinkRatio = r.ps ? r.ps.c[2] / Math.max(1, r.ps.c[1]) : 0;
		const beforeProse = firstProseStart !== -1 && r.ec <= firstProseStart;
		const afterProse = lastProseEnd !== -1 && r.sc >= lastProseEnd;
		const noClutter = !inL && ((r.sm | r.am) & CLUTTER_TOKEN_MASK) === 0;
		const isPureHeading = isH || (c[12] === 1 && c[10] === 0 && c[13] === 0 && c[0] <= 15 &&
			(tag === 'A' ? tn.h.startsWith('#') : !!(r.bf & 4)));
		const isProtectedMedia =
			c[11] > 0 && noClutter && c[12] === 0 && c[14] === 0 && c[16] === 0 &&
			(tag === 'FIGURE' || (!afterProse && (!beforeProse || (c[3] === 0 && c[0] === 0)) && c[10] === 0 && c[0] <= 25 && c[3] <= c[11] * 2));
		const isProtectedHeading =
			isPureHeading && !inL && ((r.sm & (CLUTTER_TOKEN_MASK & ~2)) === 0) &&
			r.nsw >= 8 && !(r.tk && BOILERPLATE_HEADING_RE.test(r.tk));
		const pTag = tn.p >= 0 ? nodes[tn.p].t : '';
		const prevIdx = (isList(tag) || (tag === 'P' && afterProse)) ? aliveSib(nodes, r.nIdx, -1) : -1;
		const nextIdx = isList(tag) ? aliveSib(nodes, r.nIdx, 1) : -1;
		const hasBpHeading = !!(st.h && (BOILERPLATE_HEADING_RE.test(st.h) || UPSELL_TEXT_RE.test(st.h) || REVIEW_TEXT_RE.test(st.h)));
		const isReviewContainer = REVIEW_CONTAINER_RE.test(`${tn.id} ${tn.c}`);

		const isProtected =
			!!(st.fl & 8) ||
			(mainWords >= 40 && c[0] >= mainWords / 2 && !inL && (r.sm & 35) === 0 && !isReviewContainer && !(hasBpHeading && c[0] < mainWords * 0.85)) ||
			(tag === 'FORM' && !!(st.fl & 32)) ||
			(isH && matchesTitle === 1 && !inL) ||
			(!!(st.fl & 4) && noClutter && c[14] === 0) ||
			isProtectedMedia || isProtectedHeading ||
			(tag === 'LI' && !inL && (r.sm & CLUTTER_TOKEN_MASK) === 0 && isList(pTag)) ||
			(isList(tag) && !beforeProse && !afterProse && noClutter && (pTag === 'LI' ||
				(prevIdx >= 0 && nextIdx >= 0 && HEADING_TAGS.has(nodes[prevIdx].t) && HEADING_TAGS.has(nodes[nextIdx].t) &&
				!BOILERPLATE_HEADING_RE.test(normalizeText(aliveText(nodes, prevIdx)))))) ||
			(tag === 'OL' && noClutter && c[13] >= 2 && c[2] / charsDenom < 0.5 && c[8] >= c[13]) ||
			((tag === 'A' || tag === 'SPAN') && !beforeProse && !afterProse && noClutter) ||
			(tag === 'BLOCKQUOTE' && !beforeProse && !afterProse && !inL && ((r.sm | r.am) & (CLUTTER_TOKEN_MASK & ~8)) === 0) ||
			(isListingPage && noClutter && !!(r.bf & 8)) ||
			(tag === 'DIV' && !beforeProse && !afterProse && noClutter && !isReviewContainer && !hasBpHeading && c[10] === 1 && noForm && !!(r.bf & 16)) ||
			(tag === 'P' && afterProse && !inL && ((r.sm | r.am) & 0x5ff) === 0 && c[3] >= 2 && c[0] <= 25 && noForm && prevIdx >= 0 && nodes[prevIdx].t === 'P' && r.psw >= 10);

		const mainWordsDenom = Math.max(1, mainWords);
		const selfSigShare = r.sgw / mainWordsDenom;
		const ancReview = mappedParent >= 0 && blocks[mappedParent].features[54] > 0;
		const parentAncSig = mappedParent >= 0 && blocks[mappedParent].words <= 120 && blocks[mappedParent].features[39] === 0
			? blocks[mappedParent].features[57] : 0;
		const f = new Float32Array(NUM_BOILERPLATE_FEATURES);
		f.set([
			c[0], c[1], c[2] / charsDenom, c[3] / wordsDenom, c[3],
			c[6] / wordsDenom, c[7] / wordsDenom, c[8] / wordsDenom, endsSentence, c[9] / charsDenom,
			c[4] / linkDenom, c[5] / linkDenom, c[0] <= 10 && (st.fl & 1) ? 1 : 0,
			c[10], c[11], c[12], c[13], c[14], c[15], c[16], c[0] / subBlockDenom, (st.fl & 16) ? 0 : 1,
			r.d, r.sc / mainChars, r.ec / mainChars, i / totalBlocks, c[0] / mainWordsDenom,
			mainWords, beforeProse ? 1 : 0, afterProse ? 1 : 0,
			r.ss, repeatCount, matchesTitle, (st.fl & 2) && c[0] <= 15 ? 1 : 0,
			r.psw, r.nsw, (r.bf & 32) ? 1 : 0, parentLinkRatio, r.tb, inL ? 1 : 0,
		]);
		for (let g = 0; g < 10; g++) {
			const bit = 1 << g;
			f[40 + g] = (r.sm & bit) ? 2 : (r.am & bit) ? 1 : 0;
		}
		f.set([
			selfSigShare, mainProseRatio,
			(r.sm & 1024) ? 2 : (r.am & 1024) ? 1 : 0,
			hasBpHeading ? 1 : 0,
			isReviewContainer ? 2 : ancReview ? 1 : 0,
			(st.fl & 64) ? 1 : 0,
			(st.fl & 128) && c[0] < mainWords * 0.85 ? 1 : 0,
			Math.max(selfSigShare, parentAncSig),
		], 50);

		blocks.push({
			el: tn.e, nodeIdx: r.nIdx, index: newIdx, parentIndex: mappedParent,
			isLeaf: !(st.fl & 16), protected: isProtected,
			protectDescendants: isProtectedMedia || isProtectedHeading,
			words: c[0], imgCount: c[11], features: f,
		});
	}

	if (isListingPage) {
		for (let i = blocks.length - 1; i >= 0; i--) {
			const b = blocks[i];
			if (b.protected && nodes[b.nodeIdx!].t === 'ARTICLE' && b.features[30] >= 4) {
				let p = b.parentIndex;
				while (p >= 0 && !blocks[p].protected && blocks[p].features[53] === 0 && blocks[p].features[39] === 0) {
					blocks[p].protected = true;
					p = blocks[p].parentIndex;
				}
			}
		}
	}

	return { blocks, mainWords, mainChars };
}

export function extractBoilerplateBlocks(
	mainContent: Element,
	options: { url?: string; title?: string } = {}
): { blocks: BoilerplateBlock[]; mainWords: number; mainChars: number } {
	return extractBoilerplateBlocksFromTree(buildContentTree(mainContent, 20).nodes, options);
}

function decideBoilerplateRemovals(nodes: TreeNode[], options: BoilerplateOptions, model: CompiledBoilerplateModel): number {
	const startTime = Date.now();
	const { blocks } = extractBoilerplateBlocksFromTree(nodes, options);
	if (!blocks.length) return 0;

	const dropped = new Uint8Array(blocks.length);
	const keptSubtree = new Uint8Array(blocks.length);
	const scores = new Float32Array(blocks.length);
	const threshold = model.threshold;

	const isKeptAtomicBlock = (block: BoilerplateBlock): boolean => {
		if (nodes[block.nodeIdx!].t === 'BLOCKQUOTE') return true;
		const f = block.features;
		return f[30] >= 3 && f[50] >= 0.3 && f[51] < 0.35 && block.words <= 80 &&
			f[39] + f[40] + f[41] + f[43] + f[44] + f[45] + f[53] === 0;
	};

	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i];
		if (block.parentIndex >= 0 && dropped[block.parentIndex]) { dropped[i] = 1; continue; }
		if (block.parentIndex >= 0 && keptSubtree[block.parentIndex]) { keptSubtree[i] = 1; continue; }
		if (block.protectDescendants) keptSubtree[i] = 1;
		if (block.protected) { if (isKeptAtomicBlock(block)) keptSubtree[i] = 1; continue; }
		const score = evalBoilerplateForest(model, block.features);
		scores[i] = score;
		if (score < threshold) dropped[i] = 1;
		else if (isKeptAtomicBlock(block)) keptSubtree[i] = 1;
	}

	const setSubtree = (idx: number, val: number) => {
		dropped[idx] = val;
		for (let k = idx + 1; k < blocks.length && blocks[k].parentIndex >= idx; k++) dropped[k] = val;
	};
	const prevKeptLeaf = (idx: number): BoilerplateBlock | null => {
		for (let j = idx - 1; j >= 0; j--) if (!dropped[j] && blocks[j].isLeaf && blocks[j].words > 0) return blocks[j];
		return null;
	};

	for (let i = 0; i < blocks.length; i++) {
		const b = blocks[i];
		if (dropped[i] || b.protected || b.parentIndex < 0) continue;
		const bn = nodes[b.nodeIdx!], tag = bn.t, f = b.features;
		if (!((HEADING_TAGS.has(tag) && f[2] >= 0.95 && f[4] === 1) || (tag === 'A' && f[15] === 1 && f[13] + f[14] + f[16] === 0))) continue;
		const dl = tag === 'A' ? null : descLinks(nodes, bn.i);
		const href = tag === 'A' ? bn.h : (dl && dl.length ? dl[0].h : '');
		if (!href || href.startsWith('#')) continue;
		let cardIdx = b.parentIndex;
		if (blocks[cardIdx].protected || blocks[cardIdx].words > 150) continue;
		for (let p = blocks[cardIdx].parentIndex; p >= 0 && !blocks[p].protected && blocks[p].words <= 150; p = blocks[cardIdx].parentIndex) cardIdx = p;
		let cardDropped = false;
		for (let k = cardIdx + 1; k < blocks.length && blocks[k].parentIndex >= cardIdx; k++) {
			if (dropped[k] && blocks[k].words > 0) { cardDropped = true; break; }
		}
		if (!cardDropped) continue;
		const prev = prevKeptLeaf(i);
		if (prev && nodes[prev.nodeIdx!].t === 'P' && anyDesc(nodes, prev.nodeIdx!, d => d.t === 'A' && d.e.hasAttribute('href') && d.h === href)) {
			setSubtree(i, 1);
		}
	}

	const isKeptProse = (b: BoilerplateBlock): boolean => b.words >= 10 && b.features[2] < 0.5;
	for (let i = 0; i < blocks.length; i++) {
		const b = blocks[i];
		if (!dropped[i] || (b.parentIndex >= 0 && dropped[b.parentIndex])) continue;
		if (b.imgCount === 0 || b.words > 0 || b.features[4] > 0 || b.features[39] > 0) continue;
		const prev = prevKeptLeaf(i);
		if (!prev || !isKeptProse(prev)) continue;
		let nextProse = false;
		for (let j = i + 1; j < blocks.length; j++) {
			if (!dropped[j] && blocks[j].isLeaf && blocks[j].words > 0) {
				if (HEADING_TAGS.has(nodes[blocks[j].nodeIdx!].t)) continue;
				nextProse = isKeptProse(blocks[j]);
				break;
			}
		}
		if (nextProse) setSubtree(i, 0);
	}

	let removed = 0;
	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i];
		if (!dropped[i] || (block.parentIndex >= 0 && dropped[block.parentIndex])) continue;
		removed++;
		const nIdx = block.nodeIdx!;
		if (options.debug && options.debugRemovals) {
			options.debugRemovals.push({ step: 'boilerplateModel', reason: `score: ${scores[i].toFixed(3)}`, text: aliveText(nodes, nIdx).trim().substring(0, 200) });
		}
		markRemoved(nodes, nIdx, 6);
	}
	logDebug(!!options.debug, 'Boilerplate model removals:', { removed, candidates: blocks.length, processingTime: `${(Date.now() - startTime).toFixed(2)}ms` });
	return removed;
}

export function removeBoilerplate(mainContent: Element, options: BoilerplateOptions = {}): number {
	const model = options.model !== undefined ? options.model : getBoilerplateModel();
	if (!model || !model.numTrees) return 0;
	const { nodes } = buildContentTree(mainContent, 20);
	const removed = decideBoilerplateRemovals(nodes, options, model);
	for (let i = nodes.length - 1; i >= 1; i--) if (nodes[i].r === 6) nodes[i].e.remove();
	return removed;
}

// --- Unified single-read, single-mutation removal pipeline ---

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

/**
 * Single-read, single-mutation removal pipeline.
 * Surviving-content bitmask returned for standardizeContent:
 * 1:SVG, 2:TABLE, 4:CODE/PRE, 8:IMG/PICTURE, 16:CUSTOM, 32:CALLOUT
 */
export function runSingleReadRemovals(
	mainContent: Element,
	opts: RemovalContext,
	url: string,
	title: string,
	description: string,
	isPipelineExtractor: boolean,
	debug: boolean,
	debugRemovals?: DebugRemoval[],
	profileStep?: <T>(name: string, fn: () => T) => T
): number {
	const step = profileStep || (<T>(_: string, fn: () => T) => fn());
	const runModel = opts.removePartialSelectors && opts.removeLowScoring && opts.removeContentPatterns;
	const model = runModel ? getBoilerplateModel() : null;
	const willRunModel = !!(model && model.numTrees);
	const mode = (opts.removeExactSelectors ? 1 : 0) | (!opts.removeHiddenElements ? 2 : 0)
		| (willRunModel ? 20 : 0) | (opts.removeHiddenElements ? 8 : 0);
	const { nodes, exactCount } = step('readRemovalTree', () => buildContentTree(mainContent, mode));

	const ct = (i: number) => aliveText(nodes, i).replace(/\s+/g, ' ').trim();
	const w = (i: number) => countWords(aliveText(nodes, i));
	const sib = (i: number, d: -1 | 1) => aliveSib(nodes, i, d);
	const ht = (i: number, tags: string) => anyDesc(nodes, i, d => tagIn(tags, d.t));
	const kids = (i: number) => nodes[i].s.filter((s): s is number => typeof s === 'number' && !nodes[s].r);
	const log = (st: string, reason: string, i: number, sel?: string) => {
		if (debug && debugRemovals) {
			const entry: DebugRemoval = { step: st, reason, text: aliveText(nodes, i).trim().substring(0, 200) };
			if (sel) entry.selector = sel;
			debugRemovals.push(entry);
		}
	};

	if (opts.removeHiddenElements) step('removeHiddenElements', () => {
		const dv = mainContent.ownerDocument && mainContent.ownerDocument.defaultView;
		const isBrowser = typeof window !== 'undefined' && dv === window;
		let count = 0, until = -1;
		for (let i = 1; i < nodes.length; i++) {
			const n = nodes[i], el = n.e;
			let reason = '';
			if (!(n.f & 144)) {
				const style = el.getAttribute('style');
				if (style && HIDDEN_STYLE_RE.test(style)) {
					reason = style.includes('display') ? 'display:none' : style.includes('visibility') ? 'visibility:hidden' : 'opacity:0';
				} else if (isBrowser) {
					try {
						const cs = dv!.getComputedStyle(el);
						reason = cs.display === 'none' ? 'display:none' : cs.visibility === 'hidden' ? 'visibility:hidden' : cs.opacity === '0' ? 'opacity:0' : '';
					} catch {}
				}
				if (!reason && n.c && !(n.f & 64)) {
					for (const tok of n.c.split(/\s+/)) {
						if (tok.endsWith(':hidden') && tok.split(':').includes('empty') && !el.matches(':empty')) continue;
						if (tok === 'hidden' || tok === 'invisible' || tok === 'w-condition-invisible' ||
							(!tok.includes('[') && (tok.endsWith(':hidden') || tok.endsWith(':invisible'))) ||
							(SR_ONLY_TOKENS.has(tok) && !!(n.f & 32768) && !isSrOnlyOnlyLinkLabel(el))) {
							reason = `class:${tok}`;
							break;
						}
					}
				}
			}
			if (reason) {
				count++;
				log('removeHiddenElements', reason, i);
				n.r = i <= until ? 17 : 1;
				if (n.z > until) until = n.z;
			} else if (i <= until) n.r = 17;
		}
		logDebug(debug, 'Removed hidden elements:', count);
	});

	let hasBtnOps = false;
	if (opts.removeExactSelectors && exactCount) step('removeBySelector', () => {
		const skipHidden = !opts.removeHiddenElements;
		for (let i = 1; i < nodes.length; i++) {
			const n = nodes[i];
			if (!n.r && n.t === 'VIDEO' && !(n.f & 1) && !n.e.hasAttribute('src') && !ht(i, ' SOURCE ')) n.f |= 1;
		}
		const ancTag = (i: number, tag: string) => {
			for (let p = i; p >= 0; p = nodes[p].p) if (!nodes[p].r && nodes[p].t === tag) return p;
			return -1;
		};
		const rp = mainContent.parentElement;
		const rTable = rp && rp.closest('table');
		const rTableOk = !!(rTable && rTable.querySelector(':scope > caption,:scope > thead,:scope > tr > th,:scope > tbody > tr > th') && !rTable.querySelector('pre'));
		const rP = rp && rp.closest('p');

		const cands: number[] = [];
		for (let i = 1; i < nodes.length; i++) {
			const n = nodes[i], fl = n.f;
			if (n.r || !(fl & 1) || (fl & 256) || ((fl & 2) && (fl & 64))) continue;
			if (skipHidden && ((fl & 2) || ((fl & 512) && n.ro === 'dialog'))) continue;
			if (tagIn(' TR TD TH ', n.t) && !(fl & 2)) {
				const tIdx = ancTag(i, 'TABLE');
				if (tIdx >= 0 ? ((checkTableStructure(nodes, tIdx, 1e9) & 1) && !ht(tIdx, ' PRE ')) : rTableOk) continue;
			}
			cands.push(i);
		}
		if (!cands.length) return;

		const mainWords = countWords(aliveText(nodes, 0, true));
		const pCache = new Map<number, boolean>();
		const proseP = (t: string, linkLen: number) => countWords(t) >= 8 && t.length - linkLen >= 20;

		const shouldKeep = (i: number): boolean => {
			const n = nodes[i], tag = n.t, fl = n.f;
			if (!SKIP_TAGS.has(tag) && tag !== 'META' && tag !== 'LINK' && !(!skipHidden && (fl & 2) && !(fl & 64))) {
				if (mainWords >= 40 && !tagIn(' FOOTER NAV ASIDE ', tag) && !tagIn(' contentinfo navigation complementary ', n.ro)) {
					const nw = countWords(aliveText(nodes, i, true));
					if (nw >= mainWords / 2 && (nw >= (mainWords * 2) / 3 || !n.e.matches(COMMENT_CONTAINER_SELECTOR))) return true;
				}
				if (tag === 'FORM' && anyDesc(nodes, i, d => tagIn(' H1 MAIN ARTICLE ', d.t) || d.ro === 'main')) return true;
				if (tag === 'A' && !(fl & 1024)) {
					const pIdx = ancTag(i, 'P');
					if (pIdx >= 0) {
						let ok = pCache.get(pIdx);
						if (ok === undefined) {
							let link = 0;
							for (const a of descLinks(nodes, pIdx, false)) link += ct(a.i).length;
							pCache.set(pIdx, ok = proseP(ct(pIdx), link));
						}
						if (ok) return true;
					} else if (rP) {
						let link = 0;
						for (const a of rP.querySelectorAll('a')) link += (a.textContent || '').replace(/\s+/g, ' ').trim().length;
						if (proseP((rP.textContent || '').replace(/\s+/g, ' ').trim(), link)) return true;
					}
				}
				if (tag === 'IMG' && (fl & 2048)) return true;
			}
			return (tag === 'A' && !!(fl & 4096)) || !!(fl & 8) || (n.p >= 0 && !!(nodes[n.p].f & 8)) ||
				anyDesc(nodes, i, d => !!(d.f & 8)) || (!!(fl & 8192) && n.e.classList.contains('footnote-backref'));
		};

		const toRemove = new Set<number>(), protComments: TreeNode[] = [];
		for (const i of cands) {
			if (shouldKeep(i)) { if (nodes[i].e.classList.contains('comments')) protComments.push(nodes[i]); }
			else toRemove.add(i);
		}
		if (protComments.length) {
			for (const i of toRemove) if (nodes[i].e.classList.contains('comments') && protComments.some(c => c.i <= i && i <= c.z)) toRemove.delete(i);
		}

		const restoreProm = (m: number) => {
			nodes[m].r = 0;
			for (let d = m + 1; d <= nodes[m].z; d++) if (nodes[d].r === 20) nodes[d].r = 0;
		};
		for (const i of toRemove) {
			const n = nodes[i];
			if (n.r) continue;
			if (n.t === 'BUTTON') {
				const prom: number[] = [];
				for (let m = i + 1; m <= n.z; m++) if (!nodes[m].r && tagIn(' IMG PICTURE VIDEO ', nodes[m].t)) prom.push(m);
				if (prom.length || (n.f & 16384)) {
					hasBtnOps = true;
					const ps = nodes[n.p].s, pos = ps.indexOf(i);
					let repl: (number | string)[];
					if (prom.length) {
						markRemoved(nodes, i, 4);
						for (const m of prom) {
							restoreProm(m);
							const old = nodes[nodes[m].p].s, p = old.indexOf(m);
							if (p >= 0) old.splice(p, 1);
							nodes[m].p = n.p;
						}
						repl = prom;
					} else {
						n.r = 3;
						for (const s of n.s) if (typeof s === 'number') nodes[s].p = n.p;
						repl = n.s;
					}
					if (pos >= 0) ps.splice(pos, 1, ...repl);
					continue;
				}
			}
			log('removeBySelector', 'exact selector match', i, 'exact');
			markRemoved(nodes, i, 2);
		}
	});

	const checkRecovery = !isPipelineExtractor && (opts.removeContentPatterns || willRunModel);
	const wordsPostExact = checkRecovery ? w(0) : 0;
	const debugCountPostExact = debugRemovals ? debugRemovals.length : 0;

	if (opts.removeContentPatterns) step('removeContentPatterns', () => {
		const drop = (i: number, reason: string) => {
			if (nodes[i].r) return;
			if (reason) log('contentPatterns', reason, i);
			markRemoved(nodes, i, 5);
		};
		const each = (fn: (n: TreeNode, i: number) => void) => { for (let i = 1; i < nodes.length; i++) if (!nodes[i].r) fn(nodes[i], i); };
		const isProse = (i: number) => {
			const t = nodes[i].t;
			if (t !== 'P' && t !== 'BLOCKQUOTE') return false;
			const s = aliveText(nodes, i).trim();
			return countWords(s) >= 12 && /[.!?。！？]["'”’)]?$/.test(s);
		};

		let firstProse = -1;
		for (let i = 1; i < nodes.length; i++) if (!nodes[i].r && isProse(i)) { firstProse = i; break; }
		const beforeProse = (i: number) => firstProse >= 0 && nodes[i].z < firstProse;
		const firstH1 = () => { for (let i = 1; i < nodes.length; i++) if (!nodes[i].r && nodes[i].t === 'H1') return i; return -1; };

		const titleVars = buildTitleVariants(title);
		const normDesc = normalizeText(description);

		const h1 = firstH1();
		if (h1 >= 0) {
			const prev = sib(h1, -1);
			if (prev >= 0 && !HEADING_TAGS.has(nodes[prev].t) && !ht(prev, ' IMG PICTURE VIDEO PRE CODE ')) {
				const text = aliveText(nodes, prev).trim(), nw = countWords(text);
				if (nw >= 1 && nw <= 4 && !/[.!?:;]$/.test(text) && descLinks(nodes, prev, false).length <= 1) drop(prev, 'eyebrow label');
			}
		}

		each((n, i) => {
			if (!beforeProse(i) || (n.t !== 'DIV' && n.t !== 'SECTION') || !n.c.toLowerCase().includes('header') || w(i) > 30) return;
			const keys: string[] = [];
			for (let k = i + 1; k <= n.z; k++) {
				const d = nodes[k];
				if (!d.r && (d.t === 'IMG' || d.t === 'SOURCE')) {
					const key = (d.e.getAttribute('srcset') || d.e.getAttribute('src') || '').split(',')[0].trim().split(/\s+/)[0];
					if (key && !key.startsWith('data:')) keys.push(key);
				}
			}
			if (keys.length && anyDesc(nodes, 0, d => (d.i < i || d.i > n.z) && (d.t === 'IMG' || d.t === 'SOURCE') &&
				keys.some(key => (d.e.getAttribute('srcset') || d.e.getAttribute('src') || '').includes(key)))) drop(i, 'duplicate hero header');
		});

		each((n, i) => {
			if (!beforeProse(i) || !tagIn(' P DIV SPAN TIME ', n.t) || ht(i, ' H1 H2 H3 ARTICLE MAIN PRE IMG PICTURE FIGURE ')) return;
			const text = ct(i);
			if (!text) return;
			const nw = countWords(text);
			const nt = nw <= 30 && (titleVars.length || normDesc) ? normalizeText(text) : '';
			let timeMatch = false;
			if (n.t === 'P' && nw <= 6) {
				for (let k = i + 1; k <= n.z; k++) if (!nodes[k].r && nodes[k].t === 'TIME') { timeMatch = aliveText(nodes, k).trim() === text; break; }
			}
			if (READ_TIME_RE.test(text) || timeMatch ||
				(nw <= 15 && BYLINE_ONLY_RE.test(text) && !anyDesc(nodes, i, d => d.t === 'P' && sib(d.i, -1) >= 0 && nodes[sib(d.i, -1)].t === 'P')) ||
				(nw <= 30 && ((n.t !== 'SPAN' && titleVars.includes(nt)) || (normDesc && nt === normDesc) || /^current\s+time\s+in\b/i.test(text)))) {
				drop(i, 'leading metadata');
			}
		});

		each((n, i) => {
			if (n.t !== 'H2' && n.t !== 'H3') return;
			const prev = sib(i, -1);
			if (prev >= 0 && !ht(prev, ' P A IMG ') && STATUS_BADGE_RE.test(ct(prev))) drop(prev, 'status badge');
		});

		const [pageUrl, pageHost, pagePath] = parsePageUrl(url);
		each((n, i) => {
			if (n.t !== 'A' || !n.e.hasAttribute('href') || (n.f & 73984)) return;
			const aText = ct(i);
			if (beforeProse(i) && BACK_LINK_RE.test(aText) && countWords(aText) <= 6) {
				drop(n.p > 0 && w(n.p) <= 6 ? n.p : i, 'back nav link');
			} else if (pageUrl && pageHost && (classifyLinkHref(n.h, pageUrl, pageHost, pagePath) & 4)) {
				const p = n.p;
				if (p < 0) return;
				const pw = w(p);
				if (nodes[p].t === 'P' && pw > 10) return;
				const target = p > 0 && pw <= 10 && !ht(p, ' H1 H2 H3 IMG FIGURE ') ? p : i;
				if (w(target) <= 10) drop(target, 'parent path breadcrumb');
			}
		});

		const curH1 = firstH1();
		each((n, i) => {
			if ((n.t !== 'P' && n.t !== 'DIV') || (!beforeProse(i) && !(curH1 >= 0 && n.z < curH1))) return;
			if ((n.f & 73984) || ht(i, ' P DIV H1 H2 H3 TABLE PRE IMG FIGURE ')) return;
			const links = descLinks(nodes, i);
			if (links.length < 2) return;
			const text = ct(i);
			if (countWords(text) <= 20 && BREADCRUMB_SEP_RE.test(text) && (links[0].h.trim() === '/' || /^home$/i.test(ct(links[0].i)))) {
				drop(i, 'breadcrumb trail');
			}
		});

		each((n, i) => {
			if (!isList(n.t) || (n.f & 8192) || (n.p >= 0 && (nodes[n.p].f & 131072))) return;
			const links = descLinks(nodes, i);
			if (links.length < 3) return;
			const hash = links.filter(a => { const h = a.h.trim(); return h.startsWith('#') && !/^#(?:fn|cite|ref)/i.test(h); }).length;
			if (hash / links.length >= 0.75 && w(i) / links.length <= 12) {
				const prev = sib(i, -1), next = sib(i, 1);
				if (prev >= 0 && HEADING_TAGS.has(nodes[prev].t) && TOC_HEADING_RE.test(ct(prev))) drop(prev, 'TOC heading');
				if (prev >= 0 && nodes[prev].t === 'HR' && next >= 0 && nodes[next].t === 'HR') { drop(prev, ''); drop(next, ''); }
				drop(i, 'table of contents');
			}
		});
		each((n, i) => {
			if (!HEADING_TAGS.has(n.t) || n.t === 'H1' || !TOC_HEADING_RE.test(ct(i))) return;
			drop(n.p > 0 && w(n.p) <= 5 ? n.p : i, 'orphan TOC heading');
		});

		const hasOtherProse = (box: number, skip: number) => anyDesc(nodes, box, d => d.i !== skip && d.t === 'P' && isProse(d.i));
		const isDivider = (i: number) => i >= 0 && (nodes[i].t === 'HR' || (kids(i).length === 1 && nodes[kids(i)[0]].t === 'HR' && !ct(i)));
		each((n, i) => {
			if ((n.t !== 'P' && (!HEADING_TAGS.has(n.t) || n.t === 'H1')) || (n.f & 8192)) return;
			const text = ct(i);
			if (COMMENT_CALLOUT_RE.test(text) && n.t !== 'P') {
				const box = n.p;
				if (box > 0 && w(box) < 150) {
					let ps = 0, hasCL = false;
					for (let k = box + 1; k <= nodes[box].z; k++) if (!nodes[k].r) {
						if (nodes[k].t === 'P') ps++; else if (nodes[k].t === 'A' && nodes[k].h === '#comments') hasCL = true;
					}
					if (ps <= 1 || hasCL) drop(box, 'comment callout');
				}
			} else if (n.t === 'P' && isDivider(sib(i, -1)) && isDivider(sib(i, 1)) &&
				countWords(text) <= 6 && !/[.!?:;]$/.test(text) && !ht(i, ' A IMG PRE CODE ')) {
				drop(i, 'orphaned divider label');
			} else if (RELATED_HEADING_RE.test(text)) {
				let box = n.p;
				while (box > 0) {
					if (hasOtherProse(box, i)) { box = -1; break; }
					const up = nodes[box].p;
					if (up <= 0 || hasOtherProse(up, i)) break;
					box = up;
				}
				if (box > 0 && w(box) < 250) drop(box, 'related section');
				else { const next = sib(i, 1); if (n.t === 'P' || next < 0 || nodes[next].t === 'HR') drop(i, 'related heading'); }
			}
		});

		const kidsNoFn = (i: number) => kids(i).filter(k => nodes[k].id !== 'footnotes');
		let tail = 0;
		for (let d = 0; d < 6; d++) {
			const ks = kidsNoFn(tail);
			if (ks.length === 1 && (nodes[ks[0]].t === 'DIV' || nodes[ks[0]].t === 'SECTION')) tail = ks[0];
			else break;
		}
		const trailing = kidsNoFn(tail);
		for (let t = trailing.length - 1; t >= 0; t--) {
			const i = trailing[t];
			if (nodes[i].r) continue;
			const text = ct(i);
			if (!text) continue;
			const nw = countWords(text), prev = t > 0 ? trailing[t - 1] : -1, prevText = prev >= 0 ? ct(prev) : '';
			if (nw <= 25 && COPYRIGHT_NOTICE_RE.test(text)) { drop(i, 'trailing copyright notice'); continue; }
			if (nw <= 15 && TRAILING_PROMPT_RE.test(text)) {
				drop(i, 'trailing prompt');
				if (prev >= 0 && nodes[prev].t === 'HR') { drop(prev, 'trailing prompt divider'); t--; }
				continue;
			}
			if (nw <= 15 && /^(?:sign\s+in|log\s+in|subscribe)\b/i.test(text) && prev >= 0 && TRAILING_PROMPT_RE.test(prevText)) {
				drop(i, 'trailing prompt follow-up'); drop(prev, 'trailing prompt'); t--; continue;
			}
			if (prev >= 0 && (HEADING_TAGS.has(nodes[prev].t) || ht(prev, ' H2 H3 H4 ')) && TRAILING_THIN_HEADING_RE.test(prevText) &&
				((isList(nodes[i].t) && descLinks(nodes, i, false).length >= 2) || nw < 25)) {
				drop(i, 'trailing thin body'); drop(prev, 'trailing thin heading'); t--; continue;
			}
			if (nodes[i].t === 'DIV' && ht(i, ' H2 H3 H4 ') && nw <= 5 &&
				(TRAILING_PROMPT_RE.test(text) || TRAILING_THIN_HEADING_RE.test(text) || /^references$/i.test(text))) {
				drop(i, 'trailing empty heading'); continue;
			}
			break;
		}

		each((n, i) => {
			if (n.t !== 'P' || (n.f & 8192)) return;
			const text = ct(i), nw = countWords(text);
			if (nw <= 25 && COPYRIGHT_NOTICE_RE.test(text)) drop(i, 'copyright notice');
			else if (nw <= 30 && SUBSCRIBE_CTA_RE.test(text)) drop(i, 'subscribe CTA');
		});
	});

	if (willRunModel) step('removeBoilerplate', () => decideBoilerplateRemovals(nodes, { debug, debugRemovals, url, title }, model!));

	if (checkRecovery && wordsPostExact > 0) {
		const wordsAfterAll = w(0);
		if (wordsAfterAll < 50 && wordsPostExact > wordsAfterAll) {
			for (let i = 1; i < nodes.length; i++) if ((nodes[i].r & 15) >= 5) nodes[i].r = 0;
			if (debugRemovals) debugRemovals.length = debugCountPostExact;
		}
	}

	return step('applyRemovals', () => {
		if (hasBtnOps) {
			for (let i = nodes.length - 1; i >= 1; i--) if (nodes[i].r === 1) nodes[i].e.remove();
			for (let i = 1; i < nodes.length; i++) {
				const rem = nodes[i].r;
				if (rem === 4) {
					const el = nodes[i].e, p = el.parentElement;
					if (p) { for (const m of Array.from(el.querySelectorAll('img,picture,video'))) p.insertBefore(m, el); el.remove(); }
				} else if (rem === 3) {
					nodes[i].e.replaceWith(...Array.from(nodes[i].e.childNodes));
				}
			}
		}
		let sf = nodes[0].e.hasAttribute('data-callout') ? 32 : 0;
		for (let i = nodes.length - 1; i >= 1; i--) {
			const n = nodes[i], rem = n.r;
			if (!rem) {
				const t = n.t;
				if (t === 'SVG') sf |= 1;
				else if (t === 'TABLE') sf |= 2;
				else if (t === 'CODE' || t === 'PRE') sf |= 4;
				else if (t === 'IMG' || t === 'PICTURE') sf |= 8;
				if (t.includes('-')) sf |= 16;
				if ((n.f & 32) || n.e.hasAttribute('data-callout')) sf |= 32;
				continue;
			}
			if ((rem & 16) || (hasBtnOps && (rem === 1 || rem === 3 || rem === 4))) continue;
			n.e.remove();
		}
		return sf;
	});
}
