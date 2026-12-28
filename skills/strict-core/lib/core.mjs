import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { COMMENT_FIX, findAddedComments, formatComment } from './comments.mjs';

const DOCUMENT_RE = /\.(md|markdown|rst|adoc)$/i;

export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
export const posix = (p) => p.split(path.sep).join('/');
export const readJSON = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
export const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
export const writeJSON = (p, v) => fs.writeFileSync(p, `${JSON.stringify(sortKeys(v), null, 2)}\n`);
export const die = (code, msg) => { if (msg) console.error(msg); process.exit(code); };

function buildGlobPattern(part, allowBraces) {
  let re = '';
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (allowBraces && c === '{') {
      let close = -1;
      let hasComma = false;
      for (let j = i + 1; j < part.length; j++) {
        if (part[j] === '{') break;
        if (part[j] === '}') { close = j; break; }
        if (part[j] === ',') hasComma = true;
      }
      if (close > i && hasComma) {
        re += `(?:${part.slice(i + 1, close).split(',').map((b) => buildGlobPattern(b, false)).join('|')})`;
        i = close;
        continue;
      }
    }
    if (c === '*' && part[i + 1] === '*') { re += part[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += part[i + 2] === '/' ? 2 : 1; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}

export function globRe(glob) {
  return new RegExp(`^${buildGlobPattern(glob, true)}$`);
}

export function takeFlag(args, name) {
  const at = args.indexOf(name);
  if (at < 0) return null;
  const value = args[at + 1];
  if (value === undefined || value.startsWith('--')) die(2, `${name} needs a value.`);
  args.splice(at, 2);
  return value;
}

export function suggestOptions(input, options, max = 3) {
  const dist = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0]; row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = tmp;
      }
    }
    return row[b.length];
  };
  return [...options].map((o) => [o, dist(String(input).toLowerCase(), String(o).toLowerCase())])
    .sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0])).slice(0, max).map(([o]) => o);
}

export function printFindings(report, { cli, files, cap = 20, ruleOf, whereOf, fixOf = () => undefined, rule = null, log = console.log }) {
  const kinds = [['GATE', report.gate], ['WAIVED', report.waived], ['REVIEW', report.review]];
  let left = rule ? Infinity : cap;
  const hidden = new Map();
  for (const [label, list] of kinds) {
    const groups = new Map();
    for (const f of list) {
      const r = ruleOf(f);
      if (rule && r !== rule) continue;
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(f);
    }
    for (const [r, fs_] of groups) {
      const shown = fs_.slice(0, Math.max(left, 0));
      left -= shown.length;
      if (fs_.length > shown.length) hidden.set(r, (hidden.get(r) ?? 0) + fs_.length - shown.length);
      if (!shown.length) continue;
      const messages = new Set(shown.map((f) => f.message ?? ''));
      const fix = label === 'GATE' ? fixOf(r) : undefined;
      const head = `${label} ${r}${fs_.length > 1 ? ` x${fs_.length}` : ''}`;
      log(`${head}${messages.size === 1 && [...messages][0] ? `  ${[...messages][0]}` : ''}${fix ? `  fix: ${fix}` : ''}`);
      for (const f of shown) log(`  ${whereOf(f)}${messages.size > 1 && f.message ? `  ${f.message}` : ''}`);
    }
  }
  if (hidden.size) {
    const total = [...hidden.values()].reduce((a, b) => a + b, 0);
    const [top] = [...hidden.entries()].sort((a, b) => b[1] - a[1])[0];
    log(`more: ${total} hidden (${[...hidden].map(([r, n]) => `${r} x${n}`).join(', ')}) — ${cli} verify ${files.join(' ')} --rule ${top}`);
  }
}

export function takeList(args, name) {
  const at = args.indexOf(name);
  if (at < 0) return [];
  let end = at + 1;
  while (end < args.length && !args[end].startsWith('--')) end++;
  return args.splice(at, end - at).slice(1);
}

export function readSection(file, title) {
  const text = fs.readFileSync(file, 'utf8');
  if (!title) return text.trimEnd();
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+ /, '').startsWith(title));
  if (at < 0) throw new Error(`section "${title}" not found in ${file}`);
  const level = /^#+/.exec(lines[at])[0].length;
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    const m = /^(#+) /.exec(lines[i]);
    if (m && m[1].length <= level) { end = i; break; }
  }
  return lines.slice(at, end).join('\n').trimEnd();
}

export function printSections(skillDir, tags, table, log = console.log) {
  const seen = new Set();
  for (const tag of tags) {
    for (const [file, title] of table[tag] ?? []) {
      const key = `${file}#${title ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      log(readSection(path.join(skillDir, file), title));
      log('');
    }
  }
}

export function formatEnvLine(pairs) {
  return pairs.filter(([, v]) => v !== null && v !== undefined && v !== false).map(([k, v]) => (v === true ? k : `${k} ${v}`)).join(' · ');
}

export function createCore(o) {
  const MAX_PASSES = 3;
  const flag = process.argv.indexOf('--project');
  let projectDir = process.cwd();
  if (flag > 0) {
    const value = process.argv.splice(flag, 2)[1];
    if (!value || value.startsWith('--')) die(2, `${o.cli}: --project needs a path.`);
    projectDir = value;
  }
  const start = path.resolve(projectDir);
  let ROOT = start;
  for (let d = start; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, o.rootMarker))) { ROOT = d; break; }
    if (path.dirname(d) === d) break;
  }
  try { ROOT = fs.realpathSync(ROOT); } catch { }
  const findRealPath = (target) => {
    let cur = path.resolve(ROOT, target);
    const tail = [];
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(ROOT, target);
      tail.unshift(path.basename(cur));
      cur = parent;
    }
    try { cur = fs.realpathSync(cur); } catch { }
    return tail.length ? path.join(cur, ...tail) : cur;
  };
  const STATE_DIR = path.join(ROOT, o.stateDirName);
  const STATE = path.join(STATE_DIR, 'state.json');
  const WAIVERS = path.join(STATE_DIR, 'waivers.md');
  const rel = (p) => posix(path.relative(ROOT, findRealPath(p)));
  const fileHash = (r) => {
    const stat = fs.statSync(path.join(ROOT, r), { throwIfNoEntry: false });
    if (!stat) return 'deleted';
    return stat.isFile() ? sha(fs.readFileSync(path.join(ROOT, r))) : 'directory';
  };
  const git = (args, opts = {}) => {
    const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20, ...opts });
    return r.status === 0 ? r.stdout : null;
  };
  const inGit = () => git(['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';

  const fresh = () => ({ task: null, steps: {}, verify: { passes: 0, files: {} }, routeTags: [], ...structuredClone(o.stateExtra ?? {}) });
  const loadState = () => ({ ...fresh(), ...readJSON(STATE, {}) });
  const saveState = (s) => { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(path.join(STATE_DIR, '.gitignore'), '*\n'); writeJSON(STATE, s); };
  const openTask = (s) => { if (!s.task?.open) die(2, `${o.cli}: no open task — run \`${o.cli} start <glob…>\` first.`); return s.task; };
  const inScope = (task, r) => task.scope.some((g) => globRe(g).test(r));

  const waivers = () => {
    if (!fs.existsSync(WAIVERS)) return [];
    return fs.readFileSync(WAIVERS, 'utf8').split('\n')
      .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))
      .filter((c) => c.length === 4 && c[0] !== 'rule' && !/^-+$/.test(c[0]))
      .map(([rule, target, reason, validated]) => ({ rule, target, reason, validated: /^(oui|yes)$/i.test(validated) }));
  };
  const waived = (rule, target) => waivers().some((w) => w.validated && w.rule === rule && (w.target === target || w.target === '*' || (rule === 'scope' && globRe(w.target).test(target))));

  const listUntracked = () => (git(['ls-files', '--others', '--exclude-standard']) ?? '').split('\n').filter((f) => f && !f.startsWith(`${o.stateDirName}/`));
  function changedFiles(task) {
    const earlier = task.untracked ?? {};
    const tracked = (git(['diff', '--name-only', '--relative', task.baseline]) ?? '').split('\n').filter((f) => f && !f.startsWith(`${o.stateDirName}/`));
    return [...new Set([...tracked, ...listUntracked(), ...Object.keys(earlier)])].filter((f) => !Object.hasOwn(earlier, f) || earlier[f] !== fileHash(f)).sort();
  }
  const scopeTreeHash = (task) => sha(changedFiles(task).map((f) => `${f}:${fileHash(f)}`).join('\n'));

  function addedLines(task, f) {
    if (!fs.existsSync(path.join(ROOT, f))) return [];
    if (git(['ls-files', '--error-unmatch', f], { stdio: 'pipe' }) == null) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
      return text === '' ? [] : text.replace(/\n$/, '').split('\n');
    }
    return (git(['diff', '-U0', task.baseline, '--', f]) ?? '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  }

  function withBaselineWorktree(task, fn, links = []) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${o.cli}-baseline-`));
    const cleanup = () => { git(['worktree', 'remove', '--force', tmp]); fs.rmSync(tmp, { recursive: true, force: true }); };
    let pending = false;
    try {
      if (git(['worktree', 'add', '--detach', tmp, task.baseline], { stdio: 'pipe' }) == null) return null;
      const dir = path.join(tmp, git(['rev-parse', '--show-prefix'])?.trim() ?? '');
      fs.mkdirSync(dir, { recursive: true });
      for (const l of links) if (fs.existsSync(path.join(ROOT, l)) && fs.existsSync(path.dirname(path.join(dir, l)))) fs.symlinkSync(path.join(ROOT, l), path.join(dir, l), 'dir');
      const res = fn(dir);
      if (res && typeof res.then === 'function') { pending = true; return res.finally(cleanup); }
      return res;
    } finally {
      if (!pending) cleanup();
    }
  }

  const siblingSkill = (skill, file) => { const p = path.join(o.skillDir, '..', skill, file); return fs.existsSync(p) ? p : null; };

  function cmdStart(args, { requireEnv = true } = {}) {
    const kindAt = args.indexOf('--kind');
    const kind = kindAt >= 0 ? args.splice(kindAt, 2)[1] : 'feature';
    const scope = args.filter((a) => !a.startsWith('--'));
    const s = loadState();
    if (args.includes('--resume')) {
      if (!s.task) openTask(s);
      s.task.open = true;
      s.task.resumes = (s.task.resumes ?? 0) + 1;
      s.verify.passes = 0;
      saveState(s);
      console.log(`${o.cli}: task resumed (resume #${s.task.resumes}, recorded in the report).`);
      return 0;
    }
    if (s.task?.open) die(2, `${o.cli} start: a task is already open (scope ${s.task.scope.join(' ')}). Starting again would hide what it changed: finish it, or continue it with \`${o.cli} start --resume\`${o.isScopeAdvisory ? '' : `, or widen it with \`${o.cli} waive scope "<glob>" <reason>\``}. Only the user drops a task, by deleting ${posix(STATE_DIR)}.`);
    if (!o.kinds.includes(kind)) die(2, `${o.cli} start: --kind must be one of ${o.kinds.join(', ')}`);
    if (!scope.length) die(2, `${o.cli} start: give the scope as globs, e.g. \`${o.cli} start "src/feature/**"\``);
    if (requireEnv && !fs.existsSync(path.join(STATE_DIR, 'env.json'))) die(2, `${o.cli} start: run \`${o.cli} env\` first.`);
    if (!inGit()) die(2, `${o.cli} start: not a git repository — the baseline needs git.`);
    const baseline = git(['stash', 'create'])?.trim() || git(['rev-parse', 'HEAD'])?.trim();
    if (!baseline) die(2, `${o.cli} start: no commit to use as baseline (commit once first).`);
    const untracked = Object.fromEntries(listUntracked().map((f) => [f, fileHash(f)]));
    saveState({ ...fresh(), task: { open: true, kind, scope, baseline, untracked, resumes: 0, isScopeAdvisory: args.includes('--scope-warns') } });
    console.log(`${o.cli}: task started — kind=${kind}, baseline=${baseline.slice(0, 12)}, scope=${scope.join(' ')}`);
    return 0;
  }

  function cmdStep(args) {
    const sep = args.indexOf('--');
    const name = args[0];
    if (!name || sep < 0 || sep === args.length - 1) die(2, `${o.cli} step: usage \`${o.cli} step <name> -- <cmd…>\` (names: test-first, suite, or any).`);
    const s = loadState();
    const task = openTask(s);
    const [cmd, ...rest] = args.slice(sep + 1);
    const r = spawnSync(cmd, rest, { cwd: ROOT, stdio: 'inherit' });
    const exit = r.status ?? 1;
    s.steps[name] = { exit, cmd: [cmd, ...rest].join(' '), tree: scopeTreeHash(task) };
    saveState(s);
    console.log(`${o.cli} step ${name}: exit ${exit} (recorded)`);
    return exit;
  }

  function cmdWaive(args) {
    const [rule, target, ...reason] = args;
    if (!rule || !target || !reason.length) die(2, `${o.cli} waive: usage \`${o.cli} waive <rule> <file|*> <reason…>\``);
    if (target === '*' && !(o.starWaivers ?? []).includes(rule)) die(2, `${o.cli} waive: \`*\` is only allowed for ${(o.starWaivers ?? []).join(' / ') || 'no rule'}.`);
    fs.mkdirSync(STATE_DIR, { recursive: true });
    if (!fs.existsSync(WAIVERS)) fs.writeFileSync(WAIVERS, '# Waivers — only the user may change `non` to `oui`\n\n| rule | target | reason | validated |\n|---|---|---|---|\n');
    fs.appendFileSync(WAIVERS, `| ${rule} | ${target} | ${reason.join(' ').replace(/\|/g, '/')} | non |\n`);
    console.log(`${o.cli}: waiver proposed (validated: non) in ${posix(path.relative(process.cwd(), WAIVERS))}. Ask the user to review it and set \`oui\`.`);
    return 0;
  }

  const approveWaivers = () => { if (fs.existsSync(WAIVERS)) fs.writeFileSync(WAIVERS, fs.readFileSync(WAIVERS, 'utf8').replace(/\| non \|$/gm, '| oui |')); };

  function recordVerify(s, perFile, ok) {
    Object.assign(s.verify.files, perFile);
    const fromHook = process.env.STRICT_HOOK === '1';
    if (!fromHook) s.verify.passes = ok ? 0 : s.verify.passes + 1;
    saveState(s);
    if (!fromHook && !ok && s.verify.passes >= MAX_PASSES) {
      console.error(`STOP: ${MAX_PASSES} failing passes. Do not keep patching: ask the user (fix strategy, or a waiver they validate), then \`${o.cli} start --resume\`.`);
    }
    return s.verify.passes;
  }

  function newFindings(now, before, key) {
    const remaining = before.reduce((m, f) => m.set(key(f), (m.get(key(f)) ?? 0) + 1), new Map());
    return now.filter((f) => {
      const k = key(f);
      const n = remaining.get(k) ?? 0;
      if (n > 0) { remaining.set(k, n - 1); return false; }
      return true;
    });
  }

  function commonChecks(s, task, p) {
    const checks = [];
    const check = (name, ok, detail = []) => checks.push({ name, ok, detail });
    const changed = changedFiles(task);
    const toolWritten = p.toolWritten ?? (() => false);

    const isScopeAdvisory = o.isScopeAdvisory || task.isScopeAdvisory;
    const outOfScope = changed.filter((f) => !inScope(task, f) && !toolWritten(f) && !waived('scope', f));
    check('scope', isScopeAdvisory || outOfScope.length === 0, outOfScope.map((f) => `${f} changed outside the scope (${isScopeAdvisory ? 'not blocking: tell the user why' : `${o.cli} start globs, or a validated \`scope\` waiver`})`));

    const unverified = changed.filter((f) => p.verifiable(f) && fs.existsSync(path.join(ROOT, f)) && !toolWritten(f))
      .filter((f) => s.verify.files[f]?.hash !== fileHash(f) || !s.verify.files[f]?.ok);
    check('verified', unverified.length === 0, unverified.map((f) => `${f}: ${s.verify.files[f] ? (s.verify.files[f].ok ? 'edited after verify' : 'last verify failed') : 'never verified'} — run ${o.cli} verify ${f}`));

    const calib = [];
    for (const f of changed) {
      const added = addedLines(task, f);
      if (added.some((l) => o.suppressionRe.test(l)) && !waived('suppression', f)) calib.push(`${f}: adds a lint/type suppression (needs a validated \`suppression\` waiver)`);
      if (o.loosen && o.loosen.files.test(f) && added.some((l) => o.loosen.re.test(l)) && !waived('any', f)) calib.push(`${f}: adds \`any\` (needs a validated \`any\` waiver)`);
      if (o.protectedRe.test(f) && !toolWritten(f) && !waived('config', f)) calib.push(`${f}: protected config changed (needs a validated \`config\` waiver)`);
    }
    check('anti-calibration', calib.length === 0, calib);

    const comments = findAddedComments(ROOT, task.baseline, changed.filter((f) => !toolWritten(f) && !waived('comments', f)));
    check('comments', !comments.length, comments.length ? [...comments.slice(0, 20).map(formatComment), ...(comments.length > 20 ? [`… ${comments.length - 20} more`] : []), COMMENT_FIX] : []);

    const documents = changed.filter((f) => DOCUMENT_RE.test(f) && fs.existsSync(path.join(ROOT, f)) && git(['cat-file', '-e', `${task.baseline}:./${f}`]) === null && !Object.hasOwn(task.untracked ?? {}, f) && !waived('documents', f));
    check('documents', !documents.length, documents.map((f) => `${f}: new since the task started — if you wrote it, move what matters into code or a test and delete it; if not, ask the user (a validated \`documents\` waiver)`));

    const lint = siblingSkill('naming-convention', 'linter/lint.sh');
    const namable = changed.filter((f) => p.namable.test(f) && fs.existsSync(path.join(ROOT, f)));
    if (!lint) check('naming', false, [`naming-convention skill not installed (${o.cli} doctor)`]);
    else if (namable.length) {
      const r = spawnSync('bash', [lint, ...namable, '--since', task.baseline, '--no-color'], { cwd: ROOT, encoding: 'utf8' });
      check('naming', r.status === 0, r.status === 0 ? [] : (r.stdout + r.stderr).split('\n').filter((l) => /❌|✗|ERROR|error/i.test(l)).slice(0, 30));
    } else check('naming', true);

    const tree = scopeTreeHash(task);
    const step = (name, okExits) => {
      const st = s.steps[name];
      if (!st) return `${name}: never run (${o.cli} step ${name} -- …)`;
      if (st.tree !== tree) return `${name}: run on an older version of the changes — run it again`;
      if (!okExits.includes(st.exit)) return `${name}: exit ${st.exit}`;
      return null;
    };
    const stepProblems = [step('suite', [0, 3])];
    if (['bug', 'feature'].includes(task.kind)) stepProblems.push(step('test-first', [0]));
    check('steps', stepProblems.every((x) => !x), stepProblems.filter(Boolean));
    return checks;
  }

  function removeTaskDocuments() {
    for (const name of ['report.md', 'waivers.md', ...(o.taskDocuments ?? [])]) fs.rmSync(path.join(STATE_DIR, name), { recursive: true, force: true });
  }

  function finalize(s, task, checks, sections = []) {
    const pending = waivers().filter((w) => !w.validated);
    checks.push({ name: 'waivers', ok: pending.length === 0, detail: pending.map((w) => `${w.rule} ${w.target}: not validated by the user`) });
    const ok = checks.every((c) => c.ok);
    const suite3 = s.steps.suite?.exit === 3;
    const w = waivers();
    const lines = [
      `# ${o.tool} report`, '',
      `- result: **${ok ? 'PASS' : 'FAIL'}**`,
      `- kind: ${task.kind} · baseline: \`${task.baseline.slice(0, 12)}\` · resumes after the ${MAX_PASSES}-pass limit: ${task.resumes ?? 0}`,
      `- scope: ${task.scope.map((g) => `\`${g}\``).join(' ')}`, '',
      '## Gates', '', '| gate | result | detail |', '|---|---|---|',
      ...checks.map((c) => `| ${c.name} | ${c.ok ? 'pass' : 'FAIL'} | ${c.detail.join('<br>').replace(/\|/g, '/')} |`), '',
      '## Steps', '', '| step | exit | command |', '|---|---|---|',
      ...Object.entries(s.steps).sort().map(([n, st]) => `| ${n} | ${st.exit} | \`${st.cmd.replace(/\|/g, '/')}\` |`), '',
      '## Waivers', '',
      ...(w.length ? ['| rule | target | reason | validated |', '|---|---|---|---|', ...w.map((x) => `| ${x.rule} | ${x.target} | ${x.reason} | ${x.validated ? 'oui' : 'non'} |`)] : ['none']), '',
      ...sections.flatMap((sec) => [`## ${sec.title}`, '', ...sec.lines, '']),
    ];
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(path.join(STATE_DIR, 'report.md'), lines.join('\n'));
    for (const c of checks) {
      console.log(`${c.ok ? '✓' : '✗'} ${c.name}`);
      for (const d of c.detail) console.log(`    ${d}`);
    }
    if (ok) {
      s.task.open = false;
      removeTaskDocuments();
    }
    saveState(s);
    console.log(`finish: ${ok ? (suite3 ? 'PASS with pre-existing suite failures (exit 3)' : 'PASS') : `FAIL — report: ${posix(path.relative(process.cwd(), path.join(STATE_DIR, 'report.md')))}`}`);
    return ok ? (suite3 ? 3 : 0) : 1;
  }

  function cmdHook(args, { script, matches }) {
    const input = readJSON(0, {});
    const s = loadState();
    if (!s.task?.open) return 0;
    if (args[0] === 'post-tool-use') {
      const f = input.tool_input?.file_path;
      const relative = f ? rel(f) : '';
      if (!f || !relative || relative === '..' || relative.startsWith('../') || !matches(f) || !inScope(s.task, relative)) return 0;
      const r = spawnSync(process.execPath, [script, 'verify', f, '--project', ROOT], { encoding: 'utf8', env: { ...process.env, STRICT_HOOK: '1' } });
      if (r.status !== 0) { process.stderr.write(r.stdout + r.stderr); return 2; }
      return 0;
    }
    if (args[0] === 'stop') {
      if (input.stop_hook_active) return 0;
      const r = spawnSync(process.execPath, [script, 'finish', '--project', ROOT], { encoding: 'utf8' });
      if (r.status !== 0 && r.status !== 3) { process.stderr.write(`${o.tool} task still open — finish fails:\n${r.stdout}`); return 2; }
      return 0;
    }
    die(2, `${o.cli} hook: post-tool-use | stop`);
  }

  return {
    ROOT, STATE_DIR, MAX_PASSES, rel, fileHash, git, inGit,
    loadState, saveState, openTask, inScope, waivers, waived,
    changedFiles, scopeTreeHash, addedLines, withBaselineWorktree, siblingSkill,
    cmdStart, cmdStep, cmdWaive, approveWaivers, cmdHook, recordVerify, newFindings, commonChecks, finalize,
    takeFlag, takeList, suggestOptions, printFindings, readSection, printSections, formatEnvLine,
  };
}
