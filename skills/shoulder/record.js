if (window.__shl) return 'already recording: ' + window.__shl.length + ' entries';
const log = (window.__shl = []);
const formatValue = (v) => (typeof v === 'string' ? v.slice(0, 2000) : v == null ? v : String(v));
const addEntry = (e) => { log.push({ t: new Date().toISOString().slice(11, 23), ...e }); if (log.length > 500) log.shift(); };

const nativeFetch = window.fetch;
window.fetch = async function (input, init) {
  const e = { kind: 'fetch', url: String(input?.url ?? input), method: init?.method ?? input?.method ?? 'GET', req: formatValue(init?.body) };
  try {
    const response = await nativeFetch.apply(this, arguments);
    const contentType = response.headers?.get?.('content-type') ?? '';
    if (/event-stream|octet-stream|^(image|audio|video)\//i.test(contentType)) {
      addEntry({ ...e, status: response.status, res: '[' + contentType.split(';')[0].trim() + ']' });
    } else {
      response.clone().text().then((b) => addEntry({ ...e, status: response.status, res: formatValue(b) }), () => addEntry({ ...e, status: response.status }));
    }
    return response;
  } catch (err) {
    addEntry({ ...e, error: String(err) });
    throw err;
  }
};

const X = XMLHttpRequest.prototype, open = X.open, send = X.send;
X.open = function (method, url) { this.__e = { kind: 'xhr', method, url: String(url) }; return open.apply(this, arguments); };
X.send = function (body) {
  this.addEventListener('loadend', () => {
    const isText = this.responseType === '' || this.responseType === 'text';
    addEntry({ ...this.__e, req: formatValue(body), status: this.status, res: isText ? formatValue(this.responseText) : '[' + this.responseType + ']' });
  }, { once: true });
  return send.apply(this, arguments);
};

const W = WebSocket.prototype, wsSend = W.send, seen = new WeakSet();
const registerSocket = (ws) => {
  if (!seen.has(ws)) {
    seen.add(ws);
    ws.addEventListener('message', (m) => addEntry({ kind: 'ws-in', url: ws.url, data: formatValue(m.data) }));
  }
};
const nativeWebSocket = window.WebSocket;
const handleConstruct = (Target, args, newTarget) => {
  const socket = Reflect.construct(Target, args, newTarget);
  registerSocket(socket);
  return socket;
};
window.WebSocket = new Proxy(nativeWebSocket, { construct: handleConstruct });
W.send = function (data) {
  registerSocket(this);
  addEntry({ kind: 'ws-out', url: this.url, data: formatValue(data) });
  return wsSend.apply(this, arguments);
};

addEventListener('error', (ev) => addEntry({ kind: 'error', msg: ev.message, stack: formatValue(ev.error?.stack) }));
addEventListener('unhandledrejection', (ev) => addEntry({ kind: 'rejection', msg: String(ev.reason), stack: formatValue(ev.reason?.stack) }));
return 'recording';
