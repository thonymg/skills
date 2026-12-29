import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { die } from '../../strict-core/lib/core.mjs';
import { findViolations } from './architecture.mjs';
import { SWARM_CONSTANT, WORKERS, buildArchitectureTasks, buildPrompt, createWorkValidator, loadTasks, parseCost, runGit, runWorker } from './swarm-helpers-adapter.mjs';

function applySwarmCommits({ accepted, createWorktree, branch, work, head, rootDir, findRedCheck }) {
  if (!accepted.length) return 0;
  let integrated = 0;
  const dir = createWorktree('integration', '-b', branch, path.join(work, 'integration'), head);
  for (const r of accepted) {
    if (runGit(dir, SWARM_CONSTANT.CHERRY_PICK, r.commit).status !== 0) {
      runGit(dir, SWARM_CONSTANT.CHERRY_PICK, '--abort');
      r.reason = 'conflicts with another task';
      continue;
    }
    r.reason = findRedCheck(dir);
    if (r.reason) runGit(dir, 'reset', '-q', '--hard', 'HEAD~1');
    else integrated++;
  }
  runGit(rootDir, SWARM_CONSTANT.WORKTREE, 'remove', '--force', dir);
  if (!integrated) runGit(rootDir, 'branch', '-D', branch);
  return integrated;
}

function parseSwarmArgs(args, { core, arch, config, configFile, runCheck }) {
  const rootDir = core.ROOT;
  const names = (core.takeFlag(args, '--workers') ?? 'qwen,haiku').split(',');
  const jobs = Number(core.takeFlag(args, '--jobs') ?? SWARM_CONSTANT.DEFAULT_JOBS);
  const limit = Number(core.takeFlag(args, '--limit') ?? SWARM_CONSTANT.DEFAULT_LIMIT);
  if (!(jobs >= 1) || !(limit >= 1)) die(SWARM_CONSTANT.EXIT_USAGE, 'gate swarm: --jobs and --limit take a positive number');
  const commands = { ...WORKERS, ...config.workers };
  for (const n of names) if (!commands[n]) die(SWARM_CONSTANT.EXIT_USAGE, `gate swarm: unknown worker ${n} (known: ${Object.keys(commands).join(', ')})`);
  if (!config.checks?.length) die(SWARM_CONSTANT.EXIT_USAGE, `gate swarm: no permanent check in ${configFile} — nothing could judge the workers.`);
  if (core.git(['status', '--porcelain'])) die(SWARM_CONSTANT.EXIT_USAGE, 'gate swarm: commit or stash first — workers start from HEAD.');
  if (!args[0] && !arch) die(SWARM_CONSTANT.EXIT_USAGE, 'gate swarm: declare an architecture, or give a tasks file.');
  const head = core.git([SWARM_CONSTANT.REV_PARSE, 'HEAD']).trim();
  const branch = `swarm/${head.slice(0, SWARM_CONSTANT.SHORT_SHA_LEN)}`;
  if (core.git([SWARM_CONSTANT.REV_PARSE, '--verify', '--quiet', `refs/heads/${branch}`])) die(SWARM_CONSTANT.EXIT_USAGE, `gate swarm: ${branch} already exists — merge or remove it first.`);
  const legacy = arch ? findViolations(rootDir, arch) : [];
  const all = args[0] ? loadTasks(args[0], runCheck) : buildArchitectureTasks(legacy, arch);
  const tasks = all.slice(0, limit);
  if (all.length > limit) console.log(`gate swarm: first ${limit} of ${all.length} tasks (--limit)`);
  return { rootDir, names, jobs, commands, head, branch, legacy, tasks };
}

async function processSwarmTask(task, index, { names, commands, work, head, rootDir, createWorktree, validateWork }) {
  let reason = null;
  let cost = 0;
  for (const [attempt, name] of names.entries()) {
    const dir = createWorktree(`${index}-${attempt}`, '--detach', path.join(work, `${index}-${attempt}`), head);
    const { exit, stdout, stderr } = await runWorker(commands[name], dir, buildPrompt(task, reason));
    cost += parseCost(stdout);
    const combined = `${stdout}\n${stderr}`.trim();
    reason = exit === 0 ? validateWork(dir, task) : `${name} exited ${exit}: ${combined.split('\n').slice(-2).join(' ').slice(0, SWARM_CONSTANT.STDERR_MAX_LEN)}`;
    let commit = null;
    if (!reason) {
      const r = runGit(dir, 'commit', '-q', '-m', `swarm(${name}): ${task.id}`);
      if (r.status === 0) commit = runGit(dir, SWARM_CONSTANT.REV_PARSE, 'HEAD').stdout.trim();
      else reason = `commit refused: ${r.stderr.trim().slice(0, SWARM_CONSTANT.STDERR_MAX_LEN)}`;
    }
    runGit(rootDir, SWARM_CONSTANT.WORKTREE, 'remove', '--force', dir);
    if (commit) return { task, name, commit, cost };
    console.log(`  ↻ ${task.id} — ${name}: ${reason}`);
  }
  return { task, reason, cost };
}

function createSwarmWorktreeBuilder(rootDir, work) {
  return (name, ...ref) => {
    const dir = path.join(work, name);
    const r = runGit(rootDir, SWARM_CONSTANT.WORKTREE, 'add', ...ref);
    if (r.status !== 0) throw new Error(r.stderr);
    const rootModules = path.join(rootDir, SWARM_CONSTANT.NODE_MODULES);
    const targetModules = path.join(dir, SWARM_CONSTANT.NODE_MODULES);
    if (fs.existsSync(rootModules) && !fs.existsSync(targetModules)) fs.symlinkSync(rootModules, targetModules, 'dir');
    return dir;
  };
}

export async function executeSwarm(args, { core, suppressionRe, arch, config, configFile, runCheck }) {
  const { rootDir, names, jobs, commands, head, branch, legacy, tasks } = parseSwarmArgs(args, { core, arch, config, configFile, runCheck });
  if (!tasks.length) { console.log('gate swarm: nothing to do.'); return SWARM_CONSTANT.EXIT_PASS; }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-swarm-'));
  const removeWork = () => { fs.rmSync(work, { recursive: true, force: true }); core.git([SWARM_CONSTANT.WORKTREE, 'prune']); };
  const stopSwarm = () => { removeWork(); process.exit(SWARM_CONSTANT.EXIT_SIGINT); };
  process.once('SIGINT', stopSwarm);
  const createWorktree = createSwarmWorktreeBuilder(rootDir, work);
  const findRedCheck = (dir) => {
    for (const c of config.checks) {
      const { exit, tail } = runCheck(c.run, dir);
      if (exit !== 0) return `${c.id} is red: ${tail.slice(-SWARM_CONSTANT.TAIL_PREVIEW).join(' / ')}`;
    }
    return null;
  };
  const validateWork = createWorkValidator({ core, rootDir, head, suppressionRe, arch, legacy, runCheck, findRedCheck });

  try {
    const results = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await processSwarmTask(tasks[i], i, { names, commands, work, head, rootDir, createWorktree, validateWork });
      }
    }));
    const cost = results.reduce((sum, r) => sum + (r.cost ?? 0), 0);
    const integrated = applySwarmCommits({ accepted: results.filter((r) => r.commit), createWorktree, branch, work, head, rootDir, findRedCheck });
    for (const r of results) console.log(r.reason ? `✗ ${r.task.id} — ${r.reason}` : `✓ ${r.task.id} — ${r.name}`);
    console.log(`gate swarm: ${integrated}/${tasks.length} resolved${cost ? `, $${cost.toFixed(SWARM_CONSTANT.COST_DECIMALS)}` : ''}${integrated ? ` on ${branch} — review: git diff HEAD...${branch}` : ''}`);
    return integrated === tasks.length ? SWARM_CONSTANT.EXIT_PASS : SWARM_CONSTANT.EXIT_FAIL;
  } finally {
    process.off('SIGINT', stopSwarm);
    removeWork();
  }
}
