import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CORE_CONSTANT, buildGlobRegex, calculateSha, formatPosix, mapSortedKeys } from './core-pure.mjs';

export function parseJsonFile(targetPath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(targetPath, CORE_CONSTANT.ENCODING_UTF8));
  } catch {
    return fallback;
  }
}

export function saveJsonFile(targetPath, val) {
  fs.writeFileSync(targetPath, `${JSON.stringify(mapSortedKeys(val), null, 2)}\n`);
}

export function stopWithError(code, msg) {
  if (msg) console.error(msg);
  process.exit(code);
}

export function parseOptionValue(args, name) {
  const at = args.indexOf(name);
  if (at < 0) return null;
  const value = args[at + 1];
  if (value === undefined || value.startsWith('--')) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${name} needs a value.`);
  args.splice(at, 2);
  return value;
}

export function parseOptionList(args, name) {
  const at = args.indexOf(name);
  if (at < 0) return [];
  let end = at + 1;
  while (end < args.length && !args[end].startsWith('--')) end++;
  return args.splice(at, end - at).slice(1);
}

export function loadMarkdownSection(file, title) {
  const text = fs.readFileSync(file, CORE_CONSTANT.ENCODING_UTF8);
  if (!title) return text.trimEnd();
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+ /, '').startsWith(title));
  if (at < 0) throw new Error(`section "${title}" not found in ${file}`);
  const level = /^#+/.exec(lines[at])[0].length;
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    const match = /^(#+) /.exec(lines[i]);
    if (match && match[1].length <= level) { end = i; break; }
  }
  return lines.slice(at, end).join('\n').trimEnd();
}

export function formatReferenceSections(skillDir, tags, table, log = console.log) {
  const seen = new Set();
  for (const tag of tags) {
    for (const [file, title] of table[tag] ?? []) {
      const key = `${file}#${title ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      log(loadMarkdownSection(path.join(skillDir, file), title));
      log('');
    }
  }
}

function findProjectRoot(cli, rootMarker) {
  const optionIndex = process.argv.indexOf(CORE_CONSTANT.PROJECT_OPT);
  let projectDir = process.cwd();
  if (optionIndex > 0) {
    const value = process.argv.splice(optionIndex, 2)[1];
    if (!value || value.startsWith('--')) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${cli}: ${CORE_CONSTANT.PROJECT_OPT} needs a path.`);
    projectDir = value;
  }
  const start = path.resolve(projectDir);
  let rootDir = start;
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, rootMarker))) { rootDir = dir; break; }
    if (path.dirname(dir) === dir) break;
  }
  try { rootDir = fs.realpathSync(rootDir); } catch { }
  return rootDir;
}

function findRealTargetPath(rootDir, target) {
  let cur = path.resolve(rootDir, target);
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(rootDir, target);
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  try { cur = fs.realpathSync(cur); } catch { }
  return tail.length ? path.join(cur, ...tail) : cur;
}

function createBaselineWorktreeRunner(cli, rootDir, runGitCommand) {
  return (task, fn, links = []) => {
    const worktreeDir = fs.mkdtempSync(path.join(os.tmpdir(), `${cli}-baseline-`));
    const removeWorktreeDir = () => { runGitCommand(['worktree', 'remove', '--force', worktreeDir]); fs.rmSync(worktreeDir, { recursive: true, force: true }); };
    let pending = false;
    try {
      if (runGitCommand(['worktree', 'add', '--detach', worktreeDir, task.baseline], { stdio: 'pipe' }) == null) return null;
      const subDir = path.join(worktreeDir, runGitCommand([CORE_CONSTANT.REV_PARSE, '--show-prefix'])?.trim() ?? '');
      fs.mkdirSync(subDir, { recursive: true });
      for (const l of links) if (fs.existsSync(path.join(rootDir, l)) && fs.existsSync(path.dirname(path.join(subDir, l)))) fs.symlinkSync(path.join(rootDir, l), path.join(subDir, l), 'dir');
      const res = fn(subDir);
      if (res && typeof res.then === 'function') { pending = true; return res.finally(removeWorktreeDir); }
      return res;
    } finally {
      if (!pending) removeWorktreeDir();
    }
  };
}

function createWaiverHelpers(waiversFile) {
  const loadWaivers = () => {
    if (!fs.existsSync(waiversFile)) return [];
    return fs.readFileSync(waiversFile, CORE_CONSTANT.ENCODING_UTF8).split('\n')
      .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))
      .filter((c) => c.length === CORE_CONSTANT.WAIVER_COLUMNS && c[0] !== 'rule' && !/^-+$/.test(c[0]))
      .map(([rule, target, reason, validated]) => ({ rule, target, reason, validated: /^(oui|yes)$/i.test(validated) }));
  };
  const isWaived = (rule, target) => loadWaivers().some((w) => w.validated && w.rule === rule && (w.target === target || w.target === '*' || (rule === 'scope' && buildGlobRegex(w.target).test(target))));
  return { loadWaivers, isWaived };
}

function createGitDiffHelpers({ rootDir, stateDirName, runGitCommand, calculateFileHash }) {
  const listUntracked = () => (runGitCommand(['ls-files', '--others', '--exclude-standard']) ?? '').split('\n').filter((f) => f && !f.startsWith(`${stateDirName}/`));
  const listChangedFiles = (task) => {
    const earlier = task.untracked ?? {};
    const tracked = (runGitCommand(['diff', '--name-only', '--relative', task.baseline]) ?? '').split('\n').filter((f) => f && !f.startsWith(`${stateDirName}/`));
    return [...new Set([...tracked, ...listUntracked(), ...Object.keys(earlier)])].filter((f) => !Object.hasOwn(earlier, f) || earlier[f] !== calculateFileHash(f)).sort();
  };
  const calculateScopeTreeHash = (task) => calculateSha(listChangedFiles(task).map((f) => `${f}:${calculateFileHash(f)}`).join('\n'));
  const listAddedFileLines = (task, relPath) => {
    if (!fs.existsSync(path.join(rootDir, relPath))) return [];
    if (runGitCommand(['ls-files', '--error-unmatch', relPath], { stdio: 'pipe' }) == null) {
      const text = fs.readFileSync(path.join(rootDir, relPath), CORE_CONSTANT.ENCODING_UTF8);
      return text === '' ? [] : text.replace(/\n$/, '').split('\n');
    }
    return (runGitCommand(['diff', '-U0', task.baseline, '--', relPath]) ?? '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  };
  return { listUntracked, listChangedFiles, calculateScopeTreeHash, listAddedFileLines };
}

export function createWorkspaceAdapter(options) {
  const rootDir = findProjectRoot(options.cli, options.rootMarker);
  const stateDir = path.join(rootDir, options.stateDirName);
  const stateFile = path.join(stateDir, CORE_CONSTANT.STATE_JSON);
  const waiversFile = path.join(stateDir, CORE_CONSTANT.WAIVERS_MD);

  const formatRelativePath = (target) => formatPosix(path.relative(rootDir, findRealTargetPath(rootDir, target)));
  const calculateFileHash = (relPath) => {
    const stat = fs.statSync(path.join(rootDir, relPath), { throwIfNoEntry: false });
    if (!stat) return 'deleted';
    return stat.isFile() ? calculateSha(fs.readFileSync(path.join(rootDir, relPath))) : 'directory';
  };
  const runGitCommand = (args, runOpts = {}) => {
    const res = spawnSync('git', args, { cwd: rootDir, encoding: CORE_CONSTANT.ENCODING_UTF8, maxBuffer: CORE_CONSTANT.MAX_GIT_BUFFER, ...runOpts });
    return res.status === 0 ? res.stdout : null;
  };
  const isInsideGitTree = () => runGitCommand([CORE_CONSTANT.REV_PARSE, '--is-inside-work-tree'])?.trim() === 'true';
  const createInitialState = () => ({ task: null, steps: {}, verify: { passes: 0, files: {} }, routeTags: [], ...structuredClone(options.stateExtra ?? {}) });
  const loadState = () => ({ ...createInitialState(), ...parseJsonFile(stateFile, {}) });
  const saveState = (state) => { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(path.join(stateDir, '.gitignore'), '*\n'); saveJsonFile(stateFile, state); };
  const getOpenTask = (state) => { if (!state.task?.open) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli}: no open task — run \`${options.cli} start <glob…>\` first.`); return state.task; };
  const isInScope = (task, relPath) => task.scope.some((g) => buildGlobRegex(g).test(relPath));
  const { loadWaivers, isWaived } = createWaiverHelpers(waiversFile);
  const { listUntracked, listChangedFiles, calculateScopeTreeHash, listAddedFileLines } = createGitDiffHelpers({ rootDir, stateDirName: options.stateDirName, runGitCommand, calculateFileHash });
  const runInBaselineWorktree = createBaselineWorktreeRunner(options.cli, rootDir, runGitCommand);
  const findSiblingSkill = (skill, file) => { const candidate = path.join(options.skillDir, '..', skill, file); return fs.existsSync(candidate) ? candidate : null; };

  return {
    rootDir, stateDir, stateFile, waiversFile,
    formatRelativePath, calculateFileHash, runGitCommand, isInsideGitTree,
    createInitialState, loadState, saveState, getOpenTask, isInScope,
    loadWaivers, isWaived, listUntracked, listChangedFiles, calculateScopeTreeHash,
    listAddedFileLines, runInBaselineWorktree, findSiblingSkill,
  };
}
