import { globRe } from '../../strict-core/lib/core.mjs';
import { isRegexStart } from '../../strict-core/lib/comments.mjs';

export const ARCH_CONSTANT = Object.freeze({
  ENCODING_UTF8: 'utf8',
  MAX_BUFFER: 64 << 20,
  TRIPLE_QUOTE_LEN: 3,
  PY_SUBMODULE_GROUP: 3,
  COPY_TOKEN_WINDOW: 8,
  DRAFT_ENOUGH: 3,
  DRAFT_MOST: 12,
});

export const JS_RE = /\.((m|c)?(j|t)sx?|svelte)$/;
export const SOURCE_RE = /\.((m|c)?(j|t)sx?|svelte|py|go)$/;
export const JS_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.svelte.ts', '.svelte.js', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.svelte'];
const JS_IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"]([^'"\n]+)['"]/g;
const PY_IMPORT_RE = /^[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+([^\n#]+)|import[ \t]+([\w., \t]+))/gm;
const GO_IMPORT_RE = /^[ \t]*(?:import[ \t]+)?(?:[\w.]+[ \t]+)?"([^"\n]+)"[ \t]*$/gm;

const formatBlank = (span) => span.replace(/[^\n]/g, ' ');
export const listGlobs = (globs) => [globs ?? []].flat();
export const buildMatcher = (globs) => { const res = listGlobs(globs).map(globRe); return (f) => res.some((re) => re.test(f)); };
const countLine = (text, index) => text.slice(0, index).split('\n').length;

export function validateArchitecture(arch) {
  const problems = [];
  const names = Object.keys(arch.modules ?? {});
  if (!listGlobs(arch.source).length) problems.push('"source" is missing');
  if (!names.length) problems.push('"modules" is empty');
  for (const name of names) {
    const mod = arch.modules[name];
    if (!listGlobs(mod.files).length) problems.push(`module ${name}: "files" is missing`);
    if (!Array.isArray(mod.uses)) problems.push(`module ${name}: "uses" must be a list`);
    for (const used of mod.uses ?? []) if (!names.includes(used)) problems.push(`module ${name}: uses unknown module ${used}`);
  }
  for (const ban of arch.bans ?? []) {
    if (!ban.id || !ban.pattern || !ban.files || !ban.fix) problems.push(`a ban needs id, pattern, files and fix: ${JSON.stringify(ban)}`);
    try { new RegExp(ban.pattern); } catch { problems.push(`ban ${ban.id}: invalid pattern`); }
  }
  return problems;
}

const REGEX_BRACKET_STATE = Object.freeze({ '[': true, ']': false });

function parseRegexSpan(text, start) {
  let isClass = false;
  let pos = start + 1;
  for (; pos < text.length && text[pos] !== '\n' && (isClass || text[pos] !== '/'); pos++) {
    if (text[pos] === '\\') { pos++; continue; }
    if (Object.hasOwn(REGEX_BRACKET_STATE, text[pos])) isClass = REGEX_BRACKET_STATE[text[pos]];
  }
  return pos < text.length && text[pos] === '/' ? pos + 1 : pos;
}

function parseStringSpan(text, start, quote, isGo) {
  const isRaw = isGo && quote === '`';
  const isMulti = quote === '`';
  let pos = start + 1;
  for (; pos < text.length && text[pos] !== quote; pos++) {
    if (text[pos] === '\\' && !isRaw) pos++;
    else if (text[pos] === '\n' && !isMulti) break;
  }
  return pos < text.length && text[pos] === quote ? pos + 1 : pos;
}

function parseTripleQuoteSpan(text, start) {
  const quote = text.slice(start, start + ARCH_CONSTANT.TRIPLE_QUOTE_LEN);
  let pos = start + ARCH_CONSTANT.TRIPLE_QUOTE_LEN;
  while (pos < text.length && !text.startsWith(quote, pos)) pos += text[pos] === '\\' ? 2 : 1;
  return text.startsWith(quote, pos) ? pos + ARCH_CONSTANT.TRIPLE_QUOTE_LEN : pos;
}

function parseNextCodeChunk(text, i, { isPython, isGo, hasRegex }) {
  const c = text[i];
  if (!isPython && text.startsWith('/*', i)) {
    const close = text.indexOf('*/', i + 2);
    const end = close < 0 ? text.length : close + 2;
    return { end, chunk: formatBlank(text.slice(i, end)) };
  }
  if ((!isPython && text.startsWith('//', i)) || (isPython && c === '#')) {
    const end = text.indexOf('\n', i);
    const stop = end < 0 ? text.length : end;
    return { end: stop, chunk: formatBlank(text.slice(i, stop)) };
  }
  if (hasRegex && c === '/' && isRegexStart(text, i)) {
    const end = parseRegexSpan(text, i);
    return { end, chunk: text.slice(i, end) };
  }
  if (isPython && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
    const end = parseTripleQuoteSpan(text, i);
    return { end, chunk: formatBlank(text.slice(i, end)) };
  }
  if (c === '"' || c === "'" || (!isPython && c === '`')) {
    const end = parseStringSpan(text, i, c, isGo);
    return { end, chunk: text.slice(i, end) };
  }
  return { end: i + 1, chunk: c };
}

function filterCodeComments(text, opts = {}) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const step = parseNextCodeChunk(text, i, opts);
    out += step.chunk;
    i = step.end;
  }
  return out;
}

function filterComments(file, text) {
  if (file.endsWith('.svelte')) {
    return text.replace(/<!--[\s\S]*?(-->|$)|(<script\b[^>]*>)([\s\S]*?)(<\/script>)/g, (match, _end, open, body, close) => (
      open ? `${open}${filterCodeComments(body, { hasRegex: true })}${close}` : formatBlank(match)
    ));
  }
  if (file.endsWith('.py')) return filterCodeComments(text, { isPython: true });
  if (file.endsWith('.go')) return filterCodeComments(text, { isGo: true });
  return filterCodeComments(text, { hasRegex: true });
}

export function parseImports(file, text, resolver) {
  const cleaned = filterComments(file, text);
  const found = [];
  const addTarget = (target, index) => { if (target && target !== file) found.push({ target, line: countLine(cleaned, index) }); };
  if (JS_RE.test(file)) {
    for (const m of cleaned.matchAll(JS_IMPORT_RE)) addTarget(resolver.findJs(file, m[1]), m.index + m[0].length);
    return found;
  }
  if (file.endsWith('.py')) {
    for (const m of cleaned.matchAll(PY_IMPORT_RE)) {
      const end = m.index + m[0].length;
      const directList = m[ARCH_CONSTANT.PY_SUBMODULE_GROUP];
      if (directList) { for (const name of directList.split(',')) addTarget(resolver.findPython(file, name.trim().split(/\s/)[0]), end); continue; }
      const submodules = m[2].replace(/[()]/g, '').split(',').map((n) => n.trim().split(/\s/)[0]).filter(Boolean)
        .map((n) => resolver.findPython(file, `${m[1]}${/^\.*$/.test(m[1]) ? '' : '.'}${n}`)).filter(Boolean);
      if (submodules.length) for (const target of submodules) addTarget(target, end);
      else addTarget(resolver.findPython(file, m[1]), end);
    }
    return found;
  }
  for (const m of cleaned.matchAll(GO_IMPORT_RE)) addTarget(resolver.findGo(m[1]), m.index + m[0].length);
  return found;
}
