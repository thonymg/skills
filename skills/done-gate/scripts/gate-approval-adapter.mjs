import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { die, readJSON, sha, sortKeys, writeJSON } from '../../strict-core/lib/core.mjs';
import { listMutualImports, validateArchitecture } from './architecture.mjs';
import {
  GATE_CONSTANT, calculateArchitectureHash, calculateChange, calculateChecklistHash,
  calculateUsageHashes, findDoors, listProductFiles, listTrackedFiles, listUsageEdits,
  loadArchitecture, loadChecklist, loadConfig, loadUsage, runCheck,
} from './gate-config-adapter.mjs';

function isExtended(before, now) {
  let kept = 0;
  for (const line of now) if (line === before[kept]) kept += 1;
  return kept === before.length;
}

const listLineHashes = (ctx, f) => (ctx.core.fileHash(f) === 'directory' ? [] : fs.readFileSync(ctx.getPath(f), GATE_CONSTANT.ENCODING_UTF8).split('\n').map(sha));

function listWeakenedChecks(ctx, state, list) {
  return (state.lock?.checks ?? []).filter((c) => !ctx.core.waived('check', c.id)).flatMap((old) => {
    const now = list.checks.find((c) => c.id === old.id);
    if (!now) return [`${old.id} was removed`];
    if (JSON.stringify(sortKeys(now)) !== JSON.stringify(sortKeys(old))) return [`${old.id} was edited`];
    return old.files.filter((f) => !isExtended(state.lock.lines[f], listLineHashes(ctx, f))).map((f) => `${old.id}: lines of ${f} were changed or removed`);
  });
}

export function executeLock(ctx) {
  const state = ctx.core.loadState();
  const task = ctx.core.openTask(state);
  const list = loadChecklist(ctx);
  const weakened = listWeakenedChecks(ctx, state, list);
  if (weakened.length) die(GATE_CONSTANT.EXIT_FAIL, `gate lock: a locked check can only be added to\n  ${weakened.join('\n  ')}\nPut it back, or \`gate waive check <id> <reason>\`, which the user approves.`);
  const hasCode = state.lock || listProductFiles(ctx, state, task).length > 0;
  const runRed = (dir) => list.checks.map((c) => {
    if (dir !== ctx.ROOT) for (const f of c.files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.cpSync(ctx.getPath(f), path.join(dir, f), { recursive: true }); }
    return { c, ...runCheck(ctx, c.run, dir) };
  });
  const modules = listTrackedFiles(ctx).filter((f) => path.basename(f) === 'package.json').map((f) => path.join(path.dirname(f), GATE_CONSTANT.NODE_MODULES));
  const results = hasCode ? ctx.core.withBaselineWorktree(task, runRed, modules) : runRed(ctx.ROOT);
  if (!results) die(GATE_CONSTANT.EXIT_USAGE, 'gate lock: cannot create the baseline worktree.');
  let ok = true;
  for (const { c, exit, tail } of results) {
    const red = exit !== 0 && exit !== GATE_CONSTANT.EXIT_CANNOT_EXEC && exit !== GATE_CONSTANT.EXIT_NOT_FOUND;
    ok &&= red;
    console.log(`${red ? '✓ red' : exit === 0 ? '✗ already green' : '✗ did not run'} ${c.id} — ${c.says}`);
    for (const line of tail.slice(-GATE_CONSTANT.RED_TAIL_LINES)) console.log(`      ${line}`);
  }
  if (!ok) return GATE_CONSTANT.EXIT_FAIL;
  state.lock = { hash: calculateChecklistHash(ctx, list), checks: list.checks, lines: Object.fromEntries(list.checks.flatMap((c) => c.files).map((f) => [f, listLineHashes(ctx, f)])) };
  ctx.core.saveState(state);
  console.log(`gate lock: ${list.checks.length} checks locked, proven red ${hasCode ? 'without the code of this task' : 'before the code'}. Tell the user what they say, then go on: no approval needed.`);
  return GATE_CONSTANT.EXIT_PASS;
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

async function processAdoption(ctx) {
  const draft = readJSON(ctx.draftPath) ?? die(GATE_CONSTANT.EXIT_USAGE, 'gate approve architecture: no draft, `gate start` writes one when none is declared.');
  if (loadConfig(ctx).architecture) die(GATE_CONSTANT.EXIT_USAGE, `gate approve architecture: ${GATE_CONSTANT.PERMANENT_FILE} already declares one, edit it there and run \`gate approve\`.`);
  const problems = validateArchitecture(draft);
  if (problems.length) die(GATE_CONSTANT.EXIT_USAGE, `gate: invalid draft\n  ${problems.join('\n  ')}`);
  console.log(`Architecture:\n${JSON.stringify(draft, null, 2)}`);
  const mutual = listMutualImports(draft);
  if (mutual.length) console.log(`These modules import each other today, one direction is probably wrong: ${mutual.join(', ')}`);
  if (!await getApproval()) return GATE_CONSTANT.EXIT_FAIL;
  writeJSON(ctx.getPath(GATE_CONSTANT.PERMANENT_FILE), { ...loadConfig(ctx), architecture: draft });
  const state = ctx.core.loadState();
  state.architectureApproved = calculateArchitectureHash(draft);
  ctx.core.saveState(state);
  fs.rmSync(ctx.draftPath);
  console.log(`gate: architecture adopted in ${GATE_CONSTANT.PERMANENT_FILE}.`);
  return GATE_CONSTANT.EXIT_PASS;
}

function listPending(ctx, state, task) {
  const doors = findDoors(ctx, state, task);
  const arch = calculateArchitectureHash(loadConfig(ctx).architecture);
  return [
    ...(state.doors === sha(doors.join('\n')) ? [] : doors.map((d) => `irreversible: ${d}`)),
    ...(arch === state.architecture || arch === state.architectureApproved ? [] : ['architecture rules changed']),
    ...listUsageEdits(ctx, state).map((id) => `real use changed: ${id}`),
    ...ctx.core.waivers().filter((w) => !w.validated).map((w) => `exception: ${w.rule} on ${w.target}, ${w.reason}`),
  ];
}

export function renderStatus(ctx) {
  const state = ctx.core.loadState();
  if (!state.task?.open) { console.log('gate: no open task\nnext: gate start "<glob of what you will change>"'); return GATE_CONSTANT.EXIT_PASS; }
  const { product, lines, size } = calculateChange(ctx, state, state.task);
  const isLockStale = state.lock && calculateChecklistHash(ctx, readJSON(ctx.checklistPath, { checks: [] })) !== state.lock.hash;
  const report = path.join(ctx.STATE_DIR, 'report.md');
  const failed = fs.existsSync(report) ? [...fs.readFileSync(report, GATE_CONSTANT.ENCODING_UTF8).matchAll(/^\| (\S+) \| FAIL \|/gm)].map(([, name]) => name) : [];
  const pending = listPending(ctx, state, state.task);
  console.log(`gate: a task is open\nscope      ${state.task.scope.join(' ')}\nchanged    ${product.length} files, ${lines} added lines (${size})`);
  for (const f of product.slice(0, GATE_CONSTANT.STATUS_FILE_CAP)) console.log(`           ${f}`);
  if (product.length > GATE_CONSTANT.STATUS_FILE_CAP) console.log(`           … ${product.length - GATE_CONSTANT.STATUS_FILE_CAP} more`);
  console.log(`checklist  ${!state.lock ? 'none' : isLockStale ? 'changed since `lock`' : 'locked'}`);
  if (state.specialists.length) console.log(`inside     ${state.specialists.map(({ skill, dir }) => `${skill} (${dir})`).join(', ')}`);
  if (failed.length) console.log(`last finish failed on: ${failed.join(', ')}`);
  if (pending.length) console.log(`waiting for the user:\n  ${pending.join('\n  ')}\n  node ${ctx.scriptPath} approve --project ${ctx.ROOT}`);
  const isLockDue = isLockStale || (!state.lock && size !== GATE_CONSTANT.SIZE_SMALL);
  console.log(`next: ${isLockDue ? 'write .done-gate/checks.json, then `gate lock`' : pending.length ? 'the user runs the command above, then `gate finish`' : '`gate finish`'}`);
  return GATE_CONSTANT.EXIT_PASS;
}

export async function processApproval(ctx, args) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) die(GATE_CONSTANT.EXIT_USAGE, `gate approve: only the user can approve, from an interactive terminal:\n  node ${ctx.scriptPath} approve${args[0] === GATE_CONSTANT.GATE_ARCHITECTURE ? ' architecture' : ''} --project ${ctx.ROOT}`);
  if (args[0] === GATE_CONSTANT.GATE_ARCHITECTURE) return processAdoption(ctx);
  const state = ctx.core.loadState();
  const task = ctx.core.openTask(state);
  const doors = findDoors(ctx, state, task);
  const arch = loadArchitecture(ctx);
  const isArchitectureNew = calculateArchitectureHash(arch) !== state.architecture;
  const usage = loadUsage(ctx);
  const edits = listUsageEdits(ctx, state);
  const waivers = ctx.core.waivers().filter((w) => !w.validated);
  if (!doors.length && !isArchitectureNew && !edits.length && !waivers.length) die(GATE_CONSTANT.EXIT_USAGE, 'gate approve: nothing to approve yet.');
  if (state.lock) {
    const list = loadChecklist(ctx);
    if (calculateChecklistHash(ctx, list) !== state.lock.hash) die(GATE_CONSTANT.EXIT_FAIL, 'gate approve: the checklist changed since `lock` — run `gate lock` again.');
    console.log('Done means:');
    for (const c of list.checks) console.log(`  ${c.id}  ${c.says}\n        ${c.run}`);
    if (list.spec) console.log(`  spec: ${list.spec}`);
  }
  if (isArchitectureNew) console.log(`Architecture:\n${JSON.stringify(arch, null, 2)}`);
  for (const id of edits) console.log(`Real use, changed: ${id}\n${JSON.stringify(id === GATE_CONSTANT.APP_KEY ? usage.app : usage.features[id] ?? 'REMOVED', null, 2)}`);
  if (doors.length) console.log(`Irreversible — read these lines:\n  ${doors.join('\n  ')}`);
  for (const w of waivers) console.log(`Exception: ${w.rule} on ${w.target} — ${w.reason}`);
  if (!await getApproval()) return GATE_CONSTANT.EXIT_FAIL;
  state.doors = sha(doors.join('\n'));
  state.architectureApproved = calculateArchitectureHash(arch);
  state.usageApproved = sha(JSON.stringify(calculateUsageHashes(usage)));
  ctx.core.approveWaivers();
  ctx.core.saveState(state);
  console.log('gate: approved.');
  return GATE_CONSTANT.EXIT_PASS;
}
