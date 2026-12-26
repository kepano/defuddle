// Entry point elements
// These are the elements that will be used to find the main content
export const ENTRY_POINT_ELEMENTS = [
	'#post',
	'.post-content',
	'.post-body',
	'.article-content',
	'#article-content',
	'.js-article-content',
	'.article_post',
	'.article-wrapper',
	'.entry-content',
	'.content-article',
	'.instapaper_body',
	'.post',
	'.markdown-body',
	'article',
	'[role="article"]',
	'main',
	'[role="main"]',
	'.article-body',
	'#content',
	'body' // ensures there is always a match
];
export const ENTRY_POINT_ELEMENTS_JOINED = ENTRY_POINT_ELEMENTS.join(',');

const wordSet = (s: string) => new Set(s.split(' '));

export const MOBILE_WIDTH = 600;
export const BLOCK_ELEMENTS = 'div section article main aside header footer nav content'.split(' ');
export const BLOCK_ELEMENTS_SELECTOR = BLOCK_ELEMENTS.join(',');
export const BLOCK_ELEMENTS_SET = new Set(BLOCK_ELEMENTS);

// All block-level HTML elements (includes BLOCK_ELEMENTS + semantic content blocks)
export const BLOCK_LEVEL_ELEMENTS = new Set([
	...BLOCK_ELEMENTS,
	...'p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd pre blockquote figure figcaption table thead tbody tfoot tr td th details summary address hr form fieldset'.split(' ')
]);

// Elements that should not be unwrapped
export const PRESERVE_ELEMENTS = wordSet('pre code table thead tbody tr td th ul ol li dl dt dd figure figcaption picture details summary blockquote form fieldset');

// Inline elements that should not be unwrapped
export const INLINE_ELEMENTS = wordSet('a span strong em i b u code br small sub sup mark date del ins q abbr cite relative-time time font');

// Selectors to be removed
const HIDDEN_EXACT_SKIP_SELECTORS = [
	'[hidden]',
	'[aria-hidden="true"]',
	'.hidden',
	'.invisible',
];

// Paywall sites (e.g. Future PLC) mark gated paragraphs with
// aria-hidden="true" + class="paywall". Preserve those so the
// article text isn't stripped.
const HIDDEN_EXACT_SELECTORS = HIDDEN_EXACT_SKIP_SELECTORS.map(s =>
	s === '[aria-hidden="true"]' ? '[aria-hidden="true"]:not([class*="math"]):not(svg):not([class*="paywall"])' : s
);

// Pre-joined selector strings (these arrays are constant)
export const HIDDEN_EXACT_SELECTOR = HIDDEN_EXACT_SELECTORS.join(',');
export const HIDDEN_EXACT_SKIP_SELECTOR = HIDDEN_EXACT_SKIP_SELECTORS.join(',');

export const COMMENT_CONTAINER_SELECTOR = '[id="comments" i],[id="comment" i],.comments,.comment-list,.comments-section,[class*="comments-container" i]';

export const EXACT_SELECTORS = [
	// scripts, styles
	'noscript',
	'script:not([type^="math/"])',
	'style',
	'meta',
	'link',
	'template',

	// empty or invisible media elements (audio without controls is hidden per HTML spec)
	'audio:not([controls])',
	'video:not([src]):not(:has(source))',

	// JW Player embeds (removes entire player including controls, shortcuts, overlays)
	'.jwplayer',

	// ads
	'.ad',
	'[class^="ad-" i]',
	'[class$="-ad" i]:not([class~="with-ad" i])', // mixed article/ad wrappers (Puck)
	'[id^="ad-" i]',
	'[id$="-ad" i]',
	'[role="banner" i]',
	'[alt*="advert" i]',
	'.promo',
	'.alert',
	'[rel="sponsored" i]',

	// comments
	COMMENT_CONTAINER_SELECTOR,

	// cover images
	'div[class*="cover-"]',
	'div[id*="cover-"]',

	// breadcrumbs & jump controls
	'ads-breadcrumbs',
	'.breadcrumb',
	'.breadcrumbs',
	'.jumpto',

	// header, nav
	'header',
	'.header',
	'#header',
	'#Header',
	'#banner',
	'#Banner',
	'nav',
	'.navigation',
	'#navigation',
	'[role="navigation" i]',
	'[role="dialog" i]',
	'[role="alertdialog" i]',
	'[role*="complementary" i]',
	'[class*="pagination" i]',
	'.menu',
	'#siteSub',
	'.previous',

	// metadata
	'.author',
	'.Author',
	'.about-author',
	'[class$="_bio"]',
	'#categories',
	'.date',
	'#date',
	'.entry-meta',
	'.meta',
	'.tags',
	'#tags',
	'[rel="tag"]',
	'.headline',
	'#headline',
	'#title',
	'.page-title',
	'[href*="/author/"]',
	'a[href*="copyright.com"]',
	'a[href*="google.com/preferences"]',
	'[href="#top"]',
	'[href="#content"]',
	'[href="#site-content"]',
	'[href="#main-content"]',
	'[href^="#main"]',
	'[src*="author"]',

	// table of contents
	'.toc',
	'#toc',
	'[href*="#toc"]',

	// footer
	'footer',
	'.footer',

	// inputs, forms, elements
	'.aside',
	'aside',
	'button',
	'canvas',
	'date',
	'dialog',
	'fieldset',
	'form',
	'input:not([type="checkbox"])',
	// UI toggle checkboxes (sidebar/menu/nav/hamburger patterns).
	// Markdown task list checkboxes use class="task-list-item-checkbox", so
	// none of these patterns affect them.
	'input[type="checkbox"][class*="sidebar" i]',
	'input[type="checkbox"][id*="sidebar" i]',
	'input[type="checkbox"][id*="hamburger" i]',
	'input[type="checkbox"][class*="toggle" i]',
	'input[type="checkbox"][id*="toggle" i]',
	'input[type="checkbox"][class*="trigger" i]',
	'input[type="checkbox"][id*="trigger" i]',
	'label',
	'option',
	'select',
	'[role="listbox"]',
	'[role="option"]',
	'textarea',

	// hidden
	...HIDDEN_EXACT_SELECTORS,
	// Note: [style*="display: none"] removed — substring match causes false positives
	// with CSS custom properties like --footer-display: none. The removeHiddenElements
	// step handles inline style detection with a proper regex.

	// iframes
	'iframe:not([src])',

	// logos
	'[class="logo" i]',
	'#logo',
	'#Logo',

	// newsletter
	'#newsletter',
	'.subscribe',

	// Substack inline clutter
	'[data-component-name="ButtonCreateButton"]',
	'[data-component-name="DigestPostEmbed"]',
	'[data-component-name="SubscribeWidgetToDOM"]',
	'[class*="digestPostEmbed"]', // class has hash suffix in browser-rendered DOM
	'[aria-label="Voiceover player"]', // sits outside the post body on custom domains

	// hidden for print / non-content
	'.noprint',
	'.nocontent',
	'[data-print-layout="hide" i]',

	// footnotes, citations, wiki chrome
	'span.ltx_tag_bibitem',
	'.mw-editsection',
	'.mw-cite-backlink',
	'a[href^="#"][class*="anchor" i]',
	'a[href^="#"][class*="ref" i]:not(.ltx_ref):not(.footnote-backref):not(.reference)',

	// sidebar
	'.sidebar',
	'#sidebar',
	'#Sidebar',
	'#side-bar',
	'#secondary',

	// sitemap
	'[href*="/sitemap/sitemap.xml"]', // Medium.com

	// skip links
	'[aria-label*="skip" i]',

	// social
	'[title^="Share on" i]',
	'.social-share',

	// dismiss/close buttons
	'[aria-label="Dismiss" i]',
	'[aria-label="Close" i]',

	// icon SVGs (Font Awesome)
	'svg[data-icon]',

	// other
	'.copyright',
	'#copyright',
	'.gutter',
	'table.infobox',
	'[data-orientation="vertical"]',
	'[data-testid="issue-metadata-sticky"]', // GitHub
];

export const EXACT_SELECTORS_JOINED = EXACT_SELECTORS.join(',');

// Selectors for footnotes and citations
export const FOOTNOTE_INLINE_REFERENCES = [
	'sup.reference',
	'cite.ltx_cite',
	'sup[id^="fnr"]',
	'span[id^="fnr"]',
	'span[class*="footnote_ref"]',
	'span[class*="footnote-ref"]',
	'span.footnote-link',
	'a.citation',
	'a[id^="ref-link"]',
	'a[href^="#fn"]',
	'a[href^="#cite"]',
	'a[href^="#reference"]',
	'a[href^="#footnote"]',
	'a[href^="#r"]', // Common in academic papers
	'a[href^="#b"]', // Common for bibliography references
	'a[href*="cite_note"]',
	'a[href*="cite_ref"]',
	'a.footnote-anchor', // Substack
	'span.footnote-hovercard-target a', // Substack
	'a[role="doc-biblioref"]', // Science.org
	'a[id^="fnref"]',
	'a[id^="ref-link"]', // Nature.com
	'sup.footnoteref', // Wikidot
	'sup.footnote-reference', // pulldown-cmark / mdBook / zola
	'sup[data-fn] > a[href^="#"]', // WordPress block editor footnotes
	'sup[id^="ftnt_ref"] a[href^="#ftnt"]', // Google Docs/Sites
	'span.easy-footnote > a[href^="#easy-footnote-bottom-"]', // Easy Footnotes WP plugin
	'a.footnote[href^="#"]', // GNU Texinfo / makeinfo inline markers
	'a[data-type="noteref"]', // O'Reilly / HTMLBook
].join(',');

export const FOOTNOTE_LIST_SELECTORS = [
	'div.footnote ol',
	'div.footnotes ol',
	'div[role="doc-endnotes"]',
	'div[role="doc-footnotes"]',
	'ol.footnotes-list',
	'ol.footnotes',
	'ol.references',
	'ol[class*="article-references"]',
	'section.footnotes ol',
	'section[role="doc-endnotes"]',
	'section[role="doc-footnotes"]',
	'section[role="doc-bibliography"]',
	'ul.footnotes-list',
	'ul.ltx_biblist',
	'div.footnote[data-component-name="FootnoteToDOM"]', // Substack
	'div.footnotes-footer', // Wikidot
	'div.footnote-definitions',
	'div.footnote-definition', // pulldown-cmark / mdBook / zola (unwrapped)
	'ol.wp-block-footnotes', // WordPress block editor footnotes
	'ol.easy-footnotes-wrapper', // Easy Footnotes WP plugin
	'div.footnotes-segment', // GNU Texinfo / makeinfo
	'#footnotes' // standardizeFootnotes output container
].join(',');

// Elements that are allowed to be empty
// These are not removed even if they have no content
export const ALLOWED_EMPTY_ELEMENTS = wordSet('area audio base br circle col defs ellipse embed figure g hr iframe img input line link mask meta object param path pattern picture polygon polyline rect source stop svg td th track use video wbr');

// Attributes to keep
export const ALLOWED_ATTRIBUTES = wordSet(
	'alt allow allowfullscreen aria-label checked colspan controls data-latex data-src data-srcset data-callout data-callout-fold data-callout-title data-lang dir display frameborder headers height href kind label lang role rowspan sandbox src srclang srcset start title type width ' +
	'accent accentunder align columnalign columnlines columnspacing columnspan data-mjx-texclass depth displaystyle fence frame framespacing linethickness lspace mathsize mathvariant maxsize minsize movablelimits notation rowalign rowlines rowspacing rowspan rspace scriptlevel separator stretchy symmetric voffset xmlns'
);
export const ALLOWED_ATTRIBUTES_DEBUG = wordSet('class id');

// Tailwind default color palette
const TW_SHADES = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];
const TW_PALETTE =
	'slate:f8fafcf1f5f9e2e8f0cbd5e194a3b864748b4755693341551e293b0f172a020617 ' +
	'gray:f9fafbf3f4f6e5e7ebd1d5db9ca3af6b72804b55633741511f2937111827030712 ' +
	'zinc:fafafaf4f4f5e4e4e7d4d4d8a1a1aa71717a52525b3f3f4627272a18181b09090b ' +
	'neutral:fafafaf5f5f5e5e5e5d4d4d4a3a3a37373735252524040402626261717170a0a0a ' +
	'stone:fafaf9f5f5f4e7e5e4d6d3d1a8a29e78716c57534e44403c2925241c19170c0a09 ' +
	'red:fef2f2fee2e2fecacafca5a5f87171ef4444dc2626b91c1c991b1b7f1d1d450a0a ' +
	'orange:fff7edffedd5fed7aafdba74fb923cf97316ea580cc2410c9a34127c2d12431407 ' +
	'amber:fffbebfef3c7fde68afcd34dfbbf24f59e0bd97706b4530992400e78350f451a03 ' +
	'yellow:fefce8fef9c3fef08afde047facc15eab308ca8a04a16207854d0e713f12422006 ' +
	'lime:f7fee7ecfccbd9f99dbef264a3e63584cc1665a30d4d7c0f3f62123653141a2e05 ' +
	'green:f0fdf4dcfce7bbf7d086efac4ade8022c55e16a34a15803d16653414532d052e16 ' +
	'emerald:ecfdf5d1fae5a7f3d06ee7b734d39910b981059669047857065f46064e3b022c22 ' +
	'teal:f0fdfaccfbf199f6e45eead42dd4bf14b8a60d94880f766e115e59134e4a042f2e ' +
	'cyan:ecfeffcffafea5f3fc67e8f922d3ee06b6d40891b20e7490155e75164e63083344 ' +
	'sky:f0f9ffe0f2febae6fd7dd3fc38bdf80ea5e90284c70369a10759850c4a6e082f49 ' +
	'blue:eff6ffdbeafebfdbfe93c5fd60a5fa3b82f62563eb1d4ed81e40af1e3a8a172554 ' +
	'indigo:eef2ffe0e7ffc7d2fea5b4fc818cf86366f14f46e54338ca3730a3312e811e1b4b ' +
	'violet:f5f3ffede9feddd6fec4b5fda78bfa8b5cf67c3aed6d28d95b21b64c1d952e1065 ' +
	'purple:faf5fff3e8ffe9d5ffd8b4fec084fca855f79333ea7e22ce6b21a8581c873b0764 ' +
	'fuchsia:fdf4fffae8fff5d0fef0abfce879f9d946efc026d3a21caf86198f701a754a044e ' +
	'pink:fdf2f8fce7f3fbcfe8f9a8d4f472b6ec4899db2777be185d9d174d831843500724 ' +
	'rose:fff1f2ffe4e6fecdd3fda4affb7185f43f5ee11d48be123c9f12398813374c0519';
export const TAILWIND_COLORS: Record<string, Record<string, string>> = Object.fromEntries(
	TW_PALETTE.split(' ').map(entry => {
		const [name, hex] = entry.split(':');
		return [name, Object.fromEntries(TW_SHADES.map((s, i) => [s, '#' + hex.slice(i * 6, i * 6 + 6)]))];
	})
);
export const TAILWIND_SPECIAL: Record<string, string> = {
	black: '#000', white: '#fff', transparent: 'transparent', current: 'currentColor',
};
export const TW_COLOR_CLASS_RE = /^(fill|stroke)-([a-z]+)-(\d{2,3})(?:\/(\d+))?$/;
export const TW_SPECIAL_CLASS_RE = /^(fill|stroke)-(black|white|transparent|current)$/;
export const TW_ARBITRARY_RE = /^text-\[(.+)\]$/;
