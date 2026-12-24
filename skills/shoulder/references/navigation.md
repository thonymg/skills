# Navigation, history, URLs, tabs

`s` is the helper from SKILL.md. Every action replies `now tN: "title" URL`: read it.

## Move

| Goal | Call |
|---|---|
| go to a URL | `s navigate -d https://example.com/x` (redirects: the reply shows the final URL) |
| back / forward | `s navigate -d back` / `forward`, one step per call |
| reload / stop | `s navigate -d reload` / `stop` |
| follow a link | `s click -d 'a[href="/b"]'` or the number from `page` |
| current URL | `s state`, or `s js -d 'location.href'` |

- Back stops with `there's nothing to go back to`. Before that it can leave the site, down to
  `chrome://newtab/`, where `js` is refused: check the URL after each step.
- Going back may lose form input or resubmit data: check `page`, ask before resubmitting.

## Wait for the right page

Wait on something only the **new** page has. `idle=1` alone can be satisfied by the old one.

    s 'wait?text=Order%20confirmed&timeout=30'   # spaces MUST be %20: with a space, curl sends nothing
    s 'wait?selector=%23results'                 # %23 is #
    s 'wait?gone=.spinner'

There is no URL condition. To wait for a URL:

    s js -d 'const end = Date.now() + 8000; while (!location.pathname.startsWith("/done") && Date.now() < end) await new Promise(r => setTimeout(r, 100)); return location.href'

This loop does not survive a full page load: use `wait` for those, `js` for single-page apps.

## URL changes without a page load (SPA)

`history.pushState`, `#hash` links, and back/forward between them keep the same document:
the reply shows the new URL, the JS state and record.js stay. A full load erases both.
After any URL change, re-read `page`: element numbers are dead.

## Several pages and tabs

| Goal | Call |
|---|---|
| list tabs | `s state` (`current`, `opened_by`) |
| open | `s open -d URL` (`'open?background=1'`) |
| act on another tab without switching | add `tab=t2`: `s 'page?tab=t2'` |
| switch | `s 'focus?tab=t1' -X POST` |
| close | `s 'close?tab=t2' -X POST` (refused for the person's own tab) |

A `target=_blank` link or a popup opens a new tab that joins the share and **becomes current**:
check the reply, then `focus` back if needed. (Safari: popups are not shared.)

**Across many pages** (crawl, check a list): keep one tab; for each URL `navigate`, `wait?selector=`,
read with a targeted `js` (lighter than `page`), record the result outside the browser.
Collect links first: `s js -d '[...document.links].map(a => a.href)'`.
`console` and `network` keep a history: add `clear=1` between pages.

Tested on standalone Chrome: all the above except `stop`, `wait?selector=` / `gone=`,
`open` and the crawl recipe. Not tested: Safari.
