import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WRONG = 'export const add = (a, b) => a - b;\n';
const RIGHT = 'export const add = (a, b) => a + b;\n';
const TOOLS = [
  { script: 'done-gate/scripts/gate.mjs', state: '.done-gate' },
  { script: 'svelte-strict/scripts/svs.mjs', state: '.svelte-strict' },
  { script: 'pocketbase-go/scripts/pbg.mjs', state: '.pocketbase-go' },
  { script: 'arch/scripts/arch.mjs', state: '.arch' },
];

function run(cwd, command, ...args) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8' });
  return { exit: r.status, output: `${r.stdout}${r.stderr}` };
}
const runGate = (cwd, ...args) => run(cwd, process.execPath, path.join(SKILLS, TOOLS[0].script), ...args);
const runFixRoot = (cwd, script, ...args) => run(cwd, 'bash', path.join(SKILLS, 'fix-root/scripts', script), ...args);

function createProject(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'core-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = {
    root,
    getText: (file) => fs.readFileSync(path.join(root, file), 'utf8'),
    setText: (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); },
  };
  for (const [file, text] of Object.entries({ 'src/add.js': WRONG, 'package.json': '{}\n', 'go.mod': 'module example.test/app\n', ...files })) project.setText(file, text);
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t.test'], ['config', 'user.name', 't'], ['add', '-A'], ['commit', '-qm', 'init']]) assert.equal(run(root, 'git', ...args).exit, 0);
  return project;
}

function createLedger(project) {
  fs.appendFileSync(path.join(project.root, '.git/info/exclude'), '.fix-root\n');
  project.setText('.fix-root/ledger', 'track | short\nrepro | false\nH1 | confirmed | src/add.js:1 | wrong operator | read\n');
}

test('files that were there before the task are not blamed on it', (t) => {
  const project = createProject(t);
  project.setText('notes.md', 'my own notes\n');
  project.setText('src/draft.js', '// my own draft\n');
  assert.equal(runGate(project.root, 'start', 'src/**').exit, 0);
  project.setText('src/add.js', RIGHT);
  assert.doesNotMatch(runGate(project.root, 'finish').output, /notes\.md|draft\.js/);
});

test('a file the task edits is in scope again, and never called created by it', (t) => {
  const project = createProject(t);
  project.setText('notes.md', 'my own notes\n');
  runGate(project.root, 'start', 'src/**');
  project.setText('notes.md', 'edited\n');
  const { output } = runGate(project.root, 'finish');
  assert.match(output, /notes\.md changed outside the scope/);
  assert.doesNotMatch(output, /notes\.md: (created|new)/);
});

test('a document the task creates is still refused', (t) => {
  const project = createProject(t);
  runGate(project.root, 'start', 'src/**');
  project.setText('plan.md', 'plan\n');
  assert.match(runGate(project.root, 'finish').output, /plan\.md: new since the task started/);
});

test('start accepts an untracked nested repository', (t) => {
  const project = createProject(t);
  project.setText('nested/a.js', RIGHT);
  for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'init']]) run(path.join(project.root, 'nested'), 'git', ...args);
  assert.equal(runGate(project.root, 'start', 'src/**').exit, 0);
});

for (const { script, state } of TOOLS) {
  test(`${script}: a second start cannot hide what is already changed`, (t) => {
    const project = createProject(t);
    project.setText(`${state}/env.json`, '{}\n');
    const runTool = (...args) => run(project.root, process.execPath, path.join(SKILLS, script), ...args);
    assert.equal(runTool('start', 'src/**').exit, 0);
    const before = project.getText(`${state}/state.json`);
    project.setText('src/add.js', RIGHT);
    const again = runTool('start', 'src/**');
    assert.equal(again.exit, 2, again.output);
    assert.match(again.output, /already open/);
    assert.equal(project.getText(`${state}/state.json`), before);
    assert.equal(runTool('start', '--resume').exit, 0);
  });
}

test('fix-root does not blame the fix for files that were there before the repro', (t) => {
  const project = createProject(t);
  project.setText('notes.md', 'my own notes\n');
  createLedger(project);
  runFixRoot(project.root, 'measure-repro.sh', '-n', '1', '--', 'false');
  project.setText('src/add.js', RIGHT);
  const { exit, output } = runFixRoot(project.root, 'check-ledger.sh', '--final');
  assert.equal(exit, 0, output);
  assert.equal(project.getText('notes.md'), 'my own notes\n');
});

test('fix-root still refuses a document created after the repro', (t) => {
  const project = createProject(t);
  createLedger(project);
  runFixRoot(project.root, 'measure-repro.sh', '-n', '1', '--', 'false');
  project.setText('src/add.js', RIGHT);
  project.setText('analysis.md', 'analysis\n');
  const { exit, output } = runFixRoot(project.root, 'check-ledger.sh', '--final');
  assert.equal(exit, 1);
  assert.match(output, /analysis\.md: document new since the repro/);
});

test('fix-root never asks to delete a file whose origin it does not know', (t) => {
  const project = createProject(t);
  project.setText('notes.md', 'my own notes\n');
  createLedger(project);
  project.setText('src/add.js', RIGHT);
  const { exit, output } = runFixRoot(project.root, 'check-ledger.sh', '--final');
  assert.equal(exit, 1);
  assert.doesNotMatch(output, /delete it|created by/);
  assert.match(output, /notes\.md: .*ask the user/);
});

test('verify-test-first says when the fix is left in the stash', (t) => {
  const project = createProject(t);
  project.setText('src/add.js', RIGHT);
  const { exit, output } = runFixRoot(project.root, 'verify-test-first.sh', 'echo "//" >> src/add.js; true', '--', 'src/add.js');
  assert.equal(exit, 2, output);
  assert.match(output, /STILL IN THE STASH/);
});

test('verify-suite says when an interruption leaves the fix in the stash', (t) => {
  const project = createProject(t);
  project.setText('src/add.js', RIGHT);
  const { output } = runFixRoot(project.root, 'verify-suite.sh', 'echo "//" >> src/add.js; kill -TERM $$', '--', 'src/add.js');
  assert.match(output, /STILL IN THE STASH/);
});

test('verify-test-first restores the fix when nothing touched it', (t) => {
  const project = createProject(t);
  project.setText('src/add.js', RIGHT);
  assert.equal(runFixRoot(project.root, 'verify-test-first.sh', 'true', '--', 'src/add.js').exit, 1);
  assert.equal(project.getText('src/add.js'), RIGHT);
});

test('every skill carries the same honesty rule', () => {
  const rules = fs.readdirSync(SKILLS).filter((name) => fs.existsSync(path.join(SKILLS, name, 'SKILL.md'))).map((name) => {
    const sections = fs.readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8').split(/^(?=## )/m);
    return { name, rule: sections.find((section) => section.startsWith('## Never lie, never guess\n'))?.trim() };
  });
  const expected = rules.find(({ name }) => name === 'strict-core').rule;
  assert.match(expected ?? '', /NEVER lie/);
  assert.deepEqual(rules.filter(({ rule }) => rule !== expected).map(({ name }) => name), []);
});

const CHECK = { id: 'C1', says: 'two numbers are added', run: 'bash test/add.sh', files: ['test/add.sh'] };
const ADD_TEST = "test -f src/add.js\ngrep -q 'a + b' src/add.js\n";

function createGateProject(t, files = {}) {
  const suite = { checks: [{ id: 'suite', says: 'the tests pass', run: 'true', files: [] }] };
  return createProject(t, { '.gitignore': '.done-gate\n', 'done-gate.json': JSON.stringify(suite), ...files });
}
function setChecklist(project, checks, files = { 'test/add.sh': ADD_TEST }) {
  for (const [file, text] of Object.entries(files)) project.setText(file, text);
  project.setText('.done-gate/checks.json', JSON.stringify({ checks }));
}
const setProduct = (project) => { for (const name of ['add', 'add-order', 'add-item']) project.setText(`src/${name}.js`, RIGHT); };
const TERMINAL = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0: os.execv(sys.argv[2], sys.argv[2:])
shown = b''
answer = sys.argv[1].encode()
while True:
    try: chunk = os.read(fd, 4096)
    except OSError: break
    if not chunk: break
    shown += chunk
    if answer and b'(oui/non)?' in shown: os.write(fd, answer); answer = b''
sys.stdout.write(shown.decode())
sys.exit(os.waitpid(pid, 0)[1] >> 8)`;
const runTerminal = (cwd, answer, ...args) => spawnSync('python3', ['-c', TERMINAL, answer, process.execPath, path.join(SKILLS, TOOLS[0].script), ...args], { cwd, encoding: 'utf8', timeout: 30_000 });

test('a proven checklist needs no approval, a missing architecture and an extra file only warn', (t) => {
  const project = createGateProject(t);
  runGate(project.root, 'start', 'src/**', 'test/**');
  setChecklist(project, [CHECK]);
  assert.equal(runGate(project.root, 'lock').exit, 0);
  setProduct(project);
  project.setText('tools/add.js', RIGHT);
  const { exit, output } = runGate(project.root, 'finish');
  assert.equal(exit, 0, output);
  assert.match(output, /tools\/add\.js changed outside the scope/);
  assert.match(output, /✓ architecture\n.*no architecture declared/);
  assert.match(output, /C1: two numbers are added/);
});

test('an irreversible line still waits for the user', (t) => {
  const project = createGateProject(t);
  runGate(project.root, 'start', 'src/**');
  project.setText('src/add.js', "import fs from 'node:fs';\nfs.rmSync('orders');\n");
  const { exit, output } = runGate(project.root, 'finish');
  assert.equal(exit, 1);
  assert.match(output, /✗ irreversible/);
  assert.match(runGate(project.root, 'status').output, /waiting for the user[\s\S]*rmSync[\s\S]*approve/);
});

test('checks can be added after the lock, never weakened', (t) => {
  const project = createGateProject(t);
  const second = { ...CHECK, id: 'C2', says: 'a second file adds too', run: 'bash test/order.sh', files: ['test/order.sh'] };
  const files = { 'test/add.sh': ADD_TEST, 'test/order.sh': 'grep -q "a + b" src/add-order.js\n' };
  runGate(project.root, 'start', 'src/**', 'test/**');
  setChecklist(project, [CHECK]);
  runGate(project.root, 'lock');
  setProduct(project);
  setChecklist(project, [CHECK, second], files);
  assert.match(runGate(project.root, 'finish').output, /changed after `lock`/);
  const added = runGate(project.root, 'lock');
  assert.equal(added.exit, 0, added.output);
  assert.equal(runGate(project.root, 'finish').exit, 0);

  const other = createGateProject(t);
  runGate(other.root, 'start', 'src/**', 'test/**');
  setChecklist(other, [CHECK, second], files);
  runGate(other.root, 'lock');
  setProduct(other);
  const getRefusal = (checks, changes) => { setChecklist(other, checks, { ...files, ...changes }); const { exit, output } = runGate(other.root, 'lock'); assert.equal(exit, 1, output); return output; };
  assert.match(getRefusal([second], {}), /C1 was removed/);
  assert.match(getRefusal([{ ...CHECK, run: 'true' }, second], {}), /C1 was edited/);
  assert.match(getRefusal([CHECK, second], { 'test/add.sh': 'test -f src/add.js\n' }), /C1: lines of test\/add\.sh/);
  assert.match(getRefusal([CHECK, second], { 'test/add.sh': `exit 0\n${ADD_TEST}` }), /already green C1/);
});

test('a first checklist written after the code is proven red without that code', (t) => {
  const project = createGateProject(t);
  runGate(project.root, 'start', 'src/**', 'test/**');
  setProduct(project);
  setChecklist(project, [{ ...CHECK, run: 'test -f test/add.sh' }]);
  assert.match(runGate(project.root, 'lock').output, /already green C1/);
  setChecklist(project, [CHECK]);
  const { exit, output } = runGate(project.root, 'lock');
  assert.equal(exit, 0, output);
  assert.equal(runGate(project.root, 'finish').exit, 0);
});

test('start registers the project checks that pass, and says which it left out', (t) => {
  const scripts = { test: 'node -e 0', typecheck: 'node -e "process.exit(1)"', build: 'touch built && npm publish' };
  const project = createProject(t, { '.gitignore': '.done-gate\n', 'package.json': JSON.stringify({ scripts }) });
  const { exit, output } = runGate(project.root, 'start', 'src/**');
  assert.equal(exit, 0, output);
  assert.deepEqual(JSON.parse(project.getText('done-gate.json')).checks.map(({ id, run: command }) => [id, command]), [['suite', 'npm run test']]);
  assert.match(output, /types.*exit 1/);
  assert.match(output, /build.*not run/);
  assert.equal(fs.existsSync(path.join(project.root, 'built')), false);
  project.setText('src/add.js', RIGHT);
  assert.equal(runGate(project.root, 'finish').exit, 0);
});

test('a build alone never stands in for the tests, and a risky pretest is not run', (t) => {
  const scripts = { test: 'node -e 0', pretest: 'npm run clean-orders', 'clean-orders': 'touch wiped # reset', build: 'node -e 0' };
  const project = createProject(t, { '.gitignore': '.done-gate\n', 'package.json': JSON.stringify({ scripts }) });
  const { output } = runGate(project.root, 'start', 'src/**');
  assert.equal(fs.existsSync(path.join(project.root, 'wiped')), false);
  assert.equal(fs.existsSync(path.join(project.root, 'done-gate.json')), false);
  assert.match(output, /suite not run/);
  assert.match(output, /gate require build "the project builds" -- npm run build/);
  project.setText('src/add.js', RIGHT);
  assert.match(runGate(project.root, 'finish').output, /✗ permanent\n.*no permanent check/);
});

test('start drafts the architecture from the real imports, only the user adopts it', (t) => {
  const files = { 'src/domain/order.js': RIGHT, 'src/ui/order.js': "import { add } from '../domain/order.js';\nadd(1, 2);\n", 'src/main.js': "import './ui/order.js';\n" };
  const project = createGateProject(t, files);
  fs.rmSync(path.join(project.root, 'src/add.js'));
  const { output } = runGate(project.root, 'start', 'src/**');
  assert.match(output, /approve architecture/);
  const draft = JSON.parse(project.getText('.done-gate/architecture.json'));
  assert.deepEqual(draft, { source: ['src/**'], modules: { domain: { files: 'src/domain/**', uses: [] }, src: { files: 'src/*', uses: ['ui'] }, ui: { files: 'src/ui/**', uses: ['domain'] } } });
  assert.equal(runGate(project.root, 'approve', 'architecture').exit, 2);
  assert.equal(JSON.parse(project.getText('done-gate.json')).architecture, undefined);
  assert.equal(runTerminal(project.root, 'non\n', 'approve', 'architecture').status, 1);
  const adopted = runTerminal(project.root, 'oui\n', 'approve', 'architecture');
  assert.equal(adopted.status, 0, adopted.stdout + adopted.stderr);
  assert.deepEqual(JSON.parse(project.getText('done-gate.json')).architecture, draft);
  assert.equal(runGate(project.root, 'arch').exit, 0);
  project.setText('src/domain/order.js', "import '../ui/order.js';\n");
  assert.match(runGate(project.root, 'finish').output, /✗ architecture\n[\s\S]*domain must not import ui/);
});

test('status tells where the task stands and what comes next', (t) => {
  const project = createGateProject(t);
  assert.match(runGate(project.root, 'status').output, /no open task[\s\S]*gate start/);
  runGate(project.root, 'start', 'src/**');
  assert.match(runGate(project.root, 'status').output, /scope +src\/\*\*[\s\S]*next: .*gate finish/);
  setProduct(project);
  assert.match(runGate(project.root, 'status').output, /src\/add-order\.js[\s\S]*next: .*gate lock/);
  const again = runGate(project.root, 'start', 'src/**');
  assert.equal(again.exit, 2);
  assert.match(again.output, /src\/add-order\.js[\s\S]*already open/);
});

function createSpecialist(t) {
  const skills = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'core-skills-')));
  t.after(() => fs.rmSync(skills, { recursive: true, force: true }));
  for (const name of ['done-gate', 'strict-core', 'naming-convention']) fs.cpSync(path.join(SKILLS, name), path.join(skills, name), { recursive: true });
  fs.mkdirSync(path.join(skills, 'svelte-strict/scripts'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'svelte-strict/scripts/svs.mjs'), `import fs from 'node:fs';
const args = process.argv.slice(2);
const root = args[args.indexOf('--project') + 1];
fs.mkdirSync(root + '/.svelte-strict', { recursive: true });
fs.writeFileSync(root + '/.svelte-strict/.gitignore', '*');
fs.appendFileSync(root + '/.svelte-strict/calls', args.slice(0, -2).join(' ') + '\\n');
const exit = args[0] === 'finish' && fs.existsSync(root + '/.svelte-strict/red') ? 1 : 0;
const state = fs.existsSync(root + '/.svelte-strict/state.json') ? JSON.parse(fs.readFileSync(root + '/.svelte-strict/state.json', 'utf8')) : {};
if (args[0] === 'finish') fs.writeFileSync(root + '/.svelte-strict/baseline', state.task.baseline ?? '');
fs.writeFileSync(root + '/.svelte-strict/state.json', JSON.stringify({ task: { ...state.task, open: args[0] === 'start' || exit === 1 } }));
if (exit) console.log('✓ scope\\n✗ svelte-check\\n    src/Card.svelte: wrong type');
process.exit(exit);
`);
  return (cwd, ...args) => run(cwd, process.execPath, path.join(skills, 'done-gate/scripts/gate.mjs'), ...args);
}

test('a Svelte task runs svelte-strict inside, with one finish for both', (t) => {
  const runTool = createSpecialist(t);
  const project = createGateProject(t, { 'web/package.json': '{"devDependencies":{"svelte":"5.0.0"}}', 'web/src/Card.svelte': '<p>card</p>\n' });
  const getCalls = () => project.getText('web/.svelte-strict/calls').trim().split('\n');
  assert.equal(runTool(project.root, 'start', 'web/src/**', '--kind', 'ui').exit, 0);
  assert.deepEqual(getCalls(), ['start src/** --scope-warns --kind ui --files src/Card.svelte']);
  project.setText('web/src/add.js', RIGHT);

  project.setText('done-gate.json', JSON.stringify({ checks: [{ id: 'suite', says: 'the tests pass', run: 'false', files: [] }] }));
  assert.match(runTool(project.root, 'finish').output, /✗ svelte-strict\n.*not run yet/);
  assert.equal(getCalls().length, 1);

  run(project.root, 'git', 'checkout', '--', 'done-gate.json');
  project.setText('web/.svelte-strict/red', '');
  assert.match(runTool(project.root, 'finish').output, /src\/Card\.svelte: wrong type/);
  fs.rmSync(path.join(project.root, 'web/.svelte-strict/red'));
  const { exit, output } = runTool(project.root, 'finish');
  assert.equal(exit, 0, output);
  assert.match(output, /✓ svelte-strict/);
  assert.deepEqual(getCalls().slice(1), ['finish --inside-gate', 'finish --inside-gate']);
});

test('a Svelte file added along the way brings svelte-strict in, from the same baseline', (t) => {
  const runTool = createSpecialist(t);
  const project = createGateProject(t, { 'web/package.json': '{"devDependencies":{"svelte":"5.0.0"}}' });
  runTool(project.root, 'start', 'src/**');
  assert.equal(fs.existsSync(path.join(project.root, 'web/.svelte-strict')), false);
  project.setText('web/src/Card.svelte', '<p>card</p>\n');
  runTool(project.root, 'finish');
  const { task } = JSON.parse(project.getText('.done-gate/state.json'));
  const calls = project.getText('web/.svelte-strict/calls').trim().split('\n');
  assert.deepEqual(calls, ['start ** --scope-warns --kind feature --files src/Card.svelte', 'finish --inside-gate']);
  assert.equal(project.getText('web/.svelte-strict/baseline'), task.baseline);
});

test('a tool run in a sub-folder reads its own files, now and at the baseline', (t) => {
  const project = createProject(t, { 'web/package.json': '{}', 'web/src/add.js': WRONG, 'web/README.md': 'web\n' });
  project.setText('web/src/add.js', RIGHT);
  project.setText('web/README.md', 'web app\n');
  project.setText('web/src/new.js', RIGHT);
  const script = `import fs from 'node:fs';
import { createCore } from ${JSON.stringify(path.join(SKILLS, 'strict-core/lib/core.mjs'))};
const core = createCore({ cli: 'x', tool: 'x', stateDirName: '.x', rootMarker: 'package.json', skillDir: ${JSON.stringify(path.join(SKILLS, 'done-gate'))}, kinds: [], suppressionRe: /none/, protectedRe: /none/ });
const task = { baseline: 'HEAD', scope: ['**'] };
const documents = core.commonChecks(core.loadState(), task, { verifiable: () => false, namable: /none/ }).find((c) => c.name === 'documents');
console.log(JSON.stringify({ changed: core.changedFiles(task), before: core.withBaselineWorktree(task, (dir) => fs.readFileSync(dir + '/src/add.js', 'utf8')), documents: documents.detail }));`;
  const { output } = run(path.join(project.root, 'web'), process.execPath, '--input-type=module', '-e', script);
  assert.deepEqual(JSON.parse(output), { changed: ['README.md', 'src/add.js', 'src/new.js'], before: WRONG, documents: [] });
});

test('a task without Svelte files stays with done-gate alone', (t) => {
  const runTool = createSpecialist(t);
  const project = createGateProject(t, { 'package.json': '{"devDependencies":{"svelte":"5.0.0"}}', 'web/Card.svelte': '<p>card</p>\n' });
  assert.equal(runTool(project.root, 'start', 'src/**').exit, 0);
  assert.equal(fs.existsSync(path.join(project.root, '.svelte-strict')), false);
});

test('newFindings returns only excess occurrences and globRe supports brace alternatives', async () => {
  const { createCore, globRe } = await import('./core.mjs');
  const core = createCore({ cli: 'x', tool: 'x', stateDirName: '.x', rootMarker: '.git', skillDir: SKILLS, kinds: ['task'], suppressionRe: /none/, protectedRe: /none/ });
  const before = [{ rule: 'r1', line: 1 }, { rule: 'r1', line: 5 }];
  const now = [{ rule: 'r1', line: 1 }, { rule: 'r1', line: 5 }, { rule: 'r1', line: 9 }];
  assert.deepEqual(core.newFindings(now, before, (f) => f.rule), [{ rule: 'r1', line: 9 }]);
  assert.equal(globRe('src/**/*.{ts,svelte}').test('src/ui/Card.svelte'), true);
  assert.equal(globRe('src/**/*.{ts,svelte}').test('src/ui/card.ts'), true);
  assert.equal(globRe('src/**/*.{ts,svelte}').test('src/ui/card.css'), false);
  assert.equal(globRe('src/{unclosed.ts').test('src/{unclosed.ts'), true);
});

test('--project without a path exits 2 cleanly', (t) => {
  const project = createProject(t);
  const res = runGate(project.root, 'status', '--project');
  assert.equal(res.exit, 2);
  assert.match(res.output, /--project needs a path/);
});

test('comments lexer handles Rust lifetimes, JS control-flow regexes, and Perl substitutions', async () => {
  const { findComments } = await import('./comments.mjs');
  assert.equal(findComments('a.rs', ["struct Holder<'a> { // rust comment", "  ch: char,", '}'].join('\n')).length, 1);
  assert.equal(findComments('a.rs', 'const RAW: &str = r#"// not a comment"#;\n').length, 0);
  assert.equal(findComments('a.js', 'if (ok) /"/.test(s); // js comment\n').length, 1);
  assert.equal(findComments('a.js', 'const ratio = (a + b) / c; // division comment\n').length, 1);
  assert.equal(findComments('a.pl', '$code =~ s/"(?:[^"\\\\]|\\\\.)*"|`[^`]*`/""/g; # perl comment\n').length, 1);
  assert.equal(findComments('a.pl', '$x =~ m/#notacomment/;\n').length, 0);
});

test('naming-convention --since does not mask a new violation across files sharing a basename', (t) => {
  const project = createProject(t, {
    'src/alpha/index.ts': 'export function badThing() { return 1; }\n',
    'src/beta/index.ts': 'export function getOrder() { return 2; }\n',
  });
  project.setText('src/alpha/index.ts', 'export function getUser() { return 1; }\n');
  project.setText('src/beta/index.ts', 'export function badThing() { return 2; }\n');
  const res = run(project.root, 'bash', path.join(SKILLS, 'naming-convention/linter/lint.sh'), '.', '--since', 'HEAD', '--no-color');
  assert.equal(res.exit, 1);
  assert.match(res.output, /src\/beta\/index\.ts.*badThing/);
});

test('fix-root handles no-newline files and pre-existing dirty tracked edits', (t) => {
  const project = createProject(t);
  fs.writeFileSync(path.join(project.root, 'src/no-nl.js'), 'export const broken = 1;');
  run(project.root, 'git', 'add', 'src/no-nl.js');
  run(project.root, 'git', 'commit', '-qm', 'add no-nl');
  project.setText('src/add.js', '// pre-existing uncommitted comment\nexport const add = (a, b) => a - b;\n');
  fs.appendFileSync(path.join(project.root, '.git/info/exclude'), '.fix-root\n');
  project.setText('.fix-root/ledger', 'track | short\nrepro | false\nH1 | confirmed | src/no-nl.js:1 | wrong value | read\n');
  runFixRoot(project.root, 'measure-repro.sh', '-n', '1', '--', 'false');
  fs.writeFileSync(path.join(project.root, 'src/no-nl.js'), 'export const broken = 2;');
  const res = runFixRoot(project.root, 'check-ledger.sh', '--final');
  assert.equal(res.exit, 0, res.output);
});

test('every skill script and code file contains zero comments', async () => {
  const { findComments } = await import('./comments.mjs');
  const targets = [
    'strict-core/lib/core.mjs', 'strict-core/lib/comments.mjs', 'strict-core/lib/core.test.mjs',
    'arch/scripts/arch.mjs', 'arch/scripts/project-adapter.mjs', 'arch/scripts/rules.mjs', 'arch/scripts/lexer.mjs', 'arch/scripts/function-scanner.mjs', 'arch/scripts/scanner.mjs', 'arch/scripts/type-scanner.mjs', 'arch/scripts/analyzer.mjs',
    'done-gate/scripts/gate.mjs', 'done-gate/scripts/gate.test.mjs', 'done-gate/scripts/architecture.mjs', 'done-gate/scripts/usage.mjs', 'done-gate/scripts/swarm.mjs', 'done-gate/scripts/project.mjs',
    'fix-root/scripts/bisect-run.sh', 'fix-root/scripts/check-ledger.sh', 'fix-root/scripts/measure-repro.sh', 'fix-root/scripts/verify-suite.sh', 'fix-root/scripts/verify-test-first.sh',
    'svelte-strict/scripts/svs.mjs', 'svelte-strict/tooling/engine.mjs', 'svelte-strict/tooling/plugin/index.js', 'svelte-strict/tooling/plugin/util.js', 'svelte-strict/tooling/plugin/rules.test.mjs',
    'pocketbase-go/scripts/pbg.mjs', 'pocketbase-go/tooling/pbcheck/main.go', 'pocketbase-go/tooling/pbcheck/checks/checks.go', 'pocketbase-go/tooling/pbcheck/checks/checks_test.go',
    'naming-convention/linter/lint.sh', 'naming-convention/linter/nc-lint.pl',
    'shoulder/record.js',
  ];
  const found = targets.flatMap((file) => findComments(file, fs.readFileSync(path.join(SKILLS, file), 'utf8')));
  assert.deepEqual(found, []);
});

test('hook reads fd 0 in sandbox and resolves symlinked macOS paths, and late specialist fails closed', (t) => {
  const skills = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'core-skills-fail-')));
  t.after(() => fs.rmSync(skills, { recursive: true, force: true }));
  for (const name of ['done-gate', 'strict-core', 'naming-convention']) fs.cpSync(path.join(SKILLS, name), path.join(skills, name), { recursive: true });
  fs.mkdirSync(path.join(skills, 'svelte-strict/scripts'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'svelte-strict/scripts/svs.mjs'), 'process.exit(2);\n');
  const project = createGateProject(t, { 'web/package.json': '{"devDependencies":{"svelte":"5.0.0"}}' });
  run(project.root, process.execPath, path.join(skills, 'done-gate/scripts/gate.mjs'), 'start', 'src/**');
  project.setText('web/src/Card.svelte', '<p>card</p>\n');
  const finishRes = run(project.root, process.execPath, path.join(skills, 'done-gate/scripts/gate.mjs'), 'finish');
  assert.equal(finishRes.exit, 1);
  assert.match(finishRes.output, /✗ svelte-strict/);

  const hookProject = createGateProject(t);
  runGate(hookProject.root, 'start', 'src/**');
  hookProject.setText('src/add.js', '// forbidden comment\nexport const add = (a, b) => a + b;\n');
  const stopRes = spawnSync(process.execPath, [path.join(SKILLS, 'done-gate/scripts/gate.mjs'), 'hook', 'stop', '--project', hookProject.root], {
    cwd: hookProject.root, input: '{"stop_hook_active":false}', encoding: 'utf8',
  });
  assert.equal(stopRes.status, 2);

  const linkDir = path.join(os.tmpdir(), `core-link-${process.pid}-${Date.now()}`);
  fs.symlinkSync(hookProject.root, linkDir);
  t.after(() => fs.rmSync(linkDir, { force: true }));
  const relOut = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createCore } from ${JSON.stringify(path.join(SKILLS, 'strict-core/lib/core.mjs'))};
    const c = createCore({ cli: 'x', tool: 'x', stateDirName: '.x', rootMarker: '.git', skillDir: ${JSON.stringify(SKILLS)}, kinds: ['task'], suppressionRe: /none/, protectedRe: /none/ });
    console.log(c.rel(${JSON.stringify(path.join(linkDir, 'src/add.js'))}));
  `, '--', 'run', '--project', hookProject.root], { encoding: 'utf8' });
  assert.equal(relOut.stdout.trim(), 'src/add.js');
});

test('naming-convention --since supports relative parent and sibling directories and --json on clean diff', (t) => {
  const project = createProject(t, {
    'src/alpha/index.ts': 'export function getOrder() { return 1; }\n',
    'src/beta/index.ts': 'export function getUser() { return 2; }\n',
  });
  const cleanJson = run(path.join(project.root, 'src/alpha'), 'bash', path.join(SKILLS, 'naming-convention/linter/lint.sh'), '../beta', '--since', 'HEAD', '--json');
  assert.equal(cleanJson.exit, 0);
  assert.equal(JSON.parse(cleanJson.output).errors, 0);

  project.setText('src/beta/index.ts', 'export function badThing() { return 2; }\n');
  const parentRes = run(path.join(project.root, 'src/alpha'), 'bash', path.join(SKILLS, 'naming-convention/linter/lint.sh'), '..', '--since', 'HEAD', '--json');
  assert.equal(parentRes.exit, 1);
  assert.equal(JSON.parse(parentRes.output).errors, 2);
});
