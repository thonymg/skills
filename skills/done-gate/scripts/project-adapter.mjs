import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { die, readJSON, writeJSON } from '../../strict-core/lib/core.mjs';
import { buildMatcher } from './architecture.mjs';

const PROJECT_CONSTANT = Object.freeze({
  ENCODING_UTF8: 'utf8',
  MAX_BUFFER: 64 << 20,
  KIND_BUG: 'bug',
  KIND_FEATURE: 'feature',
  KIND_MIGRATION: 'migration',
  KIND_UI: 'ui',
  KIND_REFACTOR: 'refactor',
  KIND_SCAFFOLD: 'scaffold',
  EXIT_PASS: 0,
  EXIT_FAIL: 1,
  EXIT_USAGE: 2,
  EXIT_PREEXISTING: 3,
  MAX_HINT_FILES: 10,
  MAX_DETAIL_LINES: 30,
});

const LOCKFILES = { 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun' };
const UNSAFE_RE = /no test specified|--watch\b|--write\b|--fix\b|publish|deploy|release|migrat|seed|reset|drop\b/i;
const TYPES_RE = /svelte-check|\btsc\b|vue-tsc|astro check|tsrs/;
const VALID_KINDS = [
  PROJECT_CONSTANT.KIND_BUG, PROJECT_CONSTANT.KIND_FEATURE, PROJECT_CONSTANT.KIND_MIGRATION,
  PROJECT_CONSTANT.KIND_UI, PROJECT_CONSTANT.KIND_REFACTOR, PROJECT_CONSTANT.KIND_SCAFFOLD,
];
const SPECIALISTS = [
  {
    skill: 'svelte-strict', script: 'scripts/svs.mjs', stateFile: '.svelte-strict/state.json', manifest: 'package.json',
    fileRe: /\.svelte(\.[jt]s)?$/, manifestRe: /"svelte"\s*:/,
    kinds: [PROJECT_CONSTANT.KIND_BUG, PROJECT_CONSTANT.KIND_FEATURE, PROJECT_CONSTANT.KIND_MIGRATION, PROJECT_CONSTANT.KIND_UI, PROJECT_CONSTANT.KIND_REFACTOR],
  },
  {
    skill: 'pocketbase-go', script: 'scripts/pbg.mjs', stateFile: '.pocketbase-go/state.json', manifest: 'go.mod',
    fileRe: /\.go$/, manifestRe: /\/pocketbase\/pocketbase\s+v/,
    kinds: [PROJECT_CONSTANT.KIND_BUG, PROJECT_CONSTANT.KIND_FEATURE, PROJECT_CONSTANT.KIND_MIGRATION, PROJECT_CONSTANT.KIND_REFACTOR],
  },
  {
    skill: 'arch', script: 'scripts/arch.mjs', stateFile: '.arch/state.json', manifest: 'done-gate.json',
    fileRe: /\.((m|c)?(j|t)sx?|svelte|py|go)$/, manifestRe: /"strict"\s*:\s*true/,
    kinds: [PROJECT_CONSTANT.KIND_BUG, PROJECT_CONSTANT.KIND_FEATURE, PROJECT_CONSTANT.KIND_REFACTOR, PROJECT_CONSTANT.KIND_SCAFFOLD],
  },
];

function getScriptText(scripts, name, seen = new Set()) {
  if (seen.has(name)) return '';
  seen.add(name);
  const text = [`pre${name}`, name, `post${name}`].map((n) => scripts[n] ?? '').join('\n');
  const words = text.split(/[^\w:.-]+/);
  return [text, ...Object.keys(scripts).filter((n) => words.includes(n)).map((n) => getScriptText(scripts, n, seen))].join('\n');
}

export function listProjectChecks(root, files) {
  const isPresent = (f) => fs.existsSync(path.join(root, f));
  const getText = (f) => (isPresent(f) ? fs.readFileSync(path.join(root, f), PROJECT_CONSTANT.ENCODING_UTF8) : '');
  const scripts = readJSON(path.join(root, 'package.json'))?.scripts ?? {};
  const manager = Object.entries(LOCKFILES).find(([f]) => isPresent(f))?.[1] ?? 'npm';
  const found = [];
  const addCheck = (id, says, run, isSafe = true) => found.push({ id, says, run, isSafe });
  const addScript = (id, says, name) => { if (name) addCheck(id, says, `${manager} run ${name}`, !UNSAFE_RE.test(getScriptText(scripts, name))); };
  const types = ['typecheck', 'type-check', 'check-types'].find((n) => scripts[n]) ?? (TYPES_RE.test(scripts.check ?? '') ? 'check' : undefined);
  addScript('suite', 'the tests pass', ['test', 'test:unit'].find((n) => scripts[n]));
  addScript('types', 'the types are right', types);
  if (!types && isPresent('tsconfig.json') && isPresent('node_modules/.bin/tsc')) addCheck('types', 'the types are right', 'node_modules/.bin/tsc --noEmit');
  addScript('build', 'the project builds', scripts.build && 'build');
  if (isPresent('go.mod')) {
    if (files.some((f) => f.endsWith('_test.go'))) addCheck('go-suite', 'the Go tests pass', 'go test ./...');
    if (files.some((f) => f.endsWith('.go'))) addCheck('go-build', 'the Go code builds', 'go build ./...');
  }
  const python = `${getText('pyproject.toml')}${getText('setup.cfg')}`;
  if (python || isPresent('pytest.ini')) {
    const runner = isPresent('uv.lock') ? 'uv run ' : isPresent('poetry.lock') ? 'poetry run ' : 'python3 -m ';
    addCheck('python-suite', 'the Python tests pass', `${runner}pytest -q`);
    if (/\[(tool\.)?mypy\]/.test(python)) addCheck('python-types', 'the Python types are right', `${runner}mypy .`);
  }
  return found;
}

function findManifestFolder(root, file, { manifest, manifestRe }) {
  for (let dir = path.posix.dirname(file); ; dir = path.posix.dirname(dir)) {
    const candidate = path.join(root, dir, manifest);
    if (fs.existsSync(candidate) && manifestRe.test(fs.readFileSync(candidate, PROJECT_CONSTANT.ENCODING_UTF8))) return dir;
    if (dir === '.' || dir === '/') return null;
  }
}

function getInnerGlob(dir, glob) {
  if (dir === '.') return glob;
  if (glob.startsWith(`${dir}/`)) return glob.slice(dir.length + 1);
  return `${dir}/`.startsWith(glob.split(/[*?]/)[0]) ? '**' : null;
}

export function findSpecialists(root, { scope, files }, findSkill) {
  const inScope = files.filter(buildMatcher(scope));
  return SPECIALISTS.flatMap((specialist) => {
    const { skill, stateFile, fileRe, kinds } = specialist;
    const script = findSkill(skill, specialist.script);
    if (!script) return [];
    const targets = inScope.length ? inScope.filter((f) => fileRe.test(f)) : scope.map((glob) => `${glob.split(/[*?]/)[0]}new`);
    const folders = [...new Set(targets.map((f) => findManifestFolder(root, f, specialist)))].filter((dir) => dir !== null);
    return folders.map((dir) => ({
      skill, script, dir, stateFile, kinds,
      scope: scope.map((glob) => getInnerGlob(dir, glob)).filter(Boolean),
      files: targets.map((f) => getInnerGlob(dir, f)).filter((f) => f && f !== '**').slice(0, PROJECT_CONSTANT.MAX_HINT_FILES),
    }));
  });
}

export function validateSpecialistKind(kind) {
  if (!VALID_KINDS.includes(kind)) die(PROJECT_CONSTANT.EXIT_USAGE, `gate start: --kind must be one of ${VALID_KINDS.join(', ')}`);
}

export function getSpecialistKind(specialist, kind) {
  validateSpecialistKind(kind);
  const kinds = specialist.kinds ?? SPECIALISTS.find((s) => s.skill === specialist.skill)?.kinds ?? VALID_KINDS;
  if ((kind === PROJECT_CONSTANT.KIND_UI || kind === PROJECT_CONSTANT.KIND_SCAFFOLD) && !kinds.includes(kind) && kinds.includes(PROJECT_CONSTANT.KIND_FEATURE)) return PROJECT_CONSTANT.KIND_FEATURE;
  if (kind === PROJECT_CONSTANT.KIND_MIGRATION && !kinds.includes(PROJECT_CONSTANT.KIND_MIGRATION) && kinds.includes(PROJECT_CONSTANT.KIND_REFACTOR)) return PROJECT_CONSTANT.KIND_REFACTOR;
  if (!kinds.includes(kind)) die(PROJECT_CONSTANT.EXIT_USAGE, `gate start: ${specialist.skill} does not accept --kind ${kind} (allowed: ${kinds.join(', ')})`);
  return kind;
}

const getProjectFolder = (root, { dir }) => path.join(root, dir);
const getStateFile = (root, specialist) => path.join(getProjectFolder(root, specialist), specialist.stateFile);
const isOpen = (root, specialist) => Boolean(readJSON(getStateFile(root, specialist))?.task?.open);
export const runSpecialist = (root, specialist, args, options) => spawnSync(process.execPath, [specialist.script, ...args, '--project', getProjectFolder(root, specialist)], { cwd: getProjectFolder(root, specialist), encoding: PROJECT_CONSTANT.ENCODING_UTF8, maxBuffer: PROJECT_CONSTANT.MAX_BUFFER, ...options });

export function startSpecialist(root, specialist, { kind, files = [], task = null }) {
  const specialistKind = getSpecialistKind(specialist, kind);
  if (isOpen(root, specialist)) { console.log(`gate: ${specialist.skill} already has an open task in ${specialist.dir}: it is continued.`); return PROJECT_CONSTANT.EXIT_PASS; }
  const exit = runSpecialist(root, specialist, ['start', ...specialist.scope, '--scope-warns', '--kind', specialistKind, '--files', ...(files.length ? files : specialist.files)], { stdio: 'inherit' }).status ?? PROJECT_CONSTANT.EXIT_FAIL;
  if (exit || !task) return exit;
  const state = readJSON(getStateFile(root, specialist));
  const untracked = Object.fromEntries(Object.entries(task.untracked ?? {}).map(([f, hash]) => [getInnerGlob(specialist.dir, f), hash]).filter(([f]) => f && f !== '**'));
  writeJSON(getStateFile(root, specialist), { ...state, task: { ...state.task, baseline: task.baseline, untracked } });
  return PROJECT_CONSTANT.EXIT_PASS;
}

export function validateSpecialist(root, specialist, isReady) {
  const name = specialist.skill;
  if (!isReady) return { name, ok: false, detail: ['not run yet: fix the other gates first, it runs last'] };
  if (!isOpen(root, specialist)) runSpecialist(root, specialist, ['start', '--resume']);
  const { status, stdout, stderr } = runSpecialist(root, specialist, ['finish', '--inside-gate']);
  if (status === PROJECT_CONSTANT.EXIT_PASS) return { name, ok: true, detail: [] };
  if (status === PROJECT_CONSTANT.EXIT_PREEXISTING) return { name, ok: true, detail: ['its suite has failures that were there before the task'] };
  const lines = `${stdout}${stderr}`.split('\n').filter((l) => l.trim() && !l.startsWith('✓'));
  return { name, ok: false, detail: lines.slice(0, PROJECT_CONSTANT.MAX_DETAIL_LINES) };
}
