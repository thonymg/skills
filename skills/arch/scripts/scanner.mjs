import { findBooleanParam, findParamNames, listSourceFunctions } from './function-scanner.mjs';
import { countLineAt, countNonBlank, filterSourceViews, findMatchingBrace, listImports } from './lexer.mjs';
import { FILE_ROLE, IO_PATTERNS, LIMITS, SEVERITY, getFileLanguage, isTypeScriptFile } from './rules.mjs';
import { findTypeFindings } from './type-scanner.mjs';

function findPythonIfChains(code, addFinding) {
  const lines = code.split('\n');
  const chains = new Map();
  const emitChain = (active) => {
    if (active && active.count >= LIMITS.ifChainReview) {
      addFinding('dispatch-over-if-chain', active.line, active.count >= LIMITS.ifChainGate ? SEVERITY.GATE : SEVERITY.REVIEW, `${active.count}-branch if/elif chain: replace with a dispatch dict or exhaustive match.`);
    }
  };
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;
    const indent = lines[idx].match(/^[ \t]*/)[0].length;
    for (const col of [...chains.keys()]) if (col > indent) { emitChain(chains.get(col)); chains.delete(col); }
    if (/^if\b/.test(trimmed)) { emitChain(chains.get(indent)); chains.set(indent, { line: idx + 1, count: 1 }); continue; }
    if (/^elif\b/.test(trimmed) && chains.has(indent)) { chains.get(indent).count++; continue; }
    if (!/^else\b/.test(trimmed)) { emitChain(chains.get(indent)); chains.delete(indent); }
  }
  for (const active of chains.values()) emitChain(active);
}

function countBraceIfBranches(code, startParen) {
  let branches = 1;
  let cursor = startParen;
  while (cursor < code.length) {
    let pDepth = 0;
    for (; cursor < code.length; cursor++) {
      pDepth += code[cursor] === '(' ? 1 : code[cursor] === ')' ? -1 : 0;
      if (pDepth === 0) { cursor++; break; }
    }
    while (cursor < code.length && /\s/.test(code[cursor])) cursor++;
    cursor = code[cursor] === '{' ? findMatchingBrace(code, cursor) + 1 : (code.indexOf(';', cursor) + 1 || code.length);
    const nextElseIf = /^\s*else\s+if\s*\(/.exec(code.slice(cursor));
    if (!nextElseIf) break;
    branches++;
    cursor += nextElseIf[0].length - 1;
  }
  return branches;
}

function findIfChainFindings(code, language, addFinding) {
  if (language === 'py') return findPythonIfChains(code, addFinding);
  for (const match of code.matchAll(/\bif\s*\(/g)) {
    const prev = code.slice(Math.max(0, match.index - 8), match.index);
    if (/\belse\s+$/.test(prev)) continue;
    const branches = countBraceIfBranches(code, match.index + match[0].length - 1);
    if (branches >= LIMITS.ifChainReview) {
      addFinding('dispatch-over-if-chain', countLineAt(code, match.index), branches >= LIMITS.ifChainGate ? SEVERITY.GATE : SEVERITY.REVIEW, `${branches}-branch if/else-if chain: replace with a lookup table or exhaustive switch.`);
    }
  }
}

const TRIVIAL_NUMBERS = new Set(['0', '1', '2', '0.0', '1.0']);
const JS_TYPEOF_STRINGS = new Set(['string', 'number', 'boolean', 'object', 'function', 'undefined', 'symbol', 'bigint']);
const DEEP_RELATIVE_RE = /^(?:\.\.\/){3,}/;
const DEEP_PY_RELATIVE_RE = /^\.{4,}/;

function findDeepRelativeImports(imports, language, addFinding) {
  const re = language === 'py' ? DEEP_PY_RELATIVE_RE : DEEP_RELATIVE_RE;
  for (const imp of imports) {
    if (re.test(imp.spec)) addFinding('no-deep-relative-import', imp.line, SEVERITY.GATE, `Deep relative import \`${imp.spec}\`: keep imports simple via feature \`index\` entries, flat folders or a path alias.`);
  }
}

const CASCADE_RULE = 'no-import-cascade';
const MAGIC_VALUE_RULE = 'no-magic-value';
const LANG_SVELTE = 'svelte';

function findImportCascades(commentFree, language, role, addFinding) {
  if (language !== 'js' && language !== LANG_SVELTE) return;
  const lines = commentFree.split('\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    const starMatch = /^export\s+\*\s+(?:as\s+\w+\s+)?from\s+['"]([^'"]+)['"]/.exec(line);
    if (starMatch) { addFinding(CASCADE_RULE, idx + 1, SEVERITY.GATE, `Wildcard re-export \`export * from '${starMatch[1]}'\`: list explicit named exports in \`index.*\` only.`); continue; }
    const namedMatch = /^export\s+(?:type\s+)?\{[^}]*\}\s+from\s+['"]([^'"]+)['"]/.exec(line);
    if (!namedMatch) continue;
    const spec = namedMatch[1];
    if (role !== FILE_ROLE.ENTRY) addFinding(CASCADE_RULE, idx + 1, SEVERITY.GATE, `Cascading re-export from \`${spec}\` inside a non-entry file: only \`index.*\` exposes feature exports.`);
    else if (!spec.startsWith('./') || spec.slice(2).includes('/')) addFinding(CASCADE_RULE, idx + 1, SEVERITY.GATE, `Cascading re-export from \`${spec}\` across folders: \`index.*\` only re-exports its own sibling modules.`);
  }
}

function isConstDeclarationLine(trimmed, language) {
  if (language === 'py') return /^[A-Z][A-Z0-9_]*\s*(?::[^=]+)?=/.test(trimmed);
  if (language === 'go') return /^const\b/.test(trimmed);
  return /^(?:export\s+)?const\s+[A-Z0-9_]+\b/.test(trimmed) || /^(?:export\s+)?enum\s+/.test(trimmed);
}

function isConstantBlock(fn, language) {
  if (language === 'py') return /^[A-Z][A-Z0-9_]*\s*[:=]/.test(fn.name);
  return false;
}

function findMagicStringFindings(commentFree, language, addFinding) {
  const stringCounts = new Map();
  const stringLines = new Map();
  const lines = commentFree.split('\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed || /^(?:import|export\s+.*from|from)\b/.test(trimmed) || isConstDeclarationLine(trimmed, language)) continue;
    for (const match of lines[idx].matchAll(/(['"])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
      const value = match[2];
      if (value.length < LIMITS.magicStringMinLength) continue;
      if (JS_TYPEOF_STRINGS.has(value) || /[\\/^$*+?()[\]{}|]/.test(value) || value.startsWith('http') || value.startsWith('./') || value.startsWith('../')) continue;
      stringCounts.set(value, (stringCounts.get(value) ?? 0) + 1);
      if (!stringLines.has(value)) stringLines.set(value, idx + 1);
    }
  }
  for (const [value, count] of stringCounts) {
    if (count >= LIMITS.magicStringRepeatGate) addFinding(MAGIC_VALUE_RULE, stringLines.get(value), SEVERITY.GATE, `Magic string \`${value}\` repeated ${count} times: group it into a named constant or enum.`);
  }
}

function findMagicValueFindings({ commentFree, language, functions, addFinding }) {
  findMagicStringFindings(commentFree, language, addFinding);
  for (const fn of functions) {
    if (isConstantBlock(fn, language)) continue;
    const bodyLines = fn.body.split('\n');
    for (let offset = 0; offset < bodyLines.length; offset++) {
      const trimmed = bodyLines[offset].trim();
      if (!trimmed || isConstDeclarationLine(trimmed, language)) continue;
      const numMatch = /(^|[^\w.$])(\d+(?:\.\d+)?)(?![\w.$])/.exec(trimmed);
      if (numMatch && !TRIVIAL_NUMBERS.has(numMatch[2])) {
        addFinding(MAGIC_VALUE_RULE, fn.line + offset + 1, SEVERITY.GATE, `Magic number \`${numMatch[2]}\` inside \`${fn.name}\`: extract it into a grouped constant or enum.`);
        break;
      }
    }
  }
}

function findCorePurityFindings({ relFile, text, role, language, imports, commentFree, codeOnly, addFinding }) {
  const ioProfile = IO_PATTERNS[language === LANG_SVELTE ? 'js' : language];
  if (role === FILE_ROLE.CORE && ioProfile) {
    for (const imp of imports) if (ioProfile.imports.test(imp.spec)) addFinding('pure-core-no-io', imp.line, SEVERITY.GATE, `Core module imports I/O package \`${imp.spec}\`: move I/O to an adapter and pass data or a port function.`);
    for (const [re, label] of ioProfile.calls) { const hit = re.exec(codeOnly); if (hit) addFinding('pure-core-no-io', countLineAt(codeOnly, hit.index), SEVERITY.GATE, `Core module calls \`${label}\`: keep Functional Core free of I/O and environment reads.`); }
  }
  if ((role === FILE_ROLE.CORE || role === FILE_ROLE.SHELL) && ioProfile) {
    for (const [re, label] of ioProfile.nondet) { const hit = re.exec(codeOnly); if (hit) addFinding('explicit-clock-random', countLineAt(codeOnly, hit.index), role === FILE_ROLE.CORE ? SEVERITY.GATE : SEVERITY.REVIEW, `Implicit \`${label}\`: pass timestamp, clock or generator as a parameter.`); }
  }
  if (role === FILE_ROLE.CORE) {
    const anyRe = isTypeScriptFile(relFile, text) ? /(:\s*any\b|\bas\s+any\b|<any>)/ : language === 'py' ? /(:\s*Any\b|->\s*Any\b)/ : language === 'go' ? /\bfunc\b[^\n{]*\b(any|interface\{\s*\})/ : null;
    const anyHit = anyRe?.exec(commentFree);
    if (anyHit) addFinding('no-any-outside-adapter', countLineAt(commentFree, anyHit.index), SEVERITY.GATE, 'Weak `any` type in Functional Core: parse external shapes at the adapter boundary.');
  }
  if (language === 'js' || language === LANG_SVELTE) {
    for (const match of codeOnly.matchAll(/\bvar\s+[A-Za-z_$[{]/g)) addFinding('no-var', countLineAt(codeOnly, match.index), SEVERITY.GATE, '`var` binding: use `const` (or narrow local `let`).');
  }
  if (language === 'js' || (language === 'go' && role === FILE_ROLE.CORE)) {
    let depth = 0;
    codeOnly.split('\n').forEach((line, idx) => {
      if (depth === 0 && language === 'js' && /^[ \t]*(?:export\s+)?let\s+[A-Za-z_$]/.test(line)) addFinding('no-module-let', idx + 1, SEVERITY.GATE, 'Top-level mutable `let`: keep modules stateless or encapsulate state inside a factory.');
      const goVar = depth === 0 && language === 'go' ? /^var\s+([A-Za-z_]\w*)/.exec(line.trim()) : null;
      if (goVar && goVar[1] !== '_' && !goVar[1].startsWith('Err')) addFinding('no-module-let', idx + 1, SEVERITY.GATE, `Package-level mutable \`var ${goVar[1]}\`: keep core packages stateless.`);
      for (const ch of line) depth = ch === '{' ? depth + 1 : ch === '}' ? Math.max(0, depth - 1) : depth;
    });
  }
}

export function validateSourceText(relFile, text, role) {
  const language = getFileLanguage(relFile);
  if (!language) return { findings: [], imports: [] };
  const { commentFree, codeOnly } = filterSourceViews(text, language);
  const imports = listImports(language, commentFree);
  if (role === FILE_ROLE.TEST) return { findings: [], imports };

  const findings = [];
  const addFinding = (ruleName, line, severity, message) => findings.push({ file: relFile, line, column: 1, rule: `arch/${ruleName}`, class: severity, message });

  const nonBlankTotal = countNonBlank(commentFree);
  if (nonBlankTotal > LIMITS.fileReviewLines) addFinding('file-size', 1, nonBlankTotal > LIMITS.fileGateLines ? SEVERITY.GATE : SEVERITY.REVIEW, `${nonBlankTotal} non-blank lines (budget ${LIMITS.fileGateLines}): split responsibilities into sibling modules.`);

  findDeepRelativeImports(imports, language, addFinding);
  findImportCascades(commentFree, language, role, addFinding);
  findCorePurityFindings({ relFile, text, role, language, imports, commentFree, codeOnly, addFinding });

  const functions = listSourceFunctions(codeOnly, language);
  findMagicValueFindings({ commentFree, language, functions, addFinding });
  const langKey = language === 'py' ? 'py' : language === 'go' ? 'go' : 'js';
  for (const fn of functions) {
    if (fn.params.length > LIMITS.maxParams) addFinding('max-params', fn.line, SEVERITY.GATE, `Function \`${fn.name}\` takes ${fn.params.length} parameters (max ${LIMITS.maxParams}): group cohesive inputs or inject ports via a factory.`);
    const booleanParam = findBooleanParam(fn.params, langKey);
    if (booleanParam) addFinding('no-boolean-flag-param', fn.line, SEVERITY.GATE, `Boolean flag parameter \`${booleanParam}\` on \`${fn.name}\`: split into two functions, pass a Strategy, or use a named options object.`);
    if (fn.nonBlankLines > LIMITS.fnReviewLines) addFinding('function-size', fn.line, fn.nonBlankLines > LIMITS.fnGateLines ? SEVERITY.GATE : SEVERITY.REVIEW, `Function \`${fn.name}\` has ${fn.nonBlankLines} non-blank lines (budget ${LIMITS.fnGateLines}): extract pure steps.`);
    if (fn.maxNesting > LIMITS.maxNesting) addFinding('no-deep-nesting', fn.line, SEVERITY.GATE, `Function \`${fn.name}\` reaches nesting depth ${fn.maxNesting} (max ${LIMITS.maxNesting}): flatten with guard clauses or pipelines.`);
    if (role === FILE_ROLE.CORE) {
      for (const param of findParamNames(fn.params, langKey)) {
        const mutRe = langKey === 'py'
          ? new RegExp(`\\b${param}\\s*(?:\\.[A-Za-z_]\\w*\\s*=(?!=)|\\[[^\\]]+\\]\\s*=(?!=)|\\.(?:append|extend|insert|pop|remove|clear|sort|reverse|update)\\s*\\()`)
          : new RegExp(`\\b${param}\\s*(?:\\.[A-Za-z_$]\\w*\\s*=(?!=)|\\[[^\\]]+\\]\\s*=(?!=)|\\.(?:push|pop|shift|unshift|splice|sort|reverse)\\s*\\()`);
        if (mutRe.test(fn.body)) addFinding('no-param-mutation', fn.line, SEVERITY.GATE, `Parameter \`${param}\` mutated inside \`${fn.name}\`: return a new value instead.`);
      }
    }
  }

  findIfChainFindings(codeOnly, language, addFinding);
  findTypeFindings(language, { relFile, commentFree, codeOnly, addFinding });
  return { findings, imports };
}
