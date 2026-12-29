import { isRegexStart } from '../../strict-core/lib/comments.mjs';
import { PY_DOCSTRING_QUOTE_LEN } from './rules.mjs';

const JS_IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"]([^'"\n]+)['"]/g;
const PY_IMPORT_RE = /^[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+([^\n#]+)|import[ \t]+([\w., \t]+))/gm;
const GO_IMPORT_RE = /^[ \t]*(?:import[ \t]+)?(?:[\w.]+[ \t]+)?"([^"\n]+)"[ \t]*$/gm;

export const formatSpaces = (span) => span.replace(/[^\n]/g, ' ');

export function countLineAt(text, index) {
  let count = 1;
  for (let pos = text.indexOf('\n'); pos >= 0 && pos < index; pos = text.indexOf('\n', pos + 1)) count++;
  return count;
}

export const countNonBlank = (text) => text.split('\n').filter((line) => line.trim().length > 0).length;

function parseRegexSpan(text, start) {
  let pos = start + 1;
  let inClass = false;
  for (; pos < text.length && text[pos] !== '\n' && (inClass || text[pos] !== '/'); pos++) {
    if (text[pos] === '\\') { pos++; continue; }
    if (text[pos] === '[') inClass = true;
    if (text[pos] === ']') inClass = false;
  }
  if (pos < text.length && text[pos] === '/') pos++;
  while (pos < text.length && /[a-z]/i.test(text[pos])) pos++;
  return pos;
}

function parseQuotedSpan(text, start, quote, isRaw) {
  const isMulti = quote === '`';
  let pos = start + 1;
  for (; pos < text.length && text[pos] !== quote; pos++) {
    if (text[pos] === '\\' && !isRaw) { pos++; continue; }
    if (text[pos] === '\n' && !isMulti) break;
  }
  return pos < text.length && text[pos] === quote ? pos + 1 : pos;
}

function parsePythonDocstringSpan(text, start) {
  const quote = text.slice(start, start + PY_DOCSTRING_QUOTE_LEN);
  let pos = start + PY_DOCSTRING_QUOTE_LEN;
  while (pos < text.length && !text.startsWith(quote, pos)) pos += text[pos] === '\\' ? 2 : 1;
  return text.startsWith(quote, pos) ? pos + PY_DOCSTRING_QUOTE_LEN : pos;
}

function parseNextToken(text, i, language, commentFree) {
  const isPy = language === 'py';
  const ch = text[i];
  if (!isPy && text.startsWith('/*', i)) {
    const close = text.indexOf('*/', i + 2);
    const end = close < 0 ? text.length : close + 2;
    const blank = formatSpaces(text.slice(i, end));
    return { end, free: blank, code: blank };
  }
  if ((!isPy && text.startsWith('//', i)) || (isPy && ch === '#')) {
    const nl = text.indexOf('\n', i);
    const end = nl < 0 ? text.length : nl;
    const blank = formatSpaces(text.slice(i, end));
    return { end, free: blank, code: blank };
  }
  if (language === 'js' && ch === '/' && isRegexStart(commentFree, commentFree.length)) {
    const end = parseRegexSpan(text, i);
    return { end, free: text.slice(i, end), code: formatSpaces(text.slice(i, end)) };
  }
  if (isPy && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
    const end = parsePythonDocstringSpan(text, i);
    const blank = formatSpaces(text.slice(i, end));
    return { end, free: blank, code: blank };
  }
  if (ch === '"' || ch === "'" || (!isPy && ch === '`')) {
    const end = parseQuotedSpan(text, i, ch, language === 'go' && ch === '`');
    const span = text.slice(i, end);
    return { end, free: span, code: `${ch}${formatSpaces(span.slice(1, -1))}${span.length > 1 ? ch : ''}` };
  }
  return { end: i + 1, free: ch, code: ch };
}

function filterLanguageViews(text, language) {
  let commentFree = '';
  let codeOnly = '';
  let i = 0;
  while (i < text.length) {
    const step = parseNextToken(text, i, language, commentFree);
    commentFree += step.free;
    codeOnly += step.code;
    i = step.end;
  }
  return { commentFree, codeOnly };
}

export function filterSourceViews(text, language) {
  if (language !== 'svelte') return filterLanguageViews(text, language);
  let commentFree = '';
  let codeOnly = '';
  let last = 0;
  for (const match of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const openEnd = match.index + match[0].indexOf('>') + 1;
    const gap = formatSpaces(text.slice(last, openEnd));
    const inner = filterLanguageViews(match[1], 'js');
    const closeSpan = formatSpaces(text.slice(openEnd + match[1].length, match.index + match[0].length));
    commentFree += gap + inner.commentFree + closeSpan;
    codeOnly += gap + inner.codeOnly + closeSpan;
    last = match.index + match[0].length;
  }
  const tail = formatSpaces(text.slice(last));
  return { commentFree: commentFree + tail, codeOnly: codeOnly + tail };
}

const IMPORT_EXTRACTORS = {
  js: (commentFree) => [...commentFree.matchAll(JS_IMPORT_RE)].map((m) => ({ spec: m[1], line: countLineAt(commentFree, m.index) })),
  svelte: (commentFree) => IMPORT_EXTRACTORS.js(commentFree),
  go: (commentFree) => [...commentFree.matchAll(GO_IMPORT_RE)].map((m) => ({ spec: m[1], line: countLineAt(commentFree, m.index) })),
  py: (commentFree) => {
    const found = [];
    for (const match of commentFree.matchAll(PY_IMPORT_RE)) {
      const line = countLineAt(commentFree, match.index);
      if (match[3]) {
        for (const item of match[3].split(',')) {
          const spec = item.trim().split(/\s+/)[0];
          if (spec) found.push({ spec, line });
        }
      } else if (match[1]) {
        found.push({ spec: match[1], symbols: match[2], line });
      }
    }
    return found;
  },
};

export function listImports(language, commentFree) {
  const extract = IMPORT_EXTRACTORS[language];
  return extract ? extract(commentFree) : [];
}

export function findMatchingBrace(code, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return i;
  }
  return code.length - 1;
}
