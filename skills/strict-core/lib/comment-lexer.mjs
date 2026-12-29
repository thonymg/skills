import { DIRECTIVE_RE, LANGUAGE, LEXER_CONSTANT, MULTILINE, RULES, getHeredocEnd, getLanguage, isRegexStart, parsePerlRegex } from './comment-rules.mjs';

const getLineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
const getLineEnd = (text, at) => { const end = text.indexOf('\n', at); return end < 0 ? text.length : end; };

function parseBasicString(text, start, { quote, language, multiline }) {
  const isRaw = (language === LEXER_CONSTANT.LANG_SHELL && quote === "'" && text[start - 1] !== '$')
    || (language === LEXER_CONSTANT.LANG_GO && quote === '`')
    || language === LEXER_CONSTANT.LANG_SQL;
  let pos = start + 1;
  for (; pos < text.length && text[pos] !== quote; pos++) {
    if (text[pos] === '\\' && !isRaw) pos++;
    else if (text[pos] === '\n' && !multiline.includes(quote)) return pos;
  }
  return pos + 1;
}

function parsePythonString(text, start, { quote, brackets, multiline, offset, add }) {
  const triple = quote.repeat(LEXER_CONSTANT.TRIPLE_QUOTE_LEN);
  const isTriple = text.startsWith(triple, start);
  const lineStart = getLineStart(text, start);
  const isStatement = brackets === 0 && /^\s*[rRbBuU]{0,2}$/.test(text.slice(lineStart, start)) && !/\\\n$/.test(text.slice(0, lineStart));
  let end = start;
  if (isTriple) {
    end = start + LEXER_CONSTANT.TRIPLE_QUOTE_LEN;
    while (end < text.length && !text.startsWith(triple, end)) end += text[end] === '\\' ? 2 : 1;
    end += LEXER_CONSTANT.TRIPLE_QUOTE_LEN;
  } else {
    end = parseBasicString(text, start, { quote, language: LEXER_CONSTANT.LANG_PYTHON, multiline });
  }
  if (isStatement && /^[ \t;]*(#|$)/.test(text.slice(end, getLineEnd(text, end)))) {
    add(offset + start, offset + end, text.slice(start, end));
  }
  return end;
}

function parseQuotedToken(ctx) {
  const { text, i, c, before, language, multiline, brackets, stack, offset, add } = ctx;
  if (language === LEXER_CONSTANT.LANG_PYTHON) {
    return { end: parsePythonString(text, i, { quote: c, brackets, multiline, offset, add }), stack };
  }
  if (language === LEXER_CONSTANT.LANG_RUST && c === "'") {
    const charLit = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\\n])'/.exec(text.slice(i, i + LEXER_CONSTANT.RUST_CHAR_LOOKAHEAD));
    return { end: i + (charLit ? charLit[0].length : 1), stack };
  }
  if (language === LEXER_CONSTANT.LANG_JS && c === '`') {
    return { end: i + 1, stack: [...stack, { mode: LEXER_CONSTANT.MODE_TEXT, quote: '`', open: '${', close: '}' }] };
  }
  if (language === LEXER_CONSTANT.LANG_SHELL && c === '"') {
    return { end: i + 1, stack: [...stack, { mode: LEXER_CONSTANT.MODE_TEXT, quote: '"', open: '$(', close: ')' }] };
  }
  if (language === LEXER_CONSTANT.LANG_HASH && /\w/.test(before)) return { end: i + 1, stack };
  return { end: parseBasicString(text, i, { quote: c, language, multiline }), stack };
}

const REGEX_CLASS_STATE = Object.freeze({ '[': true, ']': false });

function parseRegexLiteral(text, start) {
  let isClass = false;
  let pos = start + 1;
  for (; pos < text.length && text[pos] !== '\n' && (isClass || text[pos] !== '/'); pos++) {
    if (text[pos] === '\\') { pos++; continue; }
    if (Object.hasOwn(REGEX_CLASS_STATE, text[pos])) isClass = REGEX_CLASS_STATE[text[pos]];
  }
  return pos + 1;
}

function parseTemplateText(text, i, stack) {
  const top = stack.at(-1);
  const c = text[i];
  if (c === '\\') return { end: i + 2, stack };
  if (c === top.quote) return { end: i + 1, stack: stack.slice(0, -1) };
  if (text.startsWith(top.open, i)) {
    return { end: i + 2, stack: [...stack, { mode: LEXER_CONSTANT.MODE_CODE, depth: 0, close: top.close }] };
  }
  return { end: i + 1, stack };
}

function isLineCommentAt(rule, text, i, { before, language }) {
  const marker = rule.line.find((m) => text.startsWith(m, i));
  if (!marker) return false;
  if (marker === '//') return !/(:|url\()$/.test(text.slice(Math.max(0, i - LEXER_CONSTANT.URL_PREFIX_LEN), i));
  if (marker === '--') return /[\s;,(]/.test(before);
  return language === LEXER_CONSTANT.LANG_PYTHON || /[\s;&|(]/.test(before);
}

function parseSpecialSyntax(rule, text, i, { before, language, words }) {
  if (rule.regex && text[i] === '/' && isRegexStart(text, i)) return { end: parseRegexLiteral(text, i), words };
  if (rule.perl) { const next = parsePerlRegex(text, i); if (next > i) return { end: next, words }; }
  if (language === LEXER_CONSTANT.LANG_RUST && 'rbc'.includes(text[i]) && !/\w/.test(before)) {
    const raw = /^[bc]?r(#*)"/.exec(text.slice(i, i + LEXER_CONSTANT.RUST_RAW_LOOKAHEAD));
    if (raw) {
      const close = text.indexOf(`"${raw[1]}`, i + raw[0].length);
      return { end: close < 0 ? text.length : close + 1 + raw[1].length, words };
    }
  }
  if (language === LEXER_CONSTANT.LANG_SHELL && text.startsWith('<<', i)) {
    const heredoc = /^<<-?\s*(['"\\]?)([A-Za-z_]\w*)\1?/.exec(text.slice(i, i + LEXER_CONSTANT.HEREDOC_LOOKAHEAD));
    const nextWords = heredoc && before !== '<' ? [...words, heredoc[2]] : words;
    return { end: i + (heredoc ? heredoc[0].length : text.startsWith('<<<', i) ? LEXER_CONSTANT.HERE_TRIPLE_LEN : 2), words: nextWords };
  }
  return { end: -1, words };
}

function updateCloseStack(c, stack) {
  const top = stack.at(-1);
  if (!top.close) return stack;
  if (c === { '}': '{', ')': '(' }[top.close]) return [...stack.slice(0, -1), { ...top, depth: top.depth + 1 }];
  if (c === top.close) return top.depth === 0 ? stack.slice(0, -1) : [...stack.slice(0, -1), { ...top, depth: top.depth - 1 }];
  return stack;
}

function parseCode(text, language, offset, add) {
  const rule = RULES[language];
  const multiline = MULTILINE[language] ?? '';
  let stack = [{ mode: LEXER_CONSTANT.MODE_CODE, depth: 0 }];
  let words = [];
  let brackets = 0;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (stack.at(-1).mode === LEXER_CONSTANT.MODE_TEXT) { ({ end: i, stack } = parseTemplateText(text, i, stack)); continue; }
    if (c === '\n' && words.length) { i = getHeredocEnd(text, i + 1, words); words = []; continue; }
    if (c === '\\' && language === LEXER_CONSTANT.LANG_SHELL) { i += 2; continue; }
    const before = i ? text[i - 1] : '\n';
    if (rule.block && text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : close + 2;
      add(offset + i, offset + end, text.slice(i, end));
      i = end;
      continue;
    }
    if (isLineCommentAt(rule, text, i, { before, language })) {
      const end = getLineEnd(text, i);
      add(offset + i, offset + end, text.slice(i, end));
      i = end;
      continue;
    }
    const special = parseSpecialSyntax(rule, text, i, { before, language, words });
    if (special.end > i) { i = special.end; words = special.words; continue; }
    if (rule.quotes.includes(c)) {
      ({ end: i, stack } = parseQuotedToken({ text, i, c, before, language, multiline, brackets, stack, offset, add }));
      continue;
    }
    if ('([{'.includes(c)) brackets++;
    if (')]}'.includes(c)) brackets = Math.max(0, brackets - 1);
    stack = updateCloseStack(c, stack);
    i++;
  }
}

function parseMarkup(text, offset, add) {
  const token = /<!--[\s\S]*?(-->|$)|\{\/\*[\s\S]*?\*\/\s*\}|<(script|style)\b[^>]*>([\s\S]*?)<\/\2>/g;
  for (const found of text.matchAll(token)) {
    const [whole, , tag, body] = found;
    if (!tag) add(offset + found.index, offset + found.index + whole.length, whole);
    else parseCode(body, tag === 'script' ? LEXER_CONSTANT.LANG_JS : LEXER_CONSTANT.LANG_CSS, offset + found.index + whole.indexOf('>') + 1, add);
  }
}

function parseMarkdown(text, offset, add) {
  const fence = /^([ \t>]*)(`{3,}|~{3,})[ \t]*([\w+-]*)[^\n]*\n([\s\S]*?)^[ \t>]*\2[ \t]*$/gm;
  let last = 0;
  for (const found of text.matchAll(fence)) {
    parseMarkup(text.slice(last, found.index).replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length)), offset + last, add);
    last = found.index + found[0].length;
    const language = LANGUAGE.get(found[LEXER_CONSTANT.TRIPLE_QUOTE_LEN].toLowerCase());
    if (language) parseText(found[LEXER_CONSTANT.PERL_SUB_LOOKAHEAD], language, offset + found.index + found[0].indexOf('\n') + 1, add);
  }
  parseMarkup(text.slice(last).replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length)), offset + last, add);
}

const PARSER_BY_LANGUAGE = { [LEXER_CONSTANT.LANG_MARKDOWN]: parseMarkdown, [LEXER_CONSTANT.LANG_HTML]: parseMarkup };

function parseText(text, language, offset, add) {
  const custom = PARSER_BY_LANGUAGE[language];
  if (custom) custom(text, offset, add);
  else parseCode(text, language, offset, add);
}

export function findComments(file, text) {
  const language = getLanguage(file, text);
  if (!language) return [];
  const comments = [];
  const countLines = (end) => { let n = 1; for (let at = text.indexOf('\n'); at >= 0 && at < end; at = text.indexOf('\n', at + 1)) n++; return n; };
  parseText(text, language, 0, (start, end, content) => {
    if (DIRECTIVE_RE.test(content)) return;
    comments.push({ file, line: countLines(start), end: countLines(end), text: content.split('\n')[0].slice(0, LEXER_CONSTANT.PREVIEW_MAX_LEN) });
  });
  return comments;
}

export const formatComment = ({ file, line, text }) => `${file}:${line} comment: ${text}`;
export const COMMENT_FIX = 'no comments: rename, extract a function, or write a test that says it';
export { getLanguage, isRegexStart };
