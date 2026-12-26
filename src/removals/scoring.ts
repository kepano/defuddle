import { FOOTNOTE_INLINE_REFERENCES, FOOTNOTE_LIST_SELECTORS } from '../constants';
import { isCJK } from '../utils';
import { getClassName } from '../utils/dom';

const contentDatePattern = /\b(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*,?\s+\d{4})\b/i;
const contentAuthorPattern = /\b(?:by|written by|author:)\s+[A-Za-z\s]+\b/i;

export interface ContentScore {
	score: number;
	element: Element;
}

// Tuple: [0:words, 1:textLen, 2:commas, 3:pCount, 4:imgCount, 5:tableCount, 6:linkLen, 7:flags(1=fnIn,2=fnList,4=date,8=author)]
export type ElementScoreStats = number[];

export class ContentScorer {
	/** Single bottom-up walk computing subtree stats for all targets. */
	static buildIndex(root: Element, targets: Set<Element>): Map<Element, ElementScoreStats> {
		const map = new Map<Element, ElementScoreStats>();
		const fnInline = new Set(root.querySelectorAll(FOOTNOTE_INLINE_REFERENCES));
		const fnList = new Set(root.querySelectorAll(FOOTNOTE_LIST_SELECTORS));

		const walk = (el: Element): number[] => {
			const s = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
			for (let c = el.firstChild; c; c = c.nextSibling) {
				if (c.nodeType === 3) {
					const v = c.nodeValue || '', n = v.length;
					if (!n) continue;
					s[1] += n;
					let inW = s[9] === 2;
					for (let i = 0; i < n; i++) {
						const ch = v.charCodeAt(i);
						if (ch === 44) s[2]++;
						if (isCJK(ch)) { s[0]++; inW = false; s[8] ||= 1; s[9] = 1; }
						else if (ch <= 32) { inW = false; s[8] ||= 1; s[9] = 1; }
						else { if (!inW) { s[0]++; inW = true; } s[8] ||= 2; s[9] = 2; }
					}
					if (n >= 6) {
						if (!(s[7] & 4) && contentDatePattern.test(v)) s[7] |= 4;
						if (!(s[7] & 8) && contentAuthorPattern.test(v)) s[7] |= 8;
					}
				} else if (c.nodeType === 1) {
					const ce = c as Element, r = walk(ce);
					s[0] += r[0] - (s[9] === 2 && r[8] === 2 ? 1 : 0);
					s[8] ||= r[8];
					if (r[9]) s[9] = r[9];
					for (let k = 1; k < 7; k++) s[k] += r[k];
					s[7] |= r[7] | (fnInline.has(ce) ? 1 : 0) | (fnList.has(ce) ? 2 : 0);
					const t = ce.tagName.toUpperCase();
					if (t === 'P') s[3]++;
					else if (t === 'IMG') s[4]++;
					else if (t === 'TABLE') s[5]++;
					else if (t === 'A') s[6] += r[1];
				}
			}
			if (targets.has(el)) map.set(el, s);
			return s;
		};

		walk(root);
		return map;
	}

	static scoreElement(element: Element, precomputed?: ElementScoreStats): number {
		const s = precomputed || this.buildIndex(element, new Set([element])).get(element)!;
		const words = s[0], fl = s[7];
		let score = words + s[3] * 10 + s[2] - (s[4] / (words || 1)) * 3 - s[5] * 5;

		try {
			const style = element.getAttribute('style') || '';
			if (style.includes('float: right') || style.includes('text-align: right') || element.getAttribute('align') === 'right') score += 5;
		} catch {}

		if (fl & 4) score += 10;
		if (fl & 8) score += 10;
		const cls = getClassName(element).toLowerCase();
		if (cls.includes('content') || cls.includes('article') || cls.includes('post')) score += 15;
		if (fl & 1) score += 10;
		if (fl & 2) score += 10;

		if (element.tagName.toLowerCase() === 'td') {
			const tbl = element.closest('table');
			if (tbl) {
				const tCls = getClassName(tbl).toLowerCase();
				if (parseInt(tbl.getAttribute('width') || '0') > 400 || tbl.getAttribute('align') === 'center' ||
					tCls.includes('content') || tCls.includes('article')) {
					const cells = Array.from(tbl.getElementsByTagName('td'));
					const idx = cells.indexOf(element as HTMLTableCellElement);
					if (idx > 0 && idx < cells.length - 1) score += 10;
				}
			}
		}

		return score * (1 - Math.min(s[6] / (s[1] || 1), 0.5));
	}

	static findBestElement(elements: Element[], minScore: number = 50, index?: Map<Element, ElementScoreStats>): Element | null {
		let best: Element | null = null, bestScore = 0;
		for (const el of elements) {
			const score = this.scoreElement(el, index && index.get(el));
			if (score > bestScore) { bestScore = score; best = el; }
		}
		return bestScore > minScore ? best : null;
	}
}
