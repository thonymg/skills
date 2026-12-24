// Page recorder for what shoulder's /network and /console don't give: bodies,
// WebSocket messages, error stacks. Send with: $S/js --data-binary @record.js
// Lives until the page navigates or reloads. Headers are never recorded.
if (window.__shl) return 'already recording: ' + window.__shl.length + ' entries';
const log = (window.__shl = []);
const cut = (v) => (typeof v === 'string' ? v.slice(0, 2000) : v == null ? v : String(v));
// ponytail: last 500 entries, 2000 chars each; raise if a session needs more.
const add = (e) => { log.push({ t: new Date().toISOString().slice(11, 23), ...e }); if (log.length > 500) log.shift(); };

const realFetch = window.fetch;
window.fetch = async function (input, init) {
  const e = { kind: 'fetch', url: String(input?.url ?? input), method: init?.method ?? input?.method ?? 'GET', req: cut(init?.body) };
  try {
    const res = await realFetch.apply(this, arguments);
    res.clone().text().then((b) => add({ ...e, status: res.status, res: cut(b) }), () => add({ ...e, status: res.status }));
    return res;
  } catch (err) {
    add({ ...e, error: String(err) });
    throw err;
  }
};

const X = XMLHttpRequest.prototype, open = X.open, send = X.send;
X.open = function (method, url) { this.__e = { kind: 'xhr', method, url: String(url) }; return open.apply(this, arguments); };
X.send = function (body) {
  this.addEventListener('loadend', () => {
    const text = this.responseType === '' || this.responseType === 'text';
    add({ ...this.__e, req: cut(body), status: this.status, res: text ? cut(this.responseText) : '[' + this.responseType + ']' });
  }, { once: true });
  return send.apply(this, arguments);
};

// Sockets already open are picked up at their next send().
const W = WebSocket.prototype, wsSend = W.send, seen = new WeakSet();
W.send = function (data) {
  if (!seen.has(this)) {
    seen.add(this);
    this.addEventListener('message', (m) => add({ kind: 'ws-in', url: this.url, data: cut(m.data) }));
  }
  add({ kind: 'ws-out', url: this.url, data: cut(data) });
  return wsSend.apply(this, arguments);
};

addEventListener('error', (ev) => add({ kind: 'error', msg: ev.message, stack: cut(ev.error?.stack) }));
addEventListener('unhandledrejection', (ev) => add({ kind: 'rejection', msg: String(ev.reason), stack: cut(ev.reason?.stack) }));
return 'recording';
