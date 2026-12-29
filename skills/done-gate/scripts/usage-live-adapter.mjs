import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { die } from '../../strict-core/lib/core.mjs';
import { CLICK_ROLES, USAGE_CONSTANT } from './usage-playwright.mjs';
import { getNowMs, startSession } from './usage-session-adapter.mjs';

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
    ?? die(USAGE_CONSTANT.EXIT_USAGE, 'gate use --live: shoulder is not installed — go install github.com/boldsoftware/shoulder@latest');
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
  await pause(USAGE_CONSTANT.QUIET_MS);
  isReady = true;
  save();
}

const getPageStatus = (socketPath, url) => new Promise((resolve) => {
  http.get({ socketPath, path: new URL('page', url).pathname }, (response) => {
    response.resume();
    resolve(response.statusCode);
  }).on('error', (error) => resolve(error.code === 'ENOENT' || error.code === 'ECONNREFUSED' ? USAGE_CONSTANT.HTTP_UNAVAILABLE : 0));
});

export function sendLines(stream, write, timeoutInMs = USAGE_CONSTANT.START_MS) {
  readline.createInterface({ input: stream }).on('line', async (line) => {
    const [, socket, url] = /--unix-socket (\S+) (http:\S+\/)/.exec(line) ?? [];
    const deadline = getNowMs() + timeoutInMs;
    while (socket && getNowMs() <= deadline && (await getPageStatus(socket.replace(/^~/, os.homedir()), url)) === USAGE_CONSTANT.HTTP_UNAVAILABLE) await pause(USAGE_CONSTANT.POLL_RETRY_MS);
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
    share = spawn(shoulder, ['browser', '-y', '-tabs', 'all', '-name', `gate-${process.pid}`], { cwd: root, env: { ...process.env, SHOULDER: '', SHOULDER_CHROME_DIR: chrome.profile }, stdio: [USAGE_CONSTANT.STDIO_INHERIT, process.stdout.isTTY ? USAGE_CONSTANT.STDIO_INHERIT : USAGE_CONSTANT.STDIO_PIPE, USAGE_CONSTANT.STDIO_INHERIT] });
    if (share.stdout) sendLines(share.stdout, console.log);
    process.once(USAGE_CONSTANT.EVENT_EXIT, stopShare);
    await new Promise((resolve) => { for (const child of [share, chrome.child]) child.once(USAGE_CONSTANT.EVENT_EXIT, resolve); });
    return USAGE_CONSTANT.EXIT_PASS;
  } finally {
    process.off(USAGE_CONSTANT.EVENT_EXIT, stopShare);
    stopShare();
    chrome.close();
    server.stop();
  }
}
