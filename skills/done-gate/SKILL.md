---
name: done-gate
description: >-
  Default workflow for every task that creates or changes code — feature,
  change, refactor, script: "done" is an exit code. Checklist proven red
  without the code, an architecture the code must obey, journeys played
  in the real app, permanent checks, new-findings-only lint. Use when asked to implement, add, modify,
  build or refactor anything, on "architecture", "definition of done", "real use", "swarm",
  or when the user corrects a mistake (turn it into a check) — ajoute,
  implémente, modifie, crée. Bugs go through fix-root.
---

# done-gate — done is an exit code

`gate` = `node <skill-dir>/scripts/gate.mjs`; resolve `<skill-dir>` from this
file's path. Needs the sibling skills `strict-core` and `naming-convention`, in
a git repository with one commit. Exit 0 pass · 1 fail · 2 usage. Never edit
`.done-gate/state.json`, never run `approve` yourself, never write `oui` in
`waivers.md`.

## Never lie, never guess

NEVER lie, to the user or in a report, not even by omission. "I don't know" is a
good answer; an invented one fails the task.

- State as fact only what you read or ran in this session, and say where: `path:line`, the command, its exit code.
- Never invent a file, function, flag, version, number, quote, test result or approval. Not sure it exists: look before you write it.
- Say first what failed, was skipped, blocked or not checked. "It passes" needs a run you saw finish.
- Call a guess a guess, and say what would settle it.
- Wrong earlier: correct it at once, in plain words, without being asked.

## Flow

1. `gate start "src/**" "test/**"` — scope and baseline. On its own it also:
   - finds the test, type and build commands when `done-gate.json` has no check,
     runs them, keeps those that pass if a test command is among them, and names
     those it left out. Add one with
     `gate require <id> "<what it guarantees>" -- <cmd>`;
   - drafts the architecture when none is declared (below);
   - starts `svelte-strict`, `pocketbase-go` or `arch` (when `"strict": true` is set in `done-gate.json`'s `architecture`) when the task touches their files.
     Add `--kind bug|feature|migration|ui|refactor|scaffold`. Follow that skill to write,
     verify and record its steps, but never run its `start` or `finish`: `gate
     finish` does.
2. Lost, or a task is already open: `gate status` says what changed, what waits
   for the user and the next command.
3. **Checklist before code**, for anything over 2 files or 40 added lines. Write
   the test files first, then `.done-gate/checks.json`:

   ```json
   {
     "checks": [
       { "id": "C1", "says": "SAVE10 lowers the total by 10%",
         "run": "node --test test/discount.test.js", "files": ["test/discount.test.js"] }
     ]
   }
   ```

   - 3 to 10 checks. `says` is plain words: the user reads it, not the code.
   - A check uses the result like its user would (UI: drive the page; CLI: run
     it; API: call it). A test that restates the code proves nothing.
   - Over 8 files or 400 lines: add `"spec": ".done-gate/spec.md"`, the memory
     a later session resumes from.
4. `gate lock` — every check must fail. Tell the user what the checks say, then go
   on: a checklist needs no approval.
5. Code. New need along the way: add a check, or lines to a test file, and `gate
   lock` again; it is proven red on the code from before the task. A locked check
   is never edited, shortened or removed without `gate waive check <id> <reason>`.
6. `gate finish` — on failure, details in `.done-gate/report.md`. Never say done on a
   non-zero exit; quote the failing gate. Three failures of the same gate: ask.

## Code is the only source of truth

Write no comment, in any language, docstrings included: a name, a smaller function
or a test says it and cannot go stale. Leave no document behind. `finish` refuses
both, then erases its own checklist, spec, report and screenshots once it passes.
Only what a machine runs stays: shebangs, build tags, lint directives (which still
need a waiver).

- `gate comments "src/**"` lists the legacy ones; they do not block.
- A document the user asked for (README, article): `gate waive documents <file>
  <reason>`; their `approve` shows it and accepts it.

## When the user corrects you

Before fixing, make the correction executable — a test, a lint rule, a grep:
`gate learn no-main-in-renderer "renderer never imports main" -- <cmd>`. It must
fail now and pass at `finish`. It stays in `done-gate.json` (commit it) and runs
on every task. A line in `AGENTS.md` can be skipped; a check cannot.

## What `finish` decides

| Gate | Fails when |
|:--|:--|
| checklist | missing for a non-small change, changed since `lock`, red |
| permanent | a `done-gate.json` check is red |
| ratchet | a permanent check or its file was edited, or architecture rules changed without the user |
| architecture | the task adds a violation; none declared is only a warning |
| usage | a journey the task may have broken fails, was edited without the user, or a non-small change touches a screen no journey covers |
| irreversible | new delete / drop / send / pay / publish / migration lines the user has not approved |
| lint | the task adds an oxlint finding |
| comments, documents | the task adds a comment, or leaves a document it created |
| anti-calibration, naming, waivers | as in `strict-core` |
| svelte-strict, pocketbase-go | their own `finish` fails; it runs last, once the rest passes |

A file changed outside the scope is listed, not blocked: tell the user why it changed.

**Stop and wait for the user only here:** irreversible lines, architecture rules, a
changed journey or `app`, an exception. They run `gate approve` in their terminal.

A gate that blocks wrongly is the user's call: `gate waive <rule> <target>
<reason>`, then they run `gate approve`. `start` refuses while a task is open, since
it would hide what is already changed.

## Architecture

Code is what the next agent copies, so wrong structure must be impossible, not
discouraged. `gate start` drafts `.done-gate/architecture.json` from the real
imports: it copies today's structure, flaws included. Read it, fix what is wrong
with the user (`gate map` lists folder-to-folder imports), then they adopt it with
`gate approve architecture`. Until then nothing is enforced: say so.

```json
"architecture": {
  "source": "src/**",
  "modules": {
    "domain": { "files": "src/domain/**", "uses": [] },
    "ui": { "files": "src/ui/**", "uses": ["domain"], "entry": "src/ui/index.ts" }
  },
  "bans": [{ "id": "no-timer", "pattern": "setTimeout\\(", "files": "src/**",
             "except": "src/lib/**", "fix": "await the event with waitFor()" }],
  "comments": "ban"
}
```

- `uses`: allowed imports; `entry`: the module's only door. No cycle, no file
  outside a module. TS/JS/Svelte, Python, Go. Globs or lists of globs.
- `bans`: what needs nuance to use well. `fix` names the right way, not "don't".
- `gate arch` lists every violation, legacy included. `finish` blocks new ones.
- Which modules should exist is a judgment: with `arch`, `codebase-design` or
  `improve-codebase-architecture` installed, use them, then encode the decision
  here (`arch sync --write`). A decision left in Markdown is not enforced.

## Real use (web apps)

Green tests do not prove the app works. Declare in `done-gate.json` how it runs
and what a person does in it; `finish` replays what the task touched in a real
Chrome and keeps screenshots in `.done-gate/proof/`.

```json
"app": { "start": "npm run dev -- --port $PORT", "url": "http://localhost:$PORT",
         "reset": "npm run db:seed:test", "files": "src/routes/**" },
"features": {
  "promo": { "says": "a promo code lowers the total", "files": "src/cart/**",
    "steps": [{ "open": "/cart" }, { "fill": ["Promo code", "SAVE10"] },
              { "click": "Apply" }, { "see": "Total 90 €" }] }
}
```

Anything that runs in a browser goes through these steps, in this order:

1. **Try it** — `gate use --live /cart`, in the background: starts the app and opens
   one Chrome window shared through the `shoulder` skill. Use the printed `curl`
   line (read that skill first); the user works in the same window.
2. **Record it** — what either of you does is written as steps in
   `.done-gate/live.json`: clicks, fields, typed addresses, and text selected with
   the mouse as `see`. Copy them into a feature, add the missing `see`, replace
   `<password>` with the test password from the seed data.
3. **Prove it** — `gate use promo` replays it. Only this counts, not the recording.
4. **Automate it** — `gate use --playwright` turns the green journeys into
   `e2e/journeys.e2e.ts` for CI. Never edit that file: change the journey and run it
   again, `finish` refuses a stale one. Hover, drag and shortcuts are not journeys:
   hand-written tests, in another file. Install `@playwright/test` only on a yes.

- `gate use --page /cart` lists what is usable there, as text: cheaper than the live
  window when you only need the names.
- Targets are visible names. Hidden, covered, disabled or duplicate: it fails.
  Fix the page, not the step: a person would be stuck too.
- End on the result the user came for, not on text that was already there.
- For a new screen, use `gate use <id>` as a checklist check: red before the code.
- `start` must use test keys: the browser stays on this machine, the server does
  not. `reset` puts test data back before each journey, never on a real database.
- New tabs and iframes are not followed. A CLI or API needs a `run` check instead.

## Swarm (only when asked)

`gate swarm --workers qwen,haiku --jobs 4 --limit 20` — a script, not a model,
hands one violating file to each cheap worker, in its own worktree, judges by
exit codes, passes a rejected task to the next worker, and commits what holds on
`swarm/<sha>`. Own queue: `gate swarm tasks.json`, a list of
`{id, prompt, files, check}` whose `check` is red. Other workers: `"workers":
{"name": "<command reading the prompt on stdin>"}` in `done-gate.json`.

- Good for many small independent fixes. A file left unresolved needs a design
  decision: do it yourself or ask, do not loop the swarm on it.
- The judge is only as good as the permanent checks: have tests and a typecheck.
- Read the branch diff before merging; the user decides the merge.

## Lint (TypeScript / JavaScript)

No oxlint config: propose Cloudflare's preset, install only on a yes. Name the
file `oxlint.config.mts` when `package.json` has no `"type": "module"`, else
`.ts`. It covers types and code smells, not architecture.

```bash
npm install -D @cloudflare/oxlint-config oxlint@^1.97.0 tsrs@^7.1.0
```

```ts
import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: cloudflare.ignorePatterns,
});
```

Keep every rule on. Do not follow migration guides that set failing rules to
`off`: legacy findings already do not block here.

## Spend few tokens

- Checks print little; a check that dumps a log gets a quieter reporter.
- One task per session; resume from the checklist and spec.
- A driver script written for a check is reused, not rewritten.
- No sub-agent unless the user asks. For a large or irreversible
  change, suggest a fresh-context review (`/code-review` under Claude Code).

## Architecture review (only when asked)

`gate hotspots` lists what keeps changing; read those, not the whole repo. With
`improve-codebase-architecture` installed the user runs it; otherwise report
modules whose interface is as complex as their body and concepts spread over
many files. The candidate they pick becomes a rule above and a gated task.

## Optional Claude Code hook

Blocks "done" while `finish` fails. Offer it; the user adds it to their
settings.

```json
{ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "node <skill-dir>/scripts/gate.mjs hook stop" }] }] } }
```
