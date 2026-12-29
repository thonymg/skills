import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { spawn, spawnSync } from 'node:child_process';
import { die } from '../../strict-core/lib/core.mjs';
import { CHROMES, USAGE_CONSTANT } from './usage-playwright.mjs';

export const getNowMs = () => Date.now();

function getFreePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

const hasAnswer = (url) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(USAGE_CONSTANT.STEP_MS) }).then(() => true, () => false);
const stopGroup = (child) => { try { process.kill(-child.pid, USAGE_CONSTANT.SIGKILL); } catch { child.kill(USAGE_CONSTANT.SIGKILL); } };

async function startApp(app, root) {
  const port = await getFreePort();
  const url = app.url.replace(/\$\{?PORT\}?/, port);
  const env = { ...process.env, PORT: String(port) };
  if (await hasAnswer(url)) die(USAGE_CONSTANT.EXIT_USAGE, `gate use: ${url} already answers before the app starts — stop that server, or put $PORT in app.url`);
  const child = spawn('bash', ['-c', app.start], { cwd: root, env, detached: true, stdio: [USAGE_CONSTANT.STDIO_IGNORE, USAGE_CONSTANT.STDIO_PIPE, USAGE_CONSTANT.STDIO_PIPE] });
  const handleExit = () => process.exit(USAGE_CONSTANT.EXIT_SIGINT);
  let isStopped = false;
  const stop = () => {
    if (isStopped) return;
    isStopped = true;
    process.off(USAGE_CONSTANT.EVENT_EXIT, stop);
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, handleExit);
    stopGroup(child);
  };
  process.once(USAGE_CONSTANT.EVENT_EXIT, stop);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, handleExit);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output = (output + d).slice(-USAGE_CONSTANT.OUTPUT_TAIL_LEN); });
  const end = getNowMs() + USAGE_CONSTANT.START_MS;
  while (!(await hasAnswer(url))) {
    if (child.exitCode !== null || getNowMs() > end) { stop(); die(USAGE_CONSTANT.EXIT_USAGE, `gate use: the app did not answer on ${url}\n${output}`); }
    await pause(USAGE_CONSTANT.POLL_START_MS);
  }
  const reset = () => {
    if (!app.reset) return;
    const r = spawnSync('bash', ['-c', app.reset], { cwd: root, env, encoding: USAGE_CONSTANT.ENCODING_UTF8 });
    if (r.status !== 0) die(USAGE_CONSTANT.EXIT_USAGE, `gate use: app.reset failed\n${r.stdout}${r.stderr}`);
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
  socket.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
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
  if (typeof WebSocket === 'undefined') die(USAGE_CONSTANT.EXIT_USAGE, 'gate use: needs Node 22 or later');
  const binary = [process.env.CHROME_PATH, ...CHROMES].find((f) => f && fs.existsSync(f));
  if (!binary) die(USAGE_CONSTANT.EXIT_USAGE, 'gate use: Chrome not found — install it or set CHROME_PATH');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-use-'));
  const child = spawn(binary, [...(isVisible ? [] : ['--headless=new']), '--enable-blink-features=ComputedAccessibilityInfo', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE *.localhost , EXCLUDE 127.0.0.1 , EXCLUDE ::1', '--window-size=1280,800', 'about:blank'], { detached: true, stdio: [USAGE_CONSTANT.STDIO_IGNORE, USAGE_CONSTANT.STDIO_IGNORE, USAGE_CONSTANT.STDIO_PIPE] });
  let isClosed = false;
  let closeSocket = () => {};
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    process.off(USAGE_CONSTANT.EVENT_EXIT, close);
    closeSocket();
    stopGroup(child);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: USAGE_CONSTANT.RM_RETRIES, retryDelay: USAGE_CONSTANT.RM_DELAY_MS });
  };
  process.once(USAGE_CONSTANT.EVENT_EXIT, close);
  let output = '';
  const address = await new Promise((resolve) => {
    const timer = setTimeout(resolve, USAGE_CONSTANT.CHROME_START_MS);
    child.once(USAGE_CONSTANT.EVENT_EXIT, () => resolve());
    child.stderr.on('data', (d) => { output += d; const m = output.match(/ws:\/\/\S+/); if (m) { clearTimeout(timer); resolve(m[0]); } });
  });
  if (!address) { close(); die(USAGE_CONSTANT.EXIT_USAGE, `gate use: Chrome did not start\n${output.slice(-USAGE_CONSTANT.CHROME_ERR_LEN)}`); }
  let socketApi;
  try { socketApi = await openSocket(address); } catch (error) { close(); throw error; }
  closeSocket = socketApi.closeSocket;
  return { ...socketApi, profile, child, close };
}

export async function startSession(app, root, chromeOptions = {}) {
  const [serverResult, chromeResult] = await Promise.allSettled([startApp(app, root), openChrome(chromeOptions)]);
  const isServerOk = serverResult.status === USAGE_CONSTANT.STATUS_FULFILLED;
  const isChromeOk = chromeResult.status === USAGE_CONSTANT.STATUS_FULFILLED;
  if (isServerOk && isChromeOk) return { server: serverResult.value, chrome: chromeResult.value };
  if (isChromeOk) chromeResult.value.close();
  if (isServerOk) serverResult.value.stop();
  throw !isServerOk ? serverResult.reason : chromeResult.reason;
}
