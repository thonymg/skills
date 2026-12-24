# Browser

`s` is the helper from SKILL.md. Tabs are `t1`, `t2`…; a call acts on the current tab unless
`tab=t2` is added. Loop: **look → act → wait → look**.

## Look

| Call | Returns | Options |
|---|---|---|
| `s state` | JSON: tabs, current, loading, open dialog, access | |
| `s page` | readable text, actionable elements numbered `[12 button "Sign in"]` | `start=N`, `viewport_only=1` |
| `s screenshot -o "$TMPDIR/s.jpg"` | image; header `X-Shoulder-Note` maps pixels to page | `format=png` |
| `s 'html?selector=main'` | HTML | `max_chars=50000`, `start=N` |
| `s 'wait?text=Welcome&timeout=30'` | `[ready] …` or `[timeout after …] …` | `selector=`, `gone=`, `idle=1`; default 10 s, max 120 |

Element numbers die when the page changes: re-read `page` after each action.

## Act (read-write)

| Call | Body | Options |
|---|---|---|
| `s navigate -d URL` | URL (http, https, about:blank), `back`, `forward`, `reload`, `stop` | |
| `s click -d 12` | element number or CSS selector | `x=&y=` (CSS px), `double=1`, `modifiers=meta,shift` |
| `s 'type?element=3&clear=1' -d 'ada@example.com'` | text; for a `<select>`, the option | `selector=`, `submit=1` |
| `s key -d 'Tab Enter'` | keys: `Enter Tab Escape Backspace Delete Space Arrow* Home End PageUp PageDown F1-F12`, one character, `Meta+a` | `repeat=N` |
| `s scroll -d down` | `up down left right top bottom`, number or selector | `amount=PX` |
| `s js -d 'document.title'` | expression, or async function body with `return`; reply is JSON | `--data-binary @file.js` |
| `s open -d URL` | new tab, joins the share | `background=1` |
| `s 'focus?tab=t1' -X POST` | | |
| `s 'close?tab=t2' -X POST` | only tabs you opened | |
| `s dialog -d accept` | `accept` or `dismiss` | `text=` for a prompt |

`-d` strips newlines from files: always `--data-binary` for a script file.

## Safari differences

Clicks and keys are simulated DOM events (some pages ignore them); dialogs cannot be seen or
answered (calls time out: ask the person); screenshots are the whole window, front tab only,
and need Screen Recording permission; `wait?idle=1` only waits for load; popups are not shared.

## Recipes

- **Signed-in task**: `open`, `page`, act, verify with `screenshot`, `close`.
- **Forms** (select, checkbox, date, file, validation): [forms.md](forms.md).
