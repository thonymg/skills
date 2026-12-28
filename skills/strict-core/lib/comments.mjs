import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MULTILINE = { js: '`', go: '`', shell: `'"`, sql: `'`, ruby: `'"` };
const RULES = {
  js: { line: ['//'], block: true, quotes: '"\'`', regex: true },
  c: { line: ['//'], block: true, quotes: '"\'' },
  rust: { line: ['//'], block: true, quotes: '"\'' },
  go: { line: ['//'], block: true, quotes: '"\'`' },
  php: { line: ['//', '#'], block: true, quotes: '"\'' },
  css: { line: [], block: true, quotes: '"\'' },
  sql: { line: ['--'], block: true, quotes: '\'"' },
  lua: { line: ['--'], quotes: '"\'' },
  hash: { line: ['#'], quotes: '"\'' },
  perl: { line: ['#'], quotes: '"\'', perl: true },
  ruby: { line: ['#'], quotes: '"\'' },
  python: { line: ['#'], quotes: '"\'' },
  shell: { line: ['#'], quotes: '"\'' },
};
const EXTENSIONS = {
  js: 'js mjs cjs jsx ts mts cts tsx javascript typescript',
  c: 'c h cc cpp hpp cs java kt kts swift dart scala groovy proto scss less jsonc kotlin csharp',
  rust: 'rs rust',
  go: 'go golang', php: 'php', css: 'css', sql: 'sql', lua: 'lua', ruby: 'rb ruby', python: 'py pyi python',
  shell: 'sh bash zsh shell console',
  perl: 'pl pm perl',
  hash: 'yml yaml toml r ex exs elixir tf conf ini env properties dockerfile makefile mk graphql',
  html: 'html htm svelte vue astro xml svg', markdown: 'md markdown mdx',
};
const LANGUAGE = new Map(Object.entries(EXTENSIONS).flatMap(([language, names]) => names.split(' ').map((name) => [name, language])));
const DIRECTIVE_RE = new RegExp([
  '^#!', '^//go:', '^// \\+build', '^//export ', '^// want ["`]', '^// Code generated .* DO NOT EDIT', '^/// <reference', '^//# sourceMappingURL', '^# (syntax|escape)=', '^# frozen_string_literal', '-\\*- coding',
  '@ts-(check|ignore|expect-error|nocheck)', '@jsx', '__PURE__', '@vite-ignore', 'webpack[A-Z]\\w+:', '@vitest-environment', '(eslint|oxlint|biome|prettier|svelte|stylelint|deno-lint|deno-fmt)-(disable|enable|ignore)',
  'biome-ignore', '# (noqa|type:|pragma:|pylint:|ruff:|fmt:)', '^//\\s*nolint', 'rubocop:', 'shellcheck ', '(v8|c8|istanbul) ignore',
].join('|'));
const REGEX_BEFORE_RE = /(^|[(,=:[!&|?{;+\-*%>~^]|\b(return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield))$/;
const PERL_PAIRS = { '{': '}', '(': ')', '[': ']', '<': '>' };
const PERL_MATCH_BEFORE_RE = /(?:^|[=~!|&?:;{(,^]|(?:^|[^\w$@%&.>])(?:if|unless|while|until|split|grep|map))$/;
const PERL_SUB_BEFORE_RE = /(?:^|[=~!|&?:;{},(^]|(?:^|[^\w$@%&.>])(?:if|unless|while|until|do|else|elsif|and|or|not|return|grep|map))$/;

export function isRegexStart(text, i) {
  const before = text.slice(Math.max(0, i - 40), i).trimEnd();
  if (REGEX_BEFORE_RE.test(before)) return true;
  if (!before.endsWith(')')) return false;
  let j = i - 1;
  while (j >= 0 && /\s/.test(text[j])) j--;
  let depth = 0;
  for (; j >= 0; j--) {
    const ch = text[j];
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (--depth === 0) return /(?:^|[^\w$.])(if|while|for|with)$/.test(text.slice(Math.max(0, j - 20), j).trimEnd());
    }
  }
  return false;
}

function findPerlDelimEnd(text, start) {
  const open = text[start];
  const close = PERL_PAIRS[open];
  if (close) {
    let depth = 1;
    let pos = start + 1;
    while (pos < text.length && depth > 0) {
      if (text[pos] === '\\') pos += 2;
      else {
        if (text[pos] === open) depth++;
        else if (text[pos] === close) depth--;
        pos++;
      }
    }
    return pos;
  }
  let pos = start + 1;
  while (pos < text.length) {
    if (text[pos] === '\\') pos += 2;
    else if (text[pos] === open) return pos + 1;
    else pos++;
  }
  return pos;
}

function parsePerlRegex(text, i) {
  const c = text[i];
  const before = i ? text[i - 1] : '\n';
  const prev = text.slice(Math.max(0, i - 40), i).trimEnd();
  if (c === '/' && PERL_MATCH_BEFORE_RE.test(prev)) {
    let pos = findPerlDelimEnd(text, i);
    while (pos < text.length && /[a-zA-Z]/.test(text[pos])) pos++;
    return pos;
  }
  if (/[\w$@%&*]/.test(before)) return -1;
  const sub = /^(?:s|tr|y)(?=[^\w\s)\]}])/.exec(text.slice(i, i + 4));
  if (sub && !text.startsWith('=>', i + sub[0].length) && PERL_SUB_BEFORE_RE.test(prev)) {
    const delimAt = i + sub[0].length;
    const open = text[delimAt];
    let pos = findPerlDelimEnd(text, delimAt);
    if (PERL_PAIRS[open]) {
      while (pos < text.length && /\s/.test(text[pos])) pos++;
      if (pos < text.length) pos = findPerlDelimEnd(text, pos);
    } else if (pos > delimAt + 1 && text[pos - 1] === open) {
      pos = findPerlDelimEnd(text, pos - 1);
    }
    while (pos < text.length && /[a-zA-Z]/.test(text[pos])) pos++;
    return pos;
  }
  if (c === 'm' && i + 1 < text.length && /[^\w\s)\]}]/.test(text[i + 1]) && !text.startsWith('=>', i + 1) && PERL_MATCH_BEFORE_RE.test(prev)) {
    let pos = findPerlDelimEnd(text, i + 1);
    while (pos < text.length && /[a-zA-Z]/.test(text[pos])) pos++;
    return pos;
  }
  return -1;
}

export function getLanguage(file, text = '') {
  const base = path.basename(file).toLowerCase();
  const known = LANGUAGE.get(path.extname(base).slice(1)) ?? LANGUAGE.get(base);
  if (known || path.extname(base)) return known ?? null;
  const shebang = /^#!.*\b(bash|sh|zsh|python|node|ruby|perl)/.exec(text)?.[1];
  return shebang ? LANGUAGE.get({ node: 'js', perl: 'pl' }[shebang] ?? shebang) : null;
}

function getHeredocEnd(text, from, words) {
  let at = from;
  for (const word of words) {
    const end = new RegExp(`^[\\t ]*${word}[\\t ]*$`, 'm');
    const found = end.exec(text.slice(at));
    if (!found) return from;
    at += found.index + found[0].length;
  }
  return at;
}

function parseCode(text, language, offset, add) {
  const rule = RULES[language];
  const multiline = MULTILINE[language] ?? '';
  const stack = [{ mode: 'code', depth: 0 }];
  let words = [];
  let brackets = 0;
  let i = 0;
  const getLineStart = (at) => text.lastIndexOf('\n', at - 1) + 1;
  const getLineEnd = (at) => { const end = text.indexOf('\n', at); return end < 0 ? text.length : end; };
  const parseString = (quote) => {
    const isRaw = (language === 'shell' && quote === "'" && text[i - 1] !== '$') || (language === 'go' && quote === '`') || (language === 'sql');
    for (i += 1; i < text.length && text[i] !== quote; i++) {
      if (text[i] === '\\' && !isRaw) i++;
      else if (text[i] === '\n' && !multiline.includes(quote)) return;
    }
    i++;
  };
  const parsePythonString = (quote) => {
    const start = i;
    const isTriple = text.startsWith(quote.repeat(3), i);
    const isStatement = brackets === 0 && /^\s*[rRbBuU]{0,2}$/.test(text.slice(getLineStart(i), i)) && !/\\\n$/.test(text.slice(0, getLineStart(i)));
    if (isTriple) {
      i += 3;
      while (i < text.length && !text.startsWith(quote.repeat(3), i)) i += text[i] === '\\' ? 2 : 1;
      i += 3;
    } else parseString(quote);
    if (isStatement && /^[ \t;]*(#|$)/.test(text.slice(i, getLineEnd(i)))) add(offset + start, offset + i, text.slice(start, i));
  };
  while (i < text.length) {
    const top = stack.at(-1);
    const c = text[i];
    if (top.mode === 'text') {
      if (c === '\\') i += 2;
      else if (c === top.quote) { stack.pop(); i++; }
      else if (text.startsWith(top.open, i)) { stack.push({ mode: 'code', depth: 0, close: top.close }); i += 2; }
      else i++;
      continue;
    }
    if (c === '\n' && words.length) { i = getHeredocEnd(text, i + 1, words); words = []; continue; }
    if (c === '\\' && language === 'shell') { i += 2; continue; }
    const before = i ? text[i - 1] : '\n';
    if (rule.block && text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : close + 2;
      add(offset + i, offset + end, text.slice(i, end));
      i = end;
      continue;
    }
    const marker = rule.line.find((m) => text.startsWith(m, i));
    const isComment = marker && (marker === '//' ? !/(:|url\()$/.test(text.slice(Math.max(0, i - 4), i)) : marker === '--' ? /[\s;,(]/.test(before) : language === 'python' || /[\s;&|(]/.test(before));
    if (isComment) {
      const end = getLineEnd(i);
      add(offset + i, offset + end, text.slice(i, end));
      i = end;
      continue;
    }
    if (rule.regex && c === '/' && isRegexStart(text, i)) {
      let isClass = false;
      for (i += 1; i < text.length && text[i] !== '\n' && (isClass || text[i] !== '/'); i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '[') isClass = true;
        else if (text[i] === ']') isClass = false;
      }
      i++;
      continue;
    }
    if (rule.perl) {
      const next = parsePerlRegex(text, i);
      if (next > i) { i = next; continue; }
    }
    if (language === 'rust' && (c === 'r' || c === 'b' || c === 'c') && !/\w/.test(before)) {
      const raw = /^[bc]?r(#*)"/.exec(text.slice(i, i + 64));
      if (raw) {
        const close = text.indexOf(`"${raw[1]}`, i + raw[0].length);
        i = close < 0 ? text.length : close + 1 + raw[1].length;
        continue;
      }
    }
    if (rule.quotes.includes(c)) {
      if (language === 'python') parsePythonString(c);
      else if (language === 'rust' && c === "'") {
        const charLit = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\\n])'/.exec(text.slice(i, i + 24));
        i += charLit ? charLit[0].length : 1;
      }
      else if (language === 'js' && c === '`') { stack.push({ mode: 'text', quote: '`', open: '${', close: '}' }); i++; }
      else if (language === 'shell' && c === '"') { stack.push({ mode: 'text', quote: '"', open: '$(', close: ')' }); i++; }
      else if (language === 'hash' && /\w/.test(before)) i++;
      else parseString(c);
      continue;
    }
    if (language === 'shell' && text.startsWith('<<', i)) {
      const heredoc = /^<<-?\s*(['"\\]?)([A-Za-z_]\w*)\1?/.exec(text.slice(i, i + 80));
      if (heredoc && before !== '<') words.push(heredoc[2]);
      i += heredoc ? heredoc[0].length : text.startsWith('<<<', i) ? 3 : 2;
      continue;
    }
    if ('([{'.includes(c)) brackets++;
    if (')]}'.includes(c)) brackets = Math.max(0, brackets - 1);
    if (top.close) {
      if (c === { '}': '{', ')': '(' }[top.close]) top.depth++;
      else if (c === top.close && top.depth-- === 0) stack.pop();
    }
    i++;
  }
}

function parseMarkup(text, offset, add) {
  const token = /<!--[\s\S]*?(-->|$)|\{\/\*[\s\S]*?\*\/\s*\}|<(script|style)\b[^>]*>([\s\S]*?)<\/\2>/g;
  for (const found of text.matchAll(token)) {
    const [whole, , tag, body] = found;
    if (!tag) add(offset + found.index, offset + found.index + whole.length, whole);
    else parseCode(body, tag === 'script' ? 'js' : 'css', offset + found.index + whole.indexOf('>') + 1, add);
  }
}

function parseMarkdown(text, offset, add) {
  const fence = /^([ \t>]*)(`{3,}|~{3,})[ \t]*([\w+-]*)[^\n]*\n([\s\S]*?)^[ \t>]*\2[ \t]*$/gm;
  let last = 0;
  for (const found of text.matchAll(fence)) {
    parseMarkup(text.slice(last, found.index).replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length)), offset + last, add);
    last = found.index + found[0].length;
    const language = LANGUAGE.get(found[3].toLowerCase());
    if (language) parseText(found[4], language, offset + found.index + found[0].indexOf('\n') + 1, add);
  }
  parseMarkup(text.slice(last).replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length)), offset + last, add);
}

function parseText(text, language, offset, add) {
  if (language === 'markdown') parseMarkdown(text, offset, add);
  else if (language === 'html') parseMarkup(text, offset, add);
  else parseCode(text, language, offset, add);
}

export function findComments(file, text) {
  const language = getLanguage(file, text);
  if (!language) return [];
  const comments = [];
  const countLines = (end) => { let n = 1; for (let at = text.indexOf('\n'); at >= 0 && at < end; at = text.indexOf('\n', at + 1)) n++; return n; };
  parseText(text, language, 0, (start, end, content) => {
    if (DIRECTIVE_RE.test(content)) return;
    comments.push({ file, line: countLines(start), end: countLines(end), text: content.split('\n')[0].slice(0, 80) });
  });
  return comments;
}

export function listAddedLines(root, baseline, file) {
  const run = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (run(['ls-files', '--error-unmatch', '--', file]).status !== 0) return () => true;
  const ranges = [...run(['diff', '-U0', '--no-ext-diff', baseline, '--', file]).stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)]
    .map(([, start, count]) => [Number(start), Number(start) + Number(count ?? 1) - 1]);
  return (from, to) => ranges.some(([start, end]) => start <= end && from <= end && to >= start);
}

export function findAddedComments(root, baseline, files) {
  return files.filter((file) => fs.existsSync(path.join(root, file)) && fs.statSync(path.join(root, file)).isFile()).flatMap((file) => {
    const comments = findComments(file, fs.readFileSync(path.join(root, file), 'utf8'));
    if (!comments.length) return [];
    const isAdded = listAddedLines(root, baseline, file);
    return comments.filter((comment) => isAdded(comment.line, comment.end));
  });
}

export const formatComment = ({ file, line, text }) => `${file}:${line} comment: ${text}`;
export const COMMENT_FIX = 'no comments: rename, extract a function, or write a test that says it';

const isMainModule = () => Boolean(process.argv[1]) && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));

if (isMainModule()) {
  const [baseline, ...files] = process.argv.slice(2);
  const comments = findAddedComments(process.cwd(), baseline, files);
  for (const comment of comments) console.log(formatComment(comment));
  if (comments.length) console.log(COMMENT_FIX);
  process.exitCode = comments.length ? 1 : 0;
}
