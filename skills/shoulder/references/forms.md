# Forms

`s` is the helper from SKILL.md (it needs `curl -g`, or `[name=...]` selectors fail silently).
Steps: **inventory → fill → check → confirm with the person → submit → verify**.

## Inventory

`s page` numbers the fields and lists `<select>` options. Numbers die when the page changes;
CSS selectors (`[name=email]`, `%23id` for `#id`) survive.

## Fill

| Field | Call |
|---|---|
| text, email, number, textarea, contenteditable | `s 'type?element=N&clear=1' -d 'value'` |
| multi-line | `--data-binary $'line 1\nline 2'` |
| `<select>` | `s 'type?element=N' -d 'Visible label'` |
| checkbox | `s click -d N`: it **toggles**, check the state first |
| radio | `s click -d '[name=r][value=b]'` |
| date (and time, color, range) | `type` does **not** work: set it with `js`, below |
| file | `type` does **not** work: see below, or the person picks it |
| password, card number, one-time code | the person types it |

Never `type` into a `readonly` field: with `clear=1` it is emptied anyway.
Read each reply: `it now reads "..."` must match what you sent (empty means it failed).
Autocomplete or dependent fields: `s 'wait?selector=...'`, then re-read `page` and click the choice.

Date and friends (works with React-style controlled inputs thanks to the native setter):

    s js --data-binary @- <<'EOF'
    const el = document.querySelector('[name=d]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, '2026-12-22');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
    EOF

File built in the page (it cannot read a path on disk):

    s js -d 'const i = document.querySelector("[type=file]"), t = new DataTransfer(); t.items.add(new File(["a;b"], "t.csv", {type: "text/csv"})); i.files = t.files; i.dispatchEvent(new Event("change", {bubbles: true})); return i.files[0].name'

## Check before submitting

    s js --data-binary @- <<'EOF'
    return [...document.forms[0].elements].filter(e => e.name).map(e => ({
      name: e.name, type: e.type,
      value: e.type === 'password' ? (e.value ? '***' : '') : e.value,
      checked: /checkbox|radio/.test(e.type) ? e.checked : undefined,
      error: e.validationMessage || undefined }));
    EOF

`error` holds only the browser's own validation. App validation shows in the page: `s page`.

## Submit and verify

Ask first: submitting sends data. Then `s click -d N` (the button) or `submit=1` on a field,
`s 'wait?idle=1'`, and confirm the result with `page`, `network` and `console?level=error`.

Tested on standalone Chrome with a plain HTML form. Not tested: Safari, component libraries
with custom widgets (use `click` and `key` on those, as a user would).
