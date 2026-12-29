#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SVS_CONSTANT, buildDetectedEnv, executeDoctor, executeDocs,
  executeShadcn, findInNodeModules, runSvelteCheck,
} from './svs-env-adapter.mjs';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLING = path.join(SKILL, 'tooling');
const CORE = path.join(SKILL, '..', 'strict-core', 'lib', 'core.mjs');
const COMMENTS = path.join(SKILL, '..', 'strict-core', 'lib', 'comments.mjs');
if (!fs.existsSync(CORE)) { console.error('svs: required skill missing: strict-core — install it next to svelte-strict.'); process.exit(SVS_CONSTANT.EXIT_USAGE); }
const { createCore, die, posix, readJSON, writeJSON, sortKeys, sha } = await import(pathToFileURL(CORE).href);
const { isRegexStart } = await import(pathToFileURL(COMMENTS).href);

const core = createCore({
  cli: 'svs', tool: 'svelte-strict', stateDirName: '.svelte-strict', rootMarker: SVS_CONSTANT.PACKAGE_JSON, skillDir: SKILL,
  kinds: ['bug', 'feature', 'migration', 'ui', 'refactor'],
  protectedRe: /(^|\/)(eslint\.config\.[cm]?[jt]s|\.eslintrc[^/]*|\.eslintignore|tsconfig[^/]*\.json|jsconfig\.json|svelte\.config\.[cm]?[jt]s|vite\.config\.[cm]?[jt]s|components\.json)$/,
  suppressionRe: /svelte-ignore|eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck/,
  loosen: { re: /(:\s*any\b|\bas\s+any\b|<any>)/, files: /\.(ts|svelte)$/ },
  starWaivers: [SVS_CONSTANT.SHADCN_OVERWRITE_RULE, SVS_CONSTANT.SHADCN_REGISTRY_RULE],
  stateExtra: { shadcn: {} },
});
const { ROOT, STATE_DIR, rel, fileHash, git, loadState, saveState, openTask, inScope, waived } = core;

function loadEnv() {
  const env = readJSON(path.join(STATE_DIR, 'env.json'));
  if (!env) die(SVS_CONSTANT.EXIT_USAGE, 'svs: no env.json — run `svs env` first.');
  return { ...env, root: ROOT };
}
async function loadEngine() {
  if (!fs.existsSync(path.join(TOOLING, SVS_CONSTANT.NODE_MODULES))) die(SVS_CONSTANT.EXIT_USAGE, `svs: tooling not installed — run \`node ${posix(path.join(SKILL, 'scripts/svs.mjs'))} doctor --install\`.`);
  return import(pathToFileURL(path.join(TOOLING, 'engine.mjs')).href);
}
const ctx = { SKILL, TOOLING, ROOT, STATE_DIR, core, die, posix, readJSON, writeJSON, sortKeys, sha, isRegexStart, loadEnv };

function executeEnv(args = []) {
  const env = buildDetectedEnv(ctx);
  if (!env.svelte) die(SVS_CONSTANT.EXIT_FAIL, 'svs env: svelte not found in node_modules — install the project dependencies first (no default version is assumed).');
  fs.mkdirSync(STATE_DIR, { recursive: true });
  writeJSON(path.join(STATE_DIR, 'env.json'), env);
  if (args.includes(SVS_CONSTANT.JSON_OPT)) console.log(JSON.stringify(sortKeys(env), null, 2));
  else console.log(core.formatEnvLine([[SVS_CONSTANT.SVELTE_PKG, env.svelte], ['kit', env.kit], ['shadcn', env.shadcn ? 'yes' : null], ['runes', env.runes === null ? null : String(env.runes)], ['async', env.async], ['remote-functions', env.remoteFunctions], ['adapter', env.adapter], ['ts', env.ts]]) + ' (full: svs env --json)');
  return SVS_CONSTANT.EXIT_PASS;
}

const REFERENCES = { [SVS_CONSTANT.SVELTE_PKG]: 'references/svelte.md', legacy: 'references/svelte.md', test: 'references/svelte.md', kit: 'references/sveltekit.md', shadcn: 'references/shadcn.md' };
const SECTIONS = {
  [SVS_CONSTANT.SVELTE_PKG]: [['references/svelte.md', 'State decision table']],
  legacy: [['references/svelte.md', 'Legacy']],
  test: [['references/svelte.md', 'Testing Svelte 5']],
  kit: [['references/sveltekit.md']],
  shadcn: [['references/shadcn.md']],
};
function listRouteTags(env, files) {
  const tags = new Set();
  for (const f of files) {
    const r = rel(f);
    const abs = path.join(ROOT, r);
    const text = fs.existsSync(abs) ? fs.readFileSync(abs, SVS_CONSTANT.ENCODING_UTF8) : '';
    const svelteish = /\.svelte$|\.svelte\.[jt]s$/.test(r);
    if (svelteish) tags.add(SVS_CONSTANT.SVELTE_PKG);
    if (svelteish && /export\s+let\b|^\s*\$:|\bon:[a-z]|<slot\b|createEventDispatcher|svelte\/store/m.test(text)) tags.add('legacy');
    if (env.kit && (/(^|\/)(\+[\w.@-]+|hooks\.(server|client)\.[jt]s|[\w-]+\.remote\.[jt]s|svelte\.config\.[cm]?[jt]s)$/.test(r) || /\$app\/|@sveltejs\/kit/.test(text))) tags.add('kit');
    if (env.shadcn && svelteish && r.endsWith('.svelte')) tags.add('shadcn');
    if (/\.(test|spec)\.[cm]?[jt]s$/.test(r)) tags.add('test');
    if (/\.ts$/.test(r) || /lang=["']ts["']/.test(text)) tags.add('ts');
    if (env.async && /\bawait\b/.test(text) && svelteish) tags.add('async');
  }
  return [...tags].sort();
}

async function executeRoute(args) {
  const full = args.includes('--full');
  const files = args.filter((a) => !a.startsWith('--'));
  if (!files.length) die(SVS_CONSTANT.EXIT_USAGE, 'svs route: give the files you will touch.');
  const env = loadEnv();
  const tags = listRouteTags(env, files);
  const { checklist } = await loadEngine();
  const refs = [...new Set(tags.map((t) => REFERENCES[t]).filter(Boolean))].sort();
  console.log(`tags: ${tags.join(' ') || '(none)'}`);
  if (full) { console.log('read:'); for (const r of refs) console.log(`  ${posix(path.join(SKILL, r))}`); }
  else core.printSections(SKILL, tags, SECTIONS);
  const items = checklist.filter((c) => tags.includes(c.when));
  if (items.length) { console.log('review checklist (not blocking, reported by finish):'); for (const c of items) console.log(`  [${c.id}] ${c.text}`); }
  const s = loadState();
  if (s.task?.open) { s.routeTags = [...new Set([...(s.routeTags ?? []), ...tags])].sort(); saveState(s); }
  return SVS_CONSTANT.EXIT_PASS;
}

async function buildVerifyReport(files, task, env, eng) {
  const reachable = eng.serverReachable(env);
  const report = { gate: [], review: [], waived: [], preExisting: 0 };
  const perFile = {};
  for (const r of files) {
    const abs = path.join(ROOT, r);
    const now = await eng.analyze(env, abs, fs.readFileSync(abs, SVS_CONSTANT.ENCODING_UTF8), reachable);
    const old = git(['show', `${task.baseline}:./${r}`]);
    const before = old == null ? [] : await eng.analyze(env, abs, old, reachable);
    const fresh = core.newFindings(now, before, (f) => `${f.rule}|${f.message}`);
    const preExisting = now.length - fresh.length;
    report.preExisting += preExisting;
    for (const f of fresh) {
      if (f.class === SVS_CONSTANT.CLASS_REVIEW) report.review.push(f);
      else if (waived(f.rule, f.file)) report.waived.push(f);
      else report.gate.push(f);
    }
    perFile[r] = { hash: fileHash(r), ok: !fresh.some((f) => f.class === SVS_CONSTANT.CLASS_GATE && !waived(f.rule, f.file)), preExisting, review: fresh.filter((f) => f.class === SVS_CONSTANT.CLASS_REVIEW) };
  }
  return { report, perFile };
}

async function executeVerify(args) {
  const only = core.takeFlag(args, '--rule');
  const json = args.includes(SVS_CONSTANT.JSON_OPT);
  const files = args.filter((a) => !a.startsWith('--')).map(rel);
  if (!files.length) die(SVS_CONSTANT.EXIT_USAGE, 'svs verify: give the files to check.');
  const s = loadState();
  const task = openTask(s);
  const env = loadEnv();
  const eng = await loadEngine();
  for (const r of files) {
    if (!fs.existsSync(path.join(ROOT, r))) die(SVS_CONSTANT.EXIT_USAGE, `svs verify: ${r} does not exist.`);
    if (!inScope(task, r) && !waived('scope', r)) die(SVS_CONSTANT.EXIT_FAIL, `svs verify: ${r} is outside the task scope (${task.scope.join(' ')}). Widen it with \`svs waive scope "<glob>" <reason>\`, which the user validates.`);
    if (!eng.LINTABLE.test(r)) die(SVS_CONSTANT.EXIT_USAGE, `svs verify: ${r} is not a Svelte/JS/TS file.`);
  }
  const { report, perFile } = await buildVerifyReport(files, task, env, eng);
  const ok = report.gate.length === 0;
  if (only && !json) {
    const known = [...report.gate, ...report.waived, ...report.review].map((f) => f.rule);
    if (!known.includes(only)) die(SVS_CONSTANT.EXIT_USAGE, `svs verify: no finding for rule \`${only}\`. Rules with findings: ${[...new Set(known)].join(', ') || '(none)'}${known.length ? `. Closest: ${core.suggestOptions(only, known).join(', ')}` : ''}.`);
  }
  const passes = core.recordVerify(s, perFile, ok);
  if (json) console.log(JSON.stringify(sortKeys({ ok, passes, ...report }), null, 2));
  else {
    core.printFindings(report, { cli: 'svs', files, rule: only, ruleOf: (f) => f.rule, whereOf: (f) => `${f.file}:${f.line}:${f.column}`, fixOf: (r) => eng.strictRules[r.replace(/^svelte-strict\//, '')]?.meta?.docs?.fix });
    if (report.preExisting) console.log(`(${report.preExisting} pre-existing finding(s) in these files: not blocking, listed by \`svs legacy-report\`)`);
    console.log(`verify: ${ok ? 'PASS' : `FAIL (${report.gate.length} new gate finding(s), pass ${passes}/${core.MAX_PASSES})`}`);
  }
  return ok ? SVS_CONSTANT.EXIT_PASS : SVS_CONSTANT.EXIT_FAIL;
}

async function executeLegacyReport(args) {
  const env = loadEnv();
  const eng = await loadEngine();
  const dirs = args.length ? args : ['src'];
  const reachable = eng.serverReachable(env);
  const rows = new Map();
  for (const d of dirs) {
    for (const abs of eng.sourceFiles(path.join(ROOT, d))) {
      for (const f of await eng.analyze(env, abs, fs.readFileSync(abs, SVS_CONSTANT.ENCODING_UTF8), reachable)) {
        const k = `${f.file}\t${f.rule}`;
        rows.set(k, (rows.get(k) ?? 0) + 1);
      }
    }
  }
  const list = [...rows].map(([k, n]) => { const [file, rule] = k.split('\t'); return { file, rule, count: n }; })
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
  fs.mkdirSync(STATE_DIR, { recursive: true });
  writeJSON(path.join(STATE_DIR, 'legacy-report.json'), list);
  const total = list.reduce((n, r) => n + r.count, 0);
  for (const r of list) console.log(`${String(r.count).padStart(5)}  ${r.file}  ${r.rule}`);
  console.log(`legacy-report: ${total} finding(s) in ${new Set(list.map((r) => r.file)).size} file(s) — the migration work list (nothing filtered).`);
  return SVS_CONSTANT.EXIT_PASS;
}

function getBaselineSvelteCheck(s, task, env) {
  if (s.baselineSvelteCheck) return s.baselineSvelteCheck;
  s.baselineSvelteCheck = core.withBaselineWorktree(task, (workDir) => {
    if (!fs.existsSync(path.join(workDir, SVS_CONSTANT.NODE_MODULES))) {
      const nm = findInNodeModules(ROOT, '');
      if (nm) fs.symlinkSync(nm, path.join(workDir, SVS_CONSTANT.NODE_MODULES), 'dir');
    }
    if (env.kit) {
      const kitBin = findInNodeModules(ROOT, path.join('@sveltejs', 'kit', 'svelte-kit.js'));
      if (kitBin) spawnSync(process.execPath, [kitBin, 'sync'], { cwd: workDir, stdio: 'ignore' });
    }
    return runSvelteCheck(TOOLING, posix, workDir);
  }, [SVS_CONSTANT.NODE_MODULES]);
  return s.baselineSvelteCheck;
}

async function executeFinish(args = []) {
  const s = loadState();
  const task = openTask(s);
  const env = loadEnv();
  const eng = await loadEngine();
  const isShadcnClean = (f) => s.shadcn[f] && s.shadcn[f] === fileHash(f);
  const rawChecks = core.commonChecks(s, task, { verifiable: (f) => eng.LINTABLE.test(f), toolWritten: isShadcnClean, namable: /\.(svelte|[cm]?[jt]s)$/ });
  const checks = args.includes('--inside-gate') ? rawChecks.filter((c) => c.name !== 'comments' && c.name !== 'naming') : rawChecks;

  const uiEdited = Object.keys(s.shadcn).filter((f) => s.shadcn[f] !== fileHash(f) && !waived('ui-customization', f));
  checks.push({ name: 'ui-customizations', ok: uiEdited.length === 0, detail: uiEdited.map((f) => `${f} edited after shadcn wrote it: needs a validated \`ui-customization\` waiver`) });

  const base = getBaselineSvelteCheck(s, task, env);
  const nowCheck = runSvelteCheck(TOOLING, posix, ROOT);
  if (!nowCheck.completed || !base?.completed) checks.push({ name: SVS_CONSTANT.SVELTE_CHECK, ok: false, detail: ['svelte-check did not complete (on the project or on the baseline worktree): UNVERIFIED'] });
  else {
    const fresh = core.newFindings(nowCheck.diags, base.diags, (d) => `${d.file}|${d.code}|${d.message}`);
    checks.push({ name: SVS_CONSTANT.SVELTE_CHECK, ok: fresh.length === 0, detail: fresh.map((d) => `${d.file}:${d.line} ${d.message}`) });
  }

  const { checklist } = await import(pathToFileURL(path.join(TOOLING, 'plugin', 'index.js')).href);
  const items = checklist.filter((c) => (s.routeTags ?? []).includes(c.when));
  return core.finalize(s, task, checks, [
    { title: 'Review findings (not blocking)', lines: [
      ...Object.values(s.verify.files).flatMap((v) => v.review ?? []).map((f) => `- \`${f.file}:${f.line}\` ${f.rule}: ${f.message}`).sort(),
      ...(items.length ? ['', '### Checklist', '', ...items.map((c) => `- [ ] (${c.id}) ${c.text}`)] : []),
    ] },
    { title: 'Pre-existing findings in touched files (legacy work list)', lines: [
      ...Object.entries(s.verify.files).filter(([, v]) => v.preExisting).sort().map(([f, v]) => `- \`${f}\`: ${v.preExisting}`),
      '', 'Full list: `svs legacy-report`.',
    ] },
  ]);
}

async function executeGenReferences(args) {
  const { rules, checklist } = await import(pathToFileURL(path.join(TOOLING, 'plugin', 'index.js')).href);
  const { buildConfig } = await loadEngine();
  const cfg = buildConfig({ root: ROOT, svelte: '99.0.0', kit: '99.0.0', shadcn: {}, remoteFunctions: true });
  const reused = Object.entries(Object.assign({}, ...cfg.map((c) => c.rules ?? {})))
    .filter(([k, v]) => k.startsWith('svelte/') && (Array.isArray(v) ? v[0] : v) !== 'off').map(([k]) => k).sort();
  const formatSince = (d) => [d.since?.svelte && `svelte ${d.since.svelte}`, d.since?.kit && `kit ${d.since.kit}`].filter(Boolean).join(', ');
  const lines = [
    '# Rule catalog (generated — `svs gen-references`, do not edit)', '',
    'Gate rules block `svs verify`/`svs finish` when NEW (D1). Review rules and the checklist are reported, never blocking.', '',
    '## svelte-strict rules', '', '| rule | class | area | active when | fix |', '|---|---|---|---|---|',
    ...Object.entries(rules).sort(([a], [b]) => a.localeCompare(b)).map(([name, r]) => {
      const d = r.meta.docs;
      return `| \`svelte-strict/${name}\` | ${d.class} | ${d.area} | ${[d.needs, formatSince(d)].filter(Boolean).join(', ') || 'always'} | ${d.fix} |`;
    }), '',
    '## Reused eslint-plugin-svelte rules (all `error`)', '', reused.map((r) => `\`${r}\``).join(' · '), '',
    'Disabled on purpose: `svelte/valid-compile` (the project\'s own compiler runs instead), `svelte/prefer-class-directive` (contradicts Svelte 5 clsx guidance).', '',
    'Version gates (checked against the official CHANGELOGs): `use:` → `{@attach}` from svelte 5.29.0; `class:` → clsx from 5.16.0; `svelte/no-navigation-without-resolve` from kit 2.26.0; `$app/stores` → `$app/state` from kit 2.12.0.', '',
    '## Review checklist (not decidable by a script)', '', '| id | applies to | check |', '|---|---|---|',
    ...checklist.map((c) => `| ${c.id} | ${c.when} | ${c.text} |`), '',
  ].join('\n');
  const out = path.join(SKILL, 'references', 'rules.md');
  if (args.includes('--check')) {
    const same = fs.existsSync(out) && fs.readFileSync(out, SVS_CONSTANT.ENCODING_UTF8) === lines;
    console.log(same ? 'references/rules.md up to date' : 'references/rules.md is stale — run svs gen-references');
    return same ? SVS_CONSTANT.EXIT_PASS : SVS_CONSTANT.EXIT_FAIL;
  }
  fs.writeFileSync(out, lines);
  console.log(`wrote ${posix(out)}`);
  return SVS_CONSTANT.EXIT_PASS;
}

async function executeStart(args) {
  const files = core.takeList(args, '--files');
  if (!files.length) return core.cmdStart(args);
  if (!args.includes('--resume')) {
    const failed = executeDoctor(ctx, [SVS_CONSTANT.QUIET_OPT]) || executeEnv([]);
    if (failed) return failed;
  }
  const code = core.cmdStart(args);
  return code || executeRoute(files);
}

const [command, ...args] = process.argv.slice(2);
const commands = {
  doctor: (a) => executeDoctor(ctx, a), env: executeEnv, start: executeStart, route: executeRoute, verify: executeVerify, step: core.cmdStep,
  waive: core.cmdWaive, shadcn: (a) => executeShadcn(ctx, a), 'legacy-report': executeLegacyReport, finish: executeFinish, docs: (a) => executeDocs(ctx, a),
  hook: (a) => core.cmdHook(a, { script: fileURLToPath(import.meta.url), matches: (f) => /\.(svelte|[cm]?[jt]s)$/.test(f) }),
  'gen-references': executeGenReferences,
};
if (!commands[command]) die(SVS_CONSTANT.EXIT_USAGE, 'usage: svs doctor|env|start|route|verify|step|waive|shadcn|legacy-report|finish|docs|hook|gen-references');
process.exitCode = await commands[command](args);
