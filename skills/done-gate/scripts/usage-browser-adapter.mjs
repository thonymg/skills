import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { CLICK_ROLES, FILL_ROLES, USAGE_CONSTANT, formatStep, isLocal, isWeb } from './usage-playwright.mjs';
import { getNowMs, startSession } from './usage-session-adapter.mjs';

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

async function retryStep(attempt) {
  const end = getNowMs() + USAGE_CONSTANT.STEP_MS;
  let refusal;
  do {
    try { return await attempt(); } catch (error) { refusal = error; }
    await pause(USAGE_CONSTANT.POLL_RETRY_MS);
  } while (getNowMs() < end);
  throw refusal;
}

function createTargetFinder(send) {
  const getCenter = async (backendNodeId) => {
    const { quads } = await send('DOM.getContentQuads', { backendNodeId });
    if (!quads.length) throw new Error('not visible');
    const [q] = quads;
    return { x: (q[0] + q[USAGE_CONSTANT.QUAD_RIGHT_X]) / 2, y: (q[1] + q[USAGE_CONSTANT.QUAD_BOTTOM_Y]) / 2 };
  };
  return (name, roles) => retryStep(async () => {
    const { root } = await send('DOM.getDocument');
    const { nodes } = await send('Accessibility.queryAXTree', { backendNodeId: root.backendNodeId, accessibleName: name });
    const found = nodes.filter((n) => !n.ignored && roles.includes(n.role?.value));
    if (found.length !== 1) throw new Error(found.length ? `${found.length} elements have this name` : 'not found');
    if (found[0].properties?.some((p) => p.name === USAGE_CONSTANT.PROP_DISABLED && p.value.value)) throw new Error(USAGE_CONSTANT.PROP_DISABLED);
    const { backendDOMNodeId: backendNodeId } = found[0];
    await send('DOM.scrollIntoViewIfNeeded', { backendNodeId });
    const before = await getCenter(backendNodeId);
    await pause(USAGE_CONSTANT.POLL_RETRY_MS);
    const point = await getCenter(backendNodeId);
    if (point.x !== before.x || point.y !== before.y) throw new Error('still moving');
    const { object: { objectId } } = await send('DOM.resolveNode', { backendNodeId });
    const run = async (functionDeclaration, ...values) => (await send('Runtime.callFunctionOn', { objectId, functionDeclaration, arguments: values.map((value) => ({ value })), returnByValue: true })).result.value;
    if (!(await run(PAGE_REACH, point.x, point.y))) throw new Error('covered by another element');
    return { point, run, role: found[0].role.value };
  });
}

function registerCdpTracker({ send, sessionId, listeners }) {
  const errors = [];
  const blocked = new Set();
  const pending = new Set();
  let quietSince = getNowMs();
  const removePending = ({ requestId }) => { pending.delete(requestId); quietSince = getNowMs(); };
  const events = {
    'Runtime.exceptionThrown': ({ exceptionDetails: e }) => errors.push(`the page crashed: ${(e.exception?.description ?? e.text).split('\n')[0]}`),
    'Network.requestWillBeSent': ({ requestId, request, type }) => {
      if (isWeb(request.url) && !isLocal(request.url)) blocked.add(request.url);
      if (type !== 'EventSource') { pending.add(requestId); quietSince = getNowMs(); }
    },
    'Network.responseReceived': ({ response }) => { if (response.status >= USAGE_CONSTANT.HTTP_SERVER_ERR && isLocal(response.url)) errors.push(`the server answered ${response.status} on ${response.url}`); },
    'Network.loadingFinished': removePending,
    'Network.loadingFailed': removePending,
    'Page.javascriptDialogOpening': () => send('Page.handleJavaScriptDialog', { accept: true }),
  };
  listeners.set(sessionId, (method, params) => events[method]?.(params));
  return { errors, blocked, hasPending: () => pending.size > 0, getQuietSince: () => quietSince };
}

async function openPage({ send: sendRaw, listeners }) {
  const { browserContextId } = await sendRaw('Target.createBrowserContext');
  const { targetId } = await sendRaw('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await sendRaw('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => sendRaw(method, params, sessionId);
  const tracker = registerCdpTracker({ send, sessionId, listeners });
  for (const domain of ['Page', 'Runtime', 'DOM', 'Accessibility', 'Network']) await send(`${domain}.enable`);

  const runInPage = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  const getText = async () => ((await runInPage('document.body?.innerText')) ?? '').replace(/\s+/g, ' ').trim();
  const isQuiet = async () => !tracker.hasPending() && getNowMs() - tracker.getQuietSince() >= USAGE_CONSTANT.QUIET_MS && (await runInPage('document.readyState')) === 'complete';
  const load = async () => { const end = getNowMs() + USAGE_CONSTANT.STEP_MS; while (getNowMs() < end && !(await isQuiet().catch(() => false))) await pause(USAGE_CONSTANT.POLL_QUIET_MS); };
  const findTarget = createTargetFinder(send);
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
    see: (text) => retryStep(async () => { if (!(await getText()).includes(text.replace(/\s+/g, ' ').trim())) throw new Error('not on the page'); }),
  };
  const listElements = async () => {
    const { nodes } = await send('Accessibility.getFullAXTree');
    const roles = new Set(['heading', ...CLICK_ROLES, ...FILL_ROLES]);
    const lines = nodes.filter((n) => !n.ignored && roles.has(n.role?.value) && n.name?.value)
      .map((n) => `${n.role.value} "${n.name.value}"${n.properties?.some((p) => p.name === USAGE_CONSTANT.PROP_DISABLED && p.value.value) ? ' (disabled)' : ''}`);
    return [...lines.slice(0, USAGE_CONSTANT.ELEMENT_CAP), ...(lines.length > USAGE_CONSTANT.ELEMENT_CAP ? [`… ${lines.length - USAGE_CONSTANT.ELEMENT_CAP} more`] : []), `text: ${(await getText()).slice(0, USAGE_CONSTANT.TEXT_PREVIEW_LEN)}`];
  };
  const saveScreenshot = async (file) => fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot')).data, USAGE_CONSTANT.BASE64));
  return { play, load, errors: tracker.errors, blocked: tracker.blocked, listElements, saveScreenshot, close: () => sendRaw('Target.disposeBrowserContext', { browserContextId }) };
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
      const target = await page.play[kind](kind === USAGE_CONSTANT.STEP_OPEN ? new URL(value, url).href : value);
      targets.push({ role: target?.role, type: target?.type });
      if (kind === USAGE_CONSTANT.STEP_SEE) await save(i + 1);
    }
    await page.load();
  } catch (error) {
    failure = [`${step} — ${error.message}`, ...[...page.blocked].slice(0, USAGE_CONSTANT.BLOCKED_PREVIEW_CAP).map((u) => `blocked, not local: ${u}`), ...(await page.listElements().catch(() => []))];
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
