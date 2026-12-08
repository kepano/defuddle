/**
 * Standardization rules for handling images
 */

import { isElement, isTextNode } from '../utils';
import { transferContent, parseHTML, serializeHTML, isDangerousUrl } from '../utils/dom';
import { BLOCK_LEVEL_ELEMENTS } from '../constants';

// Pre-compile regular expressions
const b64DataUrlRegex = /^data:image\/([^;]+);base64,/;
const imageUrlPattern = /\.(jpg|jpeg|png|webp|gif|avif)(\?.*)?$/i;
const widthPattern = /\s(\d+)w/;
const dprPattern = /dpr=(\d+(?:\.\d+)?)/;
const urlPattern = /^([^\s]+)/;
const filenamePattern = /^[\w\-\.\/\\]+\.(jpg|jpeg|png|gif|webp|svg)$/i;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const MIN_REPEATED_CAPTION_TEXT = 10;
// Explicit lazy-loading conventions, in precedence order. Other attributes are metadata.
const LAZY_IMAGE_ATTRIBUTES = [
	['src', ['data-src', 'data-original', 'data-lazy-src']],
	['srcset', ['data-srcset', 'data-lazy-srcset']]
] as const;

export const imageRules = [
	// Handle picture elements first to ensure we get the highest resolution
	{
		selector: 'picture',
		element: 'picture',
		transform: (el: Element, doc: Document): Element => {
			const sourceElements = el.querySelectorAll('source');
			const imgElement = el.querySelector('img');

			if (!imgElement) {
				const bestSource = selectBestSource(sourceElements);
				if (bestSource) {
					const srcset = bestSource.getAttribute('srcset');
					if (srcset) {
						const newImg = doc.createElement('img');
						applySrcsetToImage(srcset, newImg);
						el.replaceChildren(newImg);
						return el;
					}
				}
				return el;
			}

			let bestSrcset: string | null = null;
			let bestSrc: string | null = null;

			if (sourceElements.length > 0) {
				const bestSource = selectBestSource(sourceElements);
				if (bestSource) {
					bestSrcset = bestSource.getAttribute('srcset');
					if (bestSrcset) {
						bestSrc = extractLargestUrlFromSrcset(bestSrcset);
					}
				}
			}

			if (bestSrcset) {
				imgElement.setAttribute('srcset', bestSrcset);
			}
			if (bestSrc && isValidImageUrl(bestSrc)) {
				imgElement.setAttribute('src', bestSrc);
			} else if (!imgElement.hasAttribute('src') || !isValidImageUrl(imgElement.getAttribute('src') || '')) {
				const firstUrl = extractLargestUrlFromSrcset(imgElement.getAttribute('srcset') || bestSrcset || '');
				if (firstUrl && isValidImageUrl(firstUrl)) {
					imgElement.setAttribute('src', firstUrl);
				}
			}

			sourceElements.forEach(source => source.remove());

			return el;
		}
	},
	
	// Handle custom <uni-image-full-width> elements
	{
		selector: 'uni-image-full-width',
		element: 'figure',
		transform: (el: Element, doc: Document): Element => {
			const figure = doc.createElement('figure');
			const img = doc.createElement('img');

			// Find the original image element
			const originalImg = el.querySelector('img');
			if (!originalImg) {
				// If no img inside, return an empty figure or maybe just the original element?
				// Returning empty figure for now, as it represents a failed conversion.
				return figure;
			}

			let bestSrc = originalImg.getAttribute('src'); // Default to src
			const dataLoadingAttr = originalImg.getAttribute('data-loading');
			if (dataLoadingAttr) {
				try {
					const dataLoading = JSON.parse(dataLoadingAttr);
					if (dataLoading.desktop && isValidImageUrl(dataLoading.desktop)) {
						bestSrc = dataLoading.desktop; // Prefer desktop URL
					}
				} catch (e) {
					// Invalid data-loading JSON, skip
				}
			}
			if (bestSrc && isValidImageUrl(bestSrc)) {
				img.setAttribute('src', bestSrc);
			} else {
				// If no valid src found, maybe skip this image?
				return figure;
			}

			let altText = originalImg.getAttribute('alt');
			if (!altText) {
				altText = el.getAttribute('alt-text'); // Fallback to parent attribute
			}
			if (altText) {
				img.setAttribute('alt', altText);
			}

			// Append the image to the figure
			figure.appendChild(img);

			// Find and add caption
			const figcaptionEl = el.querySelector('figcaption');
			if (figcaptionEl) {
				// Extract text content, potentially from nested elements like <p>
				const captionText = figcaptionEl.textContent?.trim();
				if (captionText && captionText.length > 5) { // Basic check for meaningful caption
					const figcaption = doc.createElement('figcaption');
					// Try to get cleaner text from specific inner element if possible
					const richTextP = figcaptionEl.querySelector('.rich-text p');
					if (richTextP) {
						transferContent(richTextP, figcaption);
					} else {
						figcaption.textContent = captionText;
					}
					figure.appendChild(figcaption);
				}
			}

			return figure;
		}
	},
	
	// Promote only explicit lazy sources; never infer image URLs from metadata.
	{
		selector: LAZY_IMAGE_ATTRIBUTES.flatMap(([, attrs]) => attrs.map(attr => `img[${attr}]`)).concat('img[data-image-loader]').join(', '),
		element: 'img',
		transform: (el: Element): Element => {
			for (const [target, attrs] of LAZY_IMAGE_ATTRIBUTES) {
				const source = attrs.map(attr => el.getAttribute(attr)?.trim())
					.find(value => value && !isDangerousUrl(value));
				if (source) el.setAttribute(target, source);
				for (const attr of attrs) el.removeAttribute(attr);
			}
			// This loader also remains on loaded images; use it only for missing or inline previews.
			const src = el.getAttribute('src') || '';
			const loader = el.getAttribute('data-image-loader')?.trim();
			if (loader && !isDangerousUrl(loader) && (!src || isBase64Placeholder(src) || isSvgDataUrl(src))) {
				el.setAttribute('src', loader);
			}
			el.removeAttribute('data-image-loader');
			el.classList.remove('lazy', 'lazyload');
			el.removeAttribute('data-ll-status');
			el.removeAttribute('loading');
			return el;
		}
	},

	// Handle span elements containing images with captions
	{
		selector: 'span:has(img)',
		element: 'span',
		transform: (el: Element, doc: Document): Element => {
			try {
				const hasImage = containsImage(el);
				if (!hasImage) {
					return el;
				}

				// Skip spans that are content containers rather than image wrappers.
				// A span with block-level children (p, h1-h6, div, etc.) is a content
				// container that happens to contain images, not an image wrapper.
				for (const child of el.children) {
					if (BLOCK_LEVEL_ELEMENTS.has(child.tagName.toLowerCase())) {
						return el;
					}
				}

				const images = findMainImages(el);
				if (images.length === 0) {
					return el;
				}

				const caption = findCaption(el);

				// Process the images (might return the img itself or handle picture/source)
				const processedImages = images.map(image => keepImageLink(image, processImageElement(image, doc), el));

				if (caption && hasMeaningfulCaption(caption)) {
					const figure = createFigureWithCaption(processedImages, caption, doc);

					// Remove the original caption element from its parent
					// to prevent duplication, as the span itself might remain.
					if (caption.parentNode) {
						caption.parentNode.removeChild(caption);
					}

					return figure; // Replace the span (or its content) with the figure
				}

				// No meaningful caption: a single image replaces the span, several stay in it.
				return processedImages.length === 1 ? processedImages[0] : el;
			} catch (error) {
				// Failed to process span with image, return as-is
				return el;
			}
		}
	},
	
	// Standardize complex image elements (figure, picture, source, figcaption)
	{
		selector: 'figure, p:has([class*="caption"])',
		element: 'figure',
		transform: (el: Element, doc: Document): Element => {
			try {
				// A gallery's own figures are standardized one by one.
				if (!containsImage(el) || el.querySelector('figure')) {
					return el;
				}

				const images = findMainImages(el);
				const caption = findCaption(el);
				if (images.length === 0 || !caption || !hasMeaningfulCaption(caption)) {
					return el;
				}

				return createFigureWithCaption(images.map(image => keepImageLink(image, image, el)), caption, doc);
			} catch (error) {
				// Failed to process complex image element, return as-is
				return el;
			}
		}
	},
];

/**
 * Wrap the image in a copy of the link it had inside the container, so
 * rebuilding a figure keeps linked images linked.
 */
function keepImageLink(original: Element, image: Element, container: Element): Element {
	const link = original.closest('a');
	if (!link || link === container || !container.contains(link)) return image;
	const copy = link.cloneNode(false) as Element;
	copy.appendChild(image.cloneNode(true));
	return copy;
}

/**
 * Creates a standard <figure> element containing images and a caption.
 */
function createFigureWithCaption(images: Element[], captionElement: Element, doc: Document): Element {
	const figure = doc.createElement('figure');

	// Append clones of the images to prevent side effects
	for (const image of images) {
		figure.appendChild(image.cloneNode(true));
	}
	
	// Add caption
	const figcaption = doc.createElement('figcaption');
	const uniqueCaptionContent = extractUniqueCaptionContent(captionElement);
	figcaption.appendChild(parseHTML(doc, uniqueCaptionContent));
	figure.appendChild(figcaption);

	return figure;
}

/**
 * Apply srcset to an image element
 */
function applySrcsetToImage(srcset: string, img: Element): void {
	img.setAttribute('srcset', srcset);
	
	// Use the largest srcset candidate as the src
	const firstUrl = extractLargestUrlFromSrcset(srcset);
	if (firstUrl && isValidImageUrl(firstUrl)) {
		img.setAttribute('src', firstUrl);
	}
}

/**
 * Copy attributes from one element to another, excluding specified attributes
 */
function copyAttributesExcept(source: Element, target: Element, excludeAttrs: string[]): void {
	for (let i = 0; i < source.attributes.length; i++) {
		const attr = source.attributes[i];
		if (!excludeAttrs.includes(attr.name)) {
			target.setAttribute(attr.name, attr.value);
		}
	}
}

/**
 * Check if a string is a base64 placeholder image
 */
export function isBase64Placeholder(src: string): boolean {
	// Check if it's a base64 data URL
	const match = src.match(b64DataUrlRegex);
	
	if (!match) {
		return false;
	}
	
	// Skip SVG images as they can be meaningful even when small
	if (match[1] === 'svg+xml') {
		return false;
	}
	
	// Check if the base64 part is too small (likely a placeholder)
	const b64starts = match[0].length;
	const b64length = src.length - b64starts;
	
	// If less than 133 bytes (100 bytes after base64 encoding), it's likely a placeholder
	return b64length < 133;
}

/**
 * Check if a string is an SVG data URL
 */
function isSvgDataUrl(src: string): boolean {
	return src.startsWith('data:image/svg+xml');
}

/**
 * Check if a string is a valid image URL
 */
function isValidImageUrl(src: string): boolean {
	// Skip data URLs (both base64 and SVG)
	if (src.startsWith('data:')) {
		return false;
	}
	
	// Skip empty or invalid URLs
	if (!src || src.trim() === '') {
		return false;
	}
	
	// Check if it's a valid image URL
	return imageUrlPattern.test(src) || 
		src.includes('image') || 
		src.includes('img') || 
		src.includes('photo');
}

/**
 * Check if an element or its children contain an image
 */
function containsImage(element: Element): boolean {
	// Check if element itself is an image
	if (isImageElement(element)) {
		return true;
	}
	
	// Check if element contains an image
	const images = element.querySelectorAll('img, video, picture, source');
	return images.length > 0;
}

/**
 * Check if an element is an image element
 */
function isImageElement(element: Element): boolean {
	const tagName = element.tagName.toLowerCase();
	return tagName === 'img' || tagName === 'video' || tagName === 'picture' || tagName === 'source';
}

/**
 * Find the content images in a container, in document order. A <picture>
 * counts as one image, and placeholders are skipped.
 */
function findMainImages(element: Element): Element[] {
	if (isImageElement(element)) {
		return [element];
	}

	const images = Array.from(element.querySelectorAll('picture, img')).filter(node =>
		node.tagName.toLowerCase() === 'picture' ||
		(!node.closest('picture') && !isPlaceholderImage(node))
	);
	if (images.length > 0) {
		return images;
	}

	const fallback = element.querySelector('video') || element.querySelector('source') ||
		element.querySelector('img, picture, source, video');
	return fallback ? [fallback] : [];
}

function isPlaceholderImage(img: Element): boolean {
	const src = img.getAttribute('src') || '';
	return isSvgDataUrl(src) || isBase64Placeholder(src);
}

/**
 * Find caption in an element
 */
function findCaption(element: Element): Element | null {
	// Check for existing figcaption
	const figcaption = element.querySelector('figcaption');
	if (figcaption) {
		return figcaption;
	}
	
	// Check for elements with caption-related classes or attributes
	const captionSelectors = [
		'[class*="caption"]',
		'[class*="description"]',
		'[class*="alt"]',
		'[class*="title"]',
		'[class*="credit"]',
		'[class*="text"]',
		'[class*="post-thumbnail-text"]',
		'[class*="image-caption"]',
		'[class*="photo-caption"]',
		'[aria-label]',
		'[title]'
	];
	
	// Track found captions to avoid duplicates
	const foundCaptions = new Set<string>();
	
	// Combine selectors for a single query
	const combinedSelector = captionSelectors.join(', ');
	const captionElements = element.querySelectorAll(combinedSelector);
	
	for (let i = 0; i < captionElements.length; i++) {
		const captionEl = captionElements[i];
		// Skip if this is the image element itself
		if (isImageElement(captionEl)) {
			continue;
		}
		
		// Check if this element has text content
		const textContent = captionEl.textContent?.trim();
		if (textContent && textContent.length > 0) {
			// Check if we've already found this caption text
			if (!foundCaptions.has(textContent)) {
				foundCaptions.add(textContent);
				return captionEl;
			}
		}
	}
	
	// Check for alt attribute on image
	const imgElement = element.querySelector('img');
	if (imgElement && imgElement.hasAttribute('alt')) {
		const altText = imgElement.getAttribute('alt');
		if (altText && altText.trim().length > 0) {
			// Create a new element for the alt text
			const captionEl = element.ownerDocument.createElement('div');
			captionEl.textContent = altText;
			return captionEl;
		}
	}
	
	// Check for sibling elements that might contain captions
	// This is useful for cases like the example where the caption is in a sibling div
	if (element.parentElement) {
		const parent = element.parentElement;
		const siblings = parent.children;
		
		for (let i = 0; i < siblings.length; i++) {
			const sibling = siblings[i];
			if (sibling === element) continue;
			
			// Check if the sibling has caption-related classes
			const hasCaptionClass = Array.from(sibling.classList).some(cls => 
				cls.includes('caption') || 
				cls.includes('credit') || 
				cls.includes('text') || 
				cls.includes('description')
			);
			
			if (hasCaptionClass) {
				const textContent = sibling.textContent?.trim();
				if (textContent && textContent.length > 0) {
					return sibling;
				}
			}
		}
	}
	
	// Look for text elements that follow an image within the same parent
	// This handles cases like <p><img><em>caption</em></p>
	const imgElements = element.querySelectorAll('img');
	for (let i = 0; i < imgElements.length; i++) {
		const img = imgElements[i];
		const parent = img.parentElement;
		if (!parent) continue;
		
		// Look for text elements that follow the image
		let nextElement = img.nextElementSibling;
		while (nextElement) {
			// Check if it's a text element (em, strong, span, etc.)
			if (['EM', 'STRONG', 'SPAN', 'I', 'B', 'SMALL', 'CITE'].includes(nextElement.tagName)) {
				const textContent = nextElement.textContent?.trim();
				if (textContent && textContent.length > 0) {
					return nextElement;
				}
			}
			nextElement = nextElement.nextElementSibling;
		}
	}
	
	// Check for text elements that are children of the same parent as the image
	// This handles cases like <span><img><em>caption</em></span>
	for (let i = 0; i < imgElements.length; i++) {
		const img = imgElements[i];
		const parent = img.parentElement;
		if (!parent) continue;
		
		// Get all text elements in the parent
		const textElements = parent.querySelectorAll('em, strong, span, i, b, small, cite');
		for (let j = 0; j < textElements.length; j++) {
			const textEl = textElements[j];
			// Skip if this is the image itself
			if (textEl === img) continue;
			
			const textContent = textEl.textContent?.trim();
			if (textContent && textContent.length > 0) {
				return textEl;
			}
		}
	}
	
	return null;
}

/**
 * Extract unique caption content to avoid duplication
 */
function extractUniqueCaptionContent(caption: Element): string {
	// Get all text nodes and elements with text content
	const textNodes: string[] = [];
	const processedTexts = new Set<string>();
	let repeatsText = false;
	
	// Helper function to process a node
	const processNode = (node: Node) => {
		if (isTextNode(node)) {
			const text = node.textContent?.trim() || '';
			// Separators like ", " repeat in ordinary captions; only longer text counts as a copy.
			if (processedTexts.has(text)) {
				repeatsText = true;
			} else if (text) {
				textNodes.push(text);
				if (text.length >= MIN_REPEATED_CAPTION_TEXT) processedTexts.add(text);
			}
		} else if (isElement(node)) {
			// Process child nodes
			const childNodes = node.childNodes;
			for (let i = 0; i < childNodes.length; i++) {
				processNode(childNodes[i]);
			}
		}
	};
	
	// Process all child nodes
	const childNodes = caption.childNodes;
	for (let i = 0; i < childNodes.length; i++) {
		processNode(childNodes[i]);
	}
	
	// Keep the caption's markup (links, emphasis, citations) unless it repeats
	// text or holds images, which the text-only version leaves out.
	if (!repeatsText && !caption.querySelector('img, picture, video, figure')) {
		return serializeHTML(caption).trim();
	}

	// If we found unique text nodes, use them
	if (textNodes.length > 0) {
		return textNodes.join(' ');
	}
	
	// Otherwise, just use the inner HTML but try to clean it up
	const html = serializeHTML(caption);
	
	return html;
}

/**
 * Check if a caption is meaningful enough to warrant a figure element
 */
function hasMeaningfulCaption(caption: Element): boolean {
	// Get the text content
	const textContent = caption.textContent?.trim() || '';
	
	// If it's just a URL or very short, it's not meaningful
	if (textContent.length < 10 || 
		textContent.startsWith('http://') || 
		textContent.startsWith('https://')) {
		return false;
	}
	
	// Check if it's just a filename or path
	if (filenamePattern.test(textContent)) {
		return false;
	}
	
	// Check if it's just a number or date
	if (textContent.match(/^\d+$/) || datePattern.test(textContent)) {
		return false;
	}
	
	return true;
}

/**
 * Process an image element
 */
function processImageElement(element: Element, doc: Document): Element {
	const tagName = element.tagName.toLowerCase();
	
	// Handle different types of image elements
	if (tagName === 'img') {
		return processImgElement(element, doc);
	} else if (tagName === 'picture') {
		// The picture rule modifies the img inside the picture and returns the picture itself.
		// This function might be called by rules like 'span:has(img)' or 'figure'.
		// If it receives a picture element processed by the picture rule, it should extract the img inside.
		const imgInside = element.querySelector('img');
		return imgInside ? processImgElement(imgInside, doc) : element.cloneNode(true) as Element;
	} else if (tagName === 'source') {
		return processSourceElement(element, doc);
	}
	
	// Default case: return a clone
	return element.cloneNode(true) as Element;
}

/**
 * Process an img element
 */
function processImgElement(element: Element, doc: Document): Element {
	// For img elements, check if it's a placeholder
	const src = element.getAttribute('src') || '';
	if (isBase64Placeholder(src) || isSvgDataUrl(src)) {
		// Try to find a better image in the parent
		const parent = element.parentElement;
		if (parent) {
			// Look for source elements with data-srcset
			const sourceElements = parent.querySelectorAll('source');
			const filteredSources = [];
			
			for (let i = 0; i < sourceElements.length; i++) {
				const source = sourceElements[i];
				if (source.hasAttribute('data-srcset') && source.getAttribute('data-srcset') !== '') {
					filteredSources.push(source);
				}
			}
			
			if (filteredSources.length > 0) {
				// Create a new img element with the data-src
				const newImg = doc.createElement('img');
				const dataSrc = element.getAttribute('data-src');
				if (dataSrc && !isSvgDataUrl(dataSrc)) {
					newImg.setAttribute('src', dataSrc);
				}
				
				// Copy other attributes
				copyAttributesExcept(element, newImg, ['src']);
				
				return newImg;
			}
		}
	}
	
	// Return a clone of the img element
	return element.cloneNode(true) as Element;
}

/**
 * Process a source element
 */
function processSourceElement(element: Element, doc: Document): Element {
	// For source elements, create a new img element
	const newImg = doc.createElement('img');
	
	// Get the srcset from the source
	const srcset = element.getAttribute('srcset');
	if (srcset) {
		applySrcsetToImage(srcset, newImg);
	}
	
	// Try to find a related img element to copy other attributes
	const parent = element.parentElement;
	if (parent) {
		const imgElements = parent.querySelectorAll('img');
		const filteredImgElements = [];
		
		for (let i = 0; i < imgElements.length; i++) {
			const img = imgElements[i];
			const src = img.getAttribute('src') || '';
			if (!isBase64Placeholder(src) && !isSvgDataUrl(src) && src !== '') {
				filteredImgElements.push(img);
			}
		}
		
		if (filteredImgElements.length > 0) {
			copyAttributesExcept(filteredImgElements[0], newImg, ['src', 'srcset']);
			
			// If we still don't have a valid src, use the img's src
			if (!newImg.hasAttribute('src') || !isValidImageUrl(newImg.getAttribute('src') || '')) {
				const imgSrc = filteredImgElements[0].getAttribute('src');
				if (imgSrc && isValidImageUrl(imgSrc)) {
					newImg.setAttribute('src', imgSrc);
				}
			}
		} else {
			// If no good img found, look for one with data-src
			const dataSrcImg = parent.querySelector('img[data-src]');
			if (dataSrcImg) {
				copyAttributesExcept(dataSrcImg, newImg, ['src', 'srcset']);
				
				// If we still don't have a valid src, use the data-src
				if (!newImg.hasAttribute('src') || !isValidImageUrl(newImg.getAttribute('src') || '')) {
					const dataSrc = dataSrcImg.getAttribute('data-src');
					if (dataSrc && isValidImageUrl(dataSrc)) {
						newImg.setAttribute('src', dataSrc);
					}
				}
			}
		}
	}
	
	return newImg;
}

export interface SrcsetEntry {
	url: string;
	// The number in the descriptor, e.g. 424 for "424w" or 2 for "2x"
	size: number;
	// The descriptor as written, e.g. "424w" or "2x"
	descriptor: string;
}

function isLineBreak(code: number): boolean {
	return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
}

/**
 * Split a srcset into its URL + descriptor entries.
 * Each entry ends with a width descriptor (e.g., "424w") or, unless `widthsOnly`
 * is set, a density descriptor (e.g., "2x"). The URL is everything since the
 * previous entry, so URLs that contain commas (e.g., Substack CDN URLs) stay whole.
 *
 * This finds the descriptors and slices the URLs between them, which takes linear
 * time. Matching each entry with /(.+?)\s+(\d+(?:\.\d+)?)[wx]/g gives the same
 * entries, but restarts the lazy match at every position that does not begin an
 * entry, which is quadratic: a srcset with a long data: URI and no descriptor
 * (as SingleFile saves inlined images) took minutes.
 */
export function parseSrcsetEntries(srcset: string, widthsOnly = false): SrcsetEntry[] {
	const descriptorPattern = widthsOnly ? /\s+(\d+(?:\.\d+)?)(w)/g : /\s+(\d+(?:\.\d+)?)([wx])/g;
	const entries: SrcsetEntry[] = [];
	let entryStart = 0;
	let lastLineBreak = -1;
	let scanned = 0;
	let match;

	// A URL has at least one character
	descriptorPattern.lastIndex = 1;

	while ((match = descriptorPattern.exec(srcset)) !== null) {
		// A URL never spans a line break; it starts after the last one
		for (; scanned < match.index; scanned++) {
			if (isLineBreak(srcset.charCodeAt(scanned))) lastLineBreak = scanned;
		}
		const urlStart = Math.max(entryStart, lastLineBreak + 1);
		if (match.index <= urlStart) {
			descriptorPattern.lastIndex = match.index + 1;
			continue;
		}

		let url = srcset.slice(urlStart, match.index).trim();
		if (entryStart > 0) {
			// Remove leading comma separator from previous entry
			url = url.replace(/^,\s*/, '');
		}

		entryStart = descriptorPattern.lastIndex;
		descriptorPattern.lastIndex = entryStart + 1;

		entries.push({ url, size: parseFloat(match[1]), descriptor: match[1] + match[2] });
	}

	return entries;
}

/**
 * Extract the highest-resolution URL from a srcset attribute.
 * Markdown keeps a single src, so pick the largest candidate rather than the
 * first (which is usually the smallest).
 * Handles URLs that contain commas (e.g., Substack CDN URLs like
 * https://substackcdn.com/image/fetch/$s_!YemM!,w_424,c_limit,f_webp/...)
 * by parsing based on width/density descriptors rather than splitting on commas.
 */
export function extractLargestUrlFromSrcset(srcset: string): string | null {
	if (!srcset || !srcset.trim()) return null;

	const trimmed = srcset.trim();

	let bestUrl: string | null = null;
	let bestSize = -1;

	for (const { url, size } of parseSrcsetEntries(trimmed)) {
		if (!url) continue;

		// Skip SVG data URLs
		if (isSvgDataUrl(url)) continue;

		if (size > bestSize) {
			bestSize = size;
			bestUrl = url;
		}
	}

	if (bestUrl) return bestUrl;

	// Fallback: try extracting URL before first whitespace (for srcset with single entry and no descriptor)
	const urlMatch = trimmed.match(urlPattern);
	if (urlMatch && urlMatch[1] && !isSvgDataUrl(urlMatch[1])) {
		return urlMatch[1];
	}

	return null;
}

/**
 * Select the best source element from a list of sources
 * based on media queries and srcset values
 */
function selectBestSource(sources: NodeListOf<Element>): Element | null {
	if (sources.length === 0) {
		return null;
	}
	
	// If only one source, return it
	if (sources.length === 1) {
		return sources[0];
	}
	
	// First, try to find a source without media queries (default)
	for (let i = 0; i < sources.length; i++) {
		if (!sources[i].hasAttribute('media')) {
			return sources[i];
		}
	}
	
	// If no default source, try to find the highest resolution source
	// by analyzing the srcset values
	let bestSource: Element | null = null;
	let maxResolution = 0;
	
	for (let i = 0; i < sources.length; i++) {
		const source = sources[i];
		const srcset = source.getAttribute('srcset');
		if (!srcset) continue;
		
		// Extract width and DPR from srcset
		const widthMatch = srcset.match(widthPattern);
		const dprMatch = srcset.match(dprPattern);
		
		if (widthMatch && widthMatch[1]) {
			const width = parseInt(widthMatch[1], 10);
			const dpr = dprMatch ? parseFloat(dprMatch[1]) : 1;
			
			// Calculate effective resolution (width * DPR)
			const resolution = width * dpr;
			
			if (resolution > maxResolution) {
				maxResolution = resolution;
				bestSource = source;
			}
		}
	}
	
	// If we found a source with resolution, return it
	if (bestSource) {
		return bestSource;
	}
	
	// If no resolution found, return the first source
	return sources[0];
}
