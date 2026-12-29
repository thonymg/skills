#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCore, die, posix, readJSON, writeJSON } from '../../strict-core/lib/core.mjs';
import { buildArchitecture } from './architecture.mjs';
import { getSpecialistKind, listProjectChecks, runSpecialist, startSpecialist, validateSpecialistKind } from './project.mjs';
import { executeSwarm } from './swarm.mjs';
import {
  GATE_CONSTANT, calculateArchitectureHash, calculateFilesHash, calculateUsageHashes,
  createGateContext, listTrackedFiles, loadArchitecture, loadConfig, loadPermanent, runCheck,
} from './gate-config-adapter.mjs';
import { executeLock, processApproval, renderStatus } from './gate-approval-adapter.mjs';
import { executeFinish, listSpecialists } from './gate-checks-adapter.mjs';
import { executeUse, listComments, listHotspots, listMap, listViolations } from './gate-query-adapter.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const OPTIONS = {
  cli: 'gate',
  tool: 'done-gate',
  stateDirName: '.done-gate',
  rootMarker: '.git',
  skillDir: path.resolve(path.dirname(SCRIPT), '..'),
  kinds: ['task'],
  isScopeAdvisory: true,
  taskDocuments: ['checks.json', 'spec.md', 'live.json', 'proof'],
  stateExtra: { lock: null, specialists: [], specialistKind: GATE_CONSTANT.KIND_FEATURE, doors: null, ratchet: [], architecture: null, architectureApproved: null, usage: {}, usageApproved: null },
  suppressionRe: /eslint-disable|oxlint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|# noqa|# type: ignore|\/\/\s*nolint|rubocop:disable|\b(it|test|describe)\.(skip|only|todo)\(/,
  protectedRe: /(^|\/)(\.oxlintrc[^/]*|oxlint\.config\.[cm]?[jt]s|\.eslintrc[^/]*|eslint\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|\.golangci\.ya?ml|\.rubocop\.yml|\.nc-lint[^/]*)$|(^|\/)vocabulary\/custom\.md$/,
};
const core = createCore(OPTIONS);
const ctx = createGateContext(core, SCRIPT);

function addProjectChecks(task) {
  if (loadPermanent(ctx).length) return;
  const checks = [];
  for (const { id, says, run, isSafe } of listProjectChecks(ctx.ROOT, listTrackedFiles(ctx))) {
    if (!isSafe) { console.log(`gate: ${id} not run, \`${run}\` may publish, reset data or never end. If it is safe: gate require ${id} "${says}" -- ${run}`); continue; }
    const { exit, tail } = runCheck(ctx, run);
    if (exit) console.log(`gate: ${id} left out, \`${run}\` fails before the task (exit ${exit}): ${tail.at(-1)}`);
    else checks.push({ id, says, run, files: [] });
  }
  Object.assign(task.untracked, Object.fromEntries(core.changedFiles(task).map((f) => [f, core.fileHash(f)])));
  if (checks.some(({ id }) => id.endsWith('suite'))) {
    writeJSON(ctx.getPath(GATE_CONSTANT.PERMANENT_FILE), { ...loadConfig(ctx), checks });
    console.log(`gate: ${GATE_CONSTANT.PERMANENT_FILE} now runs ${checks.map(({ id, run }) => `${id} (${run})`).join(', ')} at every finish`);
    return;
  }
  console.log('gate: no passing test command found, `finish` needs one: gate require suite "the tests pass" -- <cmd>');
  for (const { id, says, run } of checks) console.log(`gate: ${id} passes, add it too: gate require ${id} "${says}" -- ${run}`);
}

function createDraft() {
  if (loadConfig(ctx).architecture) return;
  const draft = readJSON(ctx.draftPath) ?? buildArchitecture(ctx.ROOT);
  if (!draft) return;
  writeJSON(ctx.draftPath, draft);
  console.log(`gate: architecture drafted from the real imports (${Object.keys(draft.modules).join(', ')}) in ${posix(path.relative(ctx.ROOT, ctx.draftPath))}\n  not enforced until the user adopts it: node ${SCRIPT} approve architecture --project ${ctx.ROOT}`);
}

function startSpecialists(args) {
  const kind = core.takeFlag(args, '--kind') ?? GATE_CONSTANT.KIND_FEATURE;
  const files = core.takeList(args, '--files');
  const scope = args.filter((a) => !a.startsWith('--'));
  validateSpecialistKind(kind);
  if (!scope.length || !core.inGit()) return { specialists: [], kind };
  const specialists = listSpecialists(ctx, { scope, files: listTrackedFiles(ctx) });
  const mapped = specialists.map((specialist) => ({ specialist, kind: getSpecialistKind(specialist, kind) }));
  for (const { specialist, kind: specialistKind } of mapped) {
    const inner = files.map((f) => path.posix.relative(specialist.dir, f)).filter((f) => !f.startsWith('..'));
    const exit = startSpecialist(ctx.ROOT, specialist, { kind: specialistKind, files: inner });
    if (exit) die(exit, `gate start: ${specialist.skill} did not start, so nothing was started: fix the line above`);
  }
  return { specialists, kind };
}

function startTask(args) {
  const isResumed = args.includes('--resume');
  const { task: earlier, specialists: attached, specialistKind: earlierKind } = core.loadState();
  if (isResumed) for (const specialist of attached) runSpecialist(ctx.ROOT, specialist, ['start', '--resume'], { stdio: 'inherit' });
  else if (earlier?.open) renderStatus(ctx);
  const { specialists, kind: specialistKind } = isResumed || earlier?.open ? { specialists: attached, kind: earlierKind ?? GATE_CONSTANT.KIND_FEATURE } : startSpecialists(args);
  const code = core.cmdStart([...args, '--kind', 'task'], { requireEnv: false });
  if (isResumed) return code;
  fs.rmSync(ctx.checklistPath, { force: true });
  const state = core.loadState();
  state.specialists = specialists;
  state.specialistKind = specialistKind;
  addProjectChecks(state.task);
  createDraft();
  state.ratchet = loadPermanent(ctx).map((c) => ({ ...c, hash: calculateFilesHash(ctx, c.files) }));
  state.architecture = calculateArchitectureHash(loadConfig(ctx).architecture);
  state.usage = calculateUsageHashes(loadConfig(ctx));
  core.saveState(state);
  return code;
}

function addPermanent(mode, args) {
  const sep = args.indexOf('--');
  const head = args.slice(0, sep);
  const files = core.takeList(head, '--files').flatMap((v) => v.split(',')).filter(Boolean);
  const [id, says] = head;
  const rest = args.slice(sep + 1);
  if (sep < 0 || !id || !says || !rest.length) die(GATE_CONSTANT.EXIT_USAGE, `gate ${mode}: usage \`gate ${mode} <id> "<what it guarantees>" [--files a,b] -- <cmd…>\``);
  for (const f of files) if (!fs.existsSync(ctx.getPath(f))) die(GATE_CONSTANT.EXIT_USAGE, `gate ${mode}: missing file ${f}`);
  const checks = loadPermanent(ctx);
  if (checks.some((c) => c.id === id)) die(GATE_CONSTANT.EXIT_USAGE, `gate ${mode}: ${id} already exists — permanent checks are not rewritten.`);
  const run = rest.length === 1 ? rest[0] : rest.map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(' ');
  const { exit, tail } = runCheck(ctx, run);
  if (exit === GATE_CONSTANT.EXIT_CANNOT_EXEC || exit === GATE_CONSTANT.EXIT_NOT_FOUND) die(GATE_CONSTANT.EXIT_FAIL, `gate ${mode}: the command did not run\n  ${tail.join('\n  ')}`);
  if (mode === 'require' && exit !== 0) die(GATE_CONSTANT.EXIT_FAIL, `gate require: exit ${exit}, a required check must pass today\n  ${tail.join('\n  ')}`);
  if (mode === 'learn' && exit === 0) die(GATE_CONSTANT.EXIT_FAIL, 'gate learn: the check passes while the error is present — it catches nothing. Run it before fixing.');
  const entry = { id, says, run, files };
  writeJSON(ctx.getPath(GATE_CONSTANT.PERMANENT_FILE), { ...loadConfig(ctx), checks: [...checks, entry] });
  const state = core.loadState();
  if (state.task?.open) { state.ratchet.push({ ...entry, hash: calculateFilesHash(ctx, files) }); core.saveState(state); }
  console.log(`gate ${mode}: ${id} added to ${GATE_CONSTANT.PERMANENT_FILE}`);
  return GATE_CONSTANT.EXIT_PASS;
}

const [command, ...args] = process.argv.slice(2);
const commands = {
  start: () => startTask(args),
  status: () => renderStatus(ctx),
  require: () => addPermanent('require', args),
  learn: () => addPermanent('learn', args),
  lock: () => executeLock(ctx),
  approve: () => processApproval(ctx, args),
  finish: () => executeFinish(ctx),
  waive: () => core.cmdWaive(args),
  comments: () => listComments(ctx, args),
  map: () => listMap(ctx, args),
  arch: () => listViolations(ctx, args),
  swarm: () => executeSwarm(args, { core, suppressionRe: OPTIONS.suppressionRe, arch: loadArchitecture(ctx), config: loadConfig(ctx), configFile: GATE_CONSTANT.PERMANENT_FILE, runCheck: (cmd, cwd) => runCheck(ctx, cmd, cwd) }),
  use: () => executeUse(ctx, args),
  hotspots: () => listHotspots(ctx),
  hook: () => core.cmdHook(args, { script: SCRIPT, matches: () => false }),
};
if (!commands[command]) die(GATE_CONSTANT.EXIT_USAGE, `gate: ${Object.keys(commands).join(' | ')}`);
process.exit(await commands[command]());
