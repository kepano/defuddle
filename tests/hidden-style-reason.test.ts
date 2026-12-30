import { describe, expect, it } from 'vitest';
import { removeHiddenElements } from '../src/removals/hidden';
import type { DebugRemoval } from '../src/types';

function createMockDoc(elements: Array<{ style: string; text: string }>) {
	const removed: string[] = [];
	const mockElements = elements.map(({ style, text }) => ({
		tagName: 'DIV',
		textContent: text,
		getAttribute: (name: string) => (name === 'style' ? style : null),
		querySelector: () => null,
		matches: () => false,
		remove: () => removed.push(text),
	}));

	const doc = {
		defaultView: null,
		querySelectorAll: () => mockElements,
	} as unknown as Document;

	return { doc, removed };
}

describe('removeHiddenElements inline style debug reason', () => {
	it('reports opacity:0 when display is present with a visible value', () => {
		const { doc, removed } = createMockDoc([
			{ style: 'display: block; opacity: 0', text: 'Faded box' },
		]);
		const removals: DebugRemoval[] = [];

		removeHiddenElements(doc, true, removals);

		expect(removed).toEqual(['Faded box']);
		expect(removals).toHaveLength(1);
		expect(removals[0].reason).toBe('opacity:0');
	});

	it('reports visibility:hidden when display is present with a visible value', () => {
		const { doc, removed } = createMockDoc([
			{ style: 'display: flex; visibility: hidden', text: 'Hidden box' },
		]);
		const removals: DebugRemoval[] = [];

		removeHiddenElements(doc, true, removals);

		expect(removed).toEqual(['Hidden box']);
		expect(removals).toHaveLength(1);
		expect(removals[0].reason).toBe('visibility:hidden');
	});

	it('reports the matched property case-insensitively', () => {
		const { doc, removed } = createMockDoc([
			{ style: 'DISPLAY: NONE', text: 'Upper display' },
			{ style: 'VISIBILITY: HIDDEN', text: 'Upper visibility' },
			{ style: 'OPACITY: 0', text: 'Upper opacity' },
		]);
		const removals: DebugRemoval[] = [];

		removeHiddenElements(doc, true, removals);

		expect(removed).toEqual(['Upper display', 'Upper visibility', 'Upper opacity']);
		expect(removals.map(r => r.reason)).toEqual([
			'display:none',
			'visibility:hidden',
			'opacity:0',
		]);
	});
});
