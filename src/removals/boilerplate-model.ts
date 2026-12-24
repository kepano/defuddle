import { FOOTNOTE_LIST_SELECTORS } from '../constants';
import { DebugRemoval } from '../types';
import { normalizeText, textPreview, logDebug } from '../utils';
import { getClassName } from '../utils/dom';
import { BOILERPLATE_MODEL_B64 } from './boilerplate-model-data';

export const BOILERPLATE_FEATURE_NAMES = [
	// Text & density (10)
	'words',
	'chars',
	'link_text_ratio',
	'links_per_word',
	'link_count',
	'punct_per_word',
	'comma_per_word',
	'sentence_ends_per_word',
	'ends_sentence',
	'digit_ratio',
	// Link structure (3)
	'hash_link_ratio',
	'same_host_link_ratio',
	'parent_path_link',
	// Subtree element counts (9)
	'p_count',
	'img_count',
	'h_count',
	'li_count',
	'form_count',
	'button_count',
	'input_count',
	'words_per_block',
	'is_leaf_block',
	// Position, depth & share inside mainContent (8)
	'depth',
	'pos_char_ratio',
	'end_char_ratio',
	'pos_order_ratio',
	'word_share',
	'main_total_words',
	'before_first_prose',
	'after_last_prose',
	// Sibling, repetition & local context (8)
	'same_sig_siblings',
	'text_repeat_count',
	'matches_title',
	'has_time',
	'prev_sibling_words',
	'next_sibling_words',
	'prev_is_heading_or_colon',
	'parent_link_ratio',
	// Semantic tag & landmark (2)
	'tag_bucket',
	'in_landmark',
	// Coarse class/id/role token flags: 0=none, 1=ancestor, 2=self (10)
	'tok_ad',
	'tok_nav',
	'tok_related',
	'tok_social',
	'tok_comment',
	'tok_newsletter',
	'tok_author',
	'tok_breadcrumb',
	'tok_tag',
	'tok_content',
] as const;

export const NUM_BOILERPLATE_FEATURES = BOILERPLATE_FEATURE_NAMES.length;

const MAGIC = 0x424d4644; // 'DFMB' little-endian
const MODEL_VERSION = 1;

export interface CompiledBoilerplateModel {
	numTrees: number;
	numFeatures: number;
	threshold: number;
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

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const MEDIA_TAGS = new Set(['IMG', 'PICTURE', 'VIDEO', 'SVG']);
const INPUT_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const PROSE_LEAF_TAGS = new Set(['P', 'LI', 'TD', 'TH', 'BLOCKQUOTE', 'FIGCAPTION', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const CONTAINER_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'NAV']);
const CANDIDATE_BLOCK_TAGS = new Set([
	'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'NAV',
	'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
	'UL', 'OL', 'LI', 'DL', 'DT', 'DD',
	'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION',
	'TABLE', 'FORM', 'FIELDSET', 'DETAILS', 'ADDRESS',
]);
const LANDMARK_TAGS = new Set(['ASIDE', 'NAV', 'HEADER', 'FOOTER']);
const LANDMARK_ROLES = new Set(['complementary', 'navigation', 'banner', 'contentinfo']);
const MATH_CLASSES = ['katex', 'MathJax', 'MathJax_Display', 'MathJax_SVG'];
const CLUTTER_TOKEN_MASK = 0xff; // bits 0..7: ad, nav, related, social, comment, newsletter, author, breadcrumb
const BOILERPLATE_HEADING_RE = /^(?:related(?:\s+(?:stories|articles|posts|reading|news|links|content))?|more\s+(?:news|stories|articles|posts|from\b.*)|recommended|read\s+(?:more|next)|further\s+reading|about\s+the\s+author|editorial\s+contact|subscribe|newsletter|leave\s+a\s+(?:comment|reply)|jump\s+to|table\s+of\s+contents|contents|latest\s+on\b.*|top\s+comment\b.*|see\s+also|share\b.*|tags?|categories)$/i;

const TAG_BUCKET_MAP: Record<string, number> = {
	P: 0,
	H1: 1, H2: 1,
	H3: 2, H4: 2, H5: 2, H6: 2,
	UL: 3, OL: 3, DL: 3,
	LI: 4, DT: 4, DD: 4,
	BLOCKQUOTE: 5, FIGURE: 5, FIGCAPTION: 5,
	TABLE: 6, TR: 6, TD: 6,
	DIV: 7, SECTION: 7, ARTICLE: 7, MAIN: 7,
	ASIDE: 8, HEADER: 8, FOOTER: 8, NAV: 8,
};

const TOKEN_GROUPS: readonly (readonly string[])[] = [
	// 0: tok_ad
	['ad', 'ads', 'advert', 'advertisement', 'advertising', 'sponsor', 'sponsored', 'promo', 'promotion', 'promotional', 'banner', 'commercial', 'affiliate'],
	// 1: tok_nav
	['nav', 'navbar', 'navigation', 'menu', 'menubar', 'submenu', 'dropdown', 'toolbar', 'topbar', 'header', 'footer', 'sidebar', 'rail', 'toc', 'pagination', 'pager', 'skip'],
	// 2: tok_related
	['related', 'recommend', 'recommended', 'recommendations', 'trending', 'popular', 'more', 'suggested', 'recirc', 'further', 'readnext', 'upnext', 'outbrain', 'taboola', 'card', 'cards', 'teaser', 'tile', 'tiles'],
	// 3: tok_social
	['share', 'sharing', 'social', 'follow', 'tweet', 'facebook', 'twitter', 'linkedin', 'bookmark', 'like', 'reactions', 'emoji'],
	// 4: tok_comment
	['comment', 'comments', 'reply', 'replies', 'disqus', 'respond', 'responses', 'discussion', 'feedback'],
	// 5: tok_newsletter
	['newsletter', 'subscribe', 'subscription', 'signup', 'signin', 'login', 'cta', 'paywall', 'cookie', 'consent', 'modal', 'popup', 'overlay', 'upsell', 'donate'],
	// 6: tok_author
	['author', 'byline', 'bio', 'minibio', 'avatar', 'meta', 'metadata', 'dateline', 'date', 'timestamp', 'published', 'updated', 'readtime', 'reading', 'eyebrow', 'kicker', 'subtitle', 'hero', 'info', 'infoline'],
	// 7: tok_breadcrumb
	['breadcrumb', 'breadcrumbs', 'crumb', 'crumbs', 'bcrumb', 'backlink', 'backlinks'],
	// 8: tok_tag
	['tag', 'tags', 'category', 'categories', 'topic', 'topics', 'taxonomy', 'label', 'labels', 'badge', 'badges', 'pill'],
	// 9: tok_content
	['content', 'article', 'post', 'entry', 'body', 'main', 'story', 'prose', 'markdown', 'text', 'editorial', 'docs', 'documentation', 'figure', 'caption', 'gallery'],
];

const TOKEN_BIT_MAP = new Map<string, number>();
for (let g = 0; g < TOKEN_GROUPS.length; g++) {
	const bit = 1 << g;
	for (const tok of TOKEN_GROUPS[g]) {
		TOKEN_BIT_MAP.set(tok, (TOKEN_BIT_MAP.get(tok) || 0) | bit);
	}
}

const ASCII_PUNCT = new Uint8Array(128);
for (const c of [33, 34, 35, 37, 38, 39, 40, 41, 42, 44, 45, 46, 47, 58, 59, 63, 64, 91, 92, 93, 95, 123, 125]) {
	ASCII_PUNCT[c] = 1;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(b64: string): Uint8Array {
	const clean = b64.replace(/\s+/g, '');
	if (!clean) return new Uint8Array(0);
	if (typeof atob === 'function') {
		const bin = atob(clean);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	}
	const lut = new Int16Array(128).fill(-1);
	for (let i = 0; i < BASE64_CHARS.length; i++) lut[BASE64_CHARS.charCodeAt(i)] = i;
	const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
	const out = new Uint8Array((clean.length * 3) / 4 - pad);
	let o = 0;
	for (let i = 0; i < clean.length; i += 4) {
		const a = lut[clean.charCodeAt(i)] & 63;
		const b = lut[clean.charCodeAt(i + 1)] & 63;
		const c = i + 2 < clean.length && clean[i + 2] !== '=' ? lut[clean.charCodeAt(i + 2)] & 63 : 0;
		const d = i + 3 < clean.length && clean[i + 3] !== '=' ? lut[clean.charCodeAt(i + 3)] & 63 : 0;
		const n = (a << 18) | (b << 12) | (c << 6) | d;
		if (o < out.length) out[o++] = (n >> 16) & 255;
		if (o < out.length) out[o++] = (n >> 8) & 255;
		if (o < out.length) out[o++] = n & 255;
	}
	return out;
}

export function decodeBoilerplateModel(bytes: Uint8Array): CompiledBoilerplateModel {
	if (bytes.byteLength < 24) {
		throw new Error('Boilerplate model binary too short');
	}
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (dv.getUint32(0, true) !== MAGIC) {
		throw new Error('Invalid boilerplate model magic');
	}
	const version = dv.getUint8(4);
	if (version !== MODEL_VERSION) {
		throw new Error(`Unsupported boilerplate model version: ${version}`);
	}
	const numTrees = dv.getUint16(6, true);
	const numFeatures = dv.getUint16(8, true);
	const threshold = dv.getFloat32(12, true);
	const totalNodes = dv.getUint32(16, true);
	const totalLeaves = dv.getUint32(20, true);

	let off = 24;
	const nodeOffsets = new Int32Array(numTrees + 1);
	let nSum = 0;
	for (let k = 0; k < numTrees; k++) {
		nodeOffsets[k] = nSum;
		nSum += bytes[off++];
	}
	nodeOffsets[numTrees] = nSum;

	const leafOffsets = new Int32Array(numTrees + 1);
	let lSum = 0;
	for (let k = 0; k < numTrees; k++) {
		leafOffsets[k] = lSum;
		lSum += bytes[off++];
	}
	leafOffsets[numTrees] = lSum;

	const feat = bytes.slice(off, off + totalNodes);
	off += totalNodes;

	const left = new Int8Array(totalNodes);
	for (let i = 0; i < totalNodes; i++) {
		const v = bytes[off++];
		left[i] = v < 128 ? v : v - 256;
	}
	const right = new Int8Array(totalNodes);
	for (let i = 0; i < totalNodes; i++) {
		const v = bytes[off++];
		right[i] = v < 128 ? v : v - 256;
	}

	// Align to 4-byte boundary for Float32 arrays
	const rem = off & 3;
	if (rem) off += 4 - rem;

	const thresh = new Float32Array(totalNodes);
	for (let i = 0; i < totalNodes; i++) {
		thresh[i] = dv.getFloat32(off, true);
		off += 4;
	}
	const leaf = new Float32Array(totalLeaves);
	for (let i = 0; i < totalLeaves; i++) {
		leaf[i] = dv.getFloat32(off, true);
		off += 4;
	}

	return {
		numTrees,
		numFeatures,
		threshold,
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
	if (!BOILERPLATE_MODEL_B64) {
		cachedModel = null;
		return null;
	}
	cachedModel = decodeBoilerplateModel(decodeBase64(BOILERPLATE_MODEL_B64));
	return cachedModel;
}

export function isBoilerplateModelEnabled(): boolean {
	const model = getBoilerplateModel();
	return model !== null && model.numTrees > 0;
}

export function evalBoilerplateForest(model: CompiledBoilerplateModel, features: Float32Array): number {
	const { numTrees, nodeOffsets, leafOffsets, feat, left, right, thresh, leaf } = model;
	let margin = 0;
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
	if (margin >= 0) {
		return 1 / (1 + Math.exp(-margin));
	}
	const e = Math.exp(margin);
	return e / (1 + e);
}

function isCJK(code: number): boolean {
	return (
		(code >= 0x3040 && code <= 0x309f) ||
		(code >= 0x30a0 && code <= 0x30ff) ||
		(code >= 0x3400 && code <= 0x4dbf) ||
		(code >= 0x4e00 && code <= 0x9fff) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xac00 && code <= 0xd7af)
	);
}

function isSentenceEndChar(code: number): boolean {
	return code === 46 || code === 33 || code === 63 || code === 0x3002 || code === 0xff01 || code === 0xff1f || code === 0x2026;
}

function isClosingQuoteOrParen(code: number): boolean {
	return code === 34 || code === 39 || code === 41 || code === 93 || code === 0x201d || code === 0x2019 || code === 0x300d || code === 0x300f;
}

function tokenizeAttributeIntoMask(str: string | null, mask: number): number {
	if (!str) return mask;
	const len = str.length;
	let start = -1;
	for (let i = 0; i <= len; i++) {
		const c = i < len ? str.charCodeAt(i) : 0;
		const isAlnum = (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57);
		if (isAlnum) {
			if (start === -1) start = i;
		} else if (start !== -1) {
			const tokLen = i - start;
			if (tokLen >= 2 && tokLen <= 20) {
				const bit = TOKEN_BIT_MAP.get(str.slice(start, i).toLowerCase());
				if (bit) mask |= bit;
			}
			start = -1;
		}
	}
	return mask;
}

function computeAttrTokenMask(el: Element, isHeading: boolean): number {
	let mask = 0;
	const rawClass = getClassName(el);
	if (rawClass) {
		const cleanClass = rawClass.indexOf('[') !== -1 ? rawClass.replace(/\[[^\]]*\]/g, ' ') : rawClass;
		mask = tokenizeAttributeIntoMask(cleanClass, mask);
	}
	mask = tokenizeAttributeIntoMask(el.getAttribute('role'), mask);
	if (!isHeading) {
		mask = tokenizeAttributeIntoMask(el.id || null, mask);
		mask = tokenizeAttributeIntoMask(el.getAttribute('data-component'), mask);
		mask = tokenizeAttributeIntoMask(el.getAttribute('data-testid'), mask);
		mask = tokenizeAttributeIntoMask(el.getAttribute('data-test'), mask);
		mask = tokenizeAttributeIntoMask(el.getAttribute('data-test-id'), mask);
		mask = tokenizeAttributeIntoMask(el.getAttribute('data-block'), mask);
	}
	return mask;
}

function isProtectedElementNode(el: Element, tag: string): boolean {
	if (tag === 'PRE' || tag === 'MATH' || tag === 'MJX-CONTAINER') return true;
	if (el.id === 'footnotes') return true;
	if (el.hasAttribute('data-callout') || el.hasAttribute('data-defuddle') || el.hasAttribute('data-mathml')) return true;
	const cls = getClassName(el);
	if (cls) {
		if (cls.includes('callout')) return true;
		for (let i = 0; i < MATH_CLASSES.length; i++) {
			if (cls.includes(MATH_CLASSES[i])) return true;
		}
	}
	try {
		if (el.matches(FOOTNOTE_LIST_SELECTORS)) return true;
	} catch {}
	return false;
}

function isDataTableElement(table: Element): boolean {
	if (table.parentElement?.tagName === 'FIGURE') return true;
	if (table.querySelector('pre, code')) return true;
	// Check for caption, thead, th, or multi-column data rows (>=2 rows with >=3 cells)
	let multiColRows = 0;
	const checkRow = (row: Element): boolean => {
		const cells = row.children;
		let tdCount = 0;
		for (let j = 0; j < cells.length; j++) {
			const ct = cells[j].tagName;
			if (ct === 'TH') return true;
			if (ct === 'TD') tdCount++;
		}
		if (tdCount >= 3) multiColRows++;
		return false;
	};
	const children = table.children;
	for (let i = 0; i < children.length; i++) {
		const child = children[i];
		const tag = child.tagName;
		if (tag === 'CAPTION' || tag === 'THEAD') return true;
		if (tag === 'TR') {
			if (checkRow(child)) return true;
		} else if (tag === 'TBODY') {
			const rows = child.children;
			for (let r = 0; r < rows.length && r < 4; r++) {
				if (rows[r].tagName === 'TR' && checkRow(rows[r])) return true;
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
	const parts = title.split(/\s+(?:\||—|–|-|::)\s+/);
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
	const MAX_VISITED = 2500;
	const stack: Element[] = [];
	for (let i = body.children.length - 1; i >= 0; i--) {
		stack.push(body.children[i]);
	}
	while (stack.length > 0 && visited < MAX_VISITED) {
		const el = stack.pop()!;
		if (el === mainContent) continue;
		const tag = el.tagName;
		if (SKIP_TAGS.has(tag) || tag === 'SVG') continue;
		visited++;

		const children = el.children;
		if (children.length === 0) {
			const raw = el.textContent;
			if (raw && raw.length > 0 && raw.length <= 160) {
				const key = normalizeText(raw);
				if (key.length > 0 && key.length <= 120) {
					textCounts.set(key, (textCounts.get(key) || 0) + 1);
				}
			}
		} else {
			for (let i = children.length - 1; i >= 0; i--) {
				stack.push(children[i]);
			}
		}
	}
}

interface SubtreeStats {
	words: number;
	chars: number;
	linkChars: number;
	linkCount: number;
	hashLinkCount: number;
	sameHostLinkCount: number;
	hasParentPathLink: boolean;
	punctCount: number;
	commaCount: number;
	sentenceEndCount: number;
	digitChars: number;
	pCount: number;
	imgCount: number;
	hCount: number;
	liCount: number;
	formCount: number;
	buttonCount: number;
	inputCount: number;
	hasTime: boolean;
	hasCode: boolean;
	hasProtected: boolean;
	hasCandidateDescendant: boolean;
	hasFormArticleDescendant: boolean;
	lastCode: number;
	prevLastCode: number;
	snippet: string | null; // short raw text up to 200 chars for text_repeat / title match
}

interface RawBlockRecord {
	el: Element;
	index: number;
	parentIndex: number;
	depth: number;
	startChar: number;
	endChar: number;
	tagBucket: number;
	isHeading: boolean;
	inLandmark: boolean;
	selfMask: number;
	ancMask: number;
	sameSigSiblings: number;
	prevSiblingWords: number;
	nextSiblingWords: number;
	prevIsHeadingOrColon: boolean;
	parentElStats: SubtreeStats | null;
	stats: SubtreeStats;
	textKey: string;
}

export function extractBoilerplateBlocks(
	mainContent: Element,
	options: { url?: string; title?: string } = {}
): { blocks: BoilerplateBlock[]; mainWords: number; mainChars: number } {
	let parsedUrl: URL | null = null;
	let pageHost = '';
	let pagePath = '';
	if (options.url) {
		try {
			parsedUrl = new URL(options.url);
			pageHost = parsedUrl.hostname.toLowerCase().replace(/^www\./, '');
			pagePath = parsedUrl.pathname;
		} catch {}
	}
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

	function classifyLinkHref(href: string): { isHash: boolean; isSameHost: boolean; isParentPath: boolean } {
		const trimmed = href.trim();
		if (!trimmed) return { isHash: false, isSameHost: false, isParentPath: false };
		if (trimmed.startsWith('#')) {
			return { isHash: true, isSameHost: true, isParentPath: false };
		}
		if (!parsedUrl || !pageHost) {
			return { isHash: false, isSameHost: false, isParentPath: false };
		}
		try {
			const resolved = new URL(trimmed, parsedUrl);
			const host = resolved.hostname.toLowerCase().replace(/^www\./, '');
			if (host !== pageHost) {
				return { isHash: false, isSameHost: false, isParentPath: false };
			}
			const isHash = Boolean(resolved.hash) && resolved.pathname === pagePath;
			const linkPath = resolved.pathname;
			const linkDir = linkPath.replace(/\/[^/]*$/, '/');
			const isParentIndex = /^index\.(html?|php)$/i.test(linkPath.split('/').pop() || '') && pagePath.startsWith(linkDir);
			const parentPrefix = linkPath.endsWith('/') ? linkPath : `${linkPath}/`;
			const isParentPath = linkPath !== '/' && linkPath !== pagePath && (pagePath.startsWith(parentPrefix) || isParentIndex);
			return { isHash, isSameHost: true, isParentPath };
		} catch {
			return { isHash: false, isSameHost: false, isParentPath: false };
		}
	}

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
		const tag = el.tagName;
		const stats: SubtreeStats = {
			words: 0,
			chars: 0,
			linkChars: 0,
			linkCount: 0,
			hashLinkCount: 0,
			sameHostLinkCount: 0,
			hasParentPathLink: false,
			punctCount: 0,
			commaCount: 0,
			sentenceEndCount: 0,
			digitChars: 0,
			pCount: tag === 'P' ? 1 : 0,
			imgCount: MEDIA_TAGS.has(tag) ? 1 : 0,
			hCount: HEADING_TAGS.has(tag) ? 1 : 0,
			liCount: (tag === 'LI' || tag === 'DD') ? 1 : 0,
			formCount: tag === 'FORM' ? 1 : 0,
			buttonCount: tag === 'BUTTON' ? 1 : 0,
			inputCount: INPUT_TAGS.has(tag) ? 1 : 0,
			hasTime: tag === 'TIME',
			hasCode: tag === 'CODE',
			hasProtected: false,
			hasCandidateDescendant: false,
			hasFormArticleDescendant: tag === 'H1' || tag === 'MAIN' || tag === 'ARTICLE' || el.getAttribute('role') === 'main',
			lastCode: 0,
			prevLastCode: 0,
			snippet: '',
		};

		if (SKIP_TAGS.has(tag)) {
			return stats;
		}

		const isDataTable = tag === 'TABLE' && isDataTableElement(el);
		const selfProtected = depth > 0 && (isProtectedElementNode(el, tag) || tag === 'CODE' || isDataTable);
		if (selfProtected && tag !== 'CODE') {
			stats.hasProtected = true;
		}
		const childInProtected = inProtected || selfProtected;

		const isHeading = HEADING_TAGS.has(tag);
		const role = (el.getAttribute('role') || '').toLowerCase();
		const nextInLandmark = inLandmark || (depth > 0 && (LANDMARK_TAGS.has(tag) || LANDMARK_ROLES.has(role)));
		const nextInDataTable = tag === 'TABLE' ? (inDataTable || isDataTable) : inDataTable;

		let nextInLink = inLink;
		if (tag === 'A') {
			nextInLink = true;
			stats.linkCount = 1;
			const href = el.getAttribute('href');
			if (href) {
				const info = classifyLinkHref(href);
				if (info.isHash) stats.hashLinkCount = 1;
				if (info.isSameHost) stats.sameHostLinkCount = 1;
				if (info.isParentPath) stats.hasParentPathLink = true;
			}
		}

		// Determine if this element is a candidate block
		let isCandidate = false;
		if (depth > 0 && !childInProtected) {
			if (CANDIDATE_BLOCK_TAGS.has(tag)) {
				isCandidate = true;
			} else if ((tag === 'TR' || tag === 'TD') && !inDataTable) {
				isCandidate = true;
			} else if (tag === 'TIME' && !inProseLeaf) {
				isCandidate = true;
			} else if ((tag === 'SPAN' || tag === 'A') && !inProseLeaf && !inLink && CONTAINER_TAGS.has(parentTag)) {
				isCandidate = true;
			}
		}

		const selfMask = depth > 0 ? computeAttrTokenMask(el, isHeading) : 0;
		const ancMask = depth > 0 ? (ancMask1 | ancMask2) : 0;

		const startChar = runningChars;
		let myBlockIdx = parentBlockIdx;
		let myRecord: RawBlockRecord | null = null;
		if (isCandidate) {
			myBlockIdx = rawBlocks.length;
			myRecord = {
				el,
				index: myBlockIdx,
				parentIndex: parentBlockIdx,
				depth,
				startChar,
				endChar: startChar,
				tagBucket: TAG_BUCKET_MAP[tag] ?? 9,
				isHeading,
				inLandmark: nextInLandmark,
				selfMask,
				ancMask,
				sameSigSiblings,
				prevSiblingWords: 0,
				nextSiblingWords: 0,
				prevIsHeadingOrColon: false,
				parentElStats: parentStats,
				stats,
				textKey: '',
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

		const childRecords: Array<{ stats: SubtreeStats; blockRecord: RawBlockRecord | null; isHeadingOrHasHeading: boolean }> = [];
		let elChildIdx = 0;

		// Single pass over childNodes (text + element children in document order)
		const nodes = el.childNodes;
		for (let i = 0; i < nodes.length; i++) {
			const child = nodes[i];
			if (child.nodeType === 3) {
				const val = child.nodeValue || '';
				if (!val) continue;
				let inWord = false;
				let prevSpace = stats.chars === 0;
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
							stats.words++;
							inWord = false;
						} else if (!inWord) {
							stats.words++;
							inWord = true;
						}
						if (code >= 48 && code <= 57) {
							stats.digitChars++;
						} else if (code < 128 ? ASCII_PUNCT[code] === 1 : (code === 0x3002 || code === 0xff0c || code === 0xff01 || code === 0xff1f || code === 0x2026 || code === 0x2014 || code === 0x2013)) {
							stats.punctCount++;
							if (code === 44 || code === 0xff0c) stats.commaCount++;
							if (isSentenceEndChar(code)) stats.sentenceEndCount++;
						}
						stats.prevLastCode = stats.lastCode;
						stats.lastCode = code;
					}
				}
				if (localChars > 0) {
					stats.chars += localChars;
					runningChars += localChars;
					if (nextInLink) stats.linkChars += localChars;
					if (stats.snippet !== null) {
						if (stats.snippet.length + val.length <= 220) {
							stats.snippet += val;
						} else {
							stats.snippet = null;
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
				const childBlockRec = rawBlocks.length > beforeLen && rawBlocks[beforeLen].el === childEl ? rawBlocks[beforeLen] : null;
				childRecords.push({
					stats: cStats,
					blockRecord: childBlockRec,
					isHeadingOrHasHeading: HEADING_TAGS.has(childEl.tagName) || (cStats.hCount > 0 && cStats.words <= 25),
				});

				stats.words += cStats.words;
				stats.chars += cStats.chars;
				stats.linkChars += nextInLink ? cStats.chars : cStats.linkChars;
				stats.linkCount += cStats.linkCount;
				stats.hashLinkCount += cStats.hashLinkCount;
				stats.sameHostLinkCount += cStats.sameHostLinkCount;
				if (cStats.hasParentPathLink) stats.hasParentPathLink = true;
				stats.punctCount += cStats.punctCount;
				stats.commaCount += cStats.commaCount;
				stats.sentenceEndCount += cStats.sentenceEndCount;
				stats.digitChars += cStats.digitChars;
				stats.pCount += cStats.pCount;
				stats.imgCount += cStats.imgCount;
				stats.hCount += cStats.hCount;
				stats.liCount += cStats.liCount;
				stats.formCount += cStats.formCount;
				stats.buttonCount += cStats.buttonCount;
				stats.inputCount += cStats.inputCount;
				if (cStats.hasTime) stats.hasTime = true;
				if (cStats.hasCode) stats.hasCode = true;
				if (cStats.hasProtected) stats.hasProtected = true;
				if (cStats.hasCandidateDescendant || childBlockRec !== null) stats.hasCandidateDescendant = true;
				if (cStats.hasFormArticleDescendant) stats.hasFormArticleDescendant = true;
				if (cStats.lastCode !== 0) {
					stats.prevLastCode = cStats.prevLastCode || stats.lastCode;
					stats.lastCode = cStats.lastCode;
				}
				if (stats.snippet !== null) {
					if (cStats.snippet !== null && stats.snippet.length + cStats.snippet.length + 1 <= 220) {
						if (stats.snippet.length > 0 && cStats.snippet.length > 0) stats.snippet += ' ';
						stats.snippet += cStats.snippet;
					} else {
						stats.snippet = null;
					}
				}
			}
		}

		// Wire prev/next sibling stats for direct candidate children
		for (let i = 0; i < childRecords.length; i++) {
			const rec = childRecords[i].blockRecord;
			if (!rec) continue;
			if (i > 0) {
				const prev = childRecords[i - 1];
				rec.prevSiblingWords = prev.stats.words;
				rec.prevIsHeadingOrColon = prev.isHeadingOrHasHeading || prev.stats.lastCode === 58; // ':'
			}
			if (i + 1 < childRecords.length) {
				rec.nextSiblingWords = childRecords[i + 1].stats.words;
			}
		}

		if (myRecord) {
			myRecord.endChar = runningChars;
			// Track text repetition for short blocks (1..20 words)
			if (stats.words >= 1 && stats.words <= 20 && stats.snippet) {
				const key = normalizeText(stats.snippet);
				if (key.length > 0 && key.length <= 120) {
					myRecord.textKey = key;
					// Only leaf blocks increment textCounts so parent wrappers don't double-count their single child
					if (!stats.hasCandidateDescendant) {
						textCounts.set(key, (textCounts.get(key) || 0) + 1);
					}
				}
			}
			// Detect substantial prose leaf blocks for before_first_prose / after_last_prose
			if (!stats.hasCandidateDescendant && !nextInLandmark) {
				const linkRatio = stats.linkChars / Math.max(1, stats.chars);
				const isProse =
					(tag === 'P' && stats.words >= 10 && stats.sentenceEndCount >= 1 && linkRatio < 0.5) ||
					(tag === 'P' && stats.words >= 15 && linkRatio < 0.5) ||
					(stats.words >= 20 && stats.sentenceEndCount >= 1 && linkRatio < 0.4);
				if (isProse) {
					if (firstProseStart === -1) firstProseStart = startChar;
					if (runningChars > lastProseEnd) lastProseEnd = runningChars;
				}
			}
		}

		return stats;
	}

	const rootStats = walk(mainContent, 0, -1, '', false, false, false, false, false, 0, 0, 0, null);
	const mainWords = rootStats.words;
	const mainChars = Math.max(1, runningChars);
	const totalBlocks = Math.max(1, rawBlocks.length);

	const isListingPage = rawBlocks.filter(
		rb => rb.el.tagName === 'ARTICLE' && !rb.inLandmark && ((rb.selfMask | rb.ancMask) & CLUTTER_TOKEN_MASK) === 0
	).length >= 3;

	// Build final feature vectors in one linear pass over rawBlocks
	const blocks: BoilerplateBlock[] = [];
	const idxRemap = new Int32Array(rawBlocks.length).fill(-1);

	for (let i = 0; i < rawBlocks.length; i++) {
		const r = rawBlocks[i];
		const s = r.stats;
		// Skip completely empty elements (no words, images, forms, buttons, or inputs)
		if (s.words === 0 && s.imgCount === 0 && s.formCount === 0 && s.buttonCount === 0 && s.inputCount === 0) {
			continue;
		}

		const newIdx = blocks.length;
		idxRemap[i] = newIdx;
		const mappedParent = r.parentIndex >= 0 ? idxRemap[r.parentIndex] : -1;

		const charsDenom = Math.max(1, s.chars);
		const wordsDenom = Math.max(1, s.words);
		const linkDenom = Math.max(1, s.linkCount);
		const subBlockDenom = Math.max(1, s.pCount + s.liCount + s.hCount);
		const endsSentence = isSentenceEndChar(s.lastCode) || (isClosingQuoteOrParen(s.lastCode) && isSentenceEndChar(s.prevLastCode)) ? 1 : 0;
		const matchesTitle = r.textKey ? (textMatchesTitle(r.textKey, titleVariants) ? 1 : 0) : 0;
		const repeatCount = r.textKey ? Math.max(0, (textCounts.get(r.textKey) || 0) - 1) : 0;
		const parentLinkRatio = r.parentElStats ? r.parentElStats.linkChars / Math.max(1, r.parentElStats.chars) : 0;
		const beforeProse = firstProseStart !== -1 && r.endChar <= firstProseStart;
		const afterProse = lastProseEnd !== -1 && r.startChar >= lastProseEnd;
		const tag = r.el.tagName;
		const noClutter = !r.inLandmark && ((r.selfMask | r.ancMask) & CLUTTER_TOKEN_MASK) === 0;
		const isHeadingAnchorWrapper =
			!r.isHeading && s.hCount === 1 && s.pCount === 0 && s.liCount === 0 && s.words <= 15 &&
			(tag === 'A' ? (r.el.getAttribute('href') || '').startsWith('#') : Boolean(r.el.closest('a[href^="#"]')));
		const isPureHeading = r.isHeading || isHeadingAnchorWrapper;
		const isProtectedMedia =
			s.imgCount > 0 && noClutter && s.hCount === 0 && s.formCount === 0 && s.inputCount === 0 &&
			(tag === 'FIGURE' || (!afterProse && (!beforeProse || (s.linkCount === 0 && s.words === 0)) && s.pCount === 0 && s.words <= 25 && s.linkCount <= s.imgCount * 2));
		const isProtectedHeading =
			isPureHeading && !r.inLandmark &&
			((r.selfMask & (CLUTTER_TOKEN_MASK & ~(1 << 1))) === 0) &&
			r.nextSiblingWords >= 8 &&
			!(r.textKey && BOILERPLATE_HEADING_RE.test(r.textKey));
		const isProtectedListItem =
			tag === 'LI' && !r.inLandmark && (r.selfMask & CLUTTER_TOKEN_MASK) === 0 &&
			(r.el.parentElement?.tagName === 'UL' || r.el.parentElement?.tagName === 'OL');
		const isProtectedNestedList =
			(tag === 'UL' || tag === 'OL') && !beforeProse && !afterProse && noClutter &&
			r.el.parentElement?.tagName === 'LI';
		const isProtectedBibList =
			tag === 'OL' && noClutter && s.liCount >= 2 && s.linkChars / charsDenom < 0.5 && s.sentenceEndCount >= s.liCount;
		const isProtectedMidInline =
			(tag === 'A' || tag === 'SPAN') && !beforeProse && !afterProse && noClutter;
		const isProtectedQuote =
			tag === 'BLOCKQUOTE' && !beforeProse && !afterProse && !r.inLandmark &&
			((r.selfMask | r.ancMask) & (CLUTTER_TOKEN_MASK & ~(1 << 3))) === 0;
		const isProtectedCard =
			isListingPage && noClutter && (tag === 'ARTICLE' || Boolean(r.el.closest('article')));

		const isProtected =
			s.hasProtected ||
			(mainWords >= 40 && s.words >= mainWords / 2) ||
			(tag === 'FORM' && s.hasFormArticleDescendant) ||
			(r.isHeading && matchesTitle === 1 && !r.inLandmark) ||
			(s.hasCode && noClutter && s.formCount === 0) ||
			isProtectedMedia ||
			isProtectedHeading ||
			isProtectedListItem ||
			isProtectedNestedList ||
			isProtectedBibList ||
			isProtectedMidInline ||
			isProtectedQuote ||
			isProtectedCard;

		const f = new Float32Array(NUM_BOILERPLATE_FEATURES);
		f[0] = s.words;
		f[1] = s.chars;
		f[2] = s.linkChars / charsDenom;
		f[3] = s.linkCount / wordsDenom;
		f[4] = s.linkCount;
		f[5] = s.punctCount / wordsDenom;
		f[6] = s.commaCount / wordsDenom;
		f[7] = s.sentenceEndCount / wordsDenom;
		f[8] = endsSentence;
		f[9] = s.digitChars / charsDenom;

		f[10] = s.hashLinkCount / linkDenom;
		f[11] = s.sameHostLinkCount / linkDenom;
		f[12] = s.words <= 10 && s.hasParentPathLink ? 1 : 0;

		f[13] = s.pCount;
		f[14] = s.imgCount;
		f[15] = s.hCount;
		f[16] = s.liCount;
		f[17] = s.formCount;
		f[18] = s.buttonCount;
		f[19] = s.inputCount;
		f[20] = s.words / subBlockDenom;
		f[21] = s.hasCandidateDescendant ? 0 : 1;

		f[22] = r.depth;
		f[23] = r.startChar / mainChars;
		f[24] = r.endChar / mainChars;
		f[25] = i / totalBlocks;
		f[26] = s.words / Math.max(1, mainWords);
		f[27] = mainWords;
		f[28] = firstProseStart !== -1 && r.endChar <= firstProseStart ? 1 : 0;
		f[29] = lastProseEnd !== -1 && r.startChar >= lastProseEnd ? 1 : 0;

		f[30] = r.sameSigSiblings;
		f[31] = repeatCount;
		f[32] = matchesTitle;
		f[33] = s.hasTime && s.words <= 15 ? 1 : 0;
		f[34] = r.prevSiblingWords;
		f[35] = r.nextSiblingWords;
		f[36] = r.prevIsHeadingOrColon ? 1 : 0;
		f[37] = parentLinkRatio;

		f[38] = r.tagBucket;
		f[39] = r.inLandmark ? 1 : 0;

		for (let g = 0; g < 10; g++) {
			const bit = 1 << g;
			f[40 + g] = (r.selfMask & bit) ? 2 : (r.ancMask & bit) ? 1 : 0;
		}

		blocks.push({
			el: r.el,
			index: newIdx,
			parentIndex: mappedParent,
			isLeaf: !s.hasCandidateDescendant,
			protected: isProtected,
			protectDescendants: isProtectedMedia || isProtectedHeading,
			words: s.words,
			imgCount: s.imgCount,
			features: f,
		});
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
	const toRemove: Array<{ el: Element; score: number }> = [];
	const threshold = model.threshold;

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
			continue;
		}
		const score = evalBoilerplateForest(model, block.features);
		if (score < threshold) {
			dropped[i] = 1;
			toRemove.push({ el: block.el, score });
		}
	}

	for (let i = 0; i < toRemove.length; i++) {
		const { el, score } = toRemove[i];
		if (options.debug && options.debugRemovals) {
			options.debugRemovals.push({
				step: 'boilerplateModel',
				reason: `score: ${score.toFixed(3)}`,
				text: textPreview(el),
			});
		}
		el.remove();
	}

	logDebug(Boolean(options.debug), 'Boilerplate model removals:', {
		removed: toRemove.length,
		candidates: blocks.length,
		processingTime: `${(Date.now() - startTime).toFixed(2)}ms`,
	});

	return toRemove.length;
}
