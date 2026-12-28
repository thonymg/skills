import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { spawn, spawnSync } from 'node:child_process';
import { die, sha, sortKeys } from '../../strict-core/lib/core.mjs';

const STEP_MS = 5_000;
const START_MS = 60_000;
const QUIET_MS = 300;
const LOCAL_RE = /^(localhost|127\.0\.0\.1|\[::1\]|([\w-]+\.)+localhost)$/;
const STEP_KINDS = ['open', 'fill', 'click', 'see'];
const FILL_ROLES = ['textbox', 'searchbox', 'spinbutton', 'combobox', 'Date', 'DateTime', 'InputTime', 'slider', 'ColorWell'];
const CLICK_ROLES = ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'DisclosureTriangle'];
const CHROMES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

const isLocal = (url) => LOCAL_RE.test(new URL(url).hostname);
const isWeb = (url) => /^(https?|wss?):/.test(url);
const formatStep = (step) => { const [kind, value] = Object.entries(step)[0]; return `${kind} ${[value].flat().map((v) => `"${v}"`).join(' ')}`; };

export function validateUsage({ app, features = {} }) {
  const problems = [];
  if (!app) return Object.keys(features).length ? ['"features" needs an "app": {"start","url","files"}'] : [];
  for (const key of ['start', 'url', 'files']) if (!app[key]?.length) problems.push(`app.${key} is missing`);
  const url = String(app.url ?? '').replace(/\$\{?PORT\}?/, '80');
  if (!URL.canParse(url) || !isLocal(url)) problems.push(`app.url ${app.url}: only a local address is allowed (localhost, 127.0.0.1, [::1], *.localhost)`);
  for (const [id, { says, files, steps }] of Object.entries(features)) {
    if (!/^[\w-]+$/.test(id)) problems.push(`${id}: an id uses letters, digits, - and _`);
    if (!says || !files?.length || !steps?.length) { problems.push(`${id}: needs says, files and steps`); continue; }
    for (const step of steps) {
      const [[kind, value] = [], ...rest] = Object.entries(step);
      const isValid = kind === 'fill' ? Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string') : typeof value === 'string' && value;
      if (rest.length || !STEP_KINDS.includes(kind) || !isValid) problems.push(`${id}: bad step ${JSON.stringify(step)} — {"open":"/path"} {"fill":["name","text"]} {"click":"name"} {"see":"text"}`);
      else if (kind === 'open' && !/^\/(?!\/)/.test(value)) problems.push(`${id}: open takes a path of the app, not ${value}`);
    }
    if (!steps[0].open) problems.push(`${id}: the first step must be "open"`);
    if (!steps.at(-1).see) problems.push(`${id}: the last step must be "see", else the journey proves nothing`);
  }
  return problems;
}

function getFreePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

const hasAnswer = (url) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(STEP_MS) }).then(() => true, () => false);

const stopGroup = (child) => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };

async function startApp(app, root) {
  const port = await getFreePort();
  const url = app.url.replace(/\$\{?PORT\}?/, port);
  const env = { ...process.env, PORT: String(port) };
  if (await hasAnswer(url)) die(2, `gate use: ${url} already answers before the app starts — stop that server, or put $PORT in app.url`);
  const child = spawn('bash', ['-c', app.start], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const handleExit = () => process.exit(130);
  let isStopped = false;
  const stop = () => {
    if (isStopped) return;
    isStopped = true;
    process.off('exit', stop);
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, handleExit);
    stopGroup(child);
  };
  process.once('exit', stop);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, handleExit);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output = (output + d).slice(-2_000); });
  const end = Date.now() + START_MS;
  while (!(await hasAnswer(url))) {
    if (child.exitCode !== null || Date.now() > end) { stop(); die(2, `gate use: the app did not answer on ${url}\n${output}`); }
    await pause(100);
  }
  const reset = () => {
    if (!app.reset) return;
    const r = spawnSync('bash', ['-c', app.reset], { cwd: root, env, encoding: 'utf8' });
    if (r.status !== 0) die(2, `gate use: app.reset failed\n${r.stdout}${r.stderr}`);
  };
  return { url, reset, stop };
}

async function openSocket(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Chrome refused the connection')); });
  const waiting = new Map();
  const listeners = new Map();
  let id = 0;
  socket.onclose = () => { for (const { reject } of waiting.values()) reject(new Error('Chrome stopped')); };
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) return listeners.get(m.sessionId)?.(m.method, m.params);
    const { resolve, reject } = waiting.get(m.id);
    waiting.delete(m.id);
    return m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  };
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new Error('Chrome stopped')); return; }
    waiting.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const closeSocket = () => { try { socket.close(); } catch {} };
  return { send, listeners, closeSocket };
}

async function openChrome({ isVisible = false } = {}) {
  if (typeof WebSocket === 'undefined') die(2, 'gate use: needs Node 22 or later');
  const binary = [process.env.CHROME_PATH, ...CHROMES].find((f) => f && fs.existsSync(f));
  if (!binary) die(2, 'gate use: Chrome not found — install it or set CHROME_PATH');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-use-'));
  const child = spawn(binary, [...(isVisible ? [] : ['--headless=new']), '--enable-blink-features=ComputedAccessibilityInfo', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE *.localhost , EXCLUDE 127.0.0.1 , EXCLUDE ::1', '--window-size=1280,800', 'about:blank'], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let isClosed = false;
  let closeSocket = () => {};
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    process.off('exit', close);
    closeSocket();
    stopGroup(child);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  process.once('exit', close);
  let output = '';
  const address = await new Promise((resolve) => {
    const timer = setTimeout(resolve, 20_000);
    child.once('exit', () => resolve());
    child.stderr.on('data', (d) => { output += d; const m = output.match(/ws:\/\/\S+/); if (m) { clearTimeout(timer); resolve(m[0]); } });
  });
  if (!address) { close(); die(2, `gate use: Chrome did not start\n${output.slice(-600)}`); }
  let socketApi;
  try {
    socketApi = await openSocket(address);
  } catch (error) {
    close();
    throw error;
  }
  closeSocket = socketApi.closeSocket;
  return { ...socketApi, profile, child, close };
}

async function startSession(app, root, chromeOptions = {}) {
  const [serverResult, chromeResult] = await Promise.allSettled([startApp(app, root), openChrome(chromeOptions)]);
  if (serverResult.status === 'fulfilled' && chromeResult.status === 'fulfilled') {
    return { server: serverResult.value, chrome: chromeResult.value };
  }
  if (chromeResult.status === 'fulfilled') chromeResult.value.close();
  if (serverResult.status === 'fulfilled') serverResult.value.stop();
  throw serverResult.status === 'rejected' ? serverResult.reason : chromeResult.reason;
}

const PAGE_REACH = `function (x, y) { const top = this.getRootNode().elementFromPoint(x, y);
  return Boolean(top) && (this.contains(top) || top.contains(this) && top.tagName === 'LABEL'); }`;
const PAGE_FILL = `function (value) {
  const sendChange = () => { for (const type of ['input', 'change']) this.dispatchEvent(new Event(type, { bubbles: true })); return 'done'; };
  if (this.tagName === 'SELECT') {
    const option = [...this.options].find((o) => o.text.trim() === value);
    if (!option) return 'no option "' + value + '"';
    this.value = option.value; return sendChange();
  }
  if (value === '' || /^(date|time|month|week|datetime-local|color|range)$/.test(this.type)) {
    const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(this, value); return sendChange();
  }
  this.focus(); this.select?.(); return 'type'; }`;

async function openPage({ send: sendRaw, listeners }) {
  const { browserContextId } = await sendRaw('Target.createBrowserContext');
  const { targetId } = await sendRaw('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await sendRaw('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => sendRaw(method, params, sessionId);
  const errors = [];
  const blocked = new Set();
  const pending = new Set();
  let quietSince = Date.now();
  const removePending = ({ requestId }) => { pending.delete(requestId); quietSince = Date.now(); };
  const events = {
    'Runtime.exceptionThrown': ({ exceptionDetails: e }) => errors.push(`the page crashed: ${(e.exception?.description ?? e.text).split('\n')[0]}`),
    'Network.requestWillBeSent': ({ requestId, request, type }) => {
      if (isWeb(request.url) && !isLocal(request.url)) blocked.add(request.url);
      if (type !== 'EventSource') { pending.add(requestId); quietSince = Date.now(); }
    },
    'Network.responseReceived': ({ response }) => { if (response.status >= 500 && isLocal(response.url)) errors.push(`the server answered ${response.status} on ${response.url}`); },
    'Network.loadingFinished': removePending,
    'Network.loadingFailed': removePending,
    'Page.javascriptDialogOpening': () => send('Page.handleJavaScriptDialog', { accept: true }),
  };
  listeners.set(sessionId, (method, params) => events[method]?.(params));
  for (const domain of ['Page', 'Runtime', 'DOM', 'Accessibility', 'Network']) await send(`${domain}.enable`);

  const runInPage = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  const getText = async () => ((await runInPage('document.body?.innerText')) ?? '').replace(/\s+/g, ' ').trim();
  const isQuiet = async () => !pending.size && Date.now() - quietSince >= QUIET_MS && (await runInPage('document.readyState')) === 'complete';
  const load = async () => { const end = Date.now() + STEP_MS; while (Date.now() < end && !(await isQuiet().catch(() => false))) await pause(30); };

  async function retry(attempt) {
    const end = Date.now() + STEP_MS;
    let refusal;
    do {
      try { return await attempt(); } catch (error) { refusal = error; }
      await pause(50);
    } while (Date.now() < end);
    throw refusal;
  }

  const getCenter = async (backendNodeId) => {
    const { quads } = await send('DOM.getContentQuads', { backendNodeId });
    if (!quads.length) throw new Error('not visible');
    const [q] = quads;
    return { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 };
  };

  const findTarget = (name, roles) => retry(async () => {
    const { root } = await send('DOM.getDocument');
    const { nodes } = await send('Accessibility.queryAXTree', { backendNodeId: root.backendNodeId, accessibleName: name });
    const found = nodes.filter((n) => !n.ignored && roles.includes(n.role?.value));
    if (found.length !== 1) throw new Error(found.length ? `${found.length} elements have this name` : 'not found');
    if (found[0].properties?.some((p) => p.name === 'disabled' && p.value.value)) throw new Error('disabled');
    const { backendDOMNodeId: backendNodeId } = found[0];
    await send('DOM.scrollIntoViewIfNeeded', { backendNodeId });
    const before = await getCenter(backendNodeId);
    await pause(50);
    const point = await getCenter(backendNodeId);
    if (point.x !== before.x || point.y !== before.y) throw new Error('still moving');
    const { object: { objectId } } = await send('DOM.resolveNode', { backendNodeId });
    const run = async (functionDeclaration, ...values) => (await send('Runtime.callFunctionOn', { objectId, functionDeclaration, arguments: values.map((value) => ({ value })), returnByValue: true })).result.value;
    if (!(await run(PAGE_REACH, point.x, point.y))) throw new Error('covered by another element');
    return { point, run, role: found[0].role.value };
  });

  const runClick = async (name, roles = CLICK_ROLES) => {
    await load();
    const target = await findTarget(name, roles);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...target.point, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
    return target;
  };
  const play = {
    open: async (url) => { const { errorText } = await send('Page.navigate', { url }); if (errorText) throw new Error(errorText); await load(); },
    click: (name) => runClick(name),
    fill: async ([name, text]) => {
      const { run, role } = await runClick(name, FILL_ROLES);
      const state = await run(PAGE_FILL, text);
      if (state === 'type') await send('Input.insertText', { text });
      else if (state !== 'done') throw new Error(state);
      return { role, type: await run('function () { return this.type; }') };
    },
    see: (text) => retry(async () => { if (!(await getText()).includes(text.replace(/\s+/g, ' ').trim())) throw new Error('not on the page'); }),
  };

  async function listElements() {
    const { nodes } = await send('Accessibility.getFullAXTree');
    const roles = new Set(['heading', ...CLICK_ROLES, ...FILL_ROLES]);
    const lines = nodes.filter((n) => !n.ignored && roles.has(n.role?.value) && n.name?.value)
      .map((n) => `${n.role.value} "${n.name.value}"${n.properties?.some((p) => p.name === 'disabled' && p.value.value) ? ' (disabled)' : ''}`);
    return [...lines.slice(0, 40), ...(lines.length > 40 ? [`… ${lines.length - 40} more`] : []), `text: ${(await getText()).slice(0, 300)}`];
  }
  const saveScreenshot = async (file) => fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  return { play, load, errors, blocked, listElements, saveScreenshot, close: () => sendRaw('Target.disposeBrowserContext', { browserContextId }) };
}

async function runJourney(chrome, { url, id, steps, proofDir }) {
  const page = await openPage(chrome);
  const proofs = [];
  const targets = [];
  const save = async (name) => { const file = path.join(proofDir, `${id}-${name}.png`); await page.saveScreenshot(file); proofs.push(file); };
  let step;
  let failure = null;
  try {
    for (const [i, current] of steps.entries()) {
      step = `step ${i + 1} ${formatStep(current)}`;
      const [kind, value] = Object.entries(current)[0];
      const target = await page.play[kind](kind === 'open' ? new URL(value, url).href : value);
      targets.push({ role: target?.role, type: target?.type });
      if (kind === 'see') await save(i + 1);
    }
    await page.load();
  } catch (error) {
    failure = [`${step} — ${error.message}`, ...[...page.blocked].slice(0, 5).map((u) => `blocked, not local: ${u}`), ...(await page.listElements().catch(() => []))];
    await save('failed').catch(() => {});
  }
  const problems = [...(failure ? [failure[0]] : []), ...new Set(page.errors), ...(failure?.slice(1) ?? [])];
  await page.close();
  return { id, ok: !problems.length, problems, proofs, targets };
}

export async function runFeatures({ app, features }, ids, { root, proofDir }) {
  fs.mkdirSync(proofDir, { recursive: true });
  const { server, chrome } = await startSession(app, root);
  try {
    const results = [];
    for (const id of ids) {
      server.reset();
      results.push(await runJourney(chrome, { url: server.url, id, steps: features[id].steps, proofDir }));
    }
    return results;
  } finally {
    chrome.close();
    server.stop();
  }
}

export async function listPageElements(app, route, root) {
  const { server, chrome } = await startSession(app, root);
  try {
    server.reset();
    const page = await openPage(chrome);
    await page.play.open(new URL(route, server.url).href);
    return [...page.errors, ...(await page.listElements())];
  } finally {
    chrome.close();
    server.stop();
  }
}

const PAGE_RECORD = `
const CLICKS = ${JSON.stringify(CLICK_ROLES)};
const send = (step) => globalThis.sendGateStep(JSON.stringify(step));
const isField = (el) => el.matches('select, textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=image])');
let selected = '';
addEventListener('click', (event) => {
  let el = event.composedPath()[0];
  while (el && !(el instanceof Element && (CLICKS.includes(el.computedRole) || el.tagName === 'SUMMARY'))) el = el.parentNode ?? el.host;
  if (el && !isField(el) && el.computedName) send({ click: el.computedName });
}, true);
addEventListener('change', (event) => {
  const el = event.composedPath()[0];
  if (!isField(el) || el.type === 'file' || !el.computedName) return;
  send({ fill: [el.computedName, el.type === 'password' ? '<password>' : el.tagName === 'SELECT' ? el.selectedOptions[0]?.text.trim() ?? '' : el.value] });
}, true);
addEventListener('mouseup', () => {
  const text = String(getSelection()).replace(/\\s+/g, ' ').trim();
  if (text && text !== selected) send({ see: text });
  selected = text;
}, true);`;

function findShoulder() {
  const folders = [...(process.env.PATH ?? '').split(path.delimiter), path.join(process.env.HOME ?? os.homedir(), 'go/bin')];
  return folders.map((folder) => path.join(folder, 'shoulder')).find((file) => fs.existsSync(file))
    ?? die(2, 'gate use --live: shoulder is not installed — go install github.com/boldsoftware/shoulder@latest');
}

async function registerRecorder(chrome, { url, route, draftFile }) {
  const { targetInfos } = await chrome.send('Target.getTargets');
  const { targetId } = targetInfos.find((t) => t.type === 'page');
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => chrome.send(method, params, sessionId);
  const steps = [{ open: route }];
  const save = () => fs.writeFileSync(draftFile, `${JSON.stringify(steps, null, 2)}\n`);
  const addStep = (step) => {
    const last = steps.at(-1);
    if (step.fill && last.fill?.[0] === step.fill[0]) steps.pop();
    steps.push(step);
    save();
  };
  let isReady = false;
  const events = {
    'Runtime.bindingCalled': ({ name, payload }) => { if (name === 'sendGateStep') addStep(JSON.parse(payload)); },
    'Page.frameNavigated': async ({ frame }) => {
      if (frame.parentId || !isReady || new URL(frame.url).origin !== new URL(url).origin) return;
      const { currentIndex, entries } = await send('Page.getNavigationHistory');
      const { pathname, search, hash } = new URL(frame.url);
      if (entries[currentIndex].transitionType === 'typed') addStep({ open: pathname + search + hash });
    },
  };
  chrome.listeners.set(sessionId, (method, params) => events[method]?.(params));
  for (const domain of ['Page', 'Runtime']) await send(`${domain}.enable`);
  await send('Runtime.addBinding', { name: 'sendGateStep', executionContextName: 'gate' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_RECORD, worldName: 'gate' });
  await send('Page.navigate', { url: new URL(route, url).href });
  await pause(QUIET_MS);
  isReady = true;
  save();
}

const getPageStatus = (socketPath, url) => new Promise((resolve) => {
  http.get({ socketPath, path: new URL('page', url).pathname }, (response) => {
    response.resume();
    resolve(response.statusCode);
  }).on('error', (error) => resolve(error.code === 'ENOENT' || error.code === 'ECONNREFUSED' ? 503 : 0));
});

export function sendLines(stream, write, timeoutInMs = START_MS) {
  readline.createInterface({ input: stream }).on('line', async (line) => {
    const [, socket, url] = /--unix-socket (\S+) (http:\S+\/)/.exec(line) ?? [];
    const deadline = Date.now() + timeoutInMs;
    while (socket && Date.now() <= deadline && (await getPageStatus(socket.replace(/^~/, os.homedir()), url)) === 503) await pause(50);
    write(line);
  });
}

export async function openLive(app, route, { root, draftFile }) {
  const shoulder = findShoulder();
  fs.mkdirSync(path.dirname(draftFile), { recursive: true });
  const { server, chrome } = await startSession(app, root, { isVisible: !process.env.GATE_HEADLESS });
  let share = null;
  const stopShare = () => { try { share?.kill(); } catch {} };
  try {
    server.reset();
    await registerRecorder(chrome, { url: server.url, route, draftFile });
    console.log(`gate use: what is done in this window is written to ${path.relative(root, draftFile)}`);
    share = spawn(shoulder, ['browser', '-y', '-tabs', 'all', '-name', `gate-${process.pid}`], { cwd: root, env: { ...process.env, SHOULDER: '', SHOULDER_CHROME_DIR: chrome.profile }, stdio: ['inherit', process.stdout.isTTY ? 'inherit' : 'pipe', 'inherit'] });
    if (share.stdout) sendLines(share.stdout, console.log);
    process.once('exit', stopShare);
    await new Promise((resolve) => { for (const child of [share, chrome.child]) child.once('exit', resolve); });
    return 0;
  } finally {
    process.off('exit', stopShare);
    stopShare();
    chrome.close();
    server.stop();
  }
}

export const PLAYWRIGHT = { tests: 'e2e/journeys.e2e.ts', config: 'playwright.config.ts' };
const EMPTY_HASH = '0'.repeat(16);
const formatString = (text) => `'${JSON.stringify(text).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;

function formatPlaywrightStep(step, { role, type }) {
  const [kind, value] = Object.entries(step)[0];
  if (kind === 'open') return `await page.goto(${formatString(value)});`;
  if (kind === 'see') return `await expect(page.locator('body')).toContainText(${formatString(value)}, { useInnerText: true });`;
  const name = formatString([value].flat()[0]);
  const isAria = /^[a-z]+$/.test(role) && type !== 'password';
  const target = isAria ? `getByRole('${role}', { name: ${name}, exact: true })` : `${kind === 'fill' ? 'getByLabel' : 'getByText'}(${name}, { exact: true })`;
  if (kind === 'click') return `await page.${target}.click();`;
  return type === 'select-one' ? `await page.${target}.selectOption({ label: ${formatString(value[1])} });` : `await page.${target}.fill(${formatString(value[1])});`;
}

const calculatePlaywrightHash = (text, usage) => sha(`${JSON.stringify(sortKeys(usage))}\n${text}`);

export function isPlaywrightFresh(text, usage) {
  const hash = /journeys ([0-9a-f]{16})/.exec(text)?.[1];
  return Boolean(hash) && calculatePlaywrightHash(text.replace(hash, EMPTY_HASH), usage) === hash;
}

export function buildPlaywrightTests(usage, results) {
  const { app, features } = usage;
  const text = `${app.reset ? "import { execSync } from 'node:child_process';\n" : ''}import { expect, test } from '@playwright/test';

test.describe('journeys ${EMPTY_HASH}', () => {
  let problems: string[] = [];

  test.beforeEach(({ page }) => {
${app.reset ? `    execSync(${formatString(app.reset)}, { stdio: 'inherit' });\n` : ''}    problems = [];
    page.on('dialog', (dialog) => dialog.accept());
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 500) problems.push(\`\${response.status()} \${response.url()}\`);
    });
  });
  test.afterEach(() => expect(problems).toEqual([]));
${results.map(({ id, targets }) => `
  test(${formatString(`${id}: ${features[id].says}`)}, async ({ page }) => {
${features[id].steps.map((step, i) => `    ${formatPlaywrightStep(step, targets[i])}`).join('\n')}
  });
`).join('')}});
`;
  return text.replace(EMPTY_HASH, calculatePlaywrightHash(text, usage));
}

export function buildPlaywrightConfig(app) {
  const url = app.url.replace(/\$\{?PORT\}?/, '${PORT}');
  return `import { defineConfig } from '@playwright/test';

const PORT = process.env.PORT ?? '4173';
process.env.PORT = PORT;
const url = \`${url}\`;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  use: { baseURL: url, channel: 'chrome' },
  webServer: { command: ${formatString(app.start)}, url, reuseExistingServer: false },
});
`;
}
