#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ANALYZABLE_RE, CHECKLIST, CLI_OPTION, NODE_MIN_VERSION, RULES, SEVERITY, TASK_KIND, formatCatalogMarkdown, getFileRole, isAnalyzableFile } from './rules.mjs';
import { sortFindings, validateProjectGraph, validateSingleFile } from './analyzer.mjs';
import { DONE_GATE_FILE, buildEnvironment, loadProjectEntries, loadResolverOptions, syncArchitectureConfig } from './project-adapter.mjs';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE = path.join(SKILL, '..', 'strict-core', 'lib', 'core.mjs');
if (!fs.existsSync(CORE)) { console.error('arch: required skill missing: strict-core — install it next to arch.'); process.exit(2); }
const { createCore, die, posix, readJSON, sortKeys, writeJSON } = await import(pathToFileURL(CORE).href);

const CLI_NAME = 'arch';
const core = createCore({
  cli: CLI_NAME, tool: CLI_NAME, stateDirName: '.arch', rootMarker: '.git', skillDir: SKILL,
  kinds: Object.values(TASK_KIND),
  protectedRe: /(^|\/)(done-gate\.json|\.oxlintrc[^/]*|oxlint\.config\.[cm]?[jt]s|\.eslintrc[^/]*|eslint\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|\.golangci\.ya?ml)$/,
  suppressionRe: /eslint-disable|oxlint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|# noqa|# type: ignore|\/\/\s*nolint|rubocop:disable/,
  loosen: null, starWaivers: [],
});
const { ROOT, STATE_DIR, rel, fileHash, git, loadState, saveState, openTask, inScope, waived } = core;

const getResolverOptions = (dir = ROOT) => loadResolverOptions(dir, { posix, readJSON });
const findBaselineGraph = (task) => core.withBaselineWorktree(task, (tmp) => validateProjectGraph(loadProjectEntries(tmp), getResolverOptions(tmp))) ?? [];

function runDoctor(args = []) {
  const problems = [];
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major >= NODE_MIN_VERSION.MAJOR_CURRENT || (major === NODE_MIN_VERSION.MAJOR_LTS && minor >= NODE_MIN_VERSION.MINOR_LTS) || (major === NODE_MIN_VERSION.MAJOR_OLD && minor >= NODE_MIN_VERSION.MINOR_OLD))) problems.push(`node ${process.versions.node}: need ^20.19 || ^22.13 || >=24`);
  for (const [skill, file] of [['fix-root', 'scripts/verify-suite.sh'], ['naming-convention', 'linter/lint.sh']]) {
    if (!core.siblingSkill(skill, file)) problems.push(`required skill missing: ${skill} (${file}) — install it next to ${CLI_NAME}`);
  }
  if (spawnSync('git', ['--version']).status !== 0) problems.push('git not found');
  for (const p of problems) console.error(`✗ ${p}`);
  if (problems.length) return 2;
  if (!args.includes(CLI_OPTION.QUIET)) console.log('arch doctor: ok (combines strict-core, naming-convention, fix-root and done-gate)');
  return 0;
}

function runEnv(args = []) {
  const env = buildEnvironment(ROOT, readJSON);
  fs.mkdirSync(STATE_DIR, { recursive: true });
  writeJSON(path.join(STATE_DIR, 'env.json'), env);
  if (args.includes(CLI_OPTION.QUIET)) return 0;
  if (args.includes('--json')) console.log(JSON.stringify(sortKeys(env), null, 2));
  else console.log(`${core.formatEnvLine([['languages', env.languages.join(',') || 'none'], ['roots', env.roots.join(',') || '.'], ['done-gate', env.architectureDeclared ? 'declared' : env.doneGate ? 'present' : null], ['strict', env.strictGate], ['tests', env.testRunner]])} (full: arch env --json)`);
  return 0;
}

const REFERENCES = { core: 'references/structure.md', shell: 'references/structure.md', entry: 'references/structure.md', scaffold: 'references/structure.md', patterns: 'references/patterns.md', test: 'references/structure.md' };
const SECTIONS = {
  core: [['references/structure.md', 'Flat feature layout'], ['references/structure.md', 'Functional core and imperative shell']],
  shell: [['references/structure.md', 'Functional core and imperative shell'], ['references/patterns.md', 'Parse, don\'t validate']],
  entry: [['references/structure.md', 'Flat feature layout']],
  scaffold: [['references/structure.md', 'Scaffolding contracts']],
  patterns: [['references/patterns.md', 'SOLID in functional style'], ['references/patterns.md', 'Pattern replacements']],
  refactor: [['references/patterns.md', 'Refactoring existing OOP or tangled code']],
};

function listRouteTags(files, kind = null) {
  const tags = new Set(['patterns']);
  if (kind === 'scaffold') tags.add('scaffold');
  if (kind === 'refactor') tags.add('refactor');
  for (const file of files) { const role = getFileRole(rel(file)); tags.add(role); if (role !== 'test') tags.add('core'); }
  return [...tags].sort();
}

function runRoute(args = []) {
  const isFull = args.includes('--full');
  const files = args.filter((a) => !a.startsWith('--'));
  if (!files.length) die(2, 'arch route: give the files you will touch.');
  const state = loadState();
  const tags = listRouteTags(files, state.task?.kind ?? null);
  const refs = [...new Set(tags.map((t) => REFERENCES[t]).filter(Boolean))].sort();
  console.log(`tags: ${tags.join(' ')}`);
  if (isFull) { console.log('read:'); for (const r of refs) console.log(`  ${posix(path.join(SKILL, r))}`); }
  else core.printSections(SKILL, tags, SECTIONS);
  const items = CHECKLIST.filter((c) => tags.includes(c.when));
  if (items.length) { console.log('review checklist (not blocking, reported by finish):'); for (const c of items) console.log(`  [${c.id}] ${c.text}`); }
  if (state.task?.open) { state.routeTags = [...new Set([...(state.routeTags ?? []), ...tags])].sort(); saveState(state); }
  return 0;
}

const isFindingWaived = (finding) => waived(finding.rule, finding.file) || waived(finding.rule.replace(/^arch\//, ''), finding.file);

function buildVerifyReport(task, files) {
  const graphNow = validateProjectGraph(loadProjectEntries(ROOT), getResolverOptions(ROOT));
  const graphFresh = core.newFindings(graphNow, findBaselineGraph(task), (f) => `${f.file}|${f.rule}|${f.message}`);
  const report = { gate: [], review: [], waived: [], preExisting: 0 };
  const perFile = {};
  for (const r of files) {
    const nowLocal = validateSingleFile(r, fs.readFileSync(path.join(ROOT, r), 'utf8'));
    const oldText = git(['show', `${task.baseline}:./${r}`]);
    const freshLocal = core.newFindings(nowLocal, oldText === null ? [] : validateSingleFile(r, oldText), (f) => `${f.rule}|${f.message}`);
    const freshGraph = graphFresh.filter((f) => f.file === r);
    const fresh = sortFindings([...freshLocal, ...freshGraph]);
    const preExisting = Math.max(0, (nowLocal.length - freshLocal.length) + graphNow.filter((f) => f.file === r).length - freshGraph.length);
    report.preExisting += preExisting;
    for (const f of fresh) report[f.class === SEVERITY.REVIEW ? SEVERITY.REVIEW : isFindingWaived(f) ? 'waived' : SEVERITY.GATE].push(f);
    perFile[r] = { hash: fileHash(r), ok: !fresh.some((f) => f.class === SEVERITY.GATE && !isFindingWaived(f)), preExisting, review: fresh.filter((f) => f.class === SEVERITY.REVIEW) };
  }
  return { report, perFile };
}

function runVerify(args = []) {
  const only = core.takeFlag(args, '--rule');
  const isJson = args.includes('--json');
  const files = args.filter((a) => !a.startsWith('--')).map(rel);
  if (!files.length) die(2, 'arch verify: give the files to check.');
  const state = loadState();
  const task = openTask(state);
  for (const r of files) {
    if (!fs.existsSync(path.join(ROOT, r))) die(2, `arch verify: ${r} does not exist.`);
    if (!inScope(task, r) && !waived('scope', r)) die(1, `arch verify: ${r} is outside the task scope (${task.scope.join(' ')}). Widen it with \`arch waive scope "<glob>" <reason>\`, which the user validates.`);
    if (!isAnalyzableFile(r)) die(2, `arch verify: ${r} is not an analyzable source file (${ANALYZABLE_RE}).`);
  }
  const { report, perFile } = buildVerifyReport(task, files);
  const ok = report.gate.length === 0;
  if (only && !isJson) {
    const known = [...report.gate, ...report.waived, ...report.review].map((f) => f.rule);
    if (!known.includes(only)) die(2, `arch verify: no finding for rule \`${only}\`. Rules with findings: ${[...new Set(known)].join(', ') || '(none)'}${known.length ? `. Closest: ${core.suggestOptions(only, known).join(', ')}` : ''}.`);
  }
  const passes = core.recordVerify(state, perFile, ok);
  if (isJson) console.log(JSON.stringify(sortKeys({ ok, passes, ...report }), null, 2));
  else {
    core.printFindings(report, { cli: 'arch', files, rule: only, ruleOf: (f) => f.rule, whereOf: (f) => `${f.file}:${f.line}:${f.column}`, fixOf: (r) => RULES[r.replace(/^arch\//, '')]?.fix });
    if (report.preExisting) console.log(`(${report.preExisting} pre-existing finding(s) in these files: not blocking, listed by \`arch legacy-report\`)`);
    console.log(`verify: ${ok ? 'PASS' : `FAIL (${report.gate.length} new gate finding(s), pass ${passes}/${core.MAX_PASSES})`}`);
  }
  return ok ? 0 : 1;
}

const runSync = (args = []) => syncArchitectureConfig(ROOT, { shouldWrite: args.includes('--write'), isStrict: args.includes('--strict'), posix, readJSON, sortKeys, writeJSON, die });

function runLegacyReport(args = []) {
  const prefixes = args.filter((a) => !a.startsWith('--'));
  const entries = loadProjectEntries(ROOT).filter(({ file }) => !prefixes.length || prefixes.some((p) => file === p || file.startsWith(`${p.replace(/\/$/, '')}/`)));
  const graphFindings = validateProjectGraph(loadProjectEntries(ROOT), getResolverOptions(ROOT));
  const counts = new Map();
  let total = 0;
  for (const { file, text } of entries) {
    for (const f of sortFindings([...validateSingleFile(file, text), ...graphFindings.filter((g) => g.file === file)])) {
      total++;
      const k = `${f.file}\t${f.rule}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const list = [...counts].map(([k, count]) => { const [file, rule] = k.split('\t'); return { file, rule, count }; })
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
  fs.mkdirSync(STATE_DIR, { recursive: true });
  writeJSON(path.join(STATE_DIR, 'legacy-report.json'), list);
  for (const row of list) console.log(`${String(row.count).padStart(5)}  ${row.file}  ${row.rule}`);
  console.log(`legacy-report: ${total} finding(s) in ${new Set(list.map((r) => r.file)).size} file(s) — the refactoring backlog.`);
  return 0;
}

function runFinish(args = []) {
  const state = loadState();
  const task = openTask(state);
  const insideGate = args.includes('--inside-gate');
  const rawChecks = core.commonChecks(state, task, { verifiable: isAnalyzableFile, toolWritten: (f) => f === DONE_GATE_FILE, namable: /\.((m|c)?(j|t)sx?|py|rb|go|svelte)$/ });
  const checks = insideGate ? rawChecks.filter((c) => !['comments', 'naming', 'steps', 'anti-calibration'].includes(c.name)) : rawChecks;
  const graphNow = validateProjectGraph(loadProjectEntries(ROOT), getResolverOptions(ROOT));
  const graphFresh = core.newFindings(graphNow, findBaselineGraph(task), (f) => `${f.file}|${f.rule}|${f.message}`).filter((f) => f.class === 'gate' && !isFindingWaived(f));
  checks.push({ name: 'boundaries', ok: graphFresh.length === 0, detail: graphFresh.slice(0, 20).map((f) => `${f.file}:${f.line} ${f.rule} — ${f.message}`) });

  const declared = readJSON(path.join(ROOT, DONE_GATE_FILE))?.architecture;
  if (declared?.modules) {
    const globs = Object.values(declared.modules).flatMap((m) => [m.files].flat());
    const isSource = (f) => [declared.source ?? []].flat().some((g) => core.inScope({ scope: [g] }, f));
    const orphans = core.changedFiles(task).filter((f) => fs.existsSync(path.join(ROOT, f)) && isAnalyzableFile(f) && getFileRole(f) !== 'test' && isSource(f) && !globs.some((g) => core.inScope({ scope: [g] }, f)));
    checks.push({ name: 'done-gate-sync', ok: orphans.length === 0, detail: orphans.map((f) => `${f}: outside every module in ${DONE_GATE_FILE} — run \`arch sync --write\` or move it into an existing feature`) });
  }
  const items = CHECKLIST.filter((c) => (state.routeTags ?? []).includes(c.when));
  const reviews = Object.values(state.verify.files).flatMap((v) => v.review ?? []).map((f) => `- \`${f.file}:${f.line}\` ${f.rule}: ${f.message}`).sort();
  const legacy = Object.entries(state.verify.files).filter(([, v]) => v.preExisting).sort().map(([f, v]) => `- \`${f}\`: ${v.preExisting}`);
  return core.finalize(state, task, checks, [
    { title: 'Review findings (not blocking)', lines: [...reviews, ...(items.length ? ['', '### Checklist', '', ...items.map((c) => `- [ ] (${c.id}) ${c.text}`)] : [])] },
    { title: 'Pre-existing findings in touched files (legacy backlog)', lines: [...legacy, '', 'Full list: `arch legacy-report`.'] },
  ]);
}

function runGenReferences(args = []) {
  const lines = formatCatalogMarkdown();
  const out = path.join(SKILL, 'references', 'rules.md');
  if (args.includes('--check')) { const ok = fs.existsSync(out) && fs.readFileSync(out, 'utf8') === lines; console.log(ok ? 'references/rules.md up to date' : 'references/rules.md is stale — run arch gen-references'); return ok ? 0 : 1; }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, lines);
  console.log(`wrote ${posix(out)}`);
  return 0;
}

function runStart(args = []) {
  const files = core.takeList(args, '--files');
  if (!args.includes('--resume')) { const failed = runDoctor([CLI_OPTION.QUIET]) || runEnv(files.length ? [] : [CLI_OPTION.QUIET]); if (failed) return failed; }
  const code = core.cmdStart(args);
  return code || (files.length ? runRoute(files) : 0);
}

const [command, ...args] = process.argv.slice(2);
const commands = { doctor: runDoctor, env: runEnv, start: runStart, route: runRoute, verify: runVerify, sync: runSync, step: core.cmdStep, waive: core.cmdWaive, 'legacy-report': runLegacyReport, finish: runFinish, hook: (a) => core.cmdHook(a, { script: fileURLToPath(import.meta.url), matches: isAnalyzableFile }), 'gen-references': runGenReferences };
if (!commands[command]) die(2, `usage: arch ${Object.keys(commands).join('|')}`);
process.exitCode = await commands[command](args);
