import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { die, posix, sha } from '../../strict-core/lib/core.mjs';
import { buildMatcher, buildViolationKey, findViolations, formatViolation } from './architecture.mjs';
import { findSpecialists, startSpecialist, validateSpecialist } from './project.mjs';
import { PLAYWRIGHT, isPlaywrightFresh, runFeatures } from './usage.mjs';
import {
  GATE_CONSTANT, calculateArchitectureHash, calculateChange, calculateChecklistHash,
  calculateFilesHash, calculateUsageHashes, findDoors, isGenerated, listUsageEdits,
  loadArchitecture, loadChecklist, loadConfig, loadPermanent, loadUsage, runCheck,
} from './gate-config-adapter.mjs';

const CODE_RE = /\.(m|c)?(j|t)sx?$/;
const SCREEN_RE = /\.(svelte|tsx|jsx|vue|html)$/;
const LINT_CONFIGS = ['oxlint.config.ts', 'oxlint.config.mts', '.oxlintrc.json'];

function findOxlintBin(startDir) {
  for (let dir = startDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, GATE_CONSTANT.NODE_MODULES, '.bin', 'oxlint');
    if (fs.existsSync(candidate)) return { bin: candidate, modulesDir: path.join(dir, GATE_CONSTANT.NODE_MODULES) };
    if (path.dirname(dir) === dir) return null;
  }
}

export const listSpecialists = (ctx, options) => findSpecialists(ctx.ROOT, options, ctx.core.siblingSkill).filter(({ skill }) => !ctx.core.waived('specialist', skill));
export const formatFeatureResult = (ctx, r, says) => [`${r.id}: ${says}`, ...r.problems.map((p) => `${r.id}: ${p}`), ...r.proofs.map((f) => `${r.id}: ${posix(path.relative(ctx.ROOT, f))}`)];
export const executeFeatures = (ctx, usage, ids) => runFeatures(usage, ids, { root: ctx.ROOT, proofDir: path.join(ctx.STATE_DIR, 'proof') });

function validateLint(ctx, task) {
  const config = LINT_CONFIGS.find((f) => fs.existsSync(ctx.getPath(f)));
  const files = ctx.core.changedFiles(task).filter((f) => CODE_RE.test(f) && fs.existsSync(ctx.getPath(f)));
  if (!config || !files.length) return { name: GATE_CONSTANT.GATE_LINT, ok: true, detail: config ? [] : ['not checked: no oxlint config'] };
  const found = findOxlintBin(ctx.ROOT);
  if (!found) return { name: GATE_CONSTANT.GATE_LINT, ok: false, detail: [`${config} present but oxlint is not installed`] };
  const { bin, modulesDir } = found;
  const runLint = (dir, targets) => {
    if (!targets.length) return [];
    const r = spawnSync(bin, ['-f', 'unix', ...targets], { cwd: dir, encoding: GATE_CONSTANT.ENCODING_UTF8, maxBuffer: GATE_CONSTANT.MAX_BUFFER });
    const items = (r.stdout ?? '').split('\n').map((l) => l.match(/^(.+?):(\d+):\d+: (.*)$/)).filter(Boolean)
      .map(([, file, line, message]) => ({ file, line, message, text: fs.readFileSync(path.join(dir, file), GATE_CONSTANT.ENCODING_UTF8).split('\n')[line - 1]?.trim() }));
    if (r.status !== 0 && !items.length) die(GATE_CONSTANT.EXIT_USAGE, `gate lint: oxlint failed\n${r.stdout}${r.stderr}`);
    return items;
  };
  const before = ctx.core.withBaselineWorktree(task, (dir) => {
    fs.copyFileSync(ctx.getPath(config), path.join(dir, config));
    const targetModules = path.join(dir, GATE_CONSTANT.NODE_MODULES);
    if (!fs.existsSync(targetModules) && fs.existsSync(modulesDir)) fs.symlinkSync(modulesDir, targetModules, 'dir');
    return runLint(dir, files.filter((f) => fs.existsSync(path.join(dir, f))));
  }, [GATE_CONSTANT.NODE_MODULES]);
  if (!before) return { name: GATE_CONSTANT.GATE_LINT, ok: false, detail: ['cannot create the baseline worktree'] };
  const added = ctx.core.newFindings(runLint(ctx.ROOT, files), before, (f) => `${f.file}|${f.message}|${f.text}`);
  return { name: GATE_CONSTANT.GATE_LINT, ok: !added.length, detail: added.slice(0, GATE_CONSTANT.FINDING_PREVIEW_CAP).map((f) => `${f.file}:${f.line} ${f.message}`) };
}

function validatePermanent(ctx) {
  const checks = loadPermanent(ctx);
  if (!checks.length) return { name: 'permanent', ok: false, detail: ['no permanent check: add the test suite with `gate require suite "tests pass" -- <cmd>`'] };
  const detail = checks.filter((c) => !ctx.core.waived('check', c.id)).flatMap((c) => {
    const { exit, tail } = runCheck(ctx, c.run);
    return exit === 0 ? [] : [`${c.id} (${c.says}): exit ${exit}`, ...tail];
  });
  return { name: 'permanent', ok: !detail.length, detail };
}

function validateRatchet(ctx, state) {
  const now = new Map(loadPermanent(ctx).map((c) => [c.id, c]));
  const detail = state.ratchet.filter((old) => {
    const c = now.get(old.id);
    return !c || c.run !== old.run || calculateFilesHash(ctx, c.files) !== old.hash;
  }).map((old) => `${old.id}: permanent check removed or edited (needs a validated \`config\` waiver on ${GATE_CONSTANT.PERMANENT_FILE})`);
  const archHash = calculateArchitectureHash(loadConfig(ctx).architecture);
  if (archHash !== state.architecture && archHash !== state.architectureApproved) detail.push('architecture rules changed: the user must run `gate approve`');
  return { name: 'ratchet', ok: !detail.length || ctx.core.waived('config', GATE_CONSTANT.PERMANENT_FILE), detail };
}

function validateCode(ctx, task) {
  const arch = loadArchitecture(ctx);
  if (!arch) return { name: GATE_CONSTANT.GATE_ARCHITECTURE, ok: true, detail: ['not checked: no architecture declared (the user adopts the draft with `gate approve architecture`)'] };
  const before = ctx.core.withBaselineWorktree(task, (dir) => findViolations(dir, arch));
  if (!before) return { name: GATE_CONSTANT.GATE_ARCHITECTURE, ok: false, detail: ['cannot create the baseline worktree'] };
  const added = ctx.core.newFindings(findViolations(ctx.ROOT, arch), before, buildViolationKey);
  return { name: GATE_CONSTANT.GATE_ARCHITECTURE, ok: !added.length, detail: added.slice(0, GATE_CONSTANT.FINDING_PREVIEW_CAP).map(formatViolation) };
}

function validateChecklist(ctx, state, size) {
  const buildFailure = (...detail) => ({ name: GATE_CONSTANT.GATE_CHECKLIST, ok: false, detail });
  if (!state.lock) return size === GATE_CONSTANT.SIZE_SMALL ? { name: GATE_CONSTANT.GATE_CHECKLIST, ok: true, detail: [] } : buildFailure(`a ${size} change needs a checklist: write .done-gate/checks.json, then \`gate lock\``);
  const list = loadChecklist(ctx);
  if (calculateChecklistHash(ctx, list) !== state.lock.hash) return buildFailure('the checklist or its test files changed after `lock`: run `gate lock` again');
  if (size === GATE_CONSTANT.SIZE_LARGE && !list.spec) return buildFailure(`a large change needs a "spec" in the checklist: ${GATE_CONSTANT.SPEC_FILE}`);
  const results = list.checks.map((c) => ({ c, ...runCheck(ctx, c.run) }));
  return { name: GATE_CONSTANT.GATE_CHECKLIST, ok: results.every((r) => r.exit === 0), detail: results.flatMap(({ c, exit, tail }) => (exit === 0 ? [`${c.id}: ${c.says}`] : [`${c.id} (${c.says}): exit ${exit}`, ...tail])) };
}

async function validateUse(ctx, state, task, size) {
  const usage = loadUsage(ctx);
  const { app, features } = usage;
  const changed = ctx.core.changedFiles(task);
  const existing = changed.filter((f) => fs.existsSync(ctx.getPath(f)));
  if (!app) {
    const screens = size === GATE_CONSTANT.SIZE_SMALL ? [] : existing.filter((f) => SCREEN_RE.test(f));
    return { name: 'usage', ok: !screens.length, detail: [screens.length ? `screens changed but ${GATE_CONSTANT.PERMANENT_FILE} declares no "app" and "features": ${screens.slice(0, GATE_CONSTANT.SCREEN_PREVIEW_CAP).join(', ')}` : 'not checked: no app declared'] };
  }
  const edits = listUsageEdits(ctx, state).map((id) => `${id}: changed or removed, the user must run \`gate approve\``);
  const now = calculateUsageHashes(usage);
  const old = state.usage ?? {};
  const matchers = Object.entries(features).map(([id, f]) => [id, buildMatcher(f.files)]);
  const isUserFacing = buildMatcher(app.files);
  const uncovered = size === GATE_CONSTANT.SIZE_SMALL ? [] : existing.filter((f) => isUserFacing(f) && !matchers.some(([, isMatch]) => isMatch(f)));
  const due = matchers.filter(([id, isMatch]) => old[GATE_CONSTANT.APP_KEY] !== now[GATE_CONSTANT.APP_KEY] || old[id] !== now[id] || changed.some(isMatch)).map(([id]) => id);
  const isStale = fs.existsSync(ctx.getPath(PLAYWRIGHT.tests)) && !isPlaywrightFresh(fs.readFileSync(ctx.getPath(PLAYWRIGHT.tests), GATE_CONSTANT.ENCODING_UTF8), usage);
  const results = due.length ? await executeFeatures(ctx, usage, due) : [];
  return {
    name: 'usage',
    ok: !edits.length && !uncovered.length && !isStale && results.every((r) => r.ok),
    detail: [...edits, ...(isStale ? [`${PLAYWRIGHT.tests}: no longer matches the journeys, or edited by hand — run \`gate use --playwright\``] : []), ...uncovered.slice(0, GATE_CONSTANT.FINDING_PREVIEW_CAP).map((f) => `${f}: no feature covers this file, add a journey`), ...results.flatMap((r) => formatFeatureResult(ctx, r, features[r.id].says))],
  };
}

function addLateSpecialists(ctx, state, task) {
  const files = ctx.core.changedFiles(task).filter((f) => fs.existsSync(ctx.getPath(f)));
  if (!files.length) return [];
  const isAttached = (found) => state.specialists.some(({ skill, dir }) => skill === found.skill && dir === found.dir);
  const failures = [];
  for (const specialist of listSpecialists(ctx, { scope: ['**'], files }).filter((found) => !isAttached(found))) {
    if (!startSpecialist(ctx.ROOT, specialist, { kind: state.specialistKind ?? GATE_CONSTANT.KIND_FEATURE, task })) state.specialists.push(specialist);
    else failures.push({ name: specialist.skill, ok: false, detail: [`did not start in ${specialist.dir} — run its doctor/env and retry`] });
  }
  return failures;
}

export async function executeFinish(ctx) {
  const state = ctx.core.loadState();
  const task = ctx.core.openTask(state);
  const { product, lines, size } = calculateChange(ctx, state, task);
  const doors = findDoors(ctx, state, task);
  const lateFailures = addLateSpecialists(ctx, state, task);
  const shared = ctx.core.commonChecks(state, task, { verifiable: () => false, toolWritten: (f) => f === GATE_CONSTANT.PERMANENT_FILE || (fs.existsSync(ctx.getPath(f)) && isGenerated(ctx, f)), namable: /\.((m|c)?(j|t)sx?|py|rb|go|svelte)$/ })
    .filter((c) => c.name !== 'verified' && c.name !== 'steps');
  const checks = [
    validateChecklist(ctx, state, size),
    validatePermanent(ctx),
    validateRatchet(ctx, state),
    validateCode(ctx, task),
    { name: 'irreversible', ok: !doors.length || state.doors === sha(doors.join('\n')), detail: doors.length && state.doors !== sha(doors.join('\n')) ? ['the user must run `gate approve` on:', ...doors] : [] },
    validateLint(ctx, task),
    await validateUse(ctx, state, task, size),
    ...shared,
    ...lateFailures,
  ];
  const isReady = checks.every((c) => c.ok) && ctx.core.waivers().every((w) => w.validated);
  checks.push(...state.specialists.filter(({ skill }) => !ctx.core.waived('specialist', skill)).map((specialist) => validateSpecialist(ctx.ROOT, specialist, isReady)));
  return ctx.core.finalize(state, task, checks, [{ title: 'Size', lines: [`${size}: ${product.length} product files, ${lines} added lines`] }]);
}
