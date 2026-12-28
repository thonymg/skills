#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCore, die, posix, readJSON, sha, sortKeys, writeJSON } from '../../strict-core/lib/core.mjs';
import { findComments, formatComment } from '../../strict-core/lib/comments.mjs';
import { buildArchitecture, buildMatcher, buildViolationKey, findViolations, formatViolation, listFolderImports, listMutualImports, validateArchitecture } from './architecture.mjs';
import { findSpecialists, getSpecialistKind, listProjectChecks, runSpecialist, startSpecialist, validateSpecialist, validateSpecialistKind } from './project.mjs';
import { executeSwarm } from './swarm.mjs';
import { PLAYWRIGHT, buildPlaywrightConfig, buildPlaywrightTests, isPlaywrightFresh, listPageElements, openLive, runFeatures, validateUsage } from './usage.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const PERMANENT = 'done-gate.json';
const SMALL = { files: 2, lines: 40 };
const LARGE = { files: 8, lines: 400 };
const CODE_RE = /\.(m|c)?(j|t)sx?$/;
const SCREEN_RE = /\.(svelte|tsx|jsx|vue|html)$/;
const DOOR_PATH_RE = /(^|\/)(pb_)?migrations?\//;
const DOOR_RE = /\b(DROP\s+(TABLE|DATABASE|COLUMN|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM|deleteMany|delete_all|destroy_all|rmSync|rmtree|unlink(Sync)?|sendMail|send_mail|sendEmail|send_email|rm\s+-rf|(npm|pnpm|yarn)\s+publish)\b|\bstripe\./i;
const LINT_CONFIGS = ['oxlint.config.ts', 'oxlint.config.mts', '.oxlintrc.json'];

const OPTIONS = {
  cli: 'gate',
  tool: 'done-gate',
  stateDirName: '.done-gate',
  rootMarker: '.git',
  skillDir: path.resolve(path.dirname(SCRIPT), '..'),
  kinds: ['task'],
  isScopeAdvisory: true,
  taskDocuments: ['checks.json', 'spec.md', 'live.json', 'proof'],
  stateExtra: { lock: null, specialists: [], specialistKind: 'feature', doors: null, ratchet: [], architecture: null, architectureApproved: null, usage: {}, usageApproved: null },
  suppressionRe: /eslint-disable|oxlint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|# noqa|# type: ignore|\/\/\s*nolint|rubocop:disable|\b(it|test|describe)\.(skip|only|todo)\(/,
  protectedRe: /(^|\/)(\.oxlintrc[^/]*|oxlint\.config\.[cm]?[jt]s|\.eslintrc[^/]*|eslint\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|\.golangci\.ya?ml|\.rubocop\.yml|\.nc-lint[^/]*)$|(^|\/)vocabulary\/custom\.md$/,
};
const core = createCore(OPTIONS);
const { ROOT, STATE_DIR } = core;
const CHECKLIST = path.join(STATE_DIR, 'checks.json');
const SPEC = '.done-gate/spec.md';
const DRAFT = path.join(STATE_DIR, 'architecture.json');
const getPath = (f) => path.join(ROOT, f);

function loadConfig() {
  if (!fs.existsSync(getPath(PERMANENT))) return {};
  return readJSON(getPath(PERMANENT)) ?? die(2, `gate: ${PERMANENT} is not valid JSON.`);
}
const loadPermanent = () => loadConfig().checks ?? [];
const calculateArchitectureHash = (arch) => (arch ? sha(JSON.stringify(sortKeys(arch))) : null);

function loadArchitecture() {
  const arch = loadConfig().architecture;
  const problems = arch ? validateArchitecture(arch) : [];
  if (problems.length) die(2, `gate: invalid architecture in ${PERMANENT}\n  ${problems.join('\n  ')}`);
  return arch ?? null;
}

function loadUsage() {
  const { app = null, features = {} } = loadConfig();
  const problems = validateUsage({ app, features });
  if (problems.length) die(2, `gate: invalid app or features in ${PERMANENT}\n  ${problems.join('\n  ')}`);
  return { app, features };
}
const calculateUsageHashes = ({ app = null, features = {} }) => Object.fromEntries([['(app)', app], ...Object.entries(features)]
  .filter(([, v]) => v).map(([id, v]) => [id, sha(JSON.stringify(sortKeys(v)))]));

function listUsageEdits(s) {
  const old = s.usage ?? {};
  const now = calculateUsageHashes(loadConfig());
  if (sha(JSON.stringify(now)) === s.usageApproved) return [];
  return [...new Set([...Object.keys(old), ...('(app)' in now ? ['(app)'] : [])])].filter((id) => old[id] !== now[id]);
}
const calculateFilesHash = (files = []) => files.map((f) => `${f}:${core.fileHash(f)}`).join('\n');

function runCheck(run, cwd = ROOT) {
  const r = spawnSync('bash', ['-c', run], { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 << 20 });
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-6);
  return { exit: r.status ?? 1, tail };
}

function loadChecklist() {
  const list = readJSON(CHECKLIST);
  if (!list?.checks?.length) die(2, `gate: write ${posix(path.relative(ROOT, CHECKLIST))}: {"spec"?: "${SPEC}", "checks": [{"id","says","run","files":[…]}]}`);
  const problems = [];
  const ids = new Set();
  for (const c of list.checks) {
    if (!c.id || !c.says || !c.run) problems.push(`a check misses id, says or run: ${JSON.stringify(c)}`);
    if (ids.has(c.id)) problems.push(`duplicate id ${c.id}`);
    ids.add(c.id);
    if (!c.files?.length) problems.push(`${c.id}: list in "files" the test files that define the check`);
    for (const f of c.files ?? []) if (!fs.existsSync(getPath(f))) problems.push(`${c.id}: missing file ${f}`);
  }
  if (list.spec && list.spec !== SPEC) problems.push(`the spec lives in ${SPEC}: it is erased when the task is done`);
  else if (list.spec && !fs.existsSync(getPath(SPEC))) problems.push(`missing spec ${SPEC}`);
  if (problems.length) die(2, `gate: invalid checklist\n  ${problems.join('\n  ')}`);
  return list;
}

const calculateChecklistHash = (list) => sha(`${JSON.stringify(sortKeys(list))}\n${calculateFilesHash([...list.checks.flatMap((c) => c.files ?? []), ...(list.spec ? [list.spec] : [])])}`);

function listProductFiles(s, task) {
  const list = readJSON(CHECKLIST, { checks: [] });
  const proof = new Set([PERMANENT, list.spec, ...list.checks.flatMap((c) => c.files ?? []), ...s.ratchet.flatMap((c) => c.files ?? [])]);
  return core.changedFiles(task).filter((f) => !proof.has(f) && !f.endsWith('.md') && !(fs.existsSync(getPath(f)) && isGenerated(f)));
}

function findDoors(s, task) {
  return listProductFiles(s, task).flatMap((f) => [
    ...(DOOR_PATH_RE.test(f) ? [`${f}: migration`] : []),
    ...core.addedLines(task, f).filter((l) => DOOR_RE.test(l)).map((l) => `${f}: ${l.replace(/^\+/, '').trim().slice(0, 100)}`),
  ]);
}

function calculateChange(s, task) {
  const product = listProductFiles(s, task);
  const lines = product.reduce((n, f) => n + core.addedLines(task, f).length, 0);
  const size = product.length > LARGE.files || lines > LARGE.lines ? 'large'
    : product.length > SMALL.files || lines > SMALL.lines ? 'standard' : 'small';
  return { product, lines, size };
}

const listFiles = () => (core.git(['ls-files', '--cached', '--others', '--exclude-standard']) ?? '').split('\n').filter(Boolean);
const listSpecialists = (options) => findSpecialists(ROOT, options, core.siblingSkill).filter(({ skill }) => !core.waived('specialist', skill));

function addProjectChecks(task) {
  if (loadPermanent().length) return;
  const checks = [];
  for (const { id, says, run, isSafe } of listProjectChecks(ROOT, listFiles())) {
    if (!isSafe) { console.log(`gate: ${id} not run, \`${run}\` may publish, reset data or never end. If it is safe: gate require ${id} "${says}" -- ${run}`); continue; }
    const { exit, tail } = runCheck(run);
    if (exit) console.log(`gate: ${id} left out, \`${run}\` fails before the task (exit ${exit}): ${tail.at(-1)}`);
    else checks.push({ id, says, run, files: [] });
  }
  Object.assign(task.untracked, Object.fromEntries(core.changedFiles(task).map((f) => [f, core.fileHash(f)])));
  if (checks.some(({ id }) => id.endsWith('suite'))) {
    writeJSON(getPath(PERMANENT), { ...loadConfig(), checks });
    console.log(`gate: ${PERMANENT} now runs ${checks.map(({ id, run }) => `${id} (${run})`).join(', ')} at every finish`);
    return;
  }
  console.log('gate: no passing test command found, `finish` needs one: gate require suite "the tests pass" -- <cmd>');
  for (const { id, says, run } of checks) console.log(`gate: ${id} passes, add it too: gate require ${id} "${says}" -- ${run}`);
}

function createDraft() {
  if (loadConfig().architecture) return;
  const draft = readJSON(DRAFT) ?? buildArchitecture(ROOT);
  if (!draft) return;
  writeJSON(DRAFT, draft);
  console.log(`gate: architecture drafted from the real imports (${Object.keys(draft.modules).join(', ')}) in ${posix(path.relative(ROOT, DRAFT))}\n  not enforced until the user adopts it: node ${SCRIPT} approve architecture --project ${ROOT}`);
}

function startSpecialists(args) {
  const kind = core.takeFlag(args, '--kind') ?? 'feature';
  const files = core.takeList(args, '--files');
  const scope = args.filter((a) => !a.startsWith('--'));
  validateSpecialistKind(kind);
  if (!scope.length || !core.inGit()) return { specialists: [], kind };
  const specialists = listSpecialists({ scope, files: listFiles() });
  const mapped = specialists.map((specialist) => ({ specialist, kind: getSpecialistKind(specialist, kind) }));
  for (const { specialist, kind: specialistKind } of mapped) {
    const inner = files.map((f) => path.posix.relative(specialist.dir, f)).filter((f) => !f.startsWith('..'));
    const exit = startSpecialist(ROOT, specialist, { kind: specialistKind, files: inner });
    if (exit) die(exit, `gate start: ${specialist.skill} did not start, so nothing was started: fix the line above`);
  }
  return { specialists, kind };
}

function startTask(args) {
  const isResumed = args.includes('--resume');
  const { task: earlier, specialists: attached, specialistKind: earlierKind } = core.loadState();
  if (isResumed) for (const specialist of attached) runSpecialist(ROOT, specialist, ['start', '--resume'], { stdio: 'inherit' });
  else if (earlier?.open) renderStatus();
  const { specialists, kind: specialistKind } = isResumed || earlier?.open ? { specialists: attached, kind: earlierKind ?? 'feature' } : startSpecialists(args);
  const code = core.cmdStart([...args, '--kind', 'task'], { requireEnv: false });
  if (isResumed) return code;
  fs.rmSync(CHECKLIST, { force: true });
  const s = core.loadState();
  s.specialists = specialists;
  s.specialistKind = specialistKind;
  addProjectChecks(s.task);
  createDraft();
  s.ratchet = loadPermanent().map((c) => ({ ...c, hash: calculateFilesHash(c.files) }));
  s.architecture = calculateArchitectureHash(loadConfig().architecture);
  s.usage = calculateUsageHashes(loadConfig());
  core.saveState(s);
  return code;
}

function addPermanent(mode, args) {
  const sep = args.indexOf('--');
  const head = args.slice(0, sep);
  const files = core.takeList(head, '--files').flatMap((v) => v.split(',')).filter(Boolean);
  const [id, says] = head;
  const rest = args.slice(sep + 1);
  if (sep < 0 || !id || !says || !rest.length) die(2, `gate ${mode}: usage \`gate ${mode} <id> "<what it guarantees>" [--files a,b] -- <cmd…>\``);
  for (const f of files) if (!fs.existsSync(getPath(f))) die(2, `gate ${mode}: missing file ${f}`);
  const checks = loadPermanent();
  if (checks.some((c) => c.id === id)) die(2, `gate ${mode}: ${id} already exists — permanent checks are not rewritten.`);
  const run = rest.length === 1 ? rest[0] : rest.map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(' ');
  const { exit, tail } = runCheck(run);
  if (exit === 126 || exit === 127) die(1, `gate ${mode}: the command did not run\n  ${tail.join('\n  ')}`);
  if (mode === 'require' && exit !== 0) die(1, `gate require: exit ${exit}, a required check must pass today\n  ${tail.join('\n  ')}`);
  if (mode === 'learn' && exit === 0) die(1, 'gate learn: the check passes while the error is present — it catches nothing. Run it before fixing.');
  const entry = { id, says, run, files };
  writeJSON(getPath(PERMANENT), { ...loadConfig(), checks: [...checks, entry] });
  const s = core.loadState();
  if (s.task?.open) { s.ratchet.push({ ...entry, hash: calculateFilesHash(files) }); core.saveState(s); }
  console.log(`gate ${mode}: ${id} added to ${PERMANENT}`);
  return 0;
}

const listLineHashes = (f) => (core.fileHash(f) === 'directory' ? [] : fs.readFileSync(getPath(f), 'utf8').split('\n').map(sha));

function isExtended(before, now) {
  let kept = 0;
  for (const line of now) if (line === before[kept]) kept += 1;
  return kept === before.length;
}

function listWeakenedChecks(s, list) {
  return (s.lock?.checks ?? []).filter((c) => !core.waived('check', c.id)).flatMap((old) => {
    const now = list.checks.find((c) => c.id === old.id);
    if (!now) return [`${old.id} was removed`];
    if (JSON.stringify(sortKeys(now)) !== JSON.stringify(sortKeys(old))) return [`${old.id} was edited`];
    return old.files.filter((f) => !isExtended(s.lock.lines[f], listLineHashes(f))).map((f) => `${old.id}: lines of ${f} were changed or removed`);
  });
}

function executeLock() {
  const s = core.loadState();
  const task = core.openTask(s);
  const list = loadChecklist();
  const weakened = listWeakenedChecks(s, list);
  if (weakened.length) die(1, `gate lock: a locked check can only be added to\n  ${weakened.join('\n  ')}\nPut it back, or \`gate waive check <id> <reason>\`, which the user approves.`);
  const hasCode = s.lock || listProductFiles(s, task).length > 0;
  const runRed = (dir) => list.checks.map((c) => {
    if (dir !== ROOT) for (const f of c.files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.cpSync(getPath(f), path.join(dir, f), { recursive: true }); }
    return { c, ...runCheck(c.run, dir) };
  });
  const modules = listFiles().filter((f) => path.basename(f) === 'package.json').map((f) => path.join(path.dirname(f), 'node_modules'));
  const results = hasCode ? core.withBaselineWorktree(task, runRed, modules) : runRed(ROOT);
  if (!results) die(2, 'gate lock: cannot create the baseline worktree.');
  let ok = true;
  for (const { c, exit, tail } of results) {
    const red = exit !== 0 && exit !== 126 && exit !== 127;
    ok &&= red;
    console.log(`${red ? '✓ red' : exit === 0 ? '✗ already green' : '✗ did not run'} ${c.id} — ${c.says}`);
    for (const line of tail.slice(-3)) console.log(`      ${line}`);
  }
  if (!ok) return 1;
  s.lock = { hash: calculateChecklistHash(list), checks: list.checks, lines: Object.fromEntries(list.checks.flatMap((c) => c.files).map((f) => [f, listLineHashes(f)])) };
  core.saveState(s);
  console.log(`gate lock: ${list.checks.length} checks locked, proven red ${hasCode ? 'without the code of this task' : 'before the code'}. Tell the user what they say, then go on: no approval needed.`);
  return 0;
}

async function getApproval() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => {
    rl.once('close', () => resolve(''));
    rl.question('Approve (oui/non)? ').then(resolve, () => resolve(''));
  });
  rl.close();
  const isApproved = /^(o|oui|y|yes)$/i.test(answer.trim());
  if (!isApproved) console.log('gate: NOT approved — nothing was recorded.');
  return isApproved;
}

async function processAdoption() {
  const draft = readJSON(DRAFT) ?? die(2, 'gate approve architecture: no draft, `gate start` writes one when none is declared.');
  if (loadConfig().architecture) die(2, `gate approve architecture: ${PERMANENT} already declares one, edit it there and run \`gate approve\`.`);
  const problems = validateArchitecture(draft);
  if (problems.length) die(2, `gate: invalid draft\n  ${problems.join('\n  ')}`);
  console.log(`Architecture:\n${JSON.stringify(draft, null, 2)}`);
  const mutual = listMutualImports(draft);
  if (mutual.length) console.log(`These modules import each other today, one direction is probably wrong: ${mutual.join(', ')}`);
  if (!await getApproval()) return 1;
  writeJSON(getPath(PERMANENT), { ...loadConfig(), architecture: draft });
  const s = core.loadState();
  s.architectureApproved = calculateArchitectureHash(draft);
  core.saveState(s);
  fs.rmSync(DRAFT);
  console.log(`gate: architecture adopted in ${PERMANENT}.`);
  return 0;
}

function listPending(s, task) {
  const doors = findDoors(s, task);
  const arch = calculateArchitectureHash(loadConfig().architecture);
  return [
    ...(s.doors === sha(doors.join('\n')) ? [] : doors.map((d) => `irreversible: ${d}`)),
    ...(arch === s.architecture || arch === s.architectureApproved ? [] : ['architecture rules changed']),
    ...listUsageEdits(s).map((id) => `real use changed: ${id}`),
    ...core.waivers().filter((w) => !w.validated).map((w) => `exception: ${w.rule} on ${w.target}, ${w.reason}`),
  ];
}

function renderStatus() {
  const s = core.loadState();
  if (!s.task?.open) { console.log('gate: no open task\nnext: gate start "<glob of what you will change>"'); return 0; }
  const { product, lines, size } = calculateChange(s, s.task);
  const isLockStale = s.lock && calculateChecklistHash(readJSON(CHECKLIST, { checks: [] })) !== s.lock.hash;
  const report = path.join(STATE_DIR, 'report.md');
  const failed = fs.existsSync(report) ? [...fs.readFileSync(report, 'utf8').matchAll(/^\| (\S+) \| FAIL \|/gm)].map(([, name]) => name) : [];
  const pending = listPending(s, s.task);
  console.log(`gate: a task is open\nscope      ${s.task.scope.join(' ')}\nchanged    ${product.length} files, ${lines} added lines (${size})`);
  for (const f of product.slice(0, 10)) console.log(`           ${f}`);
  if (product.length > 10) console.log(`           … ${product.length - 10} more`);
  console.log(`checklist  ${!s.lock ? 'none' : isLockStale ? 'changed since `lock`' : 'locked'}`);
  if (s.specialists.length) console.log(`inside     ${s.specialists.map(({ skill, dir }) => `${skill} (${dir})`).join(', ')}`);
  if (failed.length) console.log(`last finish failed on: ${failed.join(', ')}`);
  if (pending.length) console.log(`waiting for the user:\n  ${pending.join('\n  ')}\n  node ${SCRIPT} approve --project ${ROOT}`);
  const isLockDue = isLockStale || (!s.lock && size !== 'small');
  console.log(`next: ${isLockDue ? 'write .done-gate/checks.json, then `gate lock`' : pending.length ? 'the user runs the command above, then `gate finish`' : '`gate finish`'}`);
  return 0;
}

async function processApproval() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) die(2, `gate approve: only the user can approve, from an interactive terminal:\n  node ${SCRIPT} approve${args[0] === 'architecture' ? ' architecture' : ''} --project ${ROOT}`);
  if (args[0] === 'architecture') return processAdoption();
  const s = core.loadState();
  const task = core.openTask(s);
  const doors = findDoors(s, task);
  const arch = loadArchitecture();
  const isArchitectureNew = calculateArchitectureHash(arch) !== s.architecture;
  const usage = loadUsage();
  const edits = listUsageEdits(s);
  const waivers = core.waivers().filter((w) => !w.validated);
  if (!doors.length && !isArchitectureNew && !edits.length && !waivers.length) die(2, 'gate approve: nothing to approve yet.');
  if (s.lock) {
    const list = loadChecklist();
    if (calculateChecklistHash(list) !== s.lock.hash) die(1, 'gate approve: the checklist changed since `lock` — run `gate lock` again.');
    console.log('Done means:');
    for (const c of list.checks) console.log(`  ${c.id}  ${c.says}\n        ${c.run}`);
    if (list.spec) console.log(`  spec: ${list.spec}`);
  }
  if (isArchitectureNew) console.log(`Architecture:\n${JSON.stringify(arch, null, 2)}`);
  for (const id of edits) console.log(`Real use, changed: ${id}\n${JSON.stringify(id === '(app)' ? usage.app : usage.features[id] ?? 'REMOVED', null, 2)}`);
  if (doors.length) console.log(`Irreversible — read these lines:\n  ${doors.join('\n  ')}`);
  for (const w of waivers) console.log(`Exception: ${w.rule} on ${w.target} — ${w.reason}`);
  if (!await getApproval()) return 1;
  s.doors = sha(doors.join('\n'));
  s.architectureApproved = calculateArchitectureHash(arch);
  s.usageApproved = sha(JSON.stringify(calculateUsageHashes(usage)));
  core.approveWaivers();
  core.saveState(s);
  console.log('gate: approved.');
  return 0;
}

function findOxlintBin(startDir) {
  for (let dir = startDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', '.bin', 'oxlint');
    if (fs.existsSync(candidate)) return { bin: candidate, modulesDir: path.join(dir, 'node_modules') };
    if (path.dirname(dir) === dir) return null;
  }
}

function validateLint(task) {
  const config = LINT_CONFIGS.find((f) => fs.existsSync(getPath(f)));
  const files = core.changedFiles(task).filter((f) => CODE_RE.test(f) && fs.existsSync(getPath(f)));
  if (!config || !files.length) return { name: 'lint', ok: true, detail: config ? [] : ['not checked: no oxlint config'] };
  const found = findOxlintBin(ROOT);
  if (!found) return { name: 'lint', ok: false, detail: [`${config} present but oxlint is not installed`] };
  const { bin, modulesDir } = found;
  const runLint = (dir, targets) => {
    if (!targets.length) return [];
    const r = spawnSync(bin, ['-f', 'unix', ...targets], { cwd: dir, encoding: 'utf8', maxBuffer: 64 << 20 });
    const items = (r.stdout ?? '').split('\n').map((l) => l.match(/^(.+?):(\d+):\d+: (.*)$/)).filter(Boolean)
      .map(([, file, line, message]) => ({ file, line, message, text: fs.readFileSync(path.join(dir, file), 'utf8').split('\n')[line - 1]?.trim() }));
    if (r.status !== 0 && !items.length) die(2, `gate lint: oxlint failed\n${r.stdout}${r.stderr}`);
    return items;
  };
  const before = core.withBaselineWorktree(task, (dir) => {
    fs.copyFileSync(getPath(config), path.join(dir, config));
    const targetModules = path.join(dir, 'node_modules');
    if (!fs.existsSync(targetModules) && fs.existsSync(modulesDir)) fs.symlinkSync(modulesDir, targetModules, 'dir');
    return runLint(dir, files.filter((f) => fs.existsSync(path.join(dir, f))));
  }, ['node_modules']);
  if (!before) return { name: 'lint', ok: false, detail: ['cannot create the baseline worktree'] };
  const added = core.newFindings(runLint(ROOT, files), before, (f) => `${f.file}|${f.message}|${f.text}`);
  return { name: 'lint', ok: !added.length, detail: added.slice(0, 20).map((f) => `${f.file}:${f.line} ${f.message}`) };
}

function validatePermanent() {
  const checks = loadPermanent();
  if (!checks.length) return { name: 'permanent', ok: false, detail: ['no permanent check: add the test suite with `gate require suite "tests pass" -- <cmd>`'] };
  const detail = checks.filter((c) => !core.waived('check', c.id)).flatMap((c) => {
    const { exit, tail } = runCheck(c.run);
    return exit === 0 ? [] : [`${c.id} (${c.says}): exit ${exit}`, ...tail];
  });
  return { name: 'permanent', ok: !detail.length, detail };
}

function validateRatchet(s) {
  const now = new Map(loadPermanent().map((c) => [c.id, c]));
  const detail = s.ratchet.filter((old) => {
    const c = now.get(old.id);
    return !c || c.run !== old.run || calculateFilesHash(c.files) !== old.hash;
  }).map((old) => `${old.id}: permanent check removed or edited (needs a validated \`config\` waiver on ${PERMANENT})`);
  const archHash = calculateArchitectureHash(loadConfig().architecture);
  if (archHash !== s.architecture && archHash !== s.architectureApproved) detail.push('architecture rules changed: the user must run `gate approve`');
  return { name: 'ratchet', ok: !detail.length || core.waived('config', PERMANENT), detail };
}

function validateCode(task) {
  const arch = loadArchitecture();
  if (!arch) return { name: 'architecture', ok: true, detail: ['not checked: no architecture declared (the user adopts the draft with `gate approve architecture`)'] };
  const before = core.withBaselineWorktree(task, (dir) => findViolations(dir, arch));
  if (!before) return { name: 'architecture', ok: false, detail: ['cannot create the baseline worktree'] };
  const added = core.newFindings(findViolations(ROOT, arch), before, buildViolationKey);
  return { name: 'architecture', ok: !added.length, detail: added.slice(0, 20).map(formatViolation) };
}

function validateChecklist(s, size) {
  const buildFailure = (...detail) => ({ name: 'checklist', ok: false, detail });
  if (!s.lock) return size === 'small' ? { name: 'checklist', ok: true, detail: [] } : buildFailure(`a ${size} change needs a checklist: write .done-gate/checks.json, then \`gate lock\``);
  const list = loadChecklist();
  if (calculateChecklistHash(list) !== s.lock.hash) return buildFailure('the checklist or its test files changed after `lock`: run `gate lock` again');
  if (size === 'large' && !list.spec) return buildFailure(`a large change needs a "spec" in the checklist: ${SPEC}`);
  const results = list.checks.map((c) => ({ c, ...runCheck(c.run) }));
  return { name: 'checklist', ok: results.every((r) => r.exit === 0), detail: results.flatMap(({ c, exit, tail }) => (exit === 0 ? [`${c.id}: ${c.says}`] : [`${c.id} (${c.says}): exit ${exit}`, ...tail])) };
}

const formatResult = (r, says) => [`${r.id}: ${says}`, ...r.problems.map((p) => `${r.id}: ${p}`), ...r.proofs.map((f) => `${r.id}: ${posix(path.relative(ROOT, f))}`)];
const executeFeatures = (usage, ids) => runFeatures(usage, ids, { root: ROOT, proofDir: path.join(STATE_DIR, 'proof') });

async function validateUse(s, task, size) {
  const usage = loadUsage();
  const { app, features } = usage;
  const changed = core.changedFiles(task);
  const existing = changed.filter((f) => fs.existsSync(getPath(f)));
  if (!app) {
    const screens = size === 'small' ? [] : existing.filter((f) => SCREEN_RE.test(f));
    return { name: 'usage', ok: !screens.length, detail: [screens.length ? `screens changed but ${PERMANENT} declares no "app" and "features": ${screens.slice(0, 5).join(', ')}` : 'not checked: no app declared'] };
  }
  const edits = listUsageEdits(s).map((id) => `${id}: changed or removed, the user must run \`gate approve\``);
  const now = calculateUsageHashes(usage);
  const old = s.usage ?? {};
  const matchers = Object.entries(features).map(([id, f]) => [id, buildMatcher(f.files)]);
  const isUserFacing = buildMatcher(app.files);
  const uncovered = size === 'small' ? [] : existing.filter((f) => isUserFacing(f) && !matchers.some(([, isMatch]) => isMatch(f)));
  const due = matchers.filter(([id, isMatch]) => old['(app)'] !== now['(app)'] || old[id] !== now[id] || changed.some(isMatch)).map(([id]) => id);
  const isStale = fs.existsSync(getPath(PLAYWRIGHT.tests)) && !isPlaywrightFresh(fs.readFileSync(getPath(PLAYWRIGHT.tests), 'utf8'), usage);
  const results = due.length ? await executeFeatures(usage, due) : [];
  return {
    name: 'usage',
    ok: !edits.length && !uncovered.length && !isStale && results.every((r) => r.ok),
    detail: [...edits, ...(isStale ? [`${PLAYWRIGHT.tests}: no longer matches the journeys, or edited by hand — run \`gate use --playwright\``] : []), ...uncovered.slice(0, 20).map((f) => `${f}: no feature covers this file, add a journey`), ...results.flatMap((r) => formatResult(r, features[r.id].says))],
  };
}

function renderResults(usage, results) {
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${formatResult(r, usage.features[r.id].says).join('\n    ')}`);
  return results.every((r) => r.ok) ? 0 : 1;
}

async function generatePlaywright(usage) {
  const ids = Object.keys(usage.features);
  if (!ids.length) die(2, 'gate use: no feature declared');
  const results = await executeFeatures(usage, ids);
  if (renderResults(usage, results)) return 1;
  fs.mkdirSync(path.dirname(getPath(PLAYWRIGHT.tests)), { recursive: true });
  fs.writeFileSync(getPath(PLAYWRIGHT.tests), buildPlaywrightTests(usage, results));
  const hasConfig = fs.readdirSync(ROOT).some((f) => /^playwright\.config\./.test(f));
  if (!hasConfig) fs.writeFileSync(getPath(PLAYWRIGHT.config), buildPlaywrightConfig(usage.app));
  console.log(`gate use: ${ids.length} tests written to ${PLAYWRIGHT.tests}; ${hasConfig ? 'your Playwright config is unchanged, it must match *.e2e.ts and set baseURL and webServer' : `${PLAYWRIGHT.config} created`}`);
  console.log('run them: npx playwright test (once: npm install -D @playwright/test)');
  return 0;
}

function isGenerated(f) {
  if (f === PLAYWRIGHT.tests) return true;
  const { app } = loadConfig();
  return f === PLAYWRIGHT.config && Boolean(app) && fs.readFileSync(getPath(f), 'utf8') === buildPlaywrightConfig(app);
}

async function executeUse(args) {
  const usage = loadUsage();
  if (!usage.app) die(2, `gate use: declare "app" and "features" in ${PERMANENT} first.`);
  const at = args.indexOf('--page');
  if (at >= 0) {
    for (const line of await listPageElements(usage.app, args[at + 1] ?? '/', ROOT)) console.log(line);
    return 0;
  }
  if (args[0] === '--live') return openLive(usage.app, args[1] ?? '/', { root: ROOT, draftFile: path.join(STATE_DIR, 'live.json') });
  if (args[0] === '--playwright') return generatePlaywright(usage);
  const unknown = args.filter((id) => !Object.hasOwn(usage.features, id));
  const ids = args.length ? args : Object.keys(usage.features);
  if (unknown.length || !ids.length) die(2, `gate use: ${unknown.length ? `unknown feature ${unknown.join(', ')}` : 'no feature declared'}`);
  return renderResults(usage, await executeFeatures(usage, ids));
}

function addLateSpecialists(s, task) {
  const files = core.changedFiles(task).filter((f) => fs.existsSync(getPath(f)));
  if (!files.length) return [];
  const isAttached = (found) => s.specialists.some(({ skill, dir }) => skill === found.skill && dir === found.dir);
  const failures = [];
  for (const specialist of listSpecialists({ scope: ['**'], files }).filter((found) => !isAttached(found))) {
    if (!startSpecialist(ROOT, specialist, { kind: s.specialistKind ?? 'feature', task })) s.specialists.push(specialist);
    else failures.push({ name: specialist.skill, ok: false, detail: [`did not start in ${specialist.dir} — run its doctor/env and retry`] });
  }
  return failures;
}

async function executeFinish() {
  const s = core.loadState();
  const task = core.openTask(s);
  const { product, lines, size } = calculateChange(s, task);
  const doors = findDoors(s, task);
  const lateFailures = addLateSpecialists(s, task);
  const shared = core.commonChecks(s, task, { verifiable: () => false, toolWritten: (f) => f === PERMANENT || (fs.existsSync(getPath(f)) && isGenerated(f)), namable: /\.((m|c)?(j|t)sx?|py|rb|go|svelte)$/ })
    .filter((c) => c.name !== 'verified' && c.name !== 'steps');
  const checks = [
    validateChecklist(s, size),
    validatePermanent(),
    validateRatchet(s),
    validateCode(task),
    { name: 'irreversible', ok: !doors.length || s.doors === sha(doors.join('\n')), detail: doors.length && s.doors !== sha(doors.join('\n')) ? ['the user must run `gate approve` on:', ...doors] : [] },
    validateLint(task),
    await validateUse(s, task, size),
    ...shared,
    ...lateFailures,
  ];
  const isReady = checks.every((c) => c.ok) && core.waivers().every((w) => w.validated);
  checks.push(...s.specialists.filter(({ skill }) => !core.waived('specialist', skill)).map((specialist) => validateSpecialist(ROOT, specialist, isReady)));
  return core.finalize(s, task, checks, [{ title: 'Size', lines: [`${size}: ${product.length} product files, ${lines} added lines`] }]);
}

function listHotspots() {
  const log = core.git(['log', '--since=90.days', '--format=', '--name-only']) ?? '';
  const counts = new Map();
  for (const f of log.split('\n')) if (f && fs.existsSync(getPath(f))) counts.set(f, (counts.get(f) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);
  console.log('changes  lines  file');
  for (const [f, n] of top) console.log(`${String(n).padStart(7)}  ${String(fs.readFileSync(getPath(f), 'utf8').split('\n').length).padStart(5)}  ${f}`);
  return 0;
}

function listViolations() {
  const arch = loadArchitecture();
  if (!arch) die(2, `gate arch: no "architecture" in ${PERMANENT} — draft it from \`gate map\`.`);
  const violations = findViolations(ROOT, arch);
  for (const v of violations.slice(0, args.includes('--all') ? undefined : 20)) console.log(formatViolation(v));
  console.log(`gate arch: ${violations.length} violations in ${new Set(violations.map((v) => v.file)).size} files${violations.length > 20 && !args.includes('--all') ? ' (first 20; --all)' : ''}`);
  return violations.length ? 1 : 0;
}

function listComments() {
  const isMatch = buildMatcher(args.length ? args : ['**']);
  const files = (core.git(['ls-files', '--cached', '--others', '--exclude-standard']) ?? '').split('\n').filter((f) => f && isMatch(f) && fs.existsSync(getPath(f)) && fs.statSync(getPath(f)).isFile());
  const comments = files.flatMap((f) => findComments(f, fs.readFileSync(getPath(f), 'utf8')));
  for (const comment of comments.slice(0, 40)) console.log(formatComment(comment));
  console.log(`gate comments: ${comments.length} in ${new Set(comments.map((c) => c.file)).size} files${comments.length > 40 ? ' (first 40)' : ''}`);
  return comments.length ? 1 : 0;
}

function listMap() {
  const links = listFolderImports(ROOT, args.length ? args : loadConfig().architecture?.source);
  for (const [link, n] of links.slice(0, 60)) console.log(`${link} ${n}`);
  if (links.length > 60) console.log(`… ${links.length - 60} more: narrow with globs, e.g. \`gate map "src/**"\``);
  return 0;
}

const [command, ...args] = process.argv.slice(2);
const commands = {
  start: () => startTask(args),
  status: renderStatus,
  require: () => addPermanent('require', args),
  learn: () => addPermanent('learn', args),
  lock: executeLock,
  approve: processApproval,
  finish: executeFinish,
  waive: () => core.cmdWaive(args),
  comments: listComments,
  map: listMap,
  arch: listViolations,
  swarm: () => executeSwarm(args, { core, suppressionRe: OPTIONS.suppressionRe, arch: loadArchitecture(), config: loadConfig(), configFile: PERMANENT, runCheck }),
  use: () => executeUse(args),
  hotspots: listHotspots,
  hook: () => core.cmdHook(args, { script: SCRIPT, matches: () => false }),
};
if (!commands[command]) die(2, `gate: ${Object.keys(commands).join(' | ')}`);
process.exit(await commands[command]());
