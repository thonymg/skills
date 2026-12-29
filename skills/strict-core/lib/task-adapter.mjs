import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CORE_CONSTANT, formatPosix } from './core-pure.mjs';
import { parseJsonFile, stopWithError } from './cli-adapter.mjs';
import { COMMENT_FIX, findAddedComments, formatComment } from './comments.mjs';

const DOCUMENT_RE = /\.(md|markdown|rst|adoc)$/i;

function buildReportMarkdown({ options, state, task, checks, waiversList, sections }) {
  const ok = checks.every((c) => c.ok);
  return [
    `# ${options.tool} report`, '',
    `- result: **${ok ? 'PASS' : 'FAIL'}**`,
    `- kind: ${task.kind} · baseline: \`${task.baseline.slice(0, CORE_CONSTANT.BASELINE_SHORT_LEN)}\` · resumes after the ${CORE_CONSTANT.MAX_PASSES}-pass limit: ${task.resumes ?? 0}`,
    `- scope: ${task.scope.map((g) => `\`${g}\``).join(' ')}`, '',
    '## Gates', '', '| gate | result | detail |', '|---|---|---|',
    ...checks.map((c) => `| ${c.name} | ${c.ok ? 'pass' : 'FAIL'} | ${c.detail.join('<br>').replace(/\|/g, '/')} |`), '',
    '## Steps', '', '| step | exit | command |', '|---|---|---|',
    ...Object.entries(state.steps).sort().map(([n, st]) => `| ${n} | ${st.exit} | \`${st.cmd.replace(/\|/g, '/')}\` |`), '',
    '## Waivers', '',
    ...(waiversList.length ? ['| rule | target | reason | validated |', '|---|---|---|---|', ...waiversList.map((x) => `| ${x.rule} | ${x.target} | ${x.reason} | ${x.validated ? 'oui' : 'non'} |`)] : ['none']), '',
    ...sections.flatMap((sec) => [`## ${sec.title}`, '', ...sec.lines, '']),
  ].join('\n');
}

function listCalibrationProblems({ options, ws, task, changed, isToolWritten }) {
  const problems = [];
  for (const file of changed) {
    const added = ws.listAddedFileLines(task, file);
    if (added.some((l) => options.suppressionRe.test(l)) && !ws.isWaived('suppression', file)) problems.push(`${file}: adds a lint/type suppression (needs a validated \`suppression\` waiver)`);
    if (options.loosen && options.loosen.files.test(file) && added.some((l) => options.loosen.re.test(l)) && !ws.isWaived('any', file)) problems.push(`${file}: adds \`any\` (needs a validated \`any\` waiver)`);
    if (options.protectedRe.test(file) && !isToolWritten(file) && !ws.isWaived('config', file)) problems.push(`${file}: protected config changed (needs a validated \`config\` waiver)`);
  }
  return problems;
}

function validateNamingCheck({ options, ws, task, changed, namableRe }) {
  const lint = ws.findSiblingSkill('naming-convention', 'linter/lint.sh');
  const namable = changed.filter((f) => namableRe.test(f) && fs.existsSync(path.join(ws.rootDir, f)));
  if (!lint) return { name: CORE_CONSTANT.NAMING_GATE, ok: false, detail: [`naming-convention skill not installed (${options.cli} doctor)`] };
  if (!namable.length) return { name: CORE_CONSTANT.NAMING_GATE, ok: true, detail: [] };
  const res = spawnSync('bash', [lint, ...namable, '--since', task.baseline, '--no-color'], { cwd: ws.rootDir, encoding: CORE_CONSTANT.ENCODING_UTF8 });
  const detail = res.status === 0 ? [] : (res.stdout + res.stderr).split('\n').filter((l) => /❌|✗|ERROR|error/i.test(l)).slice(0, CORE_CONSTANT.NAMING_PREVIEW_CAP);
  return { name: CORE_CONSTANT.NAMING_GATE, ok: res.status === 0, detail };
}

export function createTaskCommands(options, ws) {
  function executeStart(args, { requireEnv = true } = {}) {
    const kindAt = args.indexOf('--kind');
    const kind = kindAt >= 0 ? args.splice(kindAt, 2)[1] : 'feature';
    const scope = args.filter((a) => !a.startsWith('--'));
    const state = ws.loadState();
    if (args.includes('--resume')) {
      if (!state.task) ws.getOpenTask(state);
      state.task.open = true;
      state.task.resumes = (state.task.resumes ?? 0) + 1;
      state.verify.passes = 0;
      ws.saveState(state);
      console.log(`${options.cli}: task resumed (resume #${state.task.resumes}, recorded in the report).`);
      return CORE_CONSTANT.EXIT_PASS;
    }
    if (state.task?.open) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} start: a task is already open (scope ${state.task.scope.join(' ')}). Starting again would hide what it changed: finish it, or continue it with \`${options.cli} start --resume\`${options.isScopeAdvisory ? '' : `, or widen it with \`${options.cli} waive scope "<glob>" <reason>\``}. Only the user drops a task, by deleting ${formatPosix(ws.stateDir)}.`);
    if (!options.kinds.includes(kind)) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} start: --kind must be one of ${options.kinds.join(', ')}`);
    if (!scope.length) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} start: give the scope as globs, e.g. \`${options.cli} start "src/feature/**"\``);
    if (requireEnv && !fs.existsSync(path.join(ws.stateDir, 'env.json'))) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} start: run \`${options.cli} env\` first.`);
    if (!ws.isInsideGitTree()) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} start: not a git repository — the baseline needs git.`);
    const baseline = ws.runGitCommand(['stash', 'create'])?.trim() || ws.runGitCommand([CORE_CONSTANT.REV_PARSE, 'HEAD'])?.trim();
    if (!baseline) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} start: no commit to use as baseline (commit once first).`);
    const untracked = Object.fromEntries(ws.listUntracked().map((f) => [f, ws.calculateFileHash(f)]));
    ws.saveState({ ...ws.createInitialState(), task: { open: true, kind, scope, baseline, untracked, resumes: 0, isScopeAdvisory: args.includes('--scope-warns') } });
    console.log(`${options.cli}: task started — kind=${kind}, baseline=${baseline.slice(0, CORE_CONSTANT.BASELINE_SHORT_LEN)}, scope=${scope.join(' ')}`);
    return CORE_CONSTANT.EXIT_PASS;
  }

  function executeStep(args) {
    const sep = args.indexOf('--');
    const name = args[0];
    if (!name || sep < 0 || sep === args.length - 1) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} step: usage \`${options.cli} step <name> -- <cmd…>\` (names: test-first, suite, or any).`);
    const state = ws.loadState();
    const task = ws.getOpenTask(state);
    const [commandBin, ...rest] = args.slice(sep + 1);
    const res = spawnSync(commandBin, rest, { cwd: ws.rootDir, stdio: 'inherit' });
    const exit = res.status ?? CORE_CONSTANT.EXIT_FAIL;
    state.steps[name] = { exit, cmd: [commandBin, ...rest].join(' '), tree: ws.calculateScopeTreeHash(task) };
    ws.saveState(state);
    console.log(`${options.cli} step ${name}: exit ${exit} (recorded)`);
    return exit;
  }

  function executeWaive(args) {
    const [rule, target, ...reason] = args;
    if (!rule || !target || !reason.length) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} waive: usage \`${options.cli} waive <rule> <file|*> <reason…>\``);
    if (target === '*' && !(options.starWaivers ?? []).includes(rule)) stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} waive: \`*\` is only allowed for ${(options.starWaivers ?? []).join(' / ') || 'no rule'}.`);
    fs.mkdirSync(ws.stateDir, { recursive: true });
    if (!fs.existsSync(ws.waiversFile)) fs.writeFileSync(ws.waiversFile, '# Waivers — only the user may change `non` to `oui`\n\n| rule | target | reason | validated |\n|---|---|---|---|\n');
    fs.appendFileSync(ws.waiversFile, `| ${rule} | ${target} | ${reason.join(' ').replace(/\|/g, '/')} | non |\n`);
    console.log(`${options.cli}: waiver proposed (validated: non) in ${formatPosix(path.relative(process.cwd(), ws.waiversFile))}. Ask the user to review it and set \`oui\`.`);
    return CORE_CONSTANT.EXIT_PASS;
  }

  const approveWaivers = () => {
    if (fs.existsSync(ws.waiversFile)) fs.writeFileSync(ws.waiversFile, fs.readFileSync(ws.waiversFile, CORE_CONSTANT.ENCODING_UTF8).replace(/\| non \|$/gm, '| oui |'));
  };

  function recordVerify(state, perFile, ok) {
    Object.assign(state.verify.files, perFile);
    const fromHook = process.env.STRICT_HOOK === '1';
    if (!fromHook) state.verify.passes = ok ? 0 : state.verify.passes + 1;
    ws.saveState(state);
    if (!fromHook && !ok && state.verify.passes >= CORE_CONSTANT.MAX_PASSES) {
      console.error(`STOP: ${CORE_CONSTANT.MAX_PASSES} failing passes. Do not keep patching: ask the user (fix strategy, or a waiver they validate), then \`${options.cli} start --resume\`.`);
    }
    return state.verify.passes;
  }

  function buildCommonChecks(state, task, policy) {
    const checks = [];
    const addCheck = (name, ok, detail = []) => checks.push({ name, ok, detail });
    const changed = ws.listChangedFiles(task);
    const isToolWritten = policy.toolWritten ?? (() => false);

    const isScopeAdvisory = options.isScopeAdvisory || task.isScopeAdvisory;
    const outOfScope = changed.filter((f) => !ws.isInScope(task, f) && !isToolWritten(f) && !ws.isWaived('scope', f));
    addCheck('scope', isScopeAdvisory || outOfScope.length === 0, outOfScope.map((f) => `${f} changed outside the scope (${isScopeAdvisory ? 'not blocking: tell the user why' : `${options.cli} start globs, or a validated \`scope\` waiver`})`));

    const unverified = changed.filter((f) => policy.verifiable(f) && fs.existsSync(path.join(ws.rootDir, f)) && !isToolWritten(f))
      .filter((f) => state.verify.files[f]?.hash !== ws.calculateFileHash(f) || !state.verify.files[f]?.ok);
    addCheck('verified', unverified.length === 0, unverified.map((f) => `${f}: ${state.verify.files[f] ? (state.verify.files[f].ok ? 'edited after verify' : 'last verify failed') : 'never verified'} — run ${options.cli} verify ${f}`));

    const calib = listCalibrationProblems({ options, ws, task, changed, isToolWritten });
    addCheck('anti-calibration', calib.length === 0, calib);

    const comments = findAddedComments(ws.rootDir, task.baseline, changed.filter((f) => !isToolWritten(f) && !ws.isWaived('comments', f)));
    addCheck('comments', !comments.length, comments.length ? [...comments.slice(0, CORE_CONSTANT.COMMENT_PREVIEW_CAP).map(formatComment), ...(comments.length > CORE_CONSTANT.COMMENT_PREVIEW_CAP ? [`… ${comments.length - CORE_CONSTANT.COMMENT_PREVIEW_CAP} more`] : []), COMMENT_FIX] : []);

    const documents = changed.filter((f) => DOCUMENT_RE.test(f) && fs.existsSync(path.join(ws.rootDir, f)) && ws.runGitCommand(['cat-file', '-e', `${task.baseline}:./${f}`]) === null && !Object.hasOwn(task.untracked ?? {}, f) && !ws.isWaived('documents', f));
    addCheck('documents', !documents.length, documents.map((f) => `${f}: new since the task started — if you wrote it, move what matters into code or a test and delete it; if not, ask the user (a validated \`documents\` waiver)`));

    checks.push(validateNamingCheck({ options, ws, task, changed, namableRe: policy.namable }));

    const tree = ws.calculateScopeTreeHash(task);
    const validateStep = (name, okExits) => {
      const st = state.steps[name];
      if (!st) return `${name}: never run (${options.cli} step ${name} -- …)`;
      if (st.tree !== tree) return `${name}: run on an older version of the changes — run it again`;
      return okExits.includes(st.exit) ? null : `${name}: exit ${st.exit}`;
    };
    const stepProblems = [validateStep('suite', [CORE_CONSTANT.EXIT_PASS, CORE_CONSTANT.EXIT_SUITE_PREEXISTING])];
    if (['bug', 'feature'].includes(task.kind)) stepProblems.push(validateStep('test-first', [CORE_CONSTANT.EXIT_PASS]));
    addCheck('steps', stepProblems.every((x) => !x), stepProblems.filter(Boolean));
    return checks;
  }

  function finalizeReport(state, task, inputChecks, sections = []) {
    const waiversList = ws.loadWaivers();
    const pending = waiversList.filter((w) => !w.validated);
    const checks = [...inputChecks, { name: 'waivers', ok: pending.length === 0, detail: pending.map((w) => `${w.rule} ${w.target}: not validated by the user`) }];
    const ok = checks.every((c) => c.ok);
    const hasSuiteExitThree = state.steps.suite?.exit === CORE_CONSTANT.EXIT_SUITE_PREEXISTING;
    const reportPath = path.join(ws.stateDir, CORE_CONSTANT.REPORT_MD);
    fs.mkdirSync(ws.stateDir, { recursive: true });
    fs.writeFileSync(reportPath, buildReportMarkdown({ options, state, task, checks, waiversList, sections }));
    for (const c of checks) {
      console.log(`${c.ok ? '✓' : '✗'} ${c.name}`);
      for (const d of c.detail) console.log(`    ${d}`);
    }
    if (ok) {
      state.task.open = false;
      for (const name of [CORE_CONSTANT.REPORT_MD, CORE_CONSTANT.WAIVERS_MD, ...(options.taskDocuments ?? [])]) {
        fs.rmSync(path.join(ws.stateDir, name), { recursive: true, force: true });
      }
    }
    ws.saveState(state);
    console.log(`finish: ${ok ? (hasSuiteExitThree ? 'PASS with pre-existing suite failures (exit 3)' : 'PASS') : `FAIL — report: ${formatPosix(path.relative(process.cwd(), reportPath))}`}`);
    return ok ? (hasSuiteExitThree ? CORE_CONSTANT.EXIT_SUITE_PREEXISTING : CORE_CONSTANT.EXIT_PASS) : CORE_CONSTANT.EXIT_FAIL;
  }

  function executeHook(args, { script, matches }) {
    const input = parseJsonFile(0, {});
    const state = ws.loadState();
    if (!state.task?.open) return CORE_CONSTANT.EXIT_PASS;
    if (args[0] === 'post-tool-use') {
      const f = input.tool_input?.file_path;
      const relative = f ? ws.formatRelativePath(f) : '';
      if (!f || !relative || relative === '..' || relative.startsWith('../') || !matches(f) || !ws.isInScope(state.task, relative)) return CORE_CONSTANT.EXIT_PASS;
      const res = spawnSync(process.execPath, [script, 'verify', f, CORE_CONSTANT.PROJECT_OPT, ws.rootDir], { encoding: CORE_CONSTANT.ENCODING_UTF8, env: { ...process.env, STRICT_HOOK: '1' } });
      if (res.status !== 0) { process.stderr.write(res.stdout + res.stderr); return CORE_CONSTANT.EXIT_USAGE; }
      return CORE_CONSTANT.EXIT_PASS;
    }
    if (args[0] === 'stop') {
      if (input.stop_hook_active) return CORE_CONSTANT.EXIT_PASS;
      const res = spawnSync(process.execPath, [script, 'finish', CORE_CONSTANT.PROJECT_OPT, ws.rootDir], { encoding: CORE_CONSTANT.ENCODING_UTF8 });
      if (res.status !== 0 && res.status !== CORE_CONSTANT.EXIT_SUITE_PREEXISTING) {
        process.stderr.write(`${options.tool} task still open — finish fails:\n${res.stdout}`);
        return CORE_CONSTANT.EXIT_USAGE;
      }
      return CORE_CONSTANT.EXIT_PASS;
    }
    stopWithError(CORE_CONSTANT.EXIT_USAGE, `${options.cli} hook: post-tool-use | stop`);
    return CORE_CONSTANT.EXIT_USAGE;
  }

  return { executeStart, executeStep, executeWaive, approveWaivers, recordVerify, buildCommonChecks, finalizeReport, executeHook };
}
