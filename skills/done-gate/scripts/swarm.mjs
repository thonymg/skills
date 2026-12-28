import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { die, readJSON } from '../../strict-core/lib/core.mjs';
import { findAddedComments, formatComment } from '../../strict-core/lib/comments.mjs';
import { buildViolationKey, findViolations, formatViolation, hasCopiedCode } from './architecture.mjs';

const TIMEOUT = 10 * 60_000;
const SOURCE_FILE_RE = /\.\w+$/;
const NAMABLE_RE = /\.((m|c)?(j|t)sx?|py|rb|go|svelte)$/;
const WORKERS = {
  haiku: 'claude -p --safe-mode --model haiku --permission-mode acceptEdits --tools "Read,Edit,Write,Grep,Glob" --no-session-persistence --output-format json',
  qwen: 'qwen --approval-mode auto-edit',
};

const runGit = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });

function buildPrompt(task, reason) {
  return [
    ...task.files.map((f) => `File: ${f}`),
    task.prompt,
    'Rules: edit only the files listed above. Keep behaviour and every exported name. Add no comment and no lint or type suppression. Never copy code from a module you may not import. Read a neighbouring file only when you need its signature. If it cannot be done within these files, change nothing.',
    ...(reason ? [`A previous attempt was rejected by the checks: ${reason}`] : []),
  ].join('\n');
}

function buildArchitectureTasks(violations, arch) {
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

function loadTasks(file, runCheck) {
  const tasks = readJSON(path.resolve(file));
  if (!Array.isArray(tasks) || !tasks.length) die(2, `gate swarm: ${file} must be a JSON list of {id, prompt, files, check}`);
  for (const t of tasks) {
    if (!t.id || !t.prompt || !t.files?.length || !t.check) die(2, `gate swarm: a task needs id, prompt, files and check: ${JSON.stringify(t)}`);
    const { exit } = runCheck(t.check);
    if (exit === 0) die(1, `gate swarm: ${t.id}: its check is already green — it would prove nothing`);
    if (exit === 126 || exit === 127) die(1, `gate swarm: ${t.id}: its check did not run`);
  }
  return tasks;
}

function runWorker(command, cwd, prompt) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', command], { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, TIMEOUT);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdin.on('error', () => {});
    child.on('close', (exit) => { clearTimeout(timer); resolve({ exit: exit ?? 1, stdout, stderr }); });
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
    files.push(entry.slice(3));
    if (/[RC]/.test(status) && i + 1 < entries.length) {
      if (status.includes('R') && entries[i + 1]) files.push(entries[i + 1]);
      i += 1;
    }
  }
  return [...new Set(files)].filter((f) => f && f !== 'node_modules');
}

function parseCost(output) {
  try { return JSON.parse(output).total_cost_usd ?? 0; } catch { return 0; }
}

export async function executeSwarm(args, { core, suppressionRe, arch, config, configFile, runCheck }) {
  const { ROOT } = core;
  const names = (core.takeFlag(args, '--workers') ?? 'qwen,haiku').split(',');
  const jobs = Number(core.takeFlag(args, '--jobs') ?? 4);
  const limit = Number(core.takeFlag(args, '--limit') ?? 20);
  if (!(jobs >= 1) || !(limit >= 1)) die(2, 'gate swarm: --jobs and --limit take a positive number');
  const commands = { ...WORKERS, ...config.workers };
  for (const n of names) if (!commands[n]) die(2, `gate swarm: unknown worker ${n} (known: ${Object.keys(commands).join(', ')})`);
  if (!config.checks?.length) die(2, `gate swarm: no permanent check in ${configFile} — nothing could judge the workers.`);
  if (core.git(['status', '--porcelain'])) die(2, 'gate swarm: commit or stash first — workers start from HEAD.');
  if (!args[0] && !arch) die(2, 'gate swarm: declare an architecture, or give a tasks file.');

  const head = core.git(['rev-parse', 'HEAD']).trim();
  const branch = `swarm/${head.slice(0, 8)}`;
  if (core.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) die(2, `gate swarm: ${branch} already exists — merge or remove it first.`);

  const legacy = arch ? findViolations(ROOT, arch) : [];
  const all = args[0] ? loadTasks(args[0], runCheck) : buildArchitectureTasks(legacy, arch);
  const tasks = all.slice(0, limit);
  if (!tasks.length) { console.log('gate swarm: nothing to do.'); return 0; }
  if (all.length > limit) console.log(`gate swarm: first ${limit} of ${all.length} tasks (--limit)`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-swarm-'));
  const removeWork = () => { fs.rmSync(work, { recursive: true, force: true }); core.git(['worktree', 'prune']); };
  const stopSwarm = () => { removeWork(); process.exit(130); };
  process.once('SIGINT', stopSwarm);

  const createWorktree = (name, ...ref) => {
    const dir = path.join(work, name);
    const r = runGit(ROOT, 'worktree', 'add', ...ref);
    if (r.status !== 0) throw new Error(r.stderr);
    if (fs.existsSync(path.join(ROOT, 'node_modules')) && !fs.existsSync(path.join(dir, 'node_modules'))) fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    return dir;
  };
  const findRedCheck = (dir) => {
    for (const c of config.checks) {
      const { exit, tail } = runCheck(c.run, dir);
      if (exit !== 0) return `${c.id} is red: ${tail.slice(-3).join(' / ')}`;
    }
    return null;
  };

  const validateWork = (dir, task) => {
    const changed = parseGitStatus(runGit(dir, 'status', '--porcelain', '-uall', '-z').stdout);
    if (!changed.length) return 'nothing was changed';
    const outside = changed.filter((f) => !task.files.includes(f));
    if (outside.length) return `files outside the task were changed: ${outside.join(', ')}`;
    runGit(dir, 'add', '--', ...changed);
    const added = runGit(dir, 'diff', '--cached', '-U0').stdout.split('\n').filter((l) => /^\+(?!\+\+)/.test(l));
    if (added.some((l) => suppressionRe.test(l))) return 'a lint or type suppression was added';
    const comments = findAddedComments(dir, head, changed);
    if (comments.length) return `comments were added: ${comments.slice(0, 5).map(formatComment).join(' / ')}`;
    const namingLint = core.siblingSkill('naming-convention', 'linter/lint.sh');
    const namable = changed.filter((f) => NAMABLE_RE.test(f) && fs.existsSync(path.join(dir, f)));
    if (namingLint && namable.length) {
      const r = spawnSync('bash', [namingLint, ...namable, '--since', head, '--no-color'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 << 20 });
      if (r.status !== 0) {
        const errors = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').filter((l) => /❌|✗|ERROR|error/i.test(l)).slice(0, 5);
        return `naming convention failed: ${errors.join(' / ') || `exit ${r.status}`}`;
      }
    }
    const copied = (task.forbidden ?? []).find((f) => hasCopiedCode(added.map((l) => l.slice(1)).join('\n'), fs.readFileSync(path.join(ROOT, f), 'utf8')));
    if (copied) return `code was copied from ${copied} instead of removing the need for it — take the value or the function as a parameter, or change nothing`;
    if (arch) {
      const now = findViolations(dir, arch);
      const left = task.isArchitecture ? now.filter((v) => task.files.includes(v.file)) : [];
      const fresh = core.newFindings(now, legacy, buildViolationKey);
      if (left.length || fresh.length) return [...new Set([...left, ...fresh].map(formatViolation))].slice(0, 5).join(' / ');
    }
    if (task.check && runCheck(task.check, dir).exit !== 0) return `its check is still red: ${task.check}`;
    return findRedCheck(dir);
  };

  let cost = 0;
  const processTask = async (task, index) => {
    let reason = null;
    for (const [attempt, name] of names.entries()) {
      const dir = createWorktree(`${index}-${attempt}`, '--detach', path.join(work, `${index}-${attempt}`), head);
      const { exit, stdout, stderr } = await runWorker(commands[name], dir, buildPrompt(task, reason));
      cost += parseCost(stdout);
      const combined = `${stdout}\n${stderr}`.trim();
      reason = exit === 0 ? validateWork(dir, task) : `${name} exited ${exit}: ${combined.split('\n').slice(-2).join(' ').slice(0, 200)}`;
      let commit = null;
      if (!reason) {
        const r = runGit(dir, 'commit', '-q', '-m', `swarm(${name}): ${task.id}`);
        if (r.status === 0) commit = runGit(dir, 'rev-parse', 'HEAD').stdout.trim();
        else reason = `commit refused: ${r.stderr.trim().slice(0, 200)}`;
      }
      runGit(ROOT, 'worktree', 'remove', '--force', dir);
      if (commit) return { task, name, commit };
      console.log(`  ↻ ${task.id} — ${name}: ${reason}`);
    }
    return { task, reason };
  };

  try {
    const results = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, async () => {
      while (next < tasks.length) { const i = next++; results[i] = await processTask(tasks[i], i); }
    }));

    const accepted = results.filter((r) => r.commit);
    let integrated = 0;
    if (accepted.length) {
      const dir = createWorktree('integration', '-b', branch, path.join(work, 'integration'), head);
      for (const r of accepted) {
        if (runGit(dir, 'cherry-pick', r.commit).status !== 0) { runGit(dir, 'cherry-pick', '--abort'); r.reason = 'conflicts with another task'; continue; }
        r.reason = findRedCheck(dir);
        if (r.reason) runGit(dir, 'reset', '-q', '--hard', 'HEAD~1'); else integrated++;
      }
      runGit(ROOT, 'worktree', 'remove', '--force', dir);
      if (!integrated) runGit(ROOT, 'branch', '-D', branch);
    }
    for (const r of results) console.log(r.reason ? `✗ ${r.task.id} — ${r.reason}` : `✓ ${r.task.id} — ${r.name}`);
    console.log(`gate swarm: ${integrated}/${tasks.length} resolved${cost ? `, $${cost.toFixed(3)}` : ''}${integrated ? ` on ${branch} — review: git diff HEAD...${branch}` : ''}`);
    return integrated === tasks.length ? 0 : 1;
  } finally {
    process.off('SIGINT', stopSwarm);
    removeWork();
  }
}
