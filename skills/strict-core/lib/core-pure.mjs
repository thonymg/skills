import path from 'node:path';
import crypto from 'node:crypto';

export const CORE_CONSTANT = Object.freeze({
  ENCODING_UTF8: 'utf8',
  HASH_HEX_LEN: 16,
  SUGGEST_DEFAULT: 3,
  REPORT_CAP_DEFAULT: 20,
  MAX_PASSES: 3,
  BASELINE_SHORT_LEN: 12,
  WAIVER_COLUMNS: 4,
  MAX_GIT_BUFFER: 64 << 20,
  COMMENT_PREVIEW_CAP: 20,
  NAMING_PREVIEW_CAP: 30,
  EXIT_PASS: 0,
  EXIT_FAIL: 1,
  EXIT_USAGE: 2,
  EXIT_SUITE_PREEXISTING: 3,
  PROJECT_OPT: '--project',
  REV_PARSE: 'rev-parse',
  NAMING_GATE: 'naming',
  REPORT_MD: 'report.md',
  WAIVERS_MD: 'waivers.md',
  STATE_JSON: 'state.json',
});

export const calculateSha = (input) => crypto.createHash('sha256').update(input).digest('hex').slice(0, CORE_CONSTANT.HASH_HEX_LEN);
export const formatPosix = (targetPath) => targetPath.split(path.sep).join('/');

export function mapSortedKeys(val) {
  if (Array.isArray(val)) return val.map(mapSortedKeys);
  if (val && typeof val === 'object') {
    return Object.fromEntries(Object.keys(val).sort().map((k) => [k, mapSortedKeys(val[k])]));
  }
  return val;
}

const SINGLE_GLOB_TOKEN = Object.freeze({ '*': '[^/]*', '?': '[^/]' });

function findBraceClose(part, fromIndex) {
  let hasComma = false;
  for (let j = fromIndex + 1; j < part.length; j++) {
    if (part[j] === '{') return -1;
    if (part[j] === '}') return hasComma ? j : -1;
    if (part[j] === ',') hasComma = true;
  }
  return -1;
}

function buildGlobPattern(part, allowBraces) {
  let pattern = '';
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    const closeAt = allowBraces && ch === '{' ? findBraceClose(part, i) : -1;
    if (closeAt > i) {
      pattern += `(?:${part.slice(i + 1, closeAt).split(',').map((b) => buildGlobPattern(b, false)).join('|')})`;
      i = closeAt;
      continue;
    }
    if (ch === '*' && part[i + 1] === '*') {
      const hasSlash = part[i + 2] === '/';
      pattern += hasSlash ? '(?:.*/)?' : '.*';
      i += hasSlash ? 2 : 1;
      continue;
    }
    pattern += SINGLE_GLOB_TOKEN[ch] ?? ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return pattern;
}

export function buildGlobRegex(glob) {
  return new RegExp(`^${buildGlobPattern(glob, true)}$`);
}

function calculateEditDistance(left, right) {
  const row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const saved = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (left[i - 1] === right[j - 1] ? 0 : 1));
      prev = saved;
    }
  }
  return row[right.length];
}

export function listSuggestedOptions(input, options, max = CORE_CONSTANT.SUGGEST_DEFAULT) {
  const lowerInput = String(input).toLowerCase();
  return [...options]
    .map((opt) => [opt, calculateEditDistance(lowerInput, String(opt).toLowerCase())])
    .sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]))
    .slice(0, max)
    .map(([opt]) => opt);
}

function buildRuleBuckets(list, rule, ruleOf) {
  const groups = new Map();
  for (const finding of list) {
    const ruleId = ruleOf(finding);
    if (rule && ruleId !== rule) continue;
    if (!groups.has(ruleId)) groups.set(ruleId, []);
    groups.get(ruleId).push(finding);
  }
  return groups;
}

export function formatFindingsReport(report, { cli, files, cap = CORE_CONSTANT.REPORT_CAP_DEFAULT, ruleOf, whereOf, fixOf = () => undefined, rule = null, log = console.log }) {
  const sections = [['GATE', report.gate], ['WAIVED', report.waived], ['REVIEW', report.review]];
  let remainingBudget = rule ? Infinity : cap;
  const hidden = new Map();
  for (const [label, list] of sections) {
    for (const [ruleId, items] of buildRuleBuckets(list, rule, ruleOf)) {
      const shown = items.slice(0, Math.max(remainingBudget, 0));
      remainingBudget -= shown.length;
      if (items.length > shown.length) hidden.set(ruleId, (hidden.get(ruleId) ?? 0) + items.length - shown.length);
      if (!shown.length) continue;
      const messages = new Set(shown.map((f) => f.message ?? ''));
      const singleMsg = messages.size === 1 ? [...messages][0] : '';
      const fix = label === 'GATE' ? fixOf(ruleId) : undefined;
      log(`${label} ${ruleId}${items.length > 1 ? ` x${items.length}` : ''}${singleMsg ? `  ${singleMsg}` : ''}${fix ? `  fix: ${fix}` : ''}`);
      for (const f of shown) log(`  ${whereOf(f)}${messages.size > 1 && f.message ? `  ${f.message}` : ''}`);
    }
  }
  if (hidden.size) {
    const total = [...hidden.values()].reduce((a, b) => a + b, 0);
    const [top] = [...hidden.entries()].sort((a, b) => b[1] - a[1])[0];
    log(`more: ${total} hidden (${[...hidden].map(([r, n]) => `${r} x${n}`).join(', ')}) — ${cli} verify ${files.join(' ')} --rule ${top}`);
  }
}

export function formatEnvLine(pairs) {
  return pairs.filter(([, v]) => v !== null && v !== undefined && v !== false).map(([k, v]) => (v === true ? k : `${k} ${v}`)).join(' · ');
}

export function filterNewFindings(now, before, keyFn) {
  const remaining = before.reduce((m, f) => m.set(keyFn(f), (m.get(keyFn(f)) ?? 0) + 1), new Map());
  return now.filter((f) => {
    const k = keyFn(f);
    const count = remaining.get(k) ?? 0;
    if (count > 0) { remaining.set(k, count - 1); return false; }
    return true;
  });
}
