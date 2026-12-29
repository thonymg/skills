import path from 'node:path';

export const LEXER_CONSTANT = Object.freeze({
  LANG_SHELL: 'shell',
  LANG_PYTHON: 'python',
  LANG_RUST: 'rust',
  LANG_JS: 'js',
  LANG_GO: 'go',
  LANG_SQL: 'sql',
  LANG_HASH: 'hash',
  LANG_MARKDOWN: 'markdown',
  LANG_HTML: 'html',
  LANG_CSS: 'css',
  MODE_CODE: 'code',
  MODE_TEXT: 'text',
  TRIPLE_QUOTE_LEN: 3,
  PERL_SUB_LOOKAHEAD: 4,
  HERE_TRIPLE_LEN: 3,
  REGEX_CONTEXT_LEN: 40,
  PAREN_CONTEXT_LEN: 20,
  URL_PREFIX_LEN: 4,
  RUST_RAW_LOOKAHEAD: 64,
  RUST_CHAR_LOOKAHEAD: 24,
  HEREDOC_LOOKAHEAD: 80,
  PREVIEW_MAX_LEN: 80,
});

export const MULTILINE = { js: '`', go: '`', [LEXER_CONSTANT.LANG_SHELL]: `'"`, sql: `'`, ruby: `'"` };
export const RULES = {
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
  [LEXER_CONSTANT.LANG_SHELL]: { line: ['#'], quotes: '"\'' },
};
const EXTENSIONS = {
  js: 'js mjs cjs jsx ts mts cts tsx javascript typescript',
  c: 'c h cc cpp hpp cs java kt kts swift dart scala groovy proto scss less jsonc kotlin csharp',
  rust: 'rs rust',
  go: 'go golang', php: 'php', css: 'css', sql: 'sql', lua: 'lua', ruby: 'rb ruby', python: 'py pyi python',
  [LEXER_CONSTANT.LANG_SHELL]: 'sh bash zsh shell console',
  perl: 'pl pm perl',
  hash: 'yml yaml toml r ex exs elixir tf conf ini env properties dockerfile makefile mk graphql',
  html: 'html htm svelte vue astro xml svg', markdown: 'md markdown mdx',
};
export const LANGUAGE = new Map(Object.entries(EXTENSIONS).flatMap(([language, names]) => names.split(' ').map((name) => [name, language])));
export const DIRECTIVE_RE = new RegExp([
  '^#!', '^//go:', '^// \\+build', '^//export ', '^// want ["`]', '^// Code generated .* DO NOT EDIT', '^/// <reference', '^//# sourceMappingURL', '^# (syntax|escape)=', '^# frozen_string_literal', '-\\*- coding',
  '@ts-(check|ignore|expect-error|nocheck)', '@jsx', '__PURE__', '@vite-ignore', 'webpack[A-Z]\\w+:', '@vitest-environment', '(eslint|oxlint|biome|prettier|svelte|stylelint|deno-lint|deno-fmt)-(disable|enable|ignore)',
  'biome-ignore', '# (noqa|type:|pragma:|pylint:|ruff:|fmt:)', '^//\\s*nolint', 'rubocop:', 'shellcheck ', '(v8|c8|istanbul) ignore',
].join('|'));
const REGEX_BEFORE_RE = /(^|[(,=:[!&|?{;+\-*%>~^]|\b(return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield))$/;
const PERL_PAIRS = { '{': '}', '(': ')', '[': ']', '<': '>' };
const PERL_MATCH_BEFORE_RE = /(?:^|[=~!|&?:;{(,^]|(?:^|[^\w$@%&.>])(?:if|unless|while|until|split|grep|map))$/;
const PERL_SUB_BEFORE_RE = /(?:^|[=~!|&?:;{},(^]|(?:^|[^\w$@%&.>])(?:if|unless|while|until|do|else|elsif|and|or|not|return|grep|map))$/;

export function isRegexStart(text, i) {
  const before = text.slice(Math.max(0, i - LEXER_CONSTANT.REGEX_CONTEXT_LEN), i).trimEnd();
  if (REGEX_BEFORE_RE.test(before)) return true;
  if (!before.endsWith(')')) return false;
  let j = i - 1;
  while (j >= 0 && /\s/.test(text[j])) j--;
  let depth = 0;
  for (; j >= 0; j--) {
    const ch = text[j];
    if (ch === ')') { depth++; continue; }
    if (ch === '(' && --depth === 0) {
      return /(?:^|[^\w$.])(if|while|for|with)$/.test(text.slice(Math.max(0, j - LEXER_CONSTANT.PAREN_CONTEXT_LEN), j).trimEnd());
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
      if (text[pos] === '\\') { pos += 2; continue; }
      depth += text[pos] === open ? 1 : text[pos] === close ? -1 : 0;
      pos++;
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

function findAsciiLettersEnd(text, fromPos) {
  let pos = fromPos;
  while (pos < text.length && /[a-zA-Z]/.test(text[pos])) pos++;
  return pos;
}

export function parsePerlRegex(text, i) {
  const c = text[i];
  const before = i ? text[i - 1] : '\n';
  const prev = text.slice(Math.max(0, i - LEXER_CONSTANT.REGEX_CONTEXT_LEN), i).trimEnd();
  if (c === '/' && PERL_MATCH_BEFORE_RE.test(prev)) return findAsciiLettersEnd(text, findPerlDelimEnd(text, i));
  if (/[\w$@%&*]/.test(before)) return -1;
  const sub = /^(?:s|tr|y)(?=[^\w\s)\]}])/.exec(text.slice(i, i + LEXER_CONSTANT.PERL_SUB_LOOKAHEAD));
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
    return findAsciiLettersEnd(text, pos);
  }
  if (c === 'm' && i + 1 < text.length && /[^\w\s)\]}]/.test(text[i + 1]) && !text.startsWith('=>', i + 1) && PERL_MATCH_BEFORE_RE.test(prev)) {
    return findAsciiLettersEnd(text, findPerlDelimEnd(text, i + 1));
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

export function getHeredocEnd(text, from, words) {
  let at = from;
  for (const word of words) {
    const found = new RegExp(`^[\\t ]*${word}[\\t ]*$`, 'm').exec(text.slice(at));
    if (!found) return from;
    at += found.index + found[0].length;
  }
  return at;
}
