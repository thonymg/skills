import { countLineAt, countNonBlank, findMatchingBrace, formatSpaces } from './lexer.mjs';

const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'throw', 'typeof', 'delete', 'new', 'await']);

function parseCommaItems(rawParams) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= rawParams.length; i++) {
    const ch = i < rawParams.length ? rawParams[i] : ',';
    if ('([{<'.includes(ch)) { depth++; continue; }
    if (')]}>'.includes(ch)) { depth = Math.max(0, depth - 1); continue; }
    if (ch === ',' && depth === 0) { const piece = rawParams.slice(start, i).trim(); if (piece) parts.push(piece); start = i + 1; }
  }
  return parts;
}

const PARAM_PARSERS = {
  py: (parts) => {
    const out = [];
    let afterStar = false;
    for (const p of parts) {
      if (p === '*' || p.startsWith('*')) { afterStar = true; if (p === '*') continue; }
      if (p !== '/' && p !== 'self' && p !== 'cls') out.push({ raw: p, positional: !afterStar });
    }
    return out;
  },
  go: (parts) => parts.flatMap((p) => {
    const head = p.replace(/\s+[^,\s]+$/, '');
    return head !== p && head.includes(',') ? head.split(',').map((n) => ({ raw: `${n.trim()}${p.slice(head.length)}`, positional: true })) : [{ raw: p, positional: true }];
  }),
  js: (parts) => parts.filter((p) => !p.startsWith('this:')).map((raw) => ({ raw, positional: !raw.startsWith('{') && !raw.startsWith('[') })),
};

const parseParamList = (rawParams, langKey) => PARAM_PARSERS[langKey](parseCommaItems(rawParams));

export const findParamNames = (params, langKey) => params.filter((p) => p.positional)
  .map(({ raw }) => ((langKey === 'go' ? /^([A-Za-z_]\w*)\s+\S/ : /^([A-Za-z_$]\w*)/).exec(raw.replace(/^\.\.\./, '').trim())?.[1] ?? ''))
  .filter((n) => n && n !== '_' && n !== 'self' && n !== 'cls');

const BOOLEAN_PARAM_RE = {
  js: (raw) => /^[A-Za-z_$]\w*\s*\??\s*:\s*boolean\b/.test(raw) || /^[A-Za-z_$]\w*\s*(?::[^=]+)?=\s*(true|false)\b/.test(raw),
  py: (raw) => /^[A-Za-z_]\w*\s*:\s*bool\b/.test(raw) || /^[A-Za-z_]\w*\s*(?::[^=]+)?=\s*(True|False)\b/.test(raw),
  go: (raw) => /^[A-Za-z_]\w*\s+bool$/.test(raw),
};

export function findBooleanParam(params, langKey) {
  const hit = params.find(({ raw, positional }) => positional && BOOLEAN_PARAM_RE[langKey](raw));
  return hit ? hit.raw.split(/[\s?:=]/)[0] : null;
}

function calculateBraceNesting(body) {
  const stripped = body.replace(/\bfunction\b[^{]*\{|\([^()]*\)\s*=>\s*\{|\bfunc\s*\([^)]*\)[^{]*\{/g, (head) => `${formatSpaces(head.slice(0, -1))}(`);
  let maxDepth = 0;
  const stack = [];
  let pendingControl = false;
  for (let i = 0; i < stripped.length; i++) {
    const tail = stripped.slice(i);
    const elseIf = /^else\s+if\b/.exec(tail);
    if (elseIf) { pendingControl = tail.slice(elseIf[0].length).trimStart().startsWith('('); i += elseIf[0].length - 1; continue; }
    const word = /^\b(if|for|while|switch|select|try|catch)\b/.exec(tail);
    if (word && (i === 0 || !/[\w$.]/.test(stripped[i - 1]))) { pendingControl = true; i += word[0].length - 1; continue; }
    if (stripped[i] === '{') { stack.push(pendingControl); pendingControl = false; maxDepth = Math.max(maxDepth, stack.filter(Boolean).length); }
    if (stripped[i] === '}') { stack.pop(); pendingControl = false; }
    if (stripped[i] === ';') pendingControl = false;
  }
  return maxDepth;
}

function listBraceFunctions(code, language) {
  const results = [];
  const seenOpens = new Set();
  const langKey = language === 'go' ? 'go' : 'js';
  const patterns = language === 'go'
    ? [/\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)?\s*(?:\[[^\]]*\])?\s*\(([^)]*)\)[^{;\n]*\{/g]
    : [
        /\b(?:async\s+)?function\s*\*?\s*([A-Za-z_$]\w*)?\s*(?:<[^>{}()]*>)?\s*\(((?:[^()]|\([^()]*\))*)\)\s*(?::[^{=;\n]+)?\{/g,
        /\b(?:const|let|var)\s+([A-Za-z_$]\w*)\s*(?::[^=\n]+)?=\s*(?:async\s+)?(?:<[^>{}()]*>\s*)?\(((?:[^()]|\([^()]*\))*)\)\s*(?::[^{=;\n]+)?=>\s*\{/g,
        /^[ \t]+(?:(?:public|private|protected|readonly|static|async|override)\s+)*([A-Za-z_$]\w*)\s*(?:<[^>{}()]*>)?\s*\(((?:[^()]|\([^()]*\))*)\)\s*(?::[^{=;\n]+)?\{/gm,
      ];
  for (const re of patterns) {
    for (const match of code.matchAll(re)) {
      const name = match[1] ?? '<anonymous>';
      const openBrace = match.index + match[0].lastIndexOf('{');
      if (CONTROL_WORDS.has(name) || seenOpens.has(openBrace)) continue;
      seenOpens.add(openBrace);
      const closeBrace = findMatchingBrace(code, openBrace);
      const body = code.slice(openBrace + 1, closeBrace);
      results.push({ name, line: countLineAt(code, match.index), nonBlankLines: countNonBlank(code.slice(openBrace, closeBrace + 1)), params: parseParamList(match[2] ?? '', langKey), body, maxNesting: calculateBraceNesting(body) });
    }
  }
  return results;
}

function parsePythonSignature(lines, startIdx) {
  let endIdx = startIdx;
  let parenDepth = 0;
  let sigText = '';
  for (; endIdx < lines.length; endIdx++) {
    sigText += `${lines[endIdx]}\n`;
    for (const ch of lines[endIdx]) parenDepth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (parenDepth <= 0 && /:\s*$/.test(lines[endIdx])) break;
  }
  const openParen = sigText.indexOf('(');
  const closeParen = sigText.lastIndexOf(')');
  return { sigEnd: endIdx, rawParams: openParen >= 0 && closeParen > openParen ? sigText.slice(openParen + 1, closeParen) : '' };
}

function listPythonFunctions(code) {
  const lines = code.split('\n');
  const results = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const head = /^([ \t]*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(lines[idx]);
    if (!head) continue;
    const baseIndent = head[1].length;
    const { sigEnd, rawParams } = parsePythonSignature(lines, idx);
    const controlIndents = [];
    let maxNesting = 0;
    const bodyLines = [];
    for (let sub = sigEnd + 1; sub < lines.length; sub++) {
      const current = lines[sub];
      if (!current.trim()) { bodyLines.push(current); continue; }
      const indent = current.match(/^[ \t]*/)[0].length;
      if (indent <= baseIndent) break;
      bodyLines.push(current);
      if (/^[ \t]*(?:async\s+)?def\b|^[ \t]*class\b/.test(current)) continue;
      while (controlIndents.length && indent <= controlIndents.at(-1)) controlIndents.pop();
      if (/^[ \t]*(if|for|while|try|with|match)\b/.test(current)) {
        controlIndents.push(indent);
        maxNesting = Math.max(maxNesting, controlIndents.length);
      }
    }
    results.push({ name: head[2], line: idx + 1, nonBlankLines: bodyLines.filter((l) => l.trim()).length + 1, params: parseParamList(rawParams, 'py'), body: bodyLines.join('\n'), maxNesting });
  }
  return results;
}

export const listSourceFunctions = (code, language) => (language === 'py' ? listPythonFunctions(code) : listBraceFunctions(code, language));
