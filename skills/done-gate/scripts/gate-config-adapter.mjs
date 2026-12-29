import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { die, posix, readJSON, sha, sortKeys } from '../../strict-core/lib/core.mjs';
import { validateArchitecture } from './architecture.mjs';
import { PLAYWRIGHT, buildPlaywrightConfig, validateUsage } from './usage.mjs';

export const GATE_CONSTANT = Object.freeze({
  ENCODING_UTF8: 'utf8',
  MAX_BUFFER: 64 << 20,
  CHECK_TIMEOUT_MS: 600_000,
  TAIL_LINES: 6,
  RED_TAIL_LINES: 3,
  DOOR_PREVIEW_LEN: 100,
  STATUS_FILE_CAP: 10,
  FINDING_PREVIEW_CAP: 20,
  COMMENT_PREVIEW_CAP: 40,
  MAP_PREVIEW_CAP: 60,
  SCREEN_PREVIEW_CAP: 5,
  EXIT_PASS: 0,
  EXIT_FAIL: 1,
  EXIT_USAGE: 2,
  EXIT_CANNOT_EXEC: 126,
  EXIT_NOT_FOUND: 127,
  PERMANENT_FILE: 'done-gate.json',
  SPEC_FILE: '.done-gate/spec.md',
  NODE_MODULES: 'node_modules',
  KIND_FEATURE: 'feature',
  SIZE_SMALL: 'small',
  SIZE_STANDARD: 'standard',
  SIZE_LARGE: 'large',
  GATE_ARCHITECTURE: 'architecture',
  GATE_LINT: 'lint',
  GATE_CHECKLIST: 'checklist',
  APP_KEY: '(app)',
});

const SMALL = { files: 2, lines: 40 };
const LARGE = { files: 8, lines: 400 };
const DOOR_PATH_RE = /(^|\/)(pb_)?migrations?\//;
const DOOR_RE = /\b(DROP\s+(TABLE|DATABASE|COLUMN|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM|deleteMany|delete_all|destroy_all|rmSync|rmtree|unlink(Sync)?|sendMail|send_mail|sendEmail|send_email|rm\s+-rf|(npm|pnpm|yarn)\s+publish)\b|\bstripe\./i;

export const createGateContext = (core, scriptPath) => ({
  core,
  ROOT: core.ROOT,
  STATE_DIR: core.STATE_DIR,
  scriptPath,
  checklistPath: path.join(core.STATE_DIR, 'checks.json'),
  draftPath: path.join(core.STATE_DIR, 'architecture.json'),
  getPath: (f) => path.join(core.ROOT, f),
});

export const listTrackedFiles = (ctx) => (ctx.core.git(['ls-files', '--cached', '--others', '--exclude-standard']) ?? '').split('\n').filter(Boolean);

export function loadConfig(ctx) {
  if (!fs.existsSync(ctx.getPath(GATE_CONSTANT.PERMANENT_FILE))) return {};
  return readJSON(ctx.getPath(GATE_CONSTANT.PERMANENT_FILE)) ?? die(GATE_CONSTANT.EXIT_USAGE, `gate: ${GATE_CONSTANT.PERMANENT_FILE} is not valid JSON.`);
}

export const loadPermanent = (ctx) => loadConfig(ctx).checks ?? [];
export const calculateArchitectureHash = (arch) => (arch ? sha(JSON.stringify(sortKeys(arch))) : null);

export function loadArchitecture(ctx) {
  const arch = loadConfig(ctx).architecture;
  const problems = arch ? validateArchitecture(arch) : [];
  if (problems.length) die(GATE_CONSTANT.EXIT_USAGE, `gate: invalid architecture in ${GATE_CONSTANT.PERMANENT_FILE}\n  ${problems.join('\n  ')}`);
  return arch ?? null;
}

export function loadUsage(ctx) {
  const { app = null, features = {} } = loadConfig(ctx);
  const problems = validateUsage({ app, features });
  if (problems.length) die(GATE_CONSTANT.EXIT_USAGE, `gate: invalid app or features in ${GATE_CONSTANT.PERMANENT_FILE}\n  ${problems.join('\n  ')}`);
  return { app, features };
}

export const calculateUsageHashes = ({ app = null, features = {} }) => Object.fromEntries([[GATE_CONSTANT.APP_KEY, app], ...Object.entries(features)]
  .filter(([, v]) => v).map(([id, v]) => [id, sha(JSON.stringify(sortKeys(v)))]));

export function listUsageEdits(ctx, state) {
  const old = state.usage ?? {};
  const now = calculateUsageHashes(loadConfig(ctx));
  if (sha(JSON.stringify(now)) === state.usageApproved) return [];
  return [...new Set([...Object.keys(old), ...(GATE_CONSTANT.APP_KEY in now ? [GATE_CONSTANT.APP_KEY] : [])])].filter((id) => old[id] !== now[id]);
}

export const calculateFilesHash = (ctx, files = []) => files.map((f) => `${f}:${ctx.core.fileHash(f)}`).join('\n');

export function runCheck(ctx, run, cwd = ctx.ROOT) {
  const r = spawnSync('bash', ['-c', run], { cwd, encoding: GATE_CONSTANT.ENCODING_UTF8, timeout: GATE_CONSTANT.CHECK_TIMEOUT_MS, maxBuffer: GATE_CONSTANT.MAX_BUFFER });
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-GATE_CONSTANT.TAIL_LINES);
  return { exit: r.status ?? GATE_CONSTANT.EXIT_FAIL, tail };
}

export function isGenerated(ctx, f) {
  if (f === PLAYWRIGHT.tests) return true;
  const { app } = loadConfig(ctx);
  return f === PLAYWRIGHT.config && Boolean(app) && fs.readFileSync(ctx.getPath(f), GATE_CONSTANT.ENCODING_UTF8) === buildPlaywrightConfig(app);
}

export function loadChecklist(ctx) {
  const list = readJSON(ctx.checklistPath);
  if (!list?.checks?.length) die(GATE_CONSTANT.EXIT_USAGE, `gate: write ${posix(path.relative(ctx.ROOT, ctx.checklistPath))}: {"spec"?: "${GATE_CONSTANT.SPEC_FILE}", "checks": [{"id","says","run","files":[…]}]}`);
  const problems = [];
  const ids = new Set();
  for (const c of list.checks) {
    if (!c.id || !c.says || !c.run) problems.push(`a check misses id, says or run: ${JSON.stringify(c)}`);
    if (ids.has(c.id)) problems.push(`duplicate id ${c.id}`);
    ids.add(c.id);
    if (!c.files?.length) problems.push(`${c.id}: list in "files" the test files that define the check`);
    for (const f of c.files ?? []) if (!fs.existsSync(ctx.getPath(f))) problems.push(`${c.id}: missing file ${f}`);
  }
  if (list.spec && list.spec !== GATE_CONSTANT.SPEC_FILE) problems.push(`the spec lives in ${GATE_CONSTANT.SPEC_FILE}: it is erased when the task is done`);
  else if (list.spec && !fs.existsSync(ctx.getPath(GATE_CONSTANT.SPEC_FILE))) problems.push(`missing spec ${GATE_CONSTANT.SPEC_FILE}`);
  if (problems.length) die(GATE_CONSTANT.EXIT_USAGE, `gate: invalid checklist\n  ${problems.join('\n  ')}`);
  return list;
}

export const calculateChecklistHash = (ctx, list) => sha(`${JSON.stringify(sortKeys(list))}\n${calculateFilesHash(ctx, [...list.checks.flatMap((c) => c.files ?? []), ...(list.spec ? [list.spec] : [])])}`);

export function listProductFiles(ctx, state, task) {
  const list = readJSON(ctx.checklistPath, { checks: [] });
  const proof = new Set([GATE_CONSTANT.PERMANENT_FILE, list.spec, ...list.checks.flatMap((c) => c.files ?? []), ...state.ratchet.flatMap((c) => c.files ?? [])]);
  return ctx.core.changedFiles(task).filter((f) => !proof.has(f) && !f.endsWith('.md') && !(fs.existsSync(ctx.getPath(f)) && isGenerated(ctx, f)));
}

export function findDoors(ctx, state, task) {
  return listProductFiles(ctx, state, task).flatMap((f) => [
    ...(DOOR_PATH_RE.test(f) ? [`${f}: migration`] : []),
    ...ctx.core.addedLines(task, f).filter((l) => DOOR_RE.test(l)).map((l) => `${f}: ${l.replace(/^\+/, '').trim().slice(0, GATE_CONSTANT.DOOR_PREVIEW_LEN)}`),
  ]);
}

export function calculateChange(ctx, state, task) {
  const product = listProductFiles(ctx, state, task);
  const lines = product.reduce((n, f) => n + ctx.core.addedLines(task, f).length, 0);
  const size = product.length > LARGE.files || lines > LARGE.lines ? GATE_CONSTANT.SIZE_LARGE
    : product.length > SMALL.files || lines > SMALL.lines ? GATE_CONSTANT.SIZE_STANDARD : GATE_CONSTANT.SIZE_SMALL;
  return { product, lines, size };
}
