// Export training/validation dataset for the boilerplate GBDT model.
// Usage: node bench/boilerplate-model/export-dataset.mjs [wcxb-root] [out-dir]
// Defaults: wcxb-root=model-notes/wcxb, out-dir=bench/boilerplate-model/data

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { DefuddleClass } = require(join(repoRoot, 'dist/node.js'));
const { ExtractorRegistry } = require(join(repoRoot, 'dist/extractor-registry.js'));
const { parseLinkedomHTML } = require(join(repoRoot, 'dist/utils/linkedom-compat.js'));
const { standardizeFootnotes } = require(join(repoRoot, 'dist/elements/footnotes.js'));
const { standardizeCallouts } = require(join(repoRoot, 'dist/elements/callouts.js'));
const { findSmallImages, removeSmallImages } = require(join(repoRoot, 'dist/removals/small-images.js'));
const { removeHiddenElements } = require(join(repoRoot, 'dist/removals/hidden.js'));
const { removeBySelector } = require(join(repoRoot, 'dist/removals/selectors.js'));
const { removeMetadataBlock } = require(join(repoRoot, 'dist/removals/metadata-block.js'));
const { BOILERPLATE_FEATURE_NAMES } = require(join(repoRoot, 'dist/removals/boilerplate-features.js'));
const { extractBoilerplateBlocks } = require(join(repoRoot, 'dist/removals/boilerplate-model.js'));

const SECOND_LEVEL_TLDS = new Set(['co', 'com', 'org', 'net', 'ac', 'gov']);
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const SKIP_HEADING_ANCESTORS = new Set(['NAV', 'FOOTER', 'ASIDE', 'DIALOG']);

function registeredDomain(url, fallback) {
	if (!url) return fallback;
	try {
		const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
		const parts = host.split('.').filter(Boolean);
		if (parts.length <= 2) return parts.join('.') || fallback;
		const tld = parts[parts.length - 1];
		const sld = parts[parts.length - 2];
		if (tld.length === 2 && SECOND_LEVEL_TLDS.has(sld) && parts.length >= 3) {
			return parts.slice(-3).join('.');
		}
		return parts.slice(-2).join('.');
	} catch {
		return fallback;
	}
}

function fnv1a32(str) {
	let hash = 0x811c9dc5;
	for (let i = 0; i < str.length; i++) {
		hash ^= str.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash >>> 0;
}

function splitForDomain(domain) {
	return fnv1a32(domain) % 1000 < 150 ? 'valid' : 'train';
}

// Unicode + CJK-aware word tokenizer (matches train.py)
function tokenize(text) {
	if (!text) return [];
	const out = [];
	const s = String(text).toLowerCase();
	let cur = '';
	for (let i = 0; i < s.length; i++) {
		const code = s.charCodeAt(i);
		// CJK characters as individual tokens
		if (
			(code >= 0x3040 && code <= 0x309f) ||
			(code >= 0x30a0 && code <= 0x30ff) ||
			(code >= 0x3400 && code <= 0x4dbf) ||
			(code >= 0x4e00 && code <= 0x9fff) ||
			(code >= 0xf900 && code <= 0xfaff) ||
			(code >= 0xac00 && code <= 0xd7af)
		) {
			if (cur) { out.push(cur); cur = ''; }
			out.push(s[i]);
			continue;
		}
		const ch = s[i];
		if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || (code >= 128 && /[\p{L}\p{N}]/u.test(ch))) {
			cur += ch;
		} else if (cur) {
			out.push(cur);
			cur = '';
		}
	}
	if (cur) out.push(cur);
	return out;
}

function wordF1(predText, goldText) {
	const p = tokenize(predText);
	const g = tokenize(goldText);
	if (!p.length && !g.length) return 1;
	if (!p.length || !g.length) return 0;
	const counts = new Map();
	for (const t of g) counts.set(t, (counts.get(t) || 0) + 1);
	let overlap = 0;
	for (const t of p) {
		const n = counts.get(t);
		if (n) { overlap++; counts.set(t, n - 1); }
	}
	const prec = overlap / p.length;
	const rec = overlap / g.length;
	return prec + rec > 0 ? (2 * prec * rec) / (prec + rec) : 0;
}

function tokenOverlapCount(aTokens, bTokens) {
	const counts = new Map();
	for (const t of bTokens) counts.set(t, (counts.get(t) || 0) + 1);
	let hits = 0;
	for (const t of aTokens) {
		const c = counts.get(t) || 0;
		if (c > 0) {
			hits++;
			counts.set(t, c - 1);
		}
	}
	return hits;
}

function titleVariants(pageTitle) {
	const out = [];
	const trimmed = String(pageTitle || '').trim();
	if (!trimmed) return out;
	out.push(trimmed);
	const parts = trimmed.split(/\s+(?:\||—|–|-|::)\s+/);
	if (parts.length > 1 && parts[0].trim().length > 0) {
		out.push(parts[0].trim());
	}
	return out;
}

function matchesTitleTokens(uTokens, titleTokens, isH1) {
	if (uTokens.length === 0 || titleTokens.length === 0) return false;
	const hits = tokenOverlapCount(uTokens, titleTokens);
	if (uTokens.length === 1) {
		return titleTokens.length === 1 && hits === 1;
	}
	const uCov = hits / uTokens.length;
	const tCov = hits / titleTokens.length;
	if (uCov >= 0.7 && tCov >= 0.5) return true;
	if (isH1 && uTokens.length >= 3 && uCov >= 0.8) return true;
	return false;
}

function headingTagForElement(el) {
	let headingTag = null;
	let cur = el;
	let steps = 0;
	while (cur && cur.nodeType === 1) {
		const tag = cur.tagName || '';
		const role = (cur.getAttribute?.('role') || '').trim().toLowerCase();
		if (SKIP_HEADING_ANCESTORS.has(tag) || role === 'navigation' || role === 'contentinfo' || role === 'complementary' || role === 'dialog') {
			return null;
		}
		if (steps < 3 && !headingTag && HEADING_TAGS.has(tag)) {
			headingTag = tag;
		}
		cur = cur.parentNode;
		steps++;
	}
	return headingTag;
}

function buildTokenIndex(tokens) {
	const index = new Map();
	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];
		let list = index.get(tok);
		if (!list) {
			list = [];
			index.set(tok, list);
		}
		list.push(i);
	}
	return index;
}

function alignWindow(unitTokens, gtTokens, winStart, winEnd) {
	const m = unitTokens.length;
	const n = winEnd - winStart;
	if (m === 0 || n <= 0) return null;

	if (n >= m) {
		for (let j = 0; j <= n - m; j++) {
			let ok = true;
			for (let i = 0; i < m; i++) {
				if (unitTokens[i] !== gtTokens[winStart + j + i]) {
					ok = false;
					break;
				}
			}
			if (ok) {
				return { gtStart: winStart + j, gtEnd: winStart + j + m, matched: m };
			}
		}
	}

	const cols = n + 1;
	const dp = new Int32Array((m + 1) * cols);
	for (let i = 1; i <= m; i++) {
		const uTok = unitTokens[i - 1];
		const row = i * cols;
		const prevRow = (i - 1) * cols;
		for (let j = 1; j <= n; j++) {
			if (uTok === gtTokens[winStart + j - 1]) {
				dp[row + j] = dp[prevRow + j - 1] + 1;
			} else {
				const up = dp[prevRow + j];
				const left = dp[row + j - 1];
				dp[row + j] = up >= left ? up : left;
			}
		}
	}

	const matched = dp[m * cols + n];
	if (matched === 0) return null;

	let i = m;
	let j = n;
	let firstGt = -1;
	let lastGt = -1;
	while (i > 0 && j > 0) {
		if (unitTokens[i - 1] === gtTokens[winStart + j - 1] && dp[i * cols + j] === dp[(i - 1) * cols + j - 1] + 1) {
			const pos = winStart + j - 1;
			if (lastGt === -1) lastGt = pos;
			firstGt = pos;
			i--;
			j--;
		} else if (dp[(i - 1) * cols + j] >= dp[i * cols + j - 1]) {
			i--;
		} else {
			j--;
		}
	}
	return { gtStart: firstGt, gtEnd: lastGt + 1, matched };
}

function greedySubsequence(unitTokens, gtTokens, winStart, winEnd) {
	const idx = new Map();
	for (let j = winStart; j < winEnd; j++) {
		const tok = gtTokens[j];
		let list = idx.get(tok);
		if (!list) {
			list = [];
			idx.set(tok, list);
		}
		list.push(j);
	}
	let cursor = winStart;
	let matched = 0;
	let firstGt = -1;
	let lastGt = -1;
	for (let i = 0; i < unitTokens.length; i++) {
		const list = idx.get(unitTokens[i]);
		if (!list) continue;
		let lo = 0;
		let hi = list.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (list[mid] < cursor) lo = mid + 1;
			else hi = mid;
		}
		if (lo < list.length) {
			const pos = list[lo];
			if (firstGt === -1) firstGt = pos;
			lastGt = pos;
			cursor = pos + 1;
			matched++;
		}
	}
	if (matched === 0) return null;
	return { gtStart: firstGt, gtEnd: lastGt + 1, matched };
}

function findCandidateSpans(unitTokens, gtTokens, gtIndex) {
	const L = unitTokens.length;
	if (L === 0 || gtTokens.length === 0) return [];

	if (L <= 2) {
		const firstList = gtIndex.get(unitTokens[0]);
		if (!firstList || firstList.length > 25) return [];
		const spans = [];
		for (const pos of firstList) {
			if (L === 1) {
				spans.push({ gtStart: pos, gtEnd: pos + 1, matched: 1 });
			} else {
				const aligned = alignWindow(unitTokens, gtTokens, pos, Math.min(gtTokens.length, pos + 4));
				if (aligned && aligned.matched === 2) spans.push(aligned);
			}
		}
		return spans;
	}

	const tokenEntries = [];
	for (let i = 0; i < L; i++) {
		const list = gtIndex.get(unitTokens[i]);
		if (list && list.length > 0) tokenEntries.push({ idx: i, list });
	}
	if (tokenEntries.length === 0) return [];

	tokenEntries.sort((a, b) => a.list.length - b.list.length);
	const diagVotes = new Map();
	const bucketSize = Math.max(4, Math.min(16, Math.floor(L / 4)));
	let budget = 600;

	for (const entry of tokenEntries) {
		if (entry.list.length > 150 && diagVotes.size > 0) break;
		for (const pos of entry.list) {
			const d = pos - entry.idx;
			const bucket = Math.floor(d / bucketSize);
			const prev = diagVotes.get(bucket);
			if (prev) {
				prev.votes++;
				if (d < prev.minD) prev.minD = d;
				if (d > prev.maxD) prev.maxD = d;
			} else {
				diagVotes.set(bucket, { votes: 1, minD: d, maxD: d });
			}
		}
		budget -= entry.list.length;
		if (budget <= 0) break;
	}

	const rankedBuckets = [...diagVotes.values()].sort((a, b) => b.votes - a.votes).slice(0, 12);
	const slack = Math.max(4, Math.min(30, Math.ceil(L * 0.25)));
	const seen = new Set();
	const spans = [];

	for (const b of rankedBuckets) {
		const winStart = Math.max(0, b.minD - slack);
		const winEnd = Math.min(gtTokens.length, b.maxD + L + slack);
		const aligned = L * (winEnd - winStart) > 4_000_000
			? greedySubsequence(unitTokens, gtTokens, winStart, winEnd)
			: alignWindow(unitTokens, gtTokens, winStart, winEnd);
		if (aligned && aligned.matched / L > 0.15) {
			const key = `${aligned.gtStart}:${aligned.gtEnd}`;
			if (!seen.has(key)) {
				seen.add(key);
				spans.push(aligned);
			}
		}
	}
	return spans;
}

function maxBitUpdate(bitScore, bitRef, pos, score, ref) {
	for (let i = pos + 1; i < bitScore.length; i += i & -i) {
		if (score > bitScore[i]) {
			bitScore[i] = score;
			bitRef[i] = ref;
		}
	}
}

function maxBitQuery(bitScore, bitRef, pos) {
	let bestScore = 0;
	let bestRef = -1;
	for (let i = pos + 1; i > 0; i -= i & -i) {
		if (bitScore[i] > bestScore) {
			bestScore = bitScore[i];
			bestRef = bitRef[i];
		}
	}
	return { score: bestScore, ref: bestRef };
}

function alignGapMonotonic(gapUnits, unitTokenArrays, gtTokens, gtLo, gtHi, preferLate) {
	if (gapUnits.length === 0 || gtLo >= gtHi) return new Map();
	const gapLen = gtHi - gtLo;
	const gtSliceIndex = new Map();
	for (let j = gtLo; j < gtHi; j++) {
		const tok = gtTokens[j];
		let list = gtSliceIndex.get(tok);
		if (!list) { list = []; gtSliceIndex.set(tok, list); }
		list.push(j);
	}

	const matches = new Map();
	if (preferLate) {
		let hi = gtHi;
		for (let idx = gapUnits.length - 1; idx >= 0 && hi > gtLo; idx--) {
			const uIdx = gapUnits[idx];
			const uTokens = unitTokenArrays[uIdx];
			if (uTokens.length === 0) continue;
			const winStart = Math.max(gtLo, hi - Math.max(uTokens.length * 3, 40));
			const res = alignWindow(uTokens, gtTokens, winStart, hi);
			if (res && res.matched / uTokens.length > 0.15) {
				if (res.matched / uTokens.length >= 0.7 || (uTokens.length >= 3 && res.matched >= 2)) {
					matches.set(uIdx, res);
					hi = res.gtStart;
				}
			}
		}
		return matches;
	}

	const bitSize = gapLen + 2;
	const bitScore = new Float64Array(bitSize);
	const bitRef = new Int32Array(bitSize).fill(-1);
	const nodes = [];
	let bestOverall = 0;
	let bestNodeIdx = -1;

	for (const uIdx of gapUnits) {
		const uTokens = unitTokenArrays[uIdx];
		const L = uTokens.length;
		if (L === 0) continue;

		const candidates = [];
		if (L <= 2) {
			const firstList = gtSliceIndex.get(uTokens[0]);
			if (firstList) {
				for (const pos of firstList) {
					if (L === 1) {
						candidates.push({ gtStart: pos, gtEnd: pos + 1, matched: 1 });
					} else {
						const res = alignWindow(uTokens, gtTokens, pos, Math.min(gtHi, pos + 4));
						if (res && res.matched >= 1) candidates.push(res);
					}
				}
			}
		} else {
			const winSpan = gtHi - gtLo;
			const res = L * winSpan <= 1_000_000
				? alignWindow(uTokens, gtTokens, gtLo, gtHi)
				: greedySubsequence(uTokens, gtTokens, gtLo, gtHi);
			if (res && res.matched / L > 0.15) candidates.push(res);
		}

		const pending = [];
		for (const cand of candidates) {
			const cov = cand.matched / L;
			if (cov <= 0.15) continue;
			const gain = cand.matched - 0.35 * (L - cand.matched) - 0.01;
			if (gain <= 0 && cov < 0.7) continue;
			const effGain = Math.max(gain, cov >= 0.7 ? 0.1 : 0.01);
			const prev = maxBitQuery(bitScore, bitRef, cand.gtStart - gtLo);
			const total = prev.score + effGain;
			const nodeIdx = nodes.length;
			nodes.push({ uIdx, cand, prevRef: prev.ref, total });
			pending.push({ pos: cand.gtEnd - gtLo, total, nodeIdx });
			if (total > bestOverall) {
				bestOverall = total;
				bestNodeIdx = nodeIdx;
			}
		}
		for (const p of pending) maxBitUpdate(bitScore, bitRef, p.pos, p.total, p.nodeIdx);
	}

	let cur = bestNodeIdx;
	while (cur !== -1) {
		const n = nodes[cur];
		matches.set(n.uIdx, n.cand);
		cur = n.prevRef;
	}
	return matches;
}

function cleanElementText(el) {
	const parts = [];
	function walk(node) {
		if (node.nodeType === 3) {
			parts.push(node.nodeValue || '');
			return;
		}
		if (node.nodeType !== 1) return;
		if (SKIP_TAGS.has(node.tagName)) return;
		if (node.tagName === 'BR') { parts.push(' '); return; }
		for (const child of node.childNodes) walk(child);
	}
	walk(el);
	return parts.join('').replace(/\s+/g, ' ').trim();
}

// Extract non-overlapping leaf text units inside mainContent, each mapped to its innermost candidate block index.
function extractLeafUnits(mainContent, blocks) {
	const elToBlock = new Map();
	for (const b of blocks) elToBlock.set(b.el, b);

	const units = [];
	let pendingText = [];
	let pendingOwner = -1;
	let pendingEl = mainContent;

	function flushPending() {
		if (pendingText.length === 0) return;
		const text = pendingText.join(' ').replace(/\s+/g, ' ').trim();
		pendingText = [];
		if (text) {
			units.push({ ownerBlockIdx: pendingOwner, el: pendingEl, text, isProtected: false });
		}
	}

	function walk(node, ownerIdx) {
		if (node.nodeType === 3) {
			const val = (node.nodeValue || '').trim();
			if (val) {
				if (pendingOwner !== ownerIdx) flushPending();
				pendingOwner = ownerIdx;
				pendingEl = node.parentElement || mainContent;
				pendingText.push(val);
			}
			return;
		}
		if (node.nodeType !== 1) return;
		const tag = node.tagName;
		if (SKIP_TAGS.has(tag)) return;

		const block = elToBlock.get(node);
		if (block && block.isLeaf) {
			flushPending();
			const text = cleanElementText(node);
			if (text) {
				units.push({ ownerBlockIdx: block.index, el: node, text, isProtected: block.protected });
			}
			return;
		}

		// Protected non-candidate subtree (e.g. <pre>, <math>, #footnotes, [data-callout])
		if (!block && node !== mainContent && (
			tag === 'PRE' || tag === 'MATH' || tag === 'MJX-CONTAINER' ||
			node.id === 'footnotes' || node.hasAttribute?.('data-callout') || node.hasAttribute?.('data-defuddle')
		)) {
			flushPending();
			const text = cleanElementText(node);
			if (text) {
				units.push({ ownerBlockIdx: ownerIdx, el: node, text, isProtected: true });
			}
			return;
		}

		const nextOwner = block ? block.index : ownerIdx;
		if (block) flushPending();
		for (const child of node.childNodes) walk(child, nextOwner);
		if (block) flushPending();
	}

	walk(mainContent, -1);
	flushPending();
	return units;
}

function alignLeafUnits(units, gtText, { gtTitle = '', pageTitle = '' } = {}) {
	const gtTokens = tokenize(gtText);
	const unitTokenArrays = units.map(u => tokenize(u.text));
	const leafMatched = new Int32Array(units.length);
	const leafTotal = new Int32Array(units.length);
	const leafLabel = new Int8Array(units.length).fill(-1);

	for (let i = 0; i < units.length; i++) leafTotal[i] = unitTokenArrays[i].length;

	if (gtTokens.length === 0) {
		return { leafMatched, leafTotal, leafLabel, oracleF1: wordF1('', gtText) };
	}

	const gtIndex = buildTokenIndex(gtTokens);
	const bitSize = gtTokens.length + 2;
	const bitScore = new Float64Array(bitSize);
	const bitRef = new Int32Array(bitSize).fill(-1);
	const dpNodes = [];
	let bestScore = 0;
	let bestNode = -1;

	for (let uIdx = 0; uIdx < units.length; uIdx++) {
		const uTokens = unitTokenArrays[uIdx];
		const L = uTokens.length;
		if (L === 0) continue;

		const spans = findCandidateSpans(uTokens, gtTokens, gtIndex);
		if (spans.length === 0) continue;

		const pending = [];
		for (const span of spans) {
			const cov = span.matched / L;
			if (cov <= 0.15) continue;
			const gain = span.matched - 0.45 * (L - span.matched) - 0.02;
			if (gain <= 0) continue;

			const prev = maxBitQuery(bitScore, bitRef, span.gtStart);
			let total = prev.score + gain;
			if (prev.ref !== -1 && dpNodes[prev.ref].span.gtEnd === span.gtStart) total += 0.25;

			const nodeIdx = dpNodes.length;
			dpNodes.push({ uIdx, span, prevRef: prev.ref, total });
			pending.push({ pos: span.gtEnd, total, nodeIdx });
			if (total > bestScore) {
				bestScore = total;
				bestNode = nodeIdx;
			}
		}
		for (const p of pending) maxBitUpdate(bitScore, bitRef, p.pos, p.total, p.nodeIdx);
	}

	const alignedList = [];
	let cur = bestNode;
	while (cur !== -1) {
		const n = dpNodes[cur];
		alignedList.push({ uIdx: n.uIdx, span: n.span });
		cur = n.prevRef;
	}
	alignedList.reverse();

	const alignedByUnit = new Map();
	for (const item of alignedList) alignedByUnit.set(item.uIdx, item.span);

	const boundaries = [
		{ uIdx: -1, gtEnd: 0 },
		...alignedList.map(item => ({ uIdx: item.uIdx, gtStart: item.span.gtStart, gtEnd: item.span.gtEnd })),
		{ uIdx: units.length, gtStart: gtTokens.length }
	];

	for (let b = 0; b < boundaries.length - 1; b++) {
		const leftU = boundaries[b].uIdx;
		const rightU = boundaries[b + 1].uIdx;
		const gtLo = boundaries[b].gtEnd;
		const gtHi = boundaries[b + 1].gtStart;
		if (gtLo >= gtHi) continue;

		const gapUnits = [];
		for (let u = leftU + 1; u < rightU; u++) {
			if (unitTokenArrays[u].length > 0) gapUnits.push(u);
		}
		if (gapUnits.length === 0) continue;

		const isPrefix = b === 0 && alignedList.length > 0;
		const gapMatches = alignGapMonotonic(gapUnits, unitTokenArrays, gtTokens, gtLo, gtHi, isPrefix);
		for (const [uIdx, span] of gapMatches) alignedByUnit.set(uIdx, span);
	}

	const titleTokenSets = [];
	if (gtTitle) {
		const t = tokenize(gtTitle);
		if (t.length > 0) titleTokenSets.push(t);
	}
	for (const variant of titleVariants(pageTitle)) {
		const t = tokenize(variant);
		if (t.length > 0) titleTokenSets.push(t);
	}

	const keptTexts = [];
	for (let uIdx = 0; uIdx < units.length; uIdx++) {
		const L = leafTotal[uIdx];
		if (L === 0) { leafLabel[uIdx] = -1; continue; }
		const span = alignedByUnit.get(uIdx);
		const matched = span ? span.matched : 0;
		leafMatched[uIdx] = matched;
		const cov = matched / L;
		if (cov >= 0.7) {
			leafLabel[uIdx] = 1;
			keptTexts.push(units[uIdx].text);
		} else if (cov <= 0.15) {
			leafLabel[uIdx] = 0;
		} else {
			leafLabel[uIdx] = -1;
		}
	}

	const oracleF1 = wordF1(keptTexts.join('\n'), gtText);

	// Treat headings that match the page title as keep (label = 1)
	if (titleTokenSets.length > 0) {
		for (let uIdx = 0; uIdx < units.length; uIdx++) {
			if (leafLabel[uIdx] === 1 || leafTotal[uIdx] === 0) continue;
			const hTag = headingTagForElement(units[uIdx].el);
			if (!hTag) continue;
			const isH1 = hTag === 'H1';
			for (const tTokens of titleTokenSets) {
				if (matchesTitleTokens(unitTokenArrays[uIdx], tTokens, isH1)) {
					leafLabel[uIdx] = 1;
					leafMatched[uIdx] = leafTotal[uIdx];
					break;
				}
			}
		}
	}

	return { leafMatched, leafTotal, leafLabel, oracleF1 };
}

function normalizeImageKey(urlStr, baseUrl) {
	if (!urlStr || urlStr.startsWith('data:')) return '';
	try {
		const u = baseUrl ? new URL(urlStr, baseUrl) : new URL(urlStr);
		return (u.hostname.replace(/^www\./, '') + u.pathname).toLowerCase();
	} catch {
		return urlStr.replace(/^https?:\/\//i, '').split('?')[0].toLowerCase();
	}
}

function parseExpectedFixture(mdContent, htmlContent, pageUrl) {
	// Strip JSON preamble from expected .md
	const body = mdContent.replace(/^```json\r?\n[\s\S]*?\r?\n```\s*/m, '');

	const expectedImages = new Set();
	// Extract markdown images ![alt](url)
	const imgRe = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
	let m;
	while ((m = imgRe.exec(body)) !== null) {
		const k = normalizeImageKey(m[1], pageUrl);
		if (k) expectedImages.add(k);
	}
	// Extract HTML <img src="..."> in markdown or expected .html
	for (const srcText of [body, htmlContent || '']) {
		const htmlImgRe = /<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
		while ((m = htmlImgRe.exec(srcText)) !== null) {
			const k = normalizeImageKey(m[1], pageUrl);
			if (k) expectedImages.add(k);
		}
	}

	// Convert expected markdown to plain text for token alignment
	const plain = body
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/\[\^[^\]]+\]:?/g, ' ')
		.replace(/^```[^\n]*$/gm, ' ')
		.replace(/`+/g, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/^\s{0,3}(?:#{1,6}|>+|[-*+]|\d+\.)\s+/gm, ' ')
		.replace(/[*_~|]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	return { plain, expectedImages };
}

function labelBlocks(mainContent, blocks, gtText, { source, gtTitle, pageTitle, expectedImages, coverImage, pageUrl }) {
	const units = extractLeafUnits(mainContent, blocks);
	const { leafMatched, leafTotal, leafLabel, oracleF1 } = alignLeafUnits(units, gtText, { gtTitle, pageTitle });

	const n = blocks.length;
	const totalTok = new Int32Array(n);
	const matchedTok = new Int32Array(n);
	const keptLeaves = new Int32Array(n);
	const droppedLeaves = new Int32Array(n);

	for (let uIdx = 0; uIdx < units.length; uIdx++) {
		const bIdx = units[uIdx].ownerBlockIdx;
		if (bIdx < 0) continue;
		totalTok[bIdx] += leafTotal[uIdx];
		matchedTok[bIdx] += leafMatched[uIdx];
		if (leafLabel[uIdx] === 1) keptLeaves[bIdx]++;
		else if (leafLabel[uIdx] === 0) droppedLeaves[bIdx]++;
	}

	// Propagate bottom-up (blocks are in pre-order so parentIndex < i)
	for (let i = n - 1; i >= 0; i--) {
		const pIdx = blocks[i].parentIndex;
		if (pIdx >= 0) {
			totalTok[pIdx] += totalTok[i];
			matchedTok[pIdx] += matchedTok[i];
			keptLeaves[pIdx] += keptLeaves[i];
			droppedLeaves[pIdx] += droppedLeaves[i];
		}
	}

	const coverKey = coverImage ? normalizeImageKey(coverImage, pageUrl) : '';
	const labels = new Int8Array(n).fill(-1);

	for (let i = 0; i < n; i++) {
		const b = blocks[i];
		if (b.protected) {
			labels[i] = -1;
			continue;
		}
		const tot = totalTok[i];
		if (tot === 0) {
			if (source === 'fixture' && b.imgCount > 0 && expectedImages) {
				let anyKept = false;
				let anyCover = false;
				const imgs = b.el.tagName === 'IMG' ? [b.el] : Array.from(b.el.querySelectorAll('img'));
				for (const img of imgs) {
					const src = img.getAttribute('src') || '';
					const key = normalizeImageKey(src, pageUrl);
					if (key && expectedImages.has(key)) { anyKept = true; break; }
					if (key && coverKey && key === coverKey) anyCover = true;
				}
				if (anyKept) labels[i] = 1;
				else if (anyCover) labels[i] = -1;
				else if (imgs.length > 0) labels[i] = 0;
				else labels[i] = -1;
			} else {
				labels[i] = -1;
			}
			continue;
		}

		const cov = matchedTok[i] / tot;
		if (b.isLeaf) {
			if (keptLeaves[i] > 0 && droppedLeaves[i] === 0) labels[i] = 1;
			else if (cov >= 0.7) labels[i] = 1;
			else if (cov <= 0.15) labels[i] = 0;
			else labels[i] = -1;
		} else {
			// Container block: never drop if it holds real kept content
			if (keptLeaves[i] > 0 && (cov >= 0.5 || matchedTok[i] >= 5)) {
				labels[i] = 1;
			} else if (keptLeaves[i] === 0 && cov <= 0.15 && droppedLeaves[i] > 0) {
				labels[i] = 0;
			} else if (cov >= 0.7) {
				labels[i] = 1;
			} else if (cov <= 0.15) {
				labels[i] = 0;
			} else {
				labels[i] = -1;
			}
		}
	}

	return { labels, units, oracleF1 };
}

function prepareMainContent(doc, url) {
	const defuddle = new DefuddleClass(doc, { url });
	const schemaOrgData = defuddle.getSchemaOrgData();
	defuddle._ensureMetadata();
	const metadata = { ...defuddle._metadata };

	const extractor = ExtractorRegistry.findExtractor(doc, url, schemaOrgData, { includeReplies: 'extractors' });
	if (extractor && extractor.canExtract()) {
		return null;
	}

	const mobileStyles = defuddle._evaluateMediaQueries(doc);
	const smallImages = findSmallImages(doc, false);

	const clone = doc.cloneNode(true);
	clone.body?.normalize();
	defuddle.flattenShadowRoots(doc, clone);
	defuddle._prepareImages(clone.body);
	defuddle.resolveStreamedContent(clone);
	defuddle.applyMobileStyles(clone, mobileStyles);

	let mainContent = defuddle.findMainContent(clone);
	if (mainContent) {
		const defuddleAnc = mainContent.closest('[data-defuddle]');
		if (defuddleAnc) mainContent = defuddleAnc;
		if (mainContent.tagName.toLowerCase() === 'body') {
			const schemaText = defuddle._getSchemaText(schemaOrgData);
			if (schemaText) {
				const sc = defuddle._findElementBySchemaText(clone.body, schemaText);
				if (sc) mainContent = sc;
			}
		}
	}
	if (!mainContent) return null;

	if (metadata.published || metadata.author) {
		removeMetadataBlock(mainContent);
	}
	mainContent.querySelectorAll('wbr').forEach(el => el.remove());
	defuddle.adoptExternalFootnotes(mainContent, clone);
	standardizeFootnotes(mainContent);
	standardizeCallouts(mainContent);
	removeSmallImages(mainContent, smallImages, false);
	removeHiddenElements(mainContent, false);
	removeBySelector(mainContent, false, mainContent, undefined, false);

	return { mainContent, metadata };
}

function csvEscape(value) {
	const s = String(value ?? '');
	if (s.includes(',') || s.includes('"') || s.includes('\n')) {
		return `"${s.replace(/"/g, '""')}"`;
	}
	return s;
}

function formatNum(v) {
	if (!Number.isFinite(v)) return '0';
	if (Number.isInteger(v)) return String(v);
	return String(Number(v.toFixed(5)));
}

function main() {
	const wcxbRoot = resolve(process.argv[2] || join(repoRoot, 'model-notes/wcxb'));
	const outDir = resolve(process.argv[3] || join(repoRoot, 'bench/boilerplate-model/data'));
	const fixturesDir = join(repoRoot, 'tests/fixtures');
	const expectedDir = join(repoRoot, 'tests/expected');

	const htmlDir = join(wcxbRoot, 'dev/html');
	const gtDir = join(wcxbRoot, 'dev/ground-truth');
	const overlapPath = join(repoRoot, 'bench/boilerplate-model/wcxb-test-overlap.txt');
	const overlapIds = existsSync(overlapPath)
		? new Set(readFileSync(overlapPath, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean))
		: new Set();

	const header = [
		'page_id',
		'source',
		'split',
		'page_type',
		'domain',
		'block_index',
		'parent_index',
		'is_protected',
		'label',
		...BOILERPLATE_FEATURE_NAMES,
	].join(',');

	const csvLines = [header];
	const pagesMeta = [];
	const validEval = {};

	let stats = {
		wcxbTotal: 0,
		wcxbSkippedOverlap: 0,
		wcxbTrainKept: 0,
		wcxbTrainDroppedLowF1: 0,
		wcxbValid: 0,
		wcxbSkipped: 0,
		fixturesTotal: 0,
		fixturesUsed: 0,
		fixturesSkippedExtractor: 0,
		rowsTotal: 0,
		rowsTrainKeep: 0,
		rowsTrainDrop: 0,
		rowsTrainMasked: 0,
		rowsValidKeep: 0,
		rowsValidDrop: 0,
		rowsValidMasked: 0,
		rowsFixtureKeep: 0,
		rowsFixtureDrop: 0,
		rowsFixtureMasked: 0,
	};

	const t0 = performance.now();

	// 1. WCXB dev pages (excluding dev/test overlap IDs)
	const wcxbFiles = readdirSync(htmlDir).filter(f => f.endsWith('.html.gz')).sort();
	for (const file of wcxbFiles) {
		const id = basename(file, '.html.gz');
		if (overlapIds.has(id)) {
			stats.wcxbSkippedOverlap++;
			continue;
		}
		stats.wcxbTotal++;
		const gtPath = join(gtDir, `${id}.json`);
		if (!existsSync(gtPath)) { stats.wcxbSkipped++; continue; }

		let html;
		try {
			html = gunzipSync(readFileSync(join(htmlDir, file))).toString('utf8');
		} catch {
			stats.wcxbSkipped++;
			continue;
		}
		const gt = JSON.parse(readFileSync(gtPath, 'utf8'));
		const url = gt.url || `https://example.com/${id}`;
		const rawType = gt._internal?.page_type?.primary ?? gt._internal?.page_type ?? 'unknown';
		const pageType = typeof rawType === 'string' && rawType ? rawType : 'unknown';
		const mainGt = gt.ground_truth?.main_content ?? '';
		const gtTitle = gt.ground_truth?.title ?? '';

		const domain = registeredDomain(url, id);
		const split = splitForDomain(domain);

		let prepared;
		try {
			const doc = parseLinkedomHTML(html, url);
			prepared = prepareMainContent(doc, url);
		} catch {
			stats.wcxbSkipped++;
			continue;
		}
		if (!prepared) { stats.wcxbSkipped++; continue; }

		const { mainContent, metadata } = prepared;
		const pageTitle = metadata.title || mainContent.ownerDocument?.querySelector('title')?.textContent || '';
		const { blocks } = extractBoilerplateBlocks(mainContent, { url, title: pageTitle });
		const { labels, units, oracleF1 } = labelBlocks(mainContent, blocks, mainGt, {
			source: 'wcxb',
			gtTitle,
			pageTitle,
			pageUrl: url,
		});

		const droppedLowF1 = split === 'train' && oracleF1 < 0.75;
		if (split === 'valid') stats.wcxbValid++;
		else if (droppedLowF1) stats.wcxbTrainDroppedLowF1++;
		else stats.wcxbTrainKept++;

		pagesMeta.push({
			id: `wcxb:${id}`,
			source: 'wcxb',
			split,
			pageType,
			domain,
			oracleF1: Number(oracleF1.toFixed(4)),
			blockCount: blocks.length,
			dropped: droppedLowF1,
		});

		if (droppedLowF1) continue;

		const pageId = `wcxb:${id}`;
		for (let i = 0; i < blocks.length; i++) {
			const b = blocks[i];
			const lbl = labels[i];
			// For train pages, omit protected & masked blocks to keep CSV compact
			if (split === 'train' && (b.protected || lbl === -1)) {
				stats.rowsTrainMasked++;
				continue;
			}
			if (split === 'train') {
				if (lbl === 1) stats.rowsTrainKeep++;
				else if (lbl === 0) stats.rowsTrainDrop++;
			} else {
				if (lbl === 1) stats.rowsValidKeep++;
				else if (lbl === 0) stats.rowsValidDrop++;
				else stats.rowsValidMasked++;
			}

			const row = [
				csvEscape(pageId),
				'wcxb',
				split,
				csvEscape(pageType),
				csvEscape(domain),
				String(b.index),
				String(b.parentIndex),
				b.protected ? '1' : '0',
				lbl === -1 ? '' : String(lbl),
			];
			for (let j = 0; j < b.features.length; j++) row.push(formatNum(b.features[j]));
			csvLines.push(row.join(','));
			stats.rowsTotal++;
		}

		if (split === 'valid') {
			// Save leaf units + ground truth for exact top-down tree pruning F1 evaluation in train.py
			validEval[pageId] = {
				pageType,
				gt: mainGt,
				units: units.map(u => [u.ownerBlockIdx, u.isProtected ? 1 : 0, u.text]),
			};
		}
	}

	// 2. Test fixtures (training targets)
	const fixtureFiles = readdirSync(fixturesDir).filter(f => f.endsWith('.html')).sort();
	for (const file of fixtureFiles) {
		stats.fixturesTotal++;
		const name = basename(file, extname(file));
		const expMdPath = join(expectedDir, `${name}.md`);
		if (!existsSync(expMdPath)) continue;

		const html = readFileSync(join(fixturesDir, file), 'utf8');
		const fmMatch = html.match(/<!--\s*(\{"url":.*?\})\s*-->/);
		const fm = fmMatch ? JSON.parse(fmMatch[1]) : {};
		const urlName = name.replace(/^[a-z]+--/, '');
		const url = fm.url || `https://${urlName}`;

		let prepared;
		try {
			const doc = parseLinkedomHTML(html, url);
			prepared = prepareMainContent(doc, url);
		} catch {
			stats.fixturesSkippedExtractor++;
			continue;
		}
		if (!prepared) {
			stats.fixturesSkippedExtractor++;
			continue;
		}

		stats.fixturesUsed++;
		const { mainContent, metadata } = prepared;
		const pageTitle = metadata.title || mainContent.ownerDocument?.querySelector('title')?.textContent || '';
		const expMd = readFileSync(expMdPath, 'utf8');
		const expHtmlPath = join(expectedDir, `${name}.html`);
		const expHtml = existsSync(expHtmlPath) ? readFileSync(expHtmlPath, 'utf8') : '';
		const { plain, expectedImages } = parseExpectedFixture(expMd, expHtml, url);

		const { blocks } = extractBoilerplateBlocks(mainContent, { url, title: pageTitle });
		const { labels, oracleF1 } = labelBlocks(mainContent, blocks, plain, {
			source: 'fixture',
			gtTitle: pageTitle,
			pageTitle,
			expectedImages,
			coverImage: metadata.image || '',
			pageUrl: url,
		});

		const pageId = `fixture:${name}`;
		pagesMeta.push({
			id: pageId,
			source: 'fixture',
			split: 'train',
			pageType: 'fixture',
			domain: `fixture:${name}`,
			oracleF1: Number(oracleF1.toFixed(4)),
			blockCount: blocks.length,
			dropped: false,
		});

		for (let i = 0; i < blocks.length; i++) {
			const b = blocks[i];
			const lbl = labels[i];
			if (b.protected || lbl === -1) {
				stats.rowsFixtureMasked++;
				continue;
			}
			if (lbl === 1) stats.rowsFixtureKeep++;
			else if (lbl === 0) stats.rowsFixtureDrop++;

			const row = [
				csvEscape(pageId),
				'fixture',
				'train',
				'fixture',
				csvEscape(`fixture:${name}`),
				String(b.index),
				String(b.parentIndex),
				'0',
				String(lbl),
			];
			for (let j = 0; j < b.features.length; j++) row.push(formatNum(b.features[j]));
			csvLines.push(row.join(','));
			stats.rowsTotal++;
		}
	}

	mkdirSync(outDir, { recursive: true });
	const csvPath = join(outDir, 'blocks.csv.gz');
	const metaPath = join(outDir, 'pages.json');
	const evalPath = join(outDir, 'valid-eval.json.gz');

	writeFileSync(csvPath, gzipSync(Buffer.from(csvLines.join('\n') + '\n', 'utf8'), { level: 6 }));
	writeFileSync(metaPath, JSON.stringify(pagesMeta, null, 2) + '\n', 'utf8');
	writeFileSync(evalPath, gzipSync(Buffer.from(JSON.stringify(validEval) + '\n', 'utf8'), { level: 6 }));

	const csvBytes = statSync(csvPath).size;
	const metaBytes = statSync(metaPath).size;
	const evalBytes = statSync(evalPath).size;
	const totalBytes = csvBytes + metaBytes + evalBytes;
	const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);

	const trainKeep = stats.rowsTrainKeep + stats.rowsFixtureKeep;
	const trainDrop = stats.rowsTrainDrop + stats.rowsFixtureDrop;
	const validLabeled = stats.rowsValidKeep + stats.rowsValidDrop;

	console.log(`Exported dataset in ${elapsedSec}s to ${outDir}`);
	console.log(`WCXB dev: ${stats.wcxbTotal} kept (${stats.wcxbSkippedOverlap} test-overlap skipped) -> ${stats.wcxbTrainKept} train kept, ${stats.wcxbTrainDroppedLowF1} train dropped (<0.75 oracle F1), ${stats.wcxbValid} valid, ${stats.wcxbSkipped} skipped`);
	console.log(`Fixtures: ${stats.fixturesTotal} total -> ${stats.fixturesUsed} used in train, ${stats.fixturesSkippedExtractor} skipped (extractor/no-main)`);
	console.log(`Rows written: ${stats.rowsTotal} total (${BOILERPLATE_FEATURE_NAMES.length} features)`);
	console.log(`  WCXB train labeled:    keep=${stats.rowsTrainKeep}, drop=${stats.rowsTrainDrop} (drop=${((100 * stats.rowsTrainDrop) / Math.max(1, stats.rowsTrainKeep + stats.rowsTrainDrop)).toFixed(1)}%)`);
	console.log(`  Fixture train labeled: keep=${stats.rowsFixtureKeep}, drop=${stats.rowsFixtureDrop} (drop=${((100 * stats.rowsFixtureDrop) / Math.max(1, stats.rowsFixtureKeep + stats.rowsFixtureDrop)).toFixed(1)}%)`);
	console.log(`  All train labeled:     keep=${trainKeep}, drop=${trainDrop} (drop=${((100 * trainDrop) / Math.max(1, trainKeep + trainDrop)).toFixed(1)}%)`);
	console.log(`  WCXB valid labeled:    keep=${stats.rowsValidKeep}, drop=${stats.rowsValidDrop}, masked=${stats.rowsValidMasked} (drop=${((100 * stats.rowsValidDrop) / Math.max(1, validLabeled)).toFixed(1)}%)`);
	console.log(`File sizes: blocks.csv.gz=${(csvBytes / 1048576).toFixed(2)} MB, valid-eval.json.gz=${(evalBytes / 1048576).toFixed(2)} MB, pages.json=${(metaBytes / 1048576).toFixed(2)} MB, total=${(totalBytes / 1048576).toFixed(2)} MB`);
}

main();
