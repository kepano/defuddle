import TurndownService from 'turndown';
import { isElement, isTextNode } from './utils';
import { escapeHtml, serializeHTML, isDirectTableChild, isDangerousUrl, stripUnsafeElements } from './utils/dom';
import { fencedLines, transformOutsideCodeFences } from './utils/code-fences';
import type { DefuddleResponse, DefuddleOptions } from './types';

// Define a type that works for both JSDOM and browser environments
type GenericElement = {
	classList?: {
		contains: (className: string) => boolean;
	};
	getAttribute: (name: string) => string | null;
	hasAttribute: (name: string) => boolean;
	querySelector: (selector: string) => Element | null;
	querySelectorAll: (selector: string) => NodeListOf<Element>;
	rows?: ArrayLike<{
		cells?: ArrayLike<{}>;
	}>;
	parentNode?: GenericElement | null;
	previousSibling?: Node | null;
	nextSibling?: GenericElement | null;
	nodeName: string;
	innerHTML: string;
	outerHTML?: string;
	children?: ArrayLike<GenericElement>;
	childNodes?: ArrayLike<Node>;
	cloneNode: (deep?: boolean) => Node;
	textContent?: string | null;
	attributes?: NamedNodeMap;
	className?: string;
	tagName?: string;
	nodeType: number;
	closest?: (selector: string) => Element | null;
};

export function isGenericElement(node: unknown): node is GenericElement {
	return node !== null && typeof node === 'object' && 'getAttribute' in node;
}

export function asGenericElement(node: any): GenericElement {
	return node as unknown as GenericElement;
}

// A task list item starts with its checkbox, directly or inside a loose
// item's first paragraph. The task-list-item class doesn't survive the
// attribute strip, so the position is what marks it.
function getLeadingCheckbox(li: GenericElement): GenericElement | null {
	let parent: GenericElement = li;
	for (let depth = 0; depth < 2; depth++) {
		const first = Array.from(parent.childNodes || []).find(
			child => !(isTextNode(child) && !(child.textContent || '').trim())
		);
		if (!first || !isElement(first)) return null;
		const el = asGenericElement(first);
		if (el.nodeName === 'INPUT') {
			return (el.getAttribute('type') || '').toLowerCase() === 'checkbox' ? el : null;
		}
		if (el.nodeName !== 'P') return null;
		parent = el;
	}
	return null;
}


// Inline math opens with $ before a non-space and closes with $ after one, not before a digit, so `$10<br>Children $5` isn't math.
const LIST_MARKER_RE = /^\s*(?:[-*+]|\d+[.)])\s/;
const CELL_ONE_LINE_RE = /```[\s\S]*?```|\$\$[\s\S]*?\$\$|\$(?=\S)(?:[^$]*?\S)?\$(?!\d)/g;
const WIDTH_DESCRIPTOR_RE = /^(\d+)w,?$/;
const DENSITY_DESCRIPTOR_RE = /^\d+(?:\.\d+)?x,?$/;

// MathML element names, used to detect whether a <math> has real MathML to fall
// back on (vs. only a rendered-text annotation). Hoisted so the sets aren't
// rebuilt on every math element during conversion.
const MATHML_NODE_NAMES = new Set([
	'annotation', 'maction', 'math', 'menclose', 'merror', 'mfenced', 'mfrac', 'mi',
	'mmultiscripts', 'mn', 'mo', 'mover', 'mpadded', 'mphantom', 'mprescripts',
	'mroot', 'mrow', 'ms', 'mspace', 'msqrt', 'mstyle', 'msub', 'msubsup',
	'msup', 'mtable', 'mtd', 'mtext', 'mtr', 'munder', 'munderover', 'none',
	'semantics'
]);

// MathML elements whose structure can't be faithfully represented by a flat
// rendered-text data-latex/alttext, so we prefer converting the MathML instead.
const COMPLEX_MATHML_NODE_NAMES = new Set([
	'menclose', 'mfrac', 'mmultiscripts', 'mover', 'mroot', 'msqrt', 'msub',
	'msubsup', 'msup', 'mtable', 'mtd', 'mtr', 'munder', 'munderover'
]);

function escapeEntityLike(value: string): string {
	return value.replace(/&(?=#\d+;|#x[\da-f]+;|[a-z][\da-z]*;)/gi, '&amp;');
}

function formatMarkdownLinkDestination(href: string): string {
	if (isDangerousUrl(href)) return '';
	href = escapeEntityLike(href)
		.replace(/\\/g, '\\\\')
		.replace(/[<>\u0000-\u001f\u007f]/g, char => encodeURIComponent(char));
	if (!/\s/.test(href)) return href.replace(/([()])/g, '\\$1');
	return `<${href}>`;
}

function formatMarkdownLinkTitle(title: string | null): string {
	if (!title) return '';
	return ` "${escapeHtml(title.replace(/[\r\n]+/g, ' ')).replace(/\\/g, '\\\\')}"`;
}

function formatFootnoteId(id: string): string {
	return id.toLowerCase().replace(/[^a-z0-9_-]/g, char =>
		'%' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

function decodeFragment(fragment: string): string {
	try {
		return decodeURIComponent(fragment);
	} catch {
		return fragment;
	}
}

function longestBacktickRun(code: string): number {
	return (code.match(/`+/g) || []).reduce((size, run) => Math.max(size, run.length), 0);
}

function formatFencedCode(code: string, language = ''): string {
	const cleanCode = code.trim();
	const safeLanguage = language.trim().split(/\s/)[0].replace(/`/g, '');
	// Table cells flatten fences into code spans, so count every backtick run.
	const fence = '`'.repeat(Math.max(3, longestBacktickRun(cleanCode) + 1));
	return `\n${fence}${safeLanguage}\n${cleanCode}\n${fence}\n`;
}

function formatCodeSpan(code: string): string {
	const text = code.replace(/\s*\n\s*/g, ' ').trim();
	const fence = '`'.repeat(longestBacktickRun(text) + 1);
	return `${fence} ${text} ${fence}`;
}

const LITERAL_MATH_COMMAND = /\\(?:text[a-z]*|mbox|hbox|vbox|verb|url|href|operatorname|tag|label|ref|eqref)(?![a-z])/i;

function formatMath(latex: string, block: boolean): string {
	// Markdown without math support still parses HTML and links inside $...$.
	const tag = block
		? /<(?=[!?/]|[a-z][a-z0-9-]*(?:[\s/>]|$)|[a-z][a-z0-9+.-]*:)/gi
		: /<(?=[!?/]|[a-z][a-z0-9-]*[\s/>]|[a-z][a-z0-9+.-]*:)/gi;
	const safeLatex = latex
		.replace(/\n\s*\n/g, '\n')
		.replace(tag, '< ')
		.replace(/\](?=[(:[])/g, '] ');
	// Preserve significant spaces in text and literal arguments.
	if (safeLatex !== latex && LITERAL_MATH_COMMAND.test(latex)) {
		return block ? `\n${formatFencedCode(latex)}\n` : formatCodeSpan(latex);
	}
	return block ? `\n$$\n${safeLatex}\n$$\n` : `$${safeLatex}$`;
}

function formatEmbed(url: string): string {
	return `\n![](${formatMarkdownLinkDestination(url)})\n`;
}

/** The href of a link around the image inside the figure, if any. */
function getImageLinkHref(img: GenericElement, figure: GenericElement): string {
	for (let parent = img.parentNode; parent && parent !== figure; parent = parent.parentNode) {
		if (parent.nodeName === 'A') return parent.getAttribute('href') || '';
	}
	return '';
}

function getBestImageSrc(node: GenericElement): string {
	const srcset = node.getAttribute('srcset');
	if (srcset) {
		let bestUrl = '';
		let bestWidth = 0;
		// Tokenize by whitespace instead of splitting on commas, because CDN
		// image URLs (e.g. Substack) can contain commas in the URL path
		// (e.g. `w_424,c_limit,f_webp`). We scan tokens and treat any token
		// matching `Nw` as a width descriptor; the preceding tokens form the URL.
		const tokens = srcset.trim().split(/\s+/);
		let urlParts: string[] = [];
		for (const token of tokens) {
			const widthMatch = token.match(WIDTH_DESCRIPTOR_RE);
			if (widthMatch) {
				const width = parseInt(widthMatch[1], 10);
				if (urlParts.length > 0 && width > bestWidth) {
					const url = urlParts.join(' ').replace(/^,\s*/, '');
					if (url && !isDangerousUrl(url)) {
						bestWidth = width;
						bestUrl = url;
					}
				}
				urlParts = [];
			} else if (DENSITY_DESCRIPTOR_RE.test(token)) {
				// Density descriptor (e.g. 2x) — skip, not used for selection
				urlParts = [];
			} else {
				urlParts.push(token);
			}
		}
		if (bestUrl) return bestUrl;
	}
	return node.getAttribute('src') || '';
}

// A run of blockquote lines carrying nothing but `>` markers and whitespace,
// including the trailing-space hard break Turndown emits for a paragraph whose only
// content is a <br>. Keeps the first line of each run and drops the rest, leaving
// the survivor byte-for-byte so the quote depth is not rewritten.
const BLANK_QUOTE_LINE_RUN = /^([ \t]*>[ \t>]*)(?:\n[ \t]*>[ \t>]*)+$/gm;

const VOID_ELEMENTS = new Set([
	'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'
]);
// Invalid CommonMark names expose the tag as Markdown text.
const HTML_TAG_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;
const HTML_ATTRIBUTE_NAME = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;
// Replace raw-text elements so character references are decoded.
const RAW_TEXT_REPLACEMENTS = new Map([['xmp', 'pre'], ['plaintext', 'pre']]);
const HIDDEN_RAW_TEXT_ELEMENTS = new Set(['noembed', 'noframes']);
// Inline HTML still parses Markdown; blank lines end HTML blocks.
const MARKDOWN_UNSAFE_CHARS = /[\n\r&<>"'`\\[\]]/g;

function encodeMarkdownUnsafe(value: string): string {
	return value.replace(MARKDOWN_UNSAFE_CHARS, char => `&#${char.charCodeAt(0)};`);
}

function serializeInertHTML(node: Node): string {
	if (isTextNode(node)) return encodeMarkdownUnsafe(node.textContent || '');
	if (!isElement(node)) return '';
	const localName = node.localName || node.nodeName.toLowerCase();
	if (HIDDEN_RAW_TEXT_ELEMENTS.has(localName.toLowerCase())) return '';
	const children = Array.from(node.childNodes, serializeInertHTML).join('');
	const name = RAW_TEXT_REPLACEMENTS.get(localName.toLowerCase()) ?? localName;
	if (!HTML_TAG_NAME.test(name)) return children;
	const attributes = Array.from(node.attributes)
		.filter(attr => HTML_ATTRIBUTE_NAME.test(attr.name))
		.map(attr => ` ${attr.name}="${encodeMarkdownUnsafe(attr.value)}"`)
		.join('');
	return VOID_ELEMENTS.has(name.toLowerCase())
		? `<${name}${attributes}>`
		: `<${name}${attributes}>${children}</${name}>`;
}

// Direct conversion can receive unsanitized HTML.
function sanitizedOuterHTML(element: Element): string {
	const clone = element.cloneNode(true) as Element;
	return stripUnsafeElements(clone) ? '' : serializeInertHTML(clone);
}

export function createMarkdownContent(content: string, url: string) {
	const turndownService = new TurndownService({
		headingStyle: 'atx',
		hr: '---',
		bulletListMarker: '-',
		codeBlockStyle: 'fenced',
		emDelimiter: '*',
		preformattedCode: true,
		keepReplacement: (_content, node) => {
			const html = sanitizedOuterHTML(node as unknown as Element);
			return (node as any).isBlock ? '\n\n' + html + '\n\n' : html;
		},
	});

	// Escape tag-like sequences (e.g. a post titled "Monte<video>") in text nodes so
	// CommonMark renderers such as Obsidian don't parse them as raw HTML and swallow the
	// following content (#285). Only escape "<" that opens an HTML tag — a name directly
	// followed by whitespace, "/", or ">". Email/URL autolinks like <a@b.com> or
	// <https://x> have "@"/":" after the name and are left intact, as is "a < b". Real
	// kept elements (video/iframe/svg/…) are DOM nodes, not text, so keep rules are safe.
	const baseEscape = (turndownService.escape as (s: string) => string).bind(turndownService);
	turndownService.escape = (s: string) => {
		const escaped = baseEscape(s);
		if (!escaped.includes('<')) return escaped;
		return escaped
			.replace(/<(?=\/?[A-Za-z][A-Za-z0-9-]*(?:\s|\/?>))/g, '\\<')
			// A tag or autolink can span adjacent text nodes.
			.replace(/<(?=[^<>\s]*$)/, '\\<')
			.replace(/<([^<>\s]+)>/g, (match, destination) =>
				isDangerousUrl(destination, false) ? `\\${match}` : match);
	};
	const escapeInlineText = (value: string): string =>
		escapeEntityLike(baseEscape(value.replace(/[\r\n]+/g, ' ')).replace(/</g, '\\<'));

	turndownService.addRule('table', {
		filter: 'table',
		replacement: function(content, node) {
			if (!isGenericElement(node)) return content;
			
			// Check if it's an equation table (ArXiv, Wikipedia)
			if (node.classList?.contains('ltx_equation') || node.classList?.contains('ltx_eqn_table') || node.classList?.contains('numblk')) {
				return handleNestedEquations(node);
			}

			// Detect layout tables (used for styling/positioning, not data).
			// Exclude the node itself: turndown's DOM has a non-spec querySelector that
			// matches the context element, so `node.querySelector('table')` returns the
			// table itself — querySelectorAll with a self-filter finds only true nesting.
			const hasNestedTables = Array.from(node.querySelectorAll('table')).some((t: any) => t !== node);
			const directCells = Array.from(node.querySelectorAll('td, th')).filter(
				(el: any) => isDirectTableChild(el, node)
			);

			const captionElement = Array.from(node.childNodes || []).find(child => child.nodeName === 'CAPTION');
			const caption = captionElement ? turndownService.turndown(serializeHTML(asGenericElement(captionElement))).trim() : '';
			const captionPrefix = caption ? `${caption}\n\n` : '';

			if (hasNestedTables || directCells.length <= 1) {
				const directRows = Array.from(node.querySelectorAll('tr')).filter(
					(el: any) => isDirectTableChild(el, node)
				);
				const cellCounts = directRows.map((tr: any) =>
					directCells.filter((cell: any) => cell.parentNode === tr).length
				);
				const isSingleColumn = directRows.length > 0
					&& new Set(cellCounts).size === 1
					&& cellCounts[0] <= 1;

				// Layout tables are used for positioning, not data: a single column, or
				// any table whose cells embed nested tables (real data tables don't). In
				// both cases flatten the cells' content — each nested data table is then
				// rendered as its own markdown table — instead of emitting a broken,
				// pipe-escaped row (#300). Multi-column layout cells read left-to-right.
				if (isSingleColumn || hasNestedTables) {
					return '\n\n' + captionPrefix + turndownService.turndown(
						directCells.map((cell: any) => serializeHTML(cell)).join('')
					) + '\n\n';
				}
			}

			// Check if the table has colspan or rowspan
			const cells = Array.from(node.querySelectorAll('td, th'));
			const hasComplexStructure = cells.some(cell =>
				isGenericElement(asGenericElement(cell)) && (cell.hasAttribute('colspan') || cell.hasAttribute('rowspan'))
			);

			if (hasComplexStructure) {
				// Clean up the table HTML
				const cleanedTable = cleanupTableHTML(node);
				return '\n\n' + cleanedTable + '\n\n';
			}

			// Process simple tables as before
			// Use node.rows/row.cells when available (browser/JSDOM), fall back to
			// querySelectorAll for environments like linkedom that lack these properties
			const tableEl = node as any;
			const rowElements: any[] = tableEl.rows && tableEl.rows.length > 0
				? Array.from(tableEl.rows)
				: Array.from(node.querySelectorAll('tr')).filter(
					(tr: any) => isDirectTableChild(tr, node)
				);
			const rows: string[][] = rowElements.map((row: any) => {
				const cellElements: any[] = row.cells && row.cells.length > 0
					? Array.from(row.cells)
					: Array.from(row.querySelectorAll('td, th')).filter(
						(cell: any) => cell.parentNode === row
					);
				return cellElements.map((cell: any) => {
					// A Markdown table row is one line, so a cell's lines join with <br>,
					// except inside math and code, which stay on one line as before
					let cellContent = turndownService.turndown(serializeHTML(cell))
						.replace(CELL_ONE_LINE_RE, segment => segment.replace(/\s*\n\s*/g, ' '))
						.split(/\n+/)
						.map(line => line.trim())
						.filter(Boolean)
						.join('<br>');
					// Escape pipe characters
					cellContent = cellContent.replace(/\|/g, '\\|');
					return cellContent;
				});
			});

			if (!rows.length) return content;

			// A markdown table's width is fixed by its separator row; parsers
			// drop body cells beyond it and pad rows that fall short. Source
			// tables can be ragged, so size every row to the widest one. This
			// preserves trailing columns the old "use row 0" logic dropped, and
			// counting cell elements (not splitting the rendered string on '|')
			// avoids miscounting escaped pipes inside cell content.
			const columnCount = Math.max(...rows.map(r => r.length));
			if (columnCount === 0) return content;

			const formatRow = (cells: string[]): string => {
				const padded = cells.length < columnCount
					? [...cells, ...Array(columnCount - cells.length).fill('')]
					: cells;
				return `| ${padded.join(' | ')} |`;
			};

			const separatorRow = `| ${Array(columnCount).fill('---').join(' | ')} |`;

			// Combine all rows
			const tableContent = [
				formatRow(rows[0]),
				separatorRow,
				...rows.slice(1).map(formatRow)
			].join('\n');

			return `\n\n${captionPrefix}${tableContent}\n\n`;
		}
	});

	turndownService.remove(['style', 'script']);

	// Keep iframes, video, audio, sup, and sub elements
	// @ts-ignore
	turndownService.keep(['iframe', 'video', 'audio', 'sup', 'sub', 'svg', 'math']);
	turndownService.addRule('button', {
		filter: 'button',
		replacement: (content: string) => content
	});

	turndownService.addRule('list', {
		filter: ['ul', 'ol'],
		replacement: function (content: string, node: Node) {
			// Remove trailing newlines/spaces from content
			content = content.trim();

			const element = node as unknown as GenericElement;
			const parent = element.parentNode;
			// A ul/ol directly inside another ul/ol(not in <li>)
			const isMalformedNestedInList = !!parent && (parent.nodeName === 'UL' || parent.nodeName === 'OL');

			if (isMalformedNestedInList) {
				// Tab indentation for malformed markup
				return content.split('\n').map(line => line && '\t' + line).join('\n') + '\n';
			}

			// Add a newline before the list if it's a top-level list
			return '\n' + content + '\n';
		}
	});

	// Lists with tab indentation
	turndownService.addRule('listItem', {
		filter: 'li',
		replacement: function (content: string, node: Node, options: TurndownService.Options) {
			if (!isGenericElement(node)) return content;

			// Handle task list items
			const checkbox = getLeadingCheckbox(node);
			let taskListMarker = '';

			if (checkbox) {
				// Remove the checkbox from content since we'll add markdown checkbox
				content = content.replace(/<input[^>]*>/, '');
				taskListMarker = checkbox.hasAttribute('checked') ? '[x] ' : '[ ] ';
			}

			const lines = content.replace(/\n+$/, '').split('\n');
			const inFence = fencedLines(lines);
			// Keep one blank line between the item's blocks, so a paragraph, quote,
			// table or code block after the first line stays its own block. A nested
			// list can follow its line directly, which keeps tight lists tight.
			content = lines
				.map((line, i) => {
					if (line.length > 0 || inFence[i]) return i === 0 ? line : '\t' + line;
					const next = lines.slice(i + 1).find(l => l.length > 0);
					const separatesBlocks = lines[i - 1] && next && !LIST_MARKER_RE.test(next);
					return separatesBlocks ? '' : null;
				})
				.filter((line): line is string => line !== null)
				.join('\n');

			let prefix = options.bulletListMarker + ' ';
			let parent = node.parentNode;

			if (parent && isGenericElement(parent) && parent.nodeName === 'OL') {
				let start = parent.getAttribute('start');
				let index = 1;
				const children = Array.from(parent.children || []);
				for (let i = 0; i < children.length; i++) {
					if (children[i] === node) {
						index = i + 1;
						break;
					}
				}
				prefix = (start ? Number(start) + index - 1 : index) + '. ';
			}

			return prefix + taskListMarker + content.trim() + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
		}
	});

	turndownService.addRule('figure', {
		filter: 'figure',
		replacement: function(content, node) {
			if (!isGenericElement(node)) return content;

			// A gallery's own figures convert one by one.
			if (node.querySelector('figure')) return content;

			const images = Array.from(node.querySelectorAll('img')).map(asGenericElement);
			const figcaption = node.querySelector('figcaption');

			if (images.length === 0) return content;

			// If the figure contains <p> elements outside of <figcaption>, it's a
			// content wrapper (e.g. Medium's layout), not an image figure. Let
			// Turndown process its children normally instead of treating the whole
			// thing as a single image.
			const hasParagraphsOutsideFigcaption = Array.from(node.querySelectorAll('p')).some((p) => {
				let ancestor = asGenericElement(p).parentNode;
				while (ancestor && ancestor !== node) {
					if (ancestor.nodeName === 'FIGCAPTION') return false;
					ancestor = ancestor.parentNode;
				}
				return true;
			});
			if (hasParagraphsOutsideFigcaption) return content;

			const imageMarkdown = images.map(img => {
				const alt = escapeInlineText(img.getAttribute('alt') || '');
				const src = formatMarkdownLinkDestination(getBestImageSrc(img));
				if (!src) return alt;
				const href = getImageLinkHref(img, node);
				return href ? `[![${alt}](${src})](${formatMarkdownLinkDestination(href)})` : `![${alt}](${src})`;
			}).filter(Boolean).join('\n\n');
			let caption = '';

			if (figcaption && isGenericElement(figcaption)) {
				const tagSpan = figcaption.querySelector('.ltx_tag_figure');
				const tagText = tagSpan && isGenericElement(tagSpan) ? tagSpan.textContent?.trim() : '';
				
				const captionMarkdown = turndownService.turndown(serializeHTML(figcaption));
				
				// Combine tag and processed caption
				caption = `${escapeInlineText(tagText || '')} ${captionMarkdown}`.trim();
			}

			return `${imageMarkdown}\n\n${caption}\n\n`;
		}
	});

	// Prefer the highest-resolution image from srcset over the small fallback in src
	turndownService.addRule('image', {
		filter: 'img',
		replacement: function(content, node) {
			if (!isGenericElement(node)) return content;
			const alt = escapeInlineText(node.getAttribute('alt') || '');
			const src = formatMarkdownLinkDestination(getBestImageSrc(node));
			const titlePart = formatMarkdownLinkTitle(node.getAttribute('title'));
			return src ? `![${alt}](${src}${titlePart})` : '';
		}
	});

	// Use Obsidian format for YouTube embeds and tweets
	turndownService.addRule('embedToMarkdown', {
		filter: function (node: Node): boolean {
			if (!isGenericElement(node)) return false;
			const src = node.getAttribute('src');
			return !!src && (
				!!src.match(/(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/) ||
				!!src.match(/(?:twitter\.com|x\.com)/)
			);
		},
		replacement: function (content: string, node: Node): string {
			if (!isGenericElement(node)) return content;
			const src = node.getAttribute('src');
			if (src) {
				const youtubeMatch = src.match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\/(?:embed\/|watch\?v=)?([a-zA-Z0-9_-]+)/);
				if (youtubeMatch && youtubeMatch[1]) {
					return formatEmbed(`https://www.youtube.com/watch?v=${youtubeMatch[1]}`);
				}
				// Direct URL: /user/status/id
				const tweetDirectMatch = src.match(/(?:https?:\/\/)?(?:www\.)?(?:twitter\.com|x\.com)\/([A-Za-z0-9_]+)\/status\/([0-9]+)/);
				if (tweetDirectMatch) {
					return formatEmbed(`https://x.com/${tweetDirectMatch[1]}/status/${tweetDirectMatch[2]}`);
				}
				// Platform embed: ?id=
				const tweetEmbedMatch = src.match(/(?:https?:\/\/)?(?:platform\.)?twitter\.com\/embed\/Tweet\.html\?.*?id=([0-9]+)/);
				if (tweetEmbedMatch) {
					return formatEmbed(`https://x.com/i/status/${tweetEmbedMatch[1]}`);
				}
			}
			return content;
		}
	});

	// Bold and italic markers next to a line break or across a blank line, as
	// around a table, don't parse and would be left as literal text
	turndownService.addRule('emphasis', {
		filter: ['b', 'strong', 'i', 'em'],
		replacement: (content, node, options) => {
			if (!content.trim()) return '';
			if (/^\s|\s$|\n\n/.test(content)) return content;
			const delimiter = /^(B|STRONG)$/.test(node.nodeName) ? options.strongDelimiter : options.emDelimiter;
			return delimiter + content + delimiter;
		}
	});

	turndownService.addRule('highlight', {
		filter: 'mark',
		replacement: function(content) {
			return '==' + content + '==';
		}
	});

	turndownService.addRule('strikethrough', {
		filter: (node: Node) => 
			node.nodeName === 'DEL' || 
			node.nodeName === 'S' || 
			node.nodeName === 'STRIKE',
		replacement: function(content) {
			return '~~' + content + '~~';
		}
	});

	turndownService.addRule('link', {
		filter: 'a',
		replacement: function(content, node) {
			if (!isGenericElement(node)) return content;
			const href = node.getAttribute('href');
			if (!href) return content;
			const title = formatMarkdownLinkTitle(node.getAttribute('title'));
			const destination = formatMarkdownLinkDestination(href);
			if (!destination) return content;
			return `[${content}](${destination}${title})`;
		}
	});

	// Add a new custom rule for complex link structures
	turndownService.addRule('complexLinkStructure', {
		filter: function (node, options) {
			return (
				node.nodeName === 'A' &&
				node.childNodes.length > 1 &&
				Array.from(node.childNodes).some(child => ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(child.nodeName))
			);
		},
		replacement: function (content, node, options) {
			if (!isGenericElement(node)) return content;
			const href = node.getAttribute('href');
			const title = node.getAttribute('title');
			
			// Extract the heading — use outerHTML to preserve the heading tag
			const headingNode = node.querySelector('h1, h2, h3, h4, h5, h6');
			const headingContent = headingNode ? turndownService.turndown((headingNode as any).outerHTML) : '';
			
			// Remove the heading from the content
			if (headingNode) {
				headingNode.remove();
			}
			
			// Convert the remaining content
			const remainingContent = turndownService.turndown(serializeHTML(node));
			
			// Construct the new markdown
			let markdown = `${headingContent}\n\n${remainingContent}\n\n`;
			const destination = formatMarkdownLinkDestination(href || '');
			if (destination) {
				markdown += `[View original](${destination}${formatMarkdownLinkTitle(title)})`;
			}
			
			return markdown;
		}
	});

	turndownService.addRule('arXivEnumerate', {
		filter: (node) => {
			return node.nodeName === 'OL' && isGenericElement(node) && (node.classList?.contains('ltx_enumerate') ?? false);
		},
		replacement: function(content, node) {
			if (!isGenericElement(node)) return content;
			
			const items = Array.from(node.children || []).map((item, index) => {
				if (isGenericElement(item)) {
					const itemContent = (serializeHTML(item) || '').replace(/^<span class="ltx_tag ltx_tag_item">\d+\.<\/span>\s*/, '');
					return `${index + 1}. ${turndownService.turndown(itemContent)}`;
				}
				return '';
			});
			
			return '\n\n' + items.join('\n\n') + '\n\n';
		}
	});

	turndownService.addRule('citations', {
		filter: (node: Node): boolean => {
			if (isGenericElement(node)) {
				const id = node.getAttribute('id');
				return node.nodeName === 'SUP' && id !== null && id.startsWith('fnref:');
			}
			return false;
		},
		replacement: (content, node) => {
			if (!isGenericElement(node)) return content;
			const referenceId = node.getAttribute('id')!.slice('fnref:'.length);
			// Nested conversions may not contain the footnote definition.
			const linkedId = decodeFragment(node.querySelector('a[href^="#fn:"]')?.getAttribute('href')?.slice('#fn:'.length) || '');
			const ownerDoc = (node as unknown as Element).ownerDocument;
			const primaryId = linkedId || (ownerDoc?.getElementById(`fn:${referenceId}`)
				? referenceId : referenceId.replace(/-\d+$/, ''));
			return `[^${formatFootnoteId(primaryId)}]`;
		}
	});

	// Footnotes list
	turndownService.addRule('footnotesList', {
		filter: (node: Node): boolean => {
			if (isGenericElement(node)) {
				const parentNode = node.parentNode;
				return (
					node.nodeName === 'OL' &&
					parentNode !== null &&
					isGenericElement(parentNode) &&
					parentNode.getAttribute('id') === 'footnotes'
				);
			}
			return false;
		},
		replacement: (content, node) => {
			if (!isGenericElement(node)) return content;
			
			const references = Array.from(node.children || []).map(li => {
				let id;
				if (isGenericElement(li)) {
					const liId = li.getAttribute('id');
					if (liId !== null) {
						if (liId.startsWith('fn:')) {
							id = liId.replace('fn:', '');
						} else {
							const match = liId.split('/').pop()?.match(/cite_note-(.+)/);
							id = match ? match[1] : liId;
						}
					}
					
					// Remove the leading sup element if its content matches the footnote id
					const supElement = li.querySelector('sup');
					if (supElement && isGenericElement(supElement) && supElement.textContent?.trim() === id) {
						supElement.remove();
					}
					
					const referenceContent = turndownService.turndown(serializeHTML(li));
					// Remove the backlink from the footnote content
					const cleanedContent = referenceContent.replace(/\s*↩︎$/, '').trim();
					return `[^${formatFootnoteId(id || '')}]: ${cleanedContent}`;
				}
				return '';
			});
			return '\n\n' + references.join('\n\n') + '\n\n';
		}
	});

	// General removal rules for varous website elements
	turndownService.addRule('removals', {
		filter: function (node) {
			if (!isGenericElement(node)) return false;
			// Remove the Defuddle backlink from the footnote content
			if (node.getAttribute('href')?.includes('#fnref')) return true;
			if (node.classList?.contains('footnote-backref')) return true;
			return false;
		},
		replacement: function (content, node) {
			return '';
		}
	});

	turndownService.addRule('handleTextNodesInTables', {
		filter: function (node: any): boolean {
			return isTextNode(node) && 
				   node.parentNode !== null && 
				   node.parentNode.nodeName === 'TD';
		},
		replacement: function (content: string): string {
			return content;
		}
	});

	turndownService.addRule('preformattedCode', {
		filter: (node) => {
			return node.nodeName === 'PRE';
		},
		replacement: (content, node) => {
			if (!isGenericElement(node)) return content;
			
			const codeElement = node.querySelector('code');
			if (!codeElement || !isGenericElement(codeElement)) return content;
			
			const language = codeElement.getAttribute('data-lang')
				|| codeElement.getAttribute('data-language')
				|| codeElement.getAttribute('class')?.match(/language-(\w+)/)?.[1]
				|| node.getAttribute('data-language')
				|| '';
			const code = codeElement.textContent || '';
			
			return formatFencedCode(code, language);
		}
	});

	turndownService.addRule('math', {
		filter: (node) => {
			return node.nodeName.toLowerCase() === 'math' || 
				(isGenericElement(node) && 
				(node.classList?.contains('mwe-math-element') || 
				node.classList?.contains('mwe-math-fallback-image-inline') || 
				node.classList?.contains('mwe-math-fallback-image-display')));
		},
		replacement: (content, node) => {
			if (!isGenericElement(node)) return content;

			let latex = extractLatex(node);

			// Remove leading and trailing whitespace
			latex = latex.trim();

			// Check if the math element is within a table
			const isInTable = typeof node.closest === 'function' ? node.closest('table') !== null : false;

			// Check if it's an inline or block math element
			if (!isInTable && (
				node.getAttribute('display') === 'block' || 
				node.classList?.contains('mwe-math-fallback-image-display') || 
				isOnlyMathInParagraph(node) ||
				(node.parentNode && isGenericElement(node.parentNode) && 
				node.parentNode.classList?.contains('mwe-math-element') && 
				node.parentNode.previousSibling && isGenericElement(node.parentNode.previousSibling) && 
				node.parentNode.previousSibling.nodeName.toLowerCase() === 'p')
			)) {
				latex = formatBlockLatex(latex);
				return formatMath(latex, true);
			} else {
				// For inline math, ensure there's a space before and after only if needed
				const prevNode = node.previousSibling;
				const nextNode = node.nextSibling;
				const prevChar = prevNode?.textContent?.slice(-1) || '';
				const nextChar = nextNode?.textContent?.[0] || '';

				const isStartOfLine = !prevNode || (isTextNode(prevNode) && prevNode.textContent?.trim() === '');
				const isEndOfLine = !nextNode || (isTextNode(nextNode) && nextNode.textContent?.trim() === '');

				// Turndown already moves edge whitespace outside the element.
				const text = node.textContent || '';
				const leftSpace = (!isStartOfLine && !/^\s/.test(text) && /[\p{L}\p{N}]/u.test(prevChar)) ? ' ' : '';
				const rightSpace = (!isEndOfLine && !/\s$/.test(text) && /[\p{L}\p{N}]/u.test(nextChar)) ? ' ' : '';

				return `${leftSpace}${formatMath(latex, false)}${rightSpace}`;
			}
		}
	});

	turndownService.addRule('katex', {
		filter: (node) => {
			return isGenericElement(node) && 
				   (node.classList?.contains('math') || node.classList?.contains('katex'));
		},
		replacement: (content, node) => {
			if (!isGenericElement(node)) return content;

			// Try to find the original LaTeX content
			// 1. Check data-latex attribute
			let latex = node.getAttribute('data-latex');
			
			// 2. If no data-latex, try to get from .katex-mathml
			if (!latex) {
				const mathml = node.querySelector('.katex-mathml annotation[encoding="application/x-tex"]');
				latex = mathml && isGenericElement(mathml) ? mathml.textContent || '' : '';
			}

			// 3. If still no content, use text content as fallback
			if (!latex) {
				latex = node.textContent?.trim() || '';
			}

			// Determine if it's an inline formula
			const mathElement = node.querySelector('.katex-mathml math');
			const isInline = node.classList?.contains('math-inline') || 
				(mathElement && isGenericElement(mathElement) && mathElement.getAttribute('display') !== 'block');
			
			return formatMath(latex, !isInline);
		}
	});

	// All callout types (GitHub alerts, Bootstrap alerts, callout asides) are
	// standardized to div.callout[data-callout] in callouts.ts
	turndownService.addRule('callout', {
		filter: (node) => {
			return (
				isGenericElement(node) &&
				!!node.getAttribute('data-callout') &&
				node.classList?.contains('callout')
			);
		},
		replacement: (content, node) => {
			if (!isGenericElement(node)) return content;
			const rawType = node.getAttribute('data-callout') || 'note';
			const type = /^[a-z0-9_-]+$/i.test(rawType) ? rawType : 'note';

			// Fold indicator: data-callout-fold="-" means collapsed,
			// "+" means collapsible but open, absent means not foldable
			const fold = node.getAttribute('data-callout-fold');
			const foldIndicator = fold === '-' || fold === '+' ? fold : '';

			// Extract title from .callout-title-inner
			const titleInner = node.querySelector('.callout-title-inner');
			const title = escapeInlineText(titleInner?.textContent?.trim() || type.charAt(0).toUpperCase() + type.slice(1));

			// Remove the title from the DOM so it doesn't appear in content
			const titleDiv = node.querySelector('.callout-title');
			if (titleDiv) {
				titleDiv.remove();
			}

			// Re-convert without the title element
			const contentEl = node.querySelector('.callout-content');
			const calloutContent = contentEl
				? turndownService.turndown(serializeHTML(contentEl))
				: turndownService.turndown(serializeHTML(node));

			const lines = calloutContent.trim().split('\n');
			const quotedContent = lines.map(line => `> ${line}`).join('\n');

			return `\n\n> [!${type}]${foldIndicator} ${title}\n${quotedContent}\n\n`;
		}
	});

	function handleNestedEquations(element: GenericElement): string {
		const mathElements = element.querySelectorAll('math');
		if (mathElements.length === 0) return '';

		return Array.from(mathElements).map(mathElement => {
			const annotation = mathElement.querySelector('annotation[encoding="application/x-tex"]');
			const latex = annotation?.textContent?.trim() || mathElement.getAttribute('alttext')?.trim();
			if (latex) {
				const isInline = mathElement.closest('.ltx_eqn_inline, .mwe-math-element-inline') !== null;
				return formatMath(latex, !isInline);
			}
			return '';
		}).join('\n\n');
	}

	function cleanupTableHTML(element: GenericElement): string {
		const allowedAttributes = ['src', 'href', 'style', 'align', 'width', 'height', 'rowspan', 'colspan', 'bgcolor', 'scope', 'valign', 'headers'];
		
		const cleanElement = (element: Element) => {
			Array.from(element.attributes).forEach(attr => {
				if (!allowedAttributes.includes(attr.name)) {
					element.removeAttribute(attr.name);
				}
			});
			element.childNodes.forEach(child => {
				if (isElement(child)) {
					cleanElement(child);
				}
			});
		};

		// Create a clone of the table to avoid modifying the original DOM
		const tableClone = element.cloneNode(true) as HTMLTableElement;
		cleanElement(tableClone);
		return stripUnsafeElements(tableClone) ? '' : serializeInertHTML(tableClone);
	}

	function extractLatex(element: GenericElement): string {
		const annotation = element.querySelector('annotation[encoding="application/x-tex"]');
		if (annotation?.textContent?.trim()) {
			return annotation.textContent.trim();
		}

		const latex = element.getAttribute('data-latex');
		const alttext = element.getAttribute('alttext');
		const hasMathML = hasMathMLChildren(element);
		const hasComplexMathML = hasComplexMathMLChildren(element);

		if (latex && (!hasMathML || isTrustworthyLatexAttribute(latex, hasComplexMathML))) {
			return latex.trim();
		} else if (alttext && (!hasMathML || isTrustworthyLatexAttribute(alttext, hasComplexMathML))) {
			return alttext.trim();
		}

		// Fallback: convert MathML → LaTeX for renderers like MathJax SVG that embed no LaTeX.
		// Fails silently when mathml-to-latex is unavailable (core bundle).
		if (element.nodeName.toLowerCase() === 'math' && hasMathML) {
			const converted = convertMathMLToLatex(element);
			if (converted) return converted;
		}

		if (latex) return latex.trim();
		if (alttext) return alttext.trim();
		return '';
	}

	function hasMathMLChildren(element: GenericElement): boolean {
		return Array.from(element.children || []).some(child => {
			const namespace = (child as unknown as Element).namespaceURI;
			return namespace === 'http://www.w3.org/1998/Math/MathML' ||
				MATHML_NODE_NAMES.has(child.nodeName.toLowerCase());
		});
	}

	function hasComplexMathMLChildren(element: GenericElement): boolean {
		const visit = (node: GenericElement): boolean => {
			if (COMPLEX_MATHML_NODE_NAMES.has(node.nodeName.toLowerCase())) {
				return true;
			}

			return Array.from(node.children || []).some(child => visit(child));
		};

		return visit(element);
	}

	function convertMathMLToLatex(element: GenericElement): string {
		try {
			const { MathMLToLaTeX } = require('mathml-to-latex');
			const mathML = (element.outerHTML || `<math>${element.innerHTML}</math>`)
				.replace(/&amp;nbsp;/g, '&#xA0;')
				.replace(/&nbsp;/g, '&#xA0;');
			return MathMLToLaTeX.convert(mathML).trim();
		} catch (e) {
			// not available or conversion failed
		}
		return '';
	}

	function isLikelyLatexSource(value: string): boolean {
		return /\\[a-zA-Z]+|[_^{}]|[$&]|\\\\|\\begin\{/.test(value);
	}

	function isTrustworthyLatexAttribute(value: string, hasComplexMathML: boolean): boolean {
		if (isLikelyLatexSource(value)) return true;

		const trimmed = value.trim();
		if (!trimmed) return false;

		if (hasComplexMathML) return false;

		// Rendered prose fragments such as "fan-outfan-in" can be written into
		// data-latex by upstream normalizers. Keep simple symbolic text like
		// "AB", "A, B", or "∑", but prefer MathML for hyphenated word fragments.
		return !/[a-zA-Z]{3,}-[a-zA-Z]{2,}/.test(trimmed);
	}

	function hasLatexEnvironment(value: string): boolean {
		return /\\begin\{[^}]+\}/.test(value);
	}

	function formatBlockLatex(value: string): string {
		const latex = value.trim();
		if (!latex) return latex;

		// mathml-to-latex wraps an unfenced <mtable> in a bare matrix
		// environment. In block math these are aligned equation systems rather
		// than matrices, so realign at the & columns.
		const bareMatrix = latex.match(/^\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}$/);
		if (bareMatrix && !hasLatexEnvironment(bareMatrix[1])) {
			return `\\begin{aligned}\n${bareMatrix[1].trim()}\n\\end{aligned}`;
		}

		if (hasLatexEnvironment(latex)) return latex;

		if (latex.includes('\\\\') || latex.includes('&')) {
			return `\\begin{aligned}\n${latex}\n\\end{aligned}`;
		}

		return latex;
	}

	function isOnlyMathInParagraph(element: GenericElement): boolean {
		const parent = element.parentNode;
		if (!parent || !isGenericElement(parent) || parent.nodeName.toLowerCase() !== 'p') {
			return false;
		}

		const elementChildren = Array.from(parent.children || []);
		if (elementChildren.length !== 1 || elementChildren[0] !== element) {
			return false;
		}

		const currentNode = element as unknown as Node;
		return Array.from(parent.childNodes || []).every(child => {
			return child === currentNode || (isTextNode(child) && child.textContent?.trim() === '');
		});
	}

	try {
		// Strip <wbr> tags — word break opportunity hints that are invisible in
		// browsers but would insert unwanted spaces during Turndown conversion.
		content = content.replace(/<wbr\s*\/?>/gi, '');

		let markdown = turndownService.turndown(content);

		// Remove the title from the beginning of the content if it exists
		const titleMatch = markdown.match(/^# .+\n+/);
		if (titleMatch) {
			markdown = markdown.slice(titleMatch[0].length);
		}

		markdown = transformOutsideCodeFences(markdown, text => text
			// Remove any empty links e.g. [](example.com) that remain, and lines left empty by them
			// But don't affect image links like ![](image.jpg)
			.replace(/^[ \t]*(?<!!)\[]\([^)]+\)[ \t]*\n/gm, '')
			.replace(/(?<!!)\[]\([^)]+\)/g, '')
			// Add a space between exclamation marks and image syntax ![
			// e.g. "Yey!![IMG](url)" becomes "Yey! ![IMG](url)" to prevent
			// the parser from misinterpreting the ! as part of the image markup.
			// Also handles linked images: "Yey![![IMG](src)](href)"
			.replace(/!(?=!\[|\[!\[)/g, '! ')
			// Remove any consecutive newlines more than two
			.replace(/\n{3,}/g, '\n\n')
			// Collapse runs of empty blank blockquote lines that start with a >
			.replace(BLANK_QUOTE_LINE_RUN, '$1'));

		return markdown.trim();
	} catch (error) {
		console.error('Error converting HTML to Markdown:', error);
		console.log('Problematic content:', content.substring(0, 1000) + '...');
		const fence = '`'.repeat(Math.max(3, ...[...content.matchAll(/`+/g)].map(match => match[0].length + 1)));
		return `Partial conversion completed with errors. Original HTML:\n\n${fence}html\n${content}\n${fence}`;
	}
}

export function toMarkdown(
	result: DefuddleResponse,
	options: DefuddleOptions,
	url: string
): void {
	if (options.markdown) {
		result.content = createMarkdownContent(result.content, url);
	} else if (options.separateMarkdown) {
		result.contentMarkdown = createMarkdownContent(result.content, url);
	}
}
