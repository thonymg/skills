import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { die, readJSON } from '../../strict-core/lib/core.mjs';
import { findAddedComments, formatComment } from '../../strict-core/lib/comments.mjs';
import { buildViolationKey, findViolations, formatViolation, hasCopiedCode } from './architecture.mjs';

export const SWARM_CONSTANT = Object.freeze({
  TIMEOUT_MS: 10 * 60_000,
  ENCODING_UTF8: 'utf8',
  MAX_BUFFER: 64 << 20,
  EXIT_PASS: 0,
  EXIT_FAIL: 1,
  EXIT_USAGE: 2,
  EXIT_SIGINT: 130,
  EXIT_CANNOT_EXEC: 126,
  EXIT_NOT_FOUND: 127,
  STATUS_PATH_OFFSET: 3,
  DEFAULT_JOBS: 4,
  DEFAULT_LIMIT: 20,
  SHORT_SHA_LEN: 8,
  TAIL_PREVIEW: 3,
  ERROR_PREVIEW: 5,
  STDERR_MAX_LEN: 200,
  COST_DECIMALS: 3,
  NODE_MODULES: 'node_modules',
  REV_PARSE: 'rev-parse',
  WORKTREE: 'worktree',
  CHERRY_PICK: 'cherry-pick',
  STDIO_PIPE: 'pipe',
});

const SOURCE_FILE_RE = /\.\w+$/;
const NAMABLE_RE = /\.((m|c)?(j|t)sx?|py|rb|go|svelte)$/;
export const WORKERS = {
  haiku: 'claude -p --safe-mode --model haiku --permission-mode acceptEdits --tools "Read,Edit,Write,Grep,Glob" --no-session-persistence --output-format json',
  qwen: 'qwen --approval-mode auto-edit',
};

export const runGit = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: SWARM_CONSTANT.ENCODING_UTF8, maxBuffer: SWARM_CONSTANT.MAX_BUFFER });

export function buildPrompt(task, reason) {
  return [
    ...task.files.map((f) => `File: ${f}`),
    task.prompt,
    'Rules: edit only the files listed above. Keep behaviour and every exported name. Add no comment and no lint or type suppression. Never copy code from a module you may not import. Read a neighbouring file only when you need its signature. If it cannot be done within these files, change nothing.',
    ...(reason ? [`A previous attempt was rejected by the checks: ${reason}`] : []),
  ].join('\n');
}

export function buildArchitectureTasks(violations, arch) {
  const files = [...new Set(violations.map((v) => v.file))];
  const uses = Object.entries(arch.modules).map(([name, m]) => `${name} uses [${m.uses.join(', ')}]`).join('; ');
  return files.map((file) => ({
    id: file,
    files: [file],
    isArchitecture: true,
    forbidden: [...new Set(violations.filter((v) => v.file === file && v.target && SOURCE_FILE_RE.test(v.target)).map((v) => v.target))],
    prompt: `Fix every violation in this file:\n${violations.filter((v) => v.file === file).map((v) => `- line ${v.line}: ${v.message}`).join('\n')}\nModules: ${uses}`,
  }));
}

export function loadTasks(file, runCheck) {
  const tasks = readJSON(path.resolve(file));
  if (!Array.isArray(tasks) || !tasks.length) die(SWARM_CONSTANT.EXIT_USAGE, `gate swarm: ${file} must be a JSON list of {id, prompt, files, check}`);
  for (const t of tasks) {
    if (!t.id || !t.prompt || !t.files?.length || !t.check) die(SWARM_CONSTANT.EXIT_USAGE, `gate swarm: a task needs id, prompt, files and check: ${JSON.stringify(t)}`);
    const { exit } = runCheck(t.check);
    if (exit === SWARM_CONSTANT.EXIT_PASS) die(SWARM_CONSTANT.EXIT_FAIL, `gate swarm: ${t.id}: its check is already green — it would prove nothing`);
    if (exit === SWARM_CONSTANT.EXIT_CANNOT_EXEC || exit === SWARM_CONSTANT.EXIT_NOT_FOUND) die(SWARM_CONSTANT.EXIT_FAIL, `gate swarm: ${t.id}: its check did not run`);
  }
  return tasks;
}

export function runWorker(command, cwd, prompt) {
  return new Promise((resolve) => {
    const stdio = [SWARM_CONSTANT.STDIO_PIPE, SWARM_CONSTANT.STDIO_PIPE, SWARM_CONSTANT.STDIO_PIPE];
    const child = spawn('bash', ['-c', command], { cwd, stdio, detached: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, SWARM_CONSTANT.TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdin.on('error', () => {});
    child.on('close', (exit) => { clearTimeout(timer); resolve({ exit: exit ?? SWARM_CONSTANT.EXIT_FAIL, stdout, stderr }); });
    child.stdin.end(prompt);
  });
}

function parseGitStatus(raw) {
  const entries = (raw ?? '').split('\0');
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const status = entry.slice(0, 2);
    files.push(entry.slice(SWARM_CONSTANT.STATUS_PATH_OFFSET));
    if (/[RC]/.test(status) && i + 1 < entries.length) {
      if (status.includes('R') && entries[i + 1]) files.push(entries[i + 1]);
      i += 1;
    }
  }
  return [...new Set(files)].filter((f) => f && f !== SWARM_CONSTANT.NODE_MODULES);
}

export const parseCost = (output) => { try { return JSON.parse(output).total_cost_usd ?? 0; } catch { return 0; } };

export function createWorkValidator({ core, rootDir, head, suppressionRe, arch, legacy, runCheck, findRedCheck }) {
  return (dir, task) => {
    const changed = parseGitStatus(runGit(dir, 'status', '--porcelain', '-uall', '-z').stdout);
    if (!changed.length) return 'nothing was changed';
    const outside = changed.filter((f) => !task.files.includes(f));
    if (outside.length) return `files outside the task were changed: ${outside.join(', ')}`;
    runGit(dir, 'add', '--', ...changed);
    const added = runGit(dir, 'diff', '--cached', '-U0').stdout.split('\n').filter((l) => /^\+(?!\+\+)/.test(l));
    if (added.some((l) => suppressionRe.test(l))) return 'a lint or type suppression was added';
    const comments = findAddedComments(dir, head, changed);
    if (comments.length) return `comments were added: ${comments.slice(0, SWARM_CONSTANT.ERROR_PREVIEW).map(formatComment).join(' / ')}`;
    const namingLint = core.siblingSkill('naming-convention', 'linter/lint.sh');
    const namable = changed.filter((f) => NAMABLE_RE.test(f) && fs.existsSync(path.join(dir, f)));
    if (namingLint && namable.length) {
      const r = spawnSync('bash', [namingLint, ...namable, '--since', head, '--no-color'], { cwd: dir, encoding: SWARM_CONSTANT.ENCODING_UTF8, maxBuffer: SWARM_CONSTANT.MAX_BUFFER });
      if (r.status !== 0) {
        const errors = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').filter((l) => /❌|✗|ERROR|error/i.test(l)).slice(0, SWARM_CONSTANT.ERROR_PREVIEW);
        return `naming convention failed: ${errors.join(' / ') || `exit ${r.status}`}`;
      }
    }
    const copied = (task.forbidden ?? []).find((f) => hasCopiedCode(added.map((l) => l.slice(1)).join('\n'), fs.readFileSync(path.join(rootDir, f), SWARM_CONSTANT.ENCODING_UTF8)));
    if (copied) return `code was copied from ${copied} instead of removing the need for it — take the value or the function as a parameter, or change nothing`;
    if (arch) {
      const now = findViolations(dir, arch);
      const left = task.isArchitecture ? now.filter((v) => task.files.includes(v.file)) : [];
      const fresh = core.newFindings(now, legacy, buildViolationKey);
      if (left.length || fresh.length) return [...new Set([...left, ...fresh].map(formatViolation))].slice(0, SWARM_CONSTANT.ERROR_PREVIEW).join(' / ');
    }
    if (task.check && runCheck(task.check, dir).exit !== 0) return `its check is still red: ${task.check}`;
    return findRedCheck(dir);
  };
}
