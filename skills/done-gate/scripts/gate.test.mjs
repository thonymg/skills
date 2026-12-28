import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { findViolations } from './architecture.mjs';
import { sendLines } from './usage.mjs';

function runCommand(cwd, command, ...args) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8' });
  return { exit: r.status, output: `${r.stdout}${r.stderr}` };
}

function createProject(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const setText = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  for (const [file, text] of Object.entries({ 'package.json': '{}\n', ...files })) setText(file, text);
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t.test'], ['config', 'user.name', 't'], ['add', '-A'], ['commit', '-qm', 'init']]) {
    assert.equal(runCommand(root, 'git', ...args).exit, 0);
  }
  return { root, setText };
}

test('the live line is printed only once the page answers', async (t) => {
  const { root } = createProject(t);
  const socket = path.join(root, 'sock');
  const statuses = [503, 503, 200];
  const asked = [];
  const server = http.createServer((request, response) => {
    asked.push(request.url);
    response.statusCode = statuses[asked.length - 1];
    response.end();
  });
  await new Promise((resolve) => { server.listen(socket, resolve); });
  t.after(() => server.close());
  const stream = new PassThrough();
  const printed = [];
  const line = `curl -s --unix-socket ${socket} http://shoulder/12-code/`;
  const isDone = new Promise((resolve) => {
    sendLines(stream, (text) => {
      printed.push({ text, calls: asked.length });
      if (text === line) resolve();
    });
  });
  stream.write(`${line}\nclick Allow\n`);
  await isDone;
  assert.deepEqual(printed, [{ text: 'click Allow', calls: 0 }, { text: line, calls: 3 }]);
  assert.deepEqual(asked, ['/12-code/page', '/12-code/page', '/12-code/page']);
});

test('sendLines bounds missing sockets by timeout instead of hanging', async (t) => {
  const { root } = createProject(t);
  const missingSocket = path.join(root, 'missing-sock');
  const stream = new PassThrough();
  const line = `curl -s --unix-socket ${missingSocket} http://shoulder/12-code/`;
  const printed = await new Promise((resolve) => {
    sendLines(stream, (text) => resolve(text), 120);
    stream.end(`${line}\n`);
  });
  assert.equal(printed, line);
});

test('architecture supports JSONC tsconfig, ignores commented imports, and detects Go folder cycles', (t) => {
  const project = createProject(t, {
    'tsconfig.base.json': ['{', '  // base comment', '  "compilerOptions": { "baseUrl": ".", "paths": { "@domain/*": ["src/domain/*"], } },', '}'].join('\n'),
    'tsconfig.json': '{ "extends": "./tsconfig.base.json" }\n',
    'src/domain/order.ts': ['// import "../ui/view";', 'export const countOrder = () => 1;', ''].join('\n'),
    'src/ui/view.ts': 'import { countOrder } from "@domain/order";\nexport const renderOrder = () => countOrder();\n',
  });
  const arch = {
    source: 'src/**',
    modules: {
      domain: { files: 'src/domain/**', uses: [], entry: 'src/domain/order.*' },
      ui: { files: 'src/ui/**', uses: ['domain'] },
    },
  };
  assert.deepEqual(findViolations(project.root, arch), []);

  const goProject = createProject(t, {
    'go.mod': 'module example.test/app\n\ngo 1.26\n',
    'internal/alpha/a.go': 'package alpha\nimport _ "example.test/app/internal/beta"\n',
    'internal/beta/b.go': 'package beta\nimport _ "example.test/app/internal/alpha"\n',
  });
  const goArch = {
    source: 'internal/**',
    modules: {
      alpha: { files: 'internal/alpha/**', uses: ['beta'] },
      beta: { files: 'internal/beta/**', uses: ['alpha'] },
    },
  };
  assert.equal(findViolations(goProject.root, goArch).some((v) => v.rule === 'cycle'), true);
});
