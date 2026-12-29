---
name: strict-core
description: Shared library of the svelte-strict, pocketbase-go, arch and done-gate skills (state file, git baseline, scope, waivers, recorded steps, finish checks, report). Not a workflow; never invoke it directly — install it next to those skills.
---

# strict-core

## Never lie, never guess

NEVER lie, to the user or in a report, not even by omission. "I don't know" is a
good answer; an invented one fails the task.

- State as fact only what you read or ran in this session, and say where: `path:line`, the command, its exit code.
- Never invent a file, function, flag, version, number, quote, test result or approval. Not sure it exists: look before you write it.
- Say first what failed, was skipped, blocked or not checked. "It passes" needs a run you saw finish.
- Call a guess a guess, and say what would settle it.
- Wrong earlier: correct it at once, in plain words, without being asked.

## What it holds

`lib/core.mjs` holds the gate machinery shared by `svs` (svelte-strict), `pbg`
(pocketbase-go), `arch` and `gate` (done-gate), so that all behave identically:

- `.<tool>/state.json` written only by the CLI; task scope as globs; git baseline (`git stash create` or `HEAD`) so only NEW findings block; paths are relative to the project folder, which may be a sub-folder of the repository.
- Waivers in `.<tool>/waivers.md`, written `non` by the CLI, validated `oui` only by the user.
- `step <name> -- <cmd>` records an exit code bound to a hash of the changed tree.
- Common finish checks: no added comment (`lib/comments.mjs`, also used by `fix-root`), no document left behind, scope (a warning only under `done-gate`), every changed file verified on its current content, anti-calibration (suppressions, protected configs), naming-convention on changed files, steps on the current tree, waivers validated; then the report.
- The 3-failing-passes limit of `verify`, optional Claude Code hooks.

Tested through `lib/core.test.mjs`, `tests/run-svelte-strict-tests.sh`, `tests/run-pocketbase-go-tests.sh` and
`tests/run-done-gate-tests.sh`.
