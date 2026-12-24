#!/usr/bin/env node
import { createRequire } from 'module';
import { readdirSync, readFileSync, existsSync } from 'fs';
import { join, basename, extname, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const { Defuddle } = require(join(repoRoot, 'dist', 'node.js'));
const { parseLinkedomHTML } = require(join(repoRoot, 'dist', 'utils', 'linkedom-compat.js'));
const { parseHTML, serializeHTML } = require(join(repoRoot, 'dist', 'utils', 'dom.js'));
const { JSDOM, VirtualConsole } = require('jsdom');

function parseWithJSDOM(html, url) {
	const dom = new JSDOM(html, {
		url,
		storageQuota: 10000000,
		virtualConsole: new VirtualConsole().sendTo(console, { omitJSDOMErrors: true }),
	});
	return dom.window.document;
}

function normalizeHtmlAttributes(html) {
	const doc = parseLinkedomHTML('<html><body></body></html>');
	const container = doc.createElement('div');
	container.appendChild(parseHTML(doc, html));
	for (const el of container.querySelectorAll('*')) {
		const attributes = Array.from(el.attributes).map(attr => [attr.name, attr.value]);
		for (const [name] of attributes) el.removeAttribute(name);
		for (const [name, value] of attributes.sort(([a], [b]) => a.localeCompare(b))) el.setAttribute(name, value);
	}
	return serializeHTML(container);
}

function normalizeMarkdownHtml(markdown) {
	let fence = '';
	let prose = '';
	let result = '';
	const flush = () => {
		result += prose.replace(/<svg\b[\s\S]*?<\/svg>/gi, normalizeHtmlAttributes);
		prose = '';
	};
	for (const line of markdown.match(/[^\n]*\n|[^\n]+$/g) || []) {
		const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)/);
		if (fence) {
			result += line;
			if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
		} else if (marker) {
			flush();
			fence = marker[1];
			result += line;
		} else {
			prose += line;
		}
	}
	flush();
	return result;
}

function createComparableResult(response) {
	const metadataOnly = {
		title: response.title,
		author: response.author,
		site: response.site,
		published: response.published,
	};
	const jsonPreamble = '```json\n' + JSON.stringify(metadataOnly, null, 2) + '\n```\n\n';
	return jsonPreamble + response.contentMarkdown;
}

function compactDiff(expected, actual, maxLines = 40) {
	const a = expected.split('\n');
	const b = actual.split('\n');
	// Simple LCS line diff for readable output
	const m = a.length;
	const n = b.length;
	if (m * n > 2000000) {
		return `[diff too large: expected ${m} lines, actual ${n} lines]`;
	}
	const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
	for (let i = m - 1; i >= 0; i--) {
		for (let j = n - 1; j >= 0; j--) {
			dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
		}
	}
	const out = [];
	let i = 0;
	let j = 0;
	while (i < m || j < n) {
		if (i < m && j < n && a[i] === b[j]) {
			i++;
			j++;
		} else if (j < n && (i === m || dp[i][j + 1] >= dp[i + 1][j])) {
			out.push(`+ ${b[j]}`);
			j++;
		} else {
			out.push(`- ${a[i]}`);
			i++;
		}
	}
	if (out.length > maxLines) {
		return [...out.slice(0, maxLines), `... (${out.length - maxLines} more diff lines)`].join('\n');
	}
	return out.join('\n');
}

const args = process.argv.slice(2);
const showDiff = args.includes('--diff');
const showDebug = args.includes('--debug');
const useJsdom = args.includes('--jsdom');
const maxDiffIdx = args.indexOf('--max-lines');
const maxDiffLines = maxDiffIdx !== -1 ? parseInt(args[maxDiffIdx + 1], 10) : 40;
const filters = args.filter((a, i) => !a.startsWith('--') && (maxDiffIdx === -1 || i !== maxDiffIdx + 1));

const fixturesDir = join(repoRoot, 'tests', 'fixtures');
const expectedDir = join(repoRoot, 'tests', 'expected');
const files = readdirSync(fixturesDir).filter(f => f.endsWith('.html')).sort();

const offlineFetch = () => Promise.reject(new Error('network disabled in fixture tests'));

let passed = 0;
let failed = 0;
const failures = [];

for (const file of files) {
	const name = basename(file, extname(file));
	if (filters.length > 0 && !filters.some(f => name.includes(f))) continue;

	const htmlPath = join(fixturesDir, file);
	const html = readFileSync(htmlPath, 'utf-8');
	const frontmatterMatch = html.match(/<!--\s*(\{"url":.*?\})\s*-->/);
	const frontmatter = frontmatterMatch ? JSON.parse(frontmatterMatch[1]) : {};
	const urlName = name.replace(/^[a-z]+--/, '');
	const url = frontmatter.url || `https://${urlName}`;
	const doc = useJsdom ? parseWithJSDOM(html, url) : parseLinkedomHTML(html, url);

	let response;
	try {
		response = await Defuddle(doc, url, { separateMarkdown: true, fetch: offlineFetch, debug: showDebug });
	} catch (err) {
		failed++;
		failures.push({ name, reason: `THREW: ${err && err.stack ? err.stack : err}` });
		continue;
	}

	const actualMd = normalizeMarkdownHtml(createComparableResult(response).trim());
	const expectedMdPath = join(expectedDir, `${name}.md`);
	const expectedHtmlPath = join(expectedDir, `${name}.html`);
	const expectedMd = existsSync(expectedMdPath) ? normalizeMarkdownHtml(readFileSync(expectedMdPath, 'utf-8').trim()) : null;
	const expectedHtml = existsSync(expectedHtmlPath) ? normalizeHtmlAttributes(readFileSync(expectedHtmlPath, 'utf-8').trim()) : null;
	const actualHtml = normalizeHtmlAttributes(response.content.trim());

	let ok = true;
	const reasons = [];
	if (!response.content.length || !response.contentMarkdown?.length) {
		ok = false;
		reasons.push('empty content');
	}
	if (expectedMd !== null && actualMd !== expectedMd) {
		ok = false;
		reasons.push('md differs');
	}
	if (expectedHtml !== null && actualHtml !== expectedHtml) {
		ok = false;
		reasons.push('html differs');
	}

	if (ok) {
		passed++;
	} else {
		failed++;
		failures.push({ name, reasons, expectedMd, actualMd, expectedHtml, actualHtml, debug: response.debug });
	}
}

console.log(`Total: ${passed + failed}, Passed: ${passed}, Failed: ${failed}`);
for (const f of failures) {
	console.log(`\n=== ${f.name} (${f.reasons ? f.reasons.join(', ') : f.reason}) ===`);
	if (showDiff && f.expectedMd !== null && f.actualMd !== undefined && f.expectedMd !== f.actualMd) {
		console.log(compactDiff(f.expectedMd, f.actualMd, maxDiffLines));
	}
	if (showDiff && f.expectedHtml !== null && f.actualHtml !== undefined && f.expectedHtml !== f.actualHtml) {
		console.log('--- HTML DIFF ---');
		console.log(compactDiff(f.expectedHtml, f.actualHtml, maxDiffLines));
	}
	if (showDebug && f.debug) {
		console.log('DEBUG selector:', f.debug.contentSelector);
		for (const r of f.debug.removals || []) {
			console.log(`  [${r.step}] ${r.reason || r.selector || ''} :: ${r.text}`);
		}
	}
}

process.exit(failed > 0 ? 1 : 0);
