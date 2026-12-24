# Debugging a page

`s` is the helper from SKILL.md. Need | Tool:

| Need | Use | Limit |
|---|---|---|
| which requests, status, timing | `network` | no headers, bodies, WebSocket |
| errors, warnings | `console` | objects shown as `Object` |
| request and response bodies, WebSocket, stacks | [record.js](../record.js) | only after injection |
| fake or alter a response | injection, below | `fetch` of the page only |
| breakpoints, stepping, variables | **not available** | see last section |

## network

`METHOD status type url (size, ms)`, or `(failure)`; `pending` if unfinished. Last 1000 kept.

- Default: documents, fetch/XHR, failures and 4xx/5xx since this page loaded.
- `all=1`: everything since sharing began. `filter=api`: URL contains. `clear=1`: reply, then empty.
- Requests from before shoulder attached have no failure info. Safari records from first look.

## console

`[time level, source] text`. Sources: `console`, `exception` (with stack), `network`
(404, CORS, CSP), `shoulder` (navigations). `level=error` or `level=warn` (and above), `clear=1`.
Log objects with `JSON.stringify`.

**Load-time errors**: `s 'console?clear=1'`, `s navigate -d reload`, `s 'wait?idle=1'`,
then `s 'console?level=warn'` and `s network`.

## record.js (read-write; tell the person first)

    s js --data-binary @<skill folder>/record.js     # "recording"
    # reproduce the action, then:
    s js -d 'window.__shl.filter(e => e.status >= 400 || e.error || e.stack)'
    s js -d 'window.__shl.filter(e => e.url?.includes("/api/"))'

Entries: `{t (UTC), kind: fetch|xhr|ws-in|ws-out|error|rejection, url, method, status, req, res, data, msg, stack}`.
Last 500, 2000 characters per field. Misses: earlier traffic, iframes, workers, `EventSource`;
a full load or reload erases it (`pushState` and `#hash` keep it). Bodies may hold secrets: filter narrowly, never copy them out.
Tested on Chrome: `fetch`, XHR, errors. Not tested: WebSocket, Safari.

## Injecting and mocking (read-write; ask first; prefer `-standalone`)

One rule per endpoint, everything else passes through:

    s js --data-binary @- <<'EOF'
    window.__real ??= window.fetch;
    window.fetch = (input, init) => String(input?.url ?? input).includes('/api/users')
      ? Promise.resolve(new Response('{"error":"mock"}', { status: 500, headers: { 'content-type': 'application/json' } }))
      : window.__real.call(window, input, init);
    return 'mock on';
    EOF
    s js -d 'window.fetch = window.__real, "mock off"'

- Alter instead of fake: change `init` before calling, or rebuild the `Response` from the real one.
- Not covered: XHR, load-time requests, workers, iframes, images, scripts, documents, code that
  kept its own `fetch` reference. A reload removes the mock.
- Install it **after** record.js if you use both; remove by reloading.
- Tested on Chrome: the mocked URL returns the fake reply and no request appears in `network`.

## Breakpoints

shoulder has no debugger. Never put `debugger;` in `js`: with DevTools open the page freezes
and the call with it.

- **Logpoint** (functions reachable from `window` only):
  `s js -d 'const f = app.save; app.save = function (...a) { console.log("save", JSON.stringify(a)); return f.apply(this, a) }, "on"'`
- **Real breakpoints**: the person uses DevTools; you watch with `screenshot`.
- **Server or script code**: a terminal session with `node inspect app.js`, `dlv debug`,
  `python -m pdb x.py`, `lldb`; drive with `send-keys`, read with `capture-pane`.
