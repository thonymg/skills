const RECORD_CONSTANT = Object.freeze({
  MAX_VALUE_LEN: 2000,
  ISO_TIME_START: 11,
  ISO_TIME_END: 23,
  MAX_ENTRIES: 500,
});

if (globalThis.__shl) return 'already recording: ' + globalThis.__shl.length + ' entries';
const log = (globalThis.__shl = []);
const formatValue = (val) => (typeof val === 'string' ? val.slice(0, RECORD_CONSTANT.MAX_VALUE_LEN) : val == null ? val : String(val));
const formatNowTimestamp = () => new Date().toISOString().slice(RECORD_CONSTANT.ISO_TIME_START, RECORD_CONSTANT.ISO_TIME_END);
const addEntry = (entry) => {
  log.push({ t: formatNowTimestamp(), ...entry });
  if (log.length > RECORD_CONSTANT.MAX_ENTRIES) log.shift();
};

const nativeFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const entry = { kind: 'fetch', url: String(input?.url ?? input), method: init?.method ?? input?.method ?? 'GET', req: formatValue(init?.body) };
  try {
    const response = await nativeFetch.apply(this, arguments);
    const contentType = response.headers?.get?.('content-type') ?? '';
    if (/event-stream|octet-stream|^(image|audio|video)\//i.test(contentType)) {
      addEntry({ ...entry, status: response.status, res: '[' + contentType.split(';')[0].trim() + ']' });
    } else {
      response.clone().text().then((body) => addEntry({ ...entry, status: response.status, res: formatValue(body) }), () => addEntry({ ...entry, status: response.status }));
    }
    return response;
  } catch (err) {
    addEntry({ ...entry, error: String(err) });
    throw err;
  }
};

const xhrProto = XMLHttpRequest.prototype;
const nativeOpen = xhrProto.open;
const nativeSend = xhrProto.send;
xhrProto.open = function (method, url) { this.__e = { kind: 'xhr', method, url: String(url) }; return nativeOpen.apply(this, arguments); };
xhrProto.send = function (body) {
  this.addEventListener('loadend', () => {
    const isText = this.responseType === '' || this.responseType === 'text';
    addEntry({ ...this.__e, req: formatValue(body), status: this.status, res: isText ? formatValue(this.responseText) : '[' + this.responseType + ']' });
  }, { once: true });
  return nativeSend.apply(this, arguments);
};

const wsProto = WebSocket.prototype;
const nativeWsSend = wsProto.send;
const seen = new WeakSet();
const registerSocket = (ws) => {
  if (!seen.has(ws)) {
    seen.add(ws);
    ws.addEventListener('message', (msg) => addEntry({ kind: 'ws-in', url: ws.url, data: formatValue(msg.data) }));
  }
};
const nativeWebSocket = globalThis.WebSocket;
const handleConstruct = (Target, args, newTarget) => {
  const socket = Reflect.construct(Target, args, newTarget);
  registerSocket(socket);
  return socket;
};
globalThis.WebSocket = new Proxy(nativeWebSocket, { construct: handleConstruct });
wsProto.send = function (payload) {
  registerSocket(this);
  addEntry({ kind: 'ws-out', url: this.url, data: formatValue(payload) });
  return nativeWsSend.apply(this, arguments);
};

addEventListener('error', (ev) => addEntry({ kind: 'error', msg: ev.message, stack: formatValue(ev.error?.stack) }));
addEventListener('unhandledrejection', (ev) => addEntry({ kind: 'rejection', msg: String(ev.reason), stack: formatValue(ev.reason?.stack) }));
return 'recording';
