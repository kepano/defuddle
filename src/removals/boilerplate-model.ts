import { FOOTNOTE_LIST_SELECTORS } from '../constants';
import { DebugRemoval } from '../types';
import { normalizeText, textPreview, logDebug, isCJK, TITLE_SEP_RE } from '../utils';
import { getClassName } from '../utils/dom';
import { BOILERPLATE_MODEL_B64 } from './boilerplate-model-data';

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

const TAG_BUCKET_MAP: Record<string, number> = {};
['P', 'H1 H2', 'H3 H4 H5 H6', 'UL OL DL', 'LI DT DD', 'BLOCKQUOTE FIGURE FIGCAPTION', 'TABLE TR TD', 'DIV SECTION ARTICLE MAIN', LANDMARK_STR]
	.forEach((grp, idx) => grp.split(' ').forEach(t => { TAG_BUCKET_MAP[t] = idx; }));

const TOKEN_GROUPS: readonly string[] = [
	// 0: tok_ad
	'ad ads advert advertisement advertising sponsor sponsored promo promotion promotional banner commercial affiliate',
	// 1: tok_nav
	'nav navbar navigation menu menubar submenu dropdown toolbar topbar header footer sidebar rail toc pagination pager skip',
	// 2: tok_related
	'related recommend recommended recommendations trending popular more suggested recirc further readnext upnext outbrain taboola card cards teaser tile tiles',
	// 3: tok_social
	'share sharing social follow tweet facebook twitter linkedin bookmark like reactions emoji',
	// 4: tok_comment
	'comment comments reply replies disqus respond responses discussion feedback',
	// 5: tok_newsletter
	'newsletter subscribe subscription signup signin login cta paywall cookie consent modal popup overlay upsell donate',
	// 6: tok_author
	'author byline bio minibio avatar meta metadata dateline date timestamp published updated readtime reading eyebrow kicker subtitle hero info infoline',
	// 7: tok_breadcrumb
	'breadcrumb breadcrumbs crumb crumbs bcrumb backlink backlinks',
	// 8: tok_tag
	'tag tags category categories topic topics taxonomy label labels badge badges pill',
	// 9: tok_content
	'content article post entry body main story prose markdown text editorial docs documentation figure caption gallery',
	// 10: tok_commerce_ui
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
	const topoBytes = (totalNodes + totalLeaves + 7) >> 3;
	off += topoBytes;

	const nodeOffsets = new Int32Array(numTrees + 1);
	const leafOffsets = new Int32Array(numTrees + 1);
	const left = new Int8Array(totalNodes);
	const right = new Int8Array(totalNodes);
	let bitPos = 0;
	let nSum = 0;
	let lSum = 0;

	for (let k = 0; k < numTrees; k++) {
		nodeOffsets[k] = nSum;
		leafOffsets[k] = lSum;
		let localNodes = 0;
		let localLeaves = 0;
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
	const featBytes = (totalNodes * 6 + 7) >> 3;
	for (let i = 0; i < totalNodes; i++) {
		const bp = i * 6;
		const bi = off + (bp >> 3);
		const sh = bp & 7;
		const lo = bytes[bi] >>> sh;
		const hi = sh > 2 ? bytes[bi + 1] << (8 - sh) : 0;
		feat[i] = (lo | hi) & 63;
	}
	off += featBytes;

	const thresh = new Float32Array(totalNodes);
	for (let i = 0; i < totalNodes; i++) {
		thresh[i] = f16ToF32(dv.getUint16(off, true));
		off += 2;
	}

	const leaf = new Float32Array(totalLeaves);
	for (let i = 0; i < totalLeaves; i++) {
		leaf[i] = dv.getInt8(off++) * leafScale;
	}

	return {
		numTrees,
		numFeatures,
		threshold,
		baseScore,
		nodeOffsets,
		leafOffsets,
		feat,
		left,
		right,
		thresh,
		leaf,
	};
}

let cachedModel: CompiledBoilerplateModel | null | undefined;

export function getBoilerplateModel(): CompiledBoilerplateModel | null {
	if (cachedModel !== undefined) return cachedModel;
	return (cachedModel = BOILERPLATE_MODEL_B64 ? decodeBoilerplateModel(decodeBase64(BOILERPLATE_MODEL_B64)) : null);
}

export function isBoilerplateModelEnabled(): boolean {
	return (getBoilerplateModel()?.numTrees ?? 0) > 0;
}

export function evalBoilerplateForest(model: CompiledBoilerplateModel, features: Float32Array): number {
	const { numTrees, baseScore, nodeOffsets, leafOffsets, feat, left, right, thresh, leaf } = model;
	let margin = baseScore;
	for (let k = 0; k < numTrees; k++) {
		const nOff = nodeOffsets[k];
		const lOff = leafOffsets[k];
		if (nOff === nodeOffsets[k + 1]) {
			margin += leaf[lOff];
			continue;
		}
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

function computeAttrTokenMask(el: Element, isHeading: boolean): number {
	let mask = 0;
	const rawClass = getClassName(el);
	if (rawClass) {
		mask = tokenizeAttributeIntoMask(rawClass.includes('[') ? rawClass.replace(/\[[^\]]*\]/g, ' ') : rawClass, mask);
	}
	mask = tokenizeAttributeIntoMask(el.getAttribute('role'), mask);
	if (!isHeading) {
		mask = tokenizeAttributeIntoMask(el.id || null, mask);
		for (const attr of EXTRA_TOKEN_ATTRS) mask = tokenizeAttributeIntoMask(el.getAttribute(attr), mask);
	}
	return mask;
}

function isProtectedElementNode(el: Element, tag: string): boolean {
	if (tag === 'PRE' || tag === 'MATH' || tag === 'MJX-CONTAINER') return true;
	if (el.id === 'footnotes') return true;
	if (el.hasAttribute('data-callout') || el.hasAttribute('data-defuddle') || el.hasAttribute('data-mathml')) return true;
	if (/(?:callout|katex|MathJax)/.test(getClassName(el))) return true;
	try {
		if (el.matches(FOOTNOTE_LIST_SELECTORS)) return true;
	} catch {}
	return false;
}

function isDataTableElement(table: Element): boolean {
	if (table.parentElement?.tagName === 'FIGURE' || table.querySelector('pre, code')) return true;
	let multiColRows = 0;
	const checkRow = (row: Element): boolean => {
		let td = 0;
		for (const cell of row.children) {
			if (cell.tagName === 'TH') return true;
			if (cell.tagName === 'TD') td++;
		}
		if (td >= 3) multiColRows++;
		return false;
	};
	for (const child of table.children) {
		const tag = child.tagName;
		if (tag === 'CAPTION' || tag === 'THEAD') return true;
		if (tag === 'TR') { if (checkRow(child)) return true; }
		else if (tag === 'TBODY') {
			for (let r = 0; r < child.children.length && r < 4; r++) {
				if (child.children[r].tagName === 'TR' && checkRow(child.children[r])) return true;
			}
		}
	}
	return multiColRows >= 2;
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
		if (normText.length >= 12 && tv.length >= 12 && (tv.startsWith(normText) || normText.startsWith(tv))) {
			const ratio = Math.min(normText.length, tv.length) / Math.max(normText.length, tv.length);
			if (ratio >= 0.7) return true;
		}
	}
	return false;
}

function collectOutsideTextKeys(mainContent: Element, textCounts: Map<string, number>): void {
	const body = mainContent.ownerDocument?.body;
	if (!body || body === mainContent) return;
	let visited = 0;
	const stack = Array.from(body.children).reverse();
	while (stack.length > 0 && visited < 2500) {
		const el = stack.pop()!;
		const tag = el.tagName.toUpperCase();
		if (el === mainContent || SKIP_TAGS.has(tag) || tag === 'SVG') continue;
		visited++;
		if (el.children.length === 0) {
			const raw = el.textContent;
			if (raw && raw.length <= 160) {
				const key = normalizeText(raw);
				if (key && key.length <= 120) textCounts.set(key, (textCounts.get(key) || 0) + 1);
			}
		} else {
			for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);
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

interface RawBlockRecord {
	el: Element;
	pIdx: number;
	d: number;
	sc: number;
	ec: number;
	tb: number;
	isH: boolean;
	inL: boolean;
	sm: number;
	am: number;
	ss: number;
	sgw: number;
	psw: number;
	nsw: number;
	phc: boolean;
	ps: SubtreeStats | null;
	st: SubtreeStats;
	tk: string;
}

// Bitmask: 1=hash, 2=sameHost, 4=parentPath
export function classifyLinkHref(href: string, pageUrl: URL | null, pageHost: string, pagePath: string): number {
	const trimmed = href.trim();
	if (!trimmed) return 0;
	if (trimmed.startsWith('#')) return 3;
	if (!pageUrl || !pageHost) return 0;
	try {
		const resolved = new URL(trimmed, pageUrl);
		if (resolved.hostname.toLowerCase().replace(/^www\./, '') !== pageHost) return 0;
		const linkPath = resolved.pathname;
		const isHash = Boolean(resolved.hash) && linkPath === pagePath;
		const linkDir = linkPath.replace(/\/[^/]*$/, '/');
		const isParentIndex = /^index\.(html?|php)$/i.test(linkPath.split('/').pop() || '') && pagePath.startsWith(linkDir);
		const parentPrefix = linkPath.endsWith('/') ? linkPath : `${linkPath}/`;
		const isParentPath = linkPath !== '/' && linkPath !== pagePath && (pagePath.startsWith(parentPrefix) || isParentIndex);
		return 2 | (isHash ? 1 : 0) | (isParentPath ? 4 : 0);
	} catch {
		return 0;
	}
}

export function parsePageUrl(url?: string): [URL | null, string, string] {
	if (url) {
		try {
			const parsed = new URL(url);
			return [parsed, parsed.hostname.toLowerCase().replace(/^www\./, ''), parsed.pathname];
		} catch {}
	}
	return [null, '', ''];
}

export function extractBoilerplateBlocks(
	mainContent: Element,
	options: { url?: string; title?: string } = {}
): { blocks: BoilerplateBlock[]; mainWords: number; mainChars: number } {
	const [parsedUrl, pageHost, pagePath] = parsePageUrl(options.url);
	const titleVariants = buildTitleVariants(options.title || '');

	const textCounts = new Map<string, number>();
	collectOutsideTextKeys(mainContent, textCounts);
	for (let i = 0; i < titleVariants.length; i++) {
		textCounts.set(titleVariants[i], (textCounts.get(titleVariants[i]) || 0) + 1);
	}

	const rawBlocks: RawBlockRecord[] = [];
	let runningChars = 0;
	let firstProseStart = -1;
	let lastProseEnd = -1;
	let mainProseWords = 0;

	function walk(
		el: Element,
		depth: number,
		parentBlockIdx: number,
		parentTag: string,
		inLink: boolean,
		inProtected: boolean,
		inDataTable: boolean,
		inProseLeaf: boolean,
		inLandmark: boolean,
		ancMask1: number,
		ancMask2: number,
		sameSigSiblings: number,
		parentStats: SubtreeStats | null
	): SubtreeStats {
		const tag = el.tagName.toUpperCase();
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
				(tag === 'H1' || tag === 'MAIN' || tag === 'ARTICLE' || el.getAttribute('role') === 'main' ? 32 : 0),
			h: null,
			lc: 0,
			plc: 0,
			sn: '',
		};

		if (SKIP_TAGS.has(tag)) {
			return stats;
		}

		const isDataTable = tag === 'TABLE' && isDataTableElement(el);
		const selfProtected = depth > 0 && (isProtectedElementNode(el, tag) || tag === 'CODE' || isDataTable);
		if (selfProtected && tag !== 'CODE') {
			stats.fl |= 8;
		}
		const childInProtected = inProtected || selfProtected;

		const isHeading = HEADING_TAGS.has(tag);
		const role = (el.getAttribute('role') || '').toLowerCase();
		const nextInLandmark = inLandmark || (depth > 0 && (LANDMARK_TAGS.has(tag) || LANDMARK_ROLES.has(role)));
		const nextInDataTable = tag === 'TABLE' ? (inDataTable || isDataTable) : inDataTable;

		let nextInLink = inLink;
		if (tag === 'A') {
			nextInLink = true;
			sc[3] = 1;
			const href = el.getAttribute('href');
			if (href) {
				const info = classifyLinkHref(href, parsedUrl, pageHost, pagePath);
				if (info & 1) sc[4] = 1;
				if (info & 2) sc[5] = 1;
				if (info & 4) stats.fl |= 1;
			}
		}

		// Determine if this element is a candidate block
		const isCandidate = depth > 0 && !childInProtected && (
			CANDIDATE_BLOCK_TAGS.has(tag) ||
			((tag === 'TR' || tag === 'TD') && !inDataTable) ||
			(tag === 'TIME' && !inProseLeaf) ||
			((tag === 'SPAN' || tag === 'A') && !inProseLeaf && !inLink && CONTAINER_TAGS.has(parentTag))
		);

		const selfMask = depth > 0 ? computeAttrTokenMask(el, isHeading) : 0;
		const ancMask = depth > 0 ? (ancMask1 | ancMask2) : 0;

		const startChar = runningChars;
		let myBlockIdx = parentBlockIdx;
		let myRecord: RawBlockRecord | null = null;
		if (isCandidate) {
			myBlockIdx = rawBlocks.length;
			myRecord = {
				el,
				pIdx: parentBlockIdx,
				d: depth,
				sc: startChar,
				ec: startChar,
				tb: TAG_BUCKET_MAP[tag] ?? 9,
				isH: isHeading,
				inL: nextInLandmark,
				sm: selfMask,
				am: ancMask,
				ss: sameSigSiblings,
				sgw: 0,
				psw: 0,
				nsw: 0,
				phc: false,
				ps: parentStats,
				st: stats,
				tk: '',
			};
			rawBlocks.push(myRecord);
		}

		// Precompute sibling tag+class signature counts for element children
		const elChildren = el.children;
		let sigCounts: Map<string, number> | null = null;
		const childSigs: string[] = [];
		if (elChildren && elChildren.length >= 2) {
			sigCounts = new Map<string, number>();
			for (let i = 0; i < elChildren.length; i++) {
				const c = elChildren[i];
				const sig = c.tagName + '|' + getClassName(c).trim();
				childSigs.push(sig);
				sigCounts.set(sig, (sigCounts.get(sig) || 0) + 1);
			}
		}

		const nextInProseLeaf = inProseLeaf || PROSE_LEAF_TAGS.has(tag);
		const childAnc1 = depth > 0 ? selfMask : 0;
		const childAnc2 = depth > 0 ? ancMask1 : 0;

		const childRecords: Array<{ st: SubtreeStats; br: RawBlockRecord | null; hh: boolean }> = [];
		let elChildIdx = 0;

		// Single pass over childNodes (text + element children in document order)
		const nodes = el.childNodes;
		for (let i = 0; i < nodes.length; i++) {
			const child = nodes[i];
			if (child.nodeType === 3) {
				const val = child.nodeValue || '';
				if (!val) continue;
				let inWord = false;
				let prevSpace = sc[1] === 0;
				let localChars = 0;
				for (let j = 0; j < val.length; j++) {
					const code = val.charCodeAt(j);
					if (code <= 32) {
						inWord = false;
						if (!prevSpace) {
							localChars++;
							prevSpace = true;
						}
					} else {
						prevSpace = false;
						localChars++;
						if (isCJK(code)) {
							sc[0]++;
							inWord = false;
						} else if (!inWord) {
							sc[0]++;
							inWord = true;
						}
						if (code >= 48 && code <= 57) {
							sc[9]++;
						} else if (PUNCT_CODES.has(code)) {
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
					if (nextInLink) sc[2] += localChars;
					if (localChars >= 8) {
						if (!(stats.fl & 64) && REVIEW_TEXT_RE.test(val)) stats.fl |= 64;
						if (!(stats.fl & 128) && UPSELL_TEXT_RE.test(val)) stats.fl |= 128;
					}
					if (stats.sn !== null) {
						if (stats.sn.length + val.length <= 220) {
							stats.sn += val;
						} else {
							stats.sn = null;
						}
					}
				}
			} else if (child.nodeType === 1) {
				const childEl = child as Element;
				const sibSame = sigCounts ? (sigCounts.get(childSigs[elChildIdx]) || 1) - 1 : 0;
				elChildIdx++;
				const beforeLen = rawBlocks.length;
				const cStats = walk(
					childEl,
					depth + 1,
					myBlockIdx,
					tag,
					nextInLink,
					childInProtected,
					nextInDataTable,
					nextInProseLeaf,
					nextInLandmark,
					childAnc1,
					childAnc2,
					sibSame,
					stats
				);
				const cc = cStats.c;
				const childBlockRec = rawBlocks.length > beforeLen && rawBlocks[beforeLen].el === childEl ? rawBlocks[beforeLen] : null;
				childRecords.push({
					st: cStats,
					br: childBlockRec,
					hh: HEADING_TAGS.has(childEl.tagName) || (cc[12] > 0 && cc[0] <= 25),
				});

				for (let k = 0; k < 17; k++) sc[k] += cc[k];
				if (nextInLink) sc[2] += cc[1] - cc[2];
				stats.fl |= cStats.fl | (childBlockRec !== null ? 16 : 0);
				if (stats.h === null && cStats.h !== null) {
					stats.h = cStats.h;
				}
				if (cStats.lc !== 0) {
					stats.plc = cStats.plc || stats.lc;
					stats.lc = cStats.lc;
				}
				if (stats.sn !== null) {
					if (cStats.sn !== null && stats.sn.length + cStats.sn.length + 1 <= 220) {
						if (stats.sn.length > 0 && cStats.sn.length > 0) stats.sn += ' ';
						stats.sn += cStats.sn;
					} else {
						stats.sn = null;
					}
				}
			}
		}

		// Wire prev/next sibling stats and same-signature sibling group word totals
		const sigGroupWords = sigCounts ? new Map<string, number>() : null;
		if (sigGroupWords) {
			for (let i = 0; i < childRecords.length; i++) {
				const sig = childSigs[i];
				if ((sigCounts!.get(sig) || 0) >= 3) {
					sigGroupWords.set(sig, (sigGroupWords.get(sig) || 0) + childRecords[i].st.c[0]);
				}
			}
		}
		for (let i = 0; i < childRecords.length; i++) {
			const rec = childRecords[i].br;
			if (!rec) continue;
			if (sigGroupWords) {
				rec.sgw = sigGroupWords.get(childSigs[i]) || 0;
			}
			if (i > 0) {
				const prev = childRecords[i - 1];
				rec.psw = prev.st.c[0];
				rec.phc = prev.hh || prev.st.lc === 58; // ':'
			}
			if (i + 1 < childRecords.length) {
				rec.nsw = childRecords[i + 1].st.c[0];
			}
		}

		if (isHeading && stats.h === null && sc[0] >= 1 && sc[0] <= 15 && stats.sn) {
			stats.h = normalizeText(stats.sn);
		}

		if (myRecord) {
			myRecord.ec = runningChars;
			// Track text repetition for short blocks (1..20 words)
			if (sc[0] >= 1 && sc[0] <= 20 && stats.sn) {
				const key = normalizeText(stats.sn);
				if (key.length > 0 && key.length <= 120) {
					myRecord.tk = key;
					if (!(stats.fl & 16)) {
						textCounts.set(key, (textCounts.get(key) || 0) + 1);
					}
				}
			}
			// Detect substantial prose leaf blocks for before_first_prose / after_last_prose / main_prose_ratio
			if (!(stats.fl & 16) && !nextInLandmark) {
				const linkRatio = sc[2] / Math.max(1, sc[1]);
				const isProse =
					(tag === 'P' && sc[0] >= 10 && sc[8] >= 1 && linkRatio < 0.5) ||
					(tag === 'P' && sc[0] >= 15 && linkRatio < 0.5) ||
					(sc[0] >= 20 && sc[8] >= 1 && linkRatio < 0.4);
				if (isProse) {
					mainProseWords += sc[0];
					if (firstProseStart === -1) firstProseStart = startChar;
					if (runningChars > lastProseEnd) lastProseEnd = runningChars;
				}
			}
		}

		return stats;
	}

	const rootStats = walk(mainContent, 0, -1, '', false, false, false, false, false, 0, 0, 0, null);
	const mainWords = rootStats.c[0];
	const mainChars = Math.max(1, runningChars);
	const totalBlocks = Math.max(1, rawBlocks.length);
	const mainProseRatio = Math.min(1, mainProseWords / Math.max(1, mainWords));

	const isListingPage = rawBlocks.filter(
		rb => rb.el.tagName === 'ARTICLE' && !rb.inL && ((rb.sm | rb.am) & CLUTTER_TOKEN_MASK) === 0
	).length >= 3;

	// Build final feature vectors in one linear pass over rawBlocks
	const blocks: BoilerplateBlock[] = [];
	const idxRemap = new Int32Array(rawBlocks.length).fill(-1);

	for (let i = 0; i < rawBlocks.length; i++) {
		const r = rawBlocks[i];
		const st = r.st;
		const c = st.c;
		// Skip completely empty elements (no words, images, forms, buttons, or inputs)
		const noForm = c[14] + c[15] + c[16] === 0;
		if (noForm && c[0] + c[11] === 0) {
			continue;
		}

		const newIdx = blocks.length;
		idxRemap[i] = newIdx;
		const mappedParent = r.pIdx >= 0 ? idxRemap[r.pIdx] : -1;

		const charsDenom = Math.max(1, c[1]);
		const wordsDenom = Math.max(1, c[0]);
		const linkDenom = Math.max(1, c[3]);
		const subBlockDenom = Math.max(1, c[10] + c[13] + c[12]);
		const endsSentence = SENTENCE_END_CODES.has(st.lc) || (CLOSING_QUOTE_CODES.has(st.lc) && SENTENCE_END_CODES.has(st.plc)) ? 1 : 0;
		const matchesTitle = r.tk ? (textMatchesTitle(r.tk, titleVariants) ? 1 : 0) : 0;
		const repeatCount = r.tk ? Math.max(0, (textCounts.get(r.tk) || 0) - 1) : 0;
		const parentLinkRatio = r.ps ? r.ps.c[2] / Math.max(1, r.ps.c[1]) : 0;
		const beforeProse = firstProseStart !== -1 && r.ec <= firstProseStart;
		const afterProse = lastProseEnd !== -1 && r.sc >= lastProseEnd;
		const tag = r.el.tagName;
		const noClutter = !r.inL && ((r.sm | r.am) & CLUTTER_TOKEN_MASK) === 0;
		const isHeadingAnchorWrapper =
			!r.isH && c[12] === 1 && c[10] === 0 && c[13] === 0 && c[0] <= 15 &&
			(tag === 'A' ? (r.el.getAttribute('href') || '').startsWith('#') : Boolean(r.el.closest('a[href^="#"]')));
		const isPureHeading = r.isH || isHeadingAnchorWrapper;
		const isProtectedMedia =
			c[11] > 0 && noClutter && c[12] === 0 && c[14] === 0 && c[16] === 0 &&
			(tag === 'FIGURE' || (!afterProse && (!beforeProse || (c[3] === 0 && c[0] === 0)) && c[10] === 0 && c[0] <= 25 && c[3] <= c[11] * 2));
		const isProtectedHeading =
			isPureHeading && !r.inL &&
			((r.sm & (CLUTTER_TOKEN_MASK & ~(1 << 1))) === 0) &&
			r.nsw >= 8 &&
			!(r.tk && BOILERPLATE_HEADING_RE.test(r.tk));
		const pTag = r.el.parentElement?.tagName;
		const isProtectedListItem =
			tag === 'LI' && !r.inL && (r.sm & CLUTTER_TOKEN_MASK) === 0 &&
			(pTag === 'UL' || pTag === 'OL');
		const prevEl = r.el.previousElementSibling;
		const nextEl = r.el.nextElementSibling;
		const isProtectedNestedList =
			(tag === 'UL' || tag === 'OL') && !beforeProse && !afterProse && noClutter &&
			(pTag === 'LI' || (
				Boolean(prevEl && nextEl && HEADING_TAGS.has(prevEl.tagName) && HEADING_TAGS.has(nextEl.tagName)) &&
				!BOILERPLATE_HEADING_RE.test(normalizeText(prevEl!.textContent || ''))
			));
		const isProtectedBibList =
			tag === 'OL' && noClutter && c[13] >= 2 && c[2] / charsDenom < 0.5 && c[8] >= c[13];
		const isProtectedMidInline =
			(tag === 'A' || tag === 'SPAN') && !beforeProse && !afterProse && noClutter;
		const isProtectedQuote =
			tag === 'BLOCKQUOTE' && !beforeProse && !afterProse && !r.inL &&
			((r.sm | r.am) & (CLUTTER_TOKEN_MASK & ~(1 << 3))) === 0;
		const closestArticle = tag === 'ARTICLE' ? r.el : r.el.closest('article');
		const isProtectedCard =
			isListingPage && noClutter && Boolean(closestArticle && closestArticle !== mainContent && mainContent.contains(closestArticle));
		const hasBpHeading = Boolean(st.h && (BOILERPLATE_HEADING_RE.test(st.h) || UPSELL_TEXT_RE.test(st.h) || REVIEW_TEXT_RE.test(st.h)));
		const isReviewContainer = REVIEW_CONTAINER_RE.test(`${r.el.id || ''} ${getClassName(r.el)}`);
		const isDominantWrapper =
			mainWords >= 40 && c[0] >= mainWords / 2 && !r.inL &&
			(r.sm & ((1 << 0) | (1 << 1) | (1 << 5))) === 0 &&
			!isReviewContainer &&
			!(hasBpHeading && c[0] < mainWords * 0.85);

		const isCleanParaWrapper =
			tag === 'DIV' && !beforeProse && !afterProse && noClutter && !isReviewContainer && !hasBpHeading &&
			c[10] === 1 && noForm &&
			r.el.children.length === 1 && r.el.children[0].tagName === 'P' &&
			(r.el.textContent || '').trim() === (r.el.children[0].textContent || '').trim();
		const isClosingLinks =
			tag === 'P' && afterProse && !r.inL && ((r.sm | r.am) & 0x5ff) === 0 &&
			c[3] >= 2 && c[0] <= 25 && noForm &&
			prevEl?.tagName === 'P' && r.psw >= 10;

		const isProtected =
			Boolean(st.fl & 8) ||
			isDominantWrapper ||
			(tag === 'FORM' && Boolean(st.fl & 32)) ||
			(r.isH && matchesTitle === 1 && !r.inL) ||
			(Boolean(st.fl & 4) && noClutter && c[14] === 0) ||
			isProtectedMedia ||
			isProtectedHeading ||
			isProtectedListItem ||
			isProtectedNestedList ||
			isProtectedBibList ||
			isProtectedMidInline ||
			isProtectedQuote ||
			isProtectedCard ||
			isCleanParaWrapper ||
			isClosingLinks;

		const mainWordsDenom = Math.max(1, mainWords);
		const selfSigShare = r.sgw / mainWordsDenom;
		const ancReview = mappedParent >= 0 && blocks[mappedParent].features[54] > 0;
		const parentAncSig = mappedParent >= 0 && blocks[mappedParent].words <= 120 && blocks[mappedParent].features[39] === 0
			? blocks[mappedParent].features[57]
			: 0;
		const f = new Float32Array(NUM_BOILERPLATE_FEATURES);
		f.set([
			c[0], c[1], c[2] / charsDenom, c[3] / wordsDenom, c[3],
			c[6] / wordsDenom, c[7] / wordsDenom, c[8] / wordsDenom, endsSentence, c[9] / charsDenom,
			c[4] / linkDenom, c[5] / linkDenom, c[0] <= 10 && (st.fl & 1) ? 1 : 0,
			c[10], c[11], c[12], c[13], c[14], c[15], c[16], c[0] / subBlockDenom, (st.fl & 16) ? 0 : 1,
			r.d, r.sc / mainChars, r.ec / mainChars, i / totalBlocks, c[0] / mainWordsDenom,
			mainWords, beforeProse ? 1 : 0, afterProse ? 1 : 0,
			r.ss, repeatCount, matchesTitle, (st.fl & 2) && c[0] <= 15 ? 1 : 0,
			r.psw, r.nsw, r.phc ? 1 : 0, parentLinkRatio, r.tb, r.inL ? 1 : 0,
		]);
		for (let g = 0; g < 10; g++) {
			const bit = 1 << g;
			f[40 + g] = (r.sm & bit) ? 2 : (r.am & bit) ? 1 : 0;
		}
		f.set([
			selfSigShare, mainProseRatio,
			(r.sm & (1 << 10)) ? 2 : (r.am & (1 << 10)) ? 1 : 0,
			hasBpHeading ? 1 : 0,
			isReviewContainer ? 2 : ancReview ? 1 : 0,
			(st.fl & 64) ? 1 : 0,
			(st.fl & 128) && c[0] < mainWords * 0.85 ? 1 : 0,
			Math.max(selfSigShare, parentAncSig),
		], 50);

		blocks.push({
			el: r.el,
			index: newIdx,
			parentIndex: mappedParent,
			isLeaf: !(st.fl & 16),
			protected: isProtected,
			protectDescendants: isProtectedMedia || isProtectedHeading,
			words: c[0],
			imgCount: c[11],
			features: f,
		});
	}

	// Ensure clean wrapper containers of large listing-card grids (>= 5 sibling <article>s) aren't dropped above them
	if (isListingPage) {
		for (let i = blocks.length - 1; i >= 0; i--) {
			const b = blocks[i];
			if (b.protected && b.el.tagName === 'ARTICLE' && b.features[30] >= 4) {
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

export function removeBoilerplate(mainContent: Element, options: BoilerplateOptions = {}): number {
	const model = options.model !== undefined ? options.model : getBoilerplateModel();
	if (!model || model.numTrees === 0) {
		return 0;
	}

	const startTime = Date.now();
	const { blocks } = extractBoilerplateBlocks(mainContent, {
		url: options.url,
		title: options.title,
	});
	if (blocks.length === 0) return 0;

	const dropped = new Uint8Array(blocks.length);
	const keptSubtree = new Uint8Array(blocks.length);
	const scores = new Float32Array(blocks.length);
	const threshold = model.threshold;

	const isKeptAtomicBlock = (block: BoilerplateBlock): boolean => {
		if (block.el.tagName === 'BLOCKQUOTE') return true;
		const f = block.features;
		return (
			f[30] >= 3 && f[50] >= 0.3 && f[51] < 0.35 && block.words <= 80 &&
			f[39] + f[40] + f[41] + f[43] + f[44] + f[45] + f[53] === 0
		);
	};

	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i];
		if (block.parentIndex >= 0 && dropped[block.parentIndex]) {
			dropped[i] = 1;
			continue;
		}
		if (block.parentIndex >= 0 && keptSubtree[block.parentIndex]) {
			keptSubtree[i] = 1;
			continue;
		}
		if (block.protectDescendants) {
			keptSubtree[i] = 1;
		}
		if (block.protected) {
			if (isKeptAtomicBlock(block)) keptSubtree[i] = 1;
			continue;
		}
		const score = evalBoilerplateForest(model, block.features);
		scores[i] = score;
		if (score < threshold) {
			dropped[i] = 1;
		} else if (isKeptAtomicBlock(block)) {
			keptSubtree[i] = 1;
		}
	}

	const setSubtree = (idx: number, val: number) => {
		dropped[idx] = val;
		for (let k = idx + 1; k < blocks.length && blocks[k].parentIndex >= idx; k++) dropped[k] = val;
	};
	const prevKeptLeaf = (idx: number): BoilerplateBlock | null => {
		for (let j = idx - 1; j >= 0; j--) {
			if (!dropped[j] && blocks[j].isLeaf && blocks[j].words > 0) return blocks[j];
		}
		return null;
	};

	// Drop a linked heading inside a partial card whose link repeats the preceding paragraph
	for (let i = 0; i < blocks.length; i++) {
		const b = blocks[i];
		if (dropped[i] || b.protected || b.parentIndex < 0) continue;
		const tag = b.el.tagName;
		const f = b.features;
		const isLinkedHeading =
			(HEADING_TAGS.has(tag) && f[2] >= 0.95 && f[4] === 1) ||
			(tag === 'A' && f[15] === 1 && f[13] + f[14] + f[16] === 0);
		if (!isLinkedHeading) continue;
		const href = (tag === 'A' ? b.el : b.el.querySelector('a[href]'))?.getAttribute('href');
		if (!href || href.startsWith('#')) continue;
		let cardIdx = b.parentIndex;
		if (blocks[cardIdx].protected || blocks[cardIdx].words > 150) continue;
		for (let p = blocks[cardIdx].parentIndex; p >= 0 && !blocks[p].protected && blocks[p].words <= 150; p = blocks[cardIdx].parentIndex) {
			cardIdx = p;
		}
		let cardDropped = false;
		for (let k = cardIdx + 1; k < blocks.length && blocks[k].parentIndex >= cardIdx; k++) {
			if (dropped[k] && blocks[k].words > 0) {
				cardDropped = true;
				break;
			}
		}
		if (!cardDropped) continue;
		const prev = prevKeptLeaf(i);
		if (prev?.el.tagName === 'P') {
			for (const a of prev.el.querySelectorAll('a[href]')) {
				if (a.getAttribute('href') === href) {
					setSubtree(i, 1);
					break;
				}
			}
		}
	}

	// Rescue unlinked media-only blocks whose nearest kept leaf neighbors on both sides are prose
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
				if (HEADING_TAGS.has(blocks[j].el.tagName)) continue;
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
		if (options.debug && options.debugRemovals) {
			options.debugRemovals.push({
				step: 'boilerplateModel',
				reason: `score: ${scores[i].toFixed(3)}`,
				text: textPreview(block.el),
			});
		}
		block.el.remove();
	}

	logDebug(Boolean(options.debug), 'Boilerplate model removals:', {
		removed,
		candidates: blocks.length,
		processingTime: `${(Date.now() - startTime).toFixed(2)}ms`,
	});

	return removed;
}
