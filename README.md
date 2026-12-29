# Skills

A curated collection of [Agent Skills](https://agentskills.io/home) for Claude Code and other AI coding agents.

GitHub: https://github.com/thonymg/skills

## What is a "Skill"?

A skill is a small, self-contained prompt bundle (a `SKILL.md` + optional references/vocabulary) that teaches an agent:

- **When** to activate (trigger phrases in the `description` frontmatter)
- **What** rules to follow
- **How** to produce consistent outputs (examples, checklists, vocabularies)

## Installation

```bash
pnpx skills add thonymg/skills --skill='*'
npx skills add thonymg/skills --skill='*'
bunx skills add thonymg/skills --skill='*'
```

Or install globally with `-g`. Learn more at [vercel-labs/skills](https://github.com/vercel-labs/skills).

## Skills

| Skill | Description | Triggers |
|-------|-------------|----------|
| [done-gate](skills/done-gate) | Default workflow for code tasks, where "done" is an exit code — checklist proven red without the code, enforced architecture, journeys replayed in the real app, permanent checks that only ratchet up, new-findings-only lint, model-free orchestration of cheap-model swarms | architecture, swarm, implement, add, modify, refactor, definition of done, checklist, ajoute, implémente |
| [arch](skills/arch) | Deterministic SOLID + Functional Programming architecture workflow — one CLI (`arch`): flat feature folders with a single `index` entry, Functional Core / Imperative Shell purity, 23 tested structural & FP design-pattern rules (TS/JS/Svelte, Python, Go), synced into `done-gate.json` and paired with `naming-convention` | architecture, SOLID, functional core, design patterns, file structure, module boundaries, scaffold, clean code |
| [naming-convention](skills/naming-convention) | Structured naming convention system — syntax, semantics, and grammar rules for variables, functions, classes, files, and more | naming, convention, prefix, suffix, camelCase, snake_case, identifier |
| [fix-root](skills/fix-root) | Root-cause-first bug fix — ≥3 hypotheses before picking one, evidence and impact map via the codebase graph, failing test first, minimal fix, then re-verifies impact/consequences with the same graph before the full suite | fix this bug, corrige ce bug, root cause, RCA, cause profonde, debug this error, resolve this exception |
| [svelte-strict](skills/svelte-strict) | Deterministic Svelte 5 (runes) + SvelteKit + shadcn-svelte workflow — one CLI (`svs`) scopes the task, lints with the project's compiler + eslint-plugin-svelte + 44 tested rules, blocks only NEW findings vs a git baseline, forbids silent suppressions/config loosening, generates the report | svelte, sveltekit, runes, $state, $derived, $effect, load, form actions, shadcn-svelte, migrate Svelte 4 |
| [pocketbase-go](skills/pocketbase-go) | Deterministic PocketBase-as-a-Go-framework workflow — one CLI (`pbg`): 12 tested PocketBase analyzers + staticcheck + gofmt (new findings only), then an ephemeral PocketBase built from the project: API rules, a blocking access matrix (anon/owner/other + spoofing/ownership probes), migrations reversible against the baseline | pocketbase, OnRecordCreate, OnServe, e.Next, txApp, migrations, API rules, access control |
| [shoulder](skills/shoulder) | Share a live terminal or browser (Chrome, Safari) between a person and an agent with the `shoulder` CLI over `curl` | shoulder, curl --unix-socket, look over shoulder, shared terminal, shared browser |
| [strict-core](skills/strict-core) | Shared gate machinery of done-gate, svelte-strict and pocketbase-go (state, git baseline, scope, user-validated waivers, steps, finish, report) — a library, never invoked directly | — |

### done-gate

One CLI, `gate` ([SKILL.md](skills/done-gate/SKILL.md)): `start` → `lock` (every check of the checklist must fail without the code of the task) → code → `finish`. `status` tells what changed, what waits for the user and the next command.

- `start` sets the project up on its own: it registers the test, type and build commands that already pass (never one that looks like it publishes, migrates or resets data), drafts the architecture from the real imports, and runs `svelte-strict` or `pocketbase-go` inside when the task touches their files, with one `finish` for both.
- The user is asked only for irreversible lines, architecture rules, a changed journey or `app`, and exceptions: they run `approve` in their own terminal. A checklist needs no approval; it can be added to along the way, never weakened.
- A file changed outside the scope, or no declared architecture, is a warning.

- `learn` turns a correction into a permanent check that must fail when added; `require` records the suite. `done-gate.json` only ratchets up.
- `architecture` in `done-gate.json` declares modules, allowed imports, entries and bans; the user adopts the draft with `gate approve architecture`, `gate map` shows the real imports, `gate arch` lists violations, `finish` blocks new ones (TS/JS/Svelte, Python, Go).
- `app` and `features` declare how the web app runs and what a person does in it; `gate use` plays the journeys in a real local Chrome, `finish` replays the ones the task touched and keeps screenshots.
- Web apps: `gate use --live` opens one Chrome window shared through `shoulder` and records what you or the agent do as steps; `gate use --playwright` turns the green journeys into `e2e/journeys.e2e.ts`, and `finish` refuses a stale or hand-edited one.
- Code is the only source of truth: `finish` refuses new comments (every language) and documents the task leaves behind, then erases its own; `gate comments` lists legacy ones. Same rule in svelte-strict, pocketbase-go and fix-root.
- `gate swarm` hands violations to cheap workers (Haiku, Qwen, any command) in parallel worktrees; a script judges and integrates on a side branch, no orchestrating model.
- Irreversible lines (delete, drop, send, pay, publish, migration) need the user's approval.
- With an oxlint config (Cloudflare preset), only findings the task adds block; no rule is turned off.
- Requires `strict-core` and `naming-convention`; `gate use --live` also needs `shoulder`.

### arch

Software architecture where SOLID, Functional Programming and simple file layout are enforced by an exit code:

- **One CLI, `arch`** ([SKILL.md](skills/arch/SKILL.md)): `start --files …` (checks sibling skills, detects languages/roots/test runner, takes the git baseline, prints only the needed `structure.md` / `patterns.md` sections) → `verify` (23 `arch/*` rules across TS/JS/Svelte, Python and Go, new findings only, 3-pass limit) → `step` (`fix-root` test-first and suite gates) → `sync --write` (encodes modules, public `entry` doors and `comments: "ban"` for `done-gate.json`) → `finish`.
- **Flat features + Functional Core / Imperative Shell**: feature folders stay flat (`no-junk-file`, `flat-feature`) behind one public `index` door (`feature-entry`, `no-cycle`); Functional Core modules stay pure and deterministic (`pure-core-no-io`, `explicit-clock-random`, `no-any-outside-adapter`, `no-param-mutation`, `no-module-let`), while `*-repository` / `*-gateway` / `*-client` / `*-adapter` / `*-store` shells parse inputs at the boundary and perform I/O.
- **SOLID through FP patterns**: Strategy functions and lookup dispatch tables instead of subclassing (`no-class-inheritance`, `dispatch-over-if-chain`) or boolean flags (`no-boolean-flag-param`), factory closures instead of single-method service classes (`no-stateless-class`), narrow consumer ports (`small-port-interface`, `max-params`), and short linear functions (`function-size`, `no-deep-nesting`). Catalog generated from rule metadata: [rules.md](skills/arch/references/rules.md).
- Runs standalone or inside `done-gate` (`"strict": true` in `done-gate.json`); requires `strict-core`, `naming-convention` and `fix-root`.

### naming-convention

- Applies a 3-layer convention: **Syntax** (casing), **Semantics** (noun/verb roles), **Grammar** (closed prefix+suffix vocabulary)
- Proposes compliant names and refactors in any language (JS/TS, Python, Java/Kotlin, SQL, routes/CSS…)
- Detects and fixes common anti-patterns:
  - Contextual redundancy: `user.getUserName()` → `user.getName()`
  - Forbidden vague words: `data`, `info`, `temp`, `x`
  - Mixed responsibilities: `processAndSaveOrder()` → split into 2 actions
  - Infra suffix alone: `Manager/Handler/Helper` must be paired with an entity
- Ships a deterministic linter (`tests/`) plus per-domain vocabularies and language rules in reference files

### fix-root

One sequence — diagnose, fix, verify — leaning on `codebase-memory-mcp` at
every phase, not just to locate the bug.

- **Diagnose**: ≥3 hypotheses for the cause before picking one
  (anchoring-bias gate — no single first-guess diagnosis), each backed by
  cited evidence from `trace_path`/`search_graph`/`get_code_snippet`/
  `query_graph`; other hypotheses rejected with evidence, not assumption.
- **Fix**: maps every caller/consumer before touching code
  (`trace_path(direction="both")`), writes a failing test first, applies
  the minimal diff at the root cause only — no refactor mixed in.
- **Verify**: re-runs the same graph calls post-fix and diffs the result
  against the pre-fix baseline — `detect_changes()` for the real blast
  radius, `trace_path` again to catch scope creep, `search_graph` to
  confirm no sibling occurrence of the same bug was left behind, then the
  full suite and a separate self-critique pass before reporting.
- Needs the sibling `strict-core` and Node to close: it checks that the fix adds no comment.

### svelte-strict

Svelte work where "done" is an exit code, not a claim:

- **One CLI, `svs`** ([SKILL.md](skills/svelte-strict/SKILL.md)): `start --files …` (one call: checks the toolchain, detects the real Svelte/Kit/shadcn versions with no defaults, takes the git baseline, prints only the reference sections the files need; `doctor`/`env`/`route` remain for diagnosis) → `verify` (grouped by rule with its fix, capped at 20 lines then `more: K — … --rule X`; project compiler + ESLint, 3-pass limit) → `step` (records fix-root's `verify-test-first.sh`/`verify-suite.sh`) → `finish` (scope, hash-bound verification, anti-calibration, `svelte-check` vs a baseline worktree, naming-convention, validated waivers) → generated `report.md`.
- **ESLint is the engine** ([tooling/](skills/svelte-strict/tooling)): eslint-plugin-svelte rules reused first, plus 44 `svelte-strict/*` rules (runes, state, SSR leaks via an import graph, SvelteKit load/forms/hooks/remote functions, shadcn-svelte composition) each with RuleTester good/bad cases. Catalog generated from rule metadata: [rules.md](skills/svelte-strict/references/rules.md).
- **Legacy projects**: only findings the change adds block; `svs legacy-report` lists the rest as the migration work list. Waivers are proposed by the agent and validated only by the user.
- Requires the sibling skills `fix-root` and `naming-convention`; tooling installs with `svs doctor --install` (pinned `npm ci`).

### pocketbase-go

PocketBase used as a Go framework, where "done" is an exit code:

- **`pbg`** ([SKILL.md](skills/pocketbase-go/SKILL.md)): `start --files …` reads the real version and module path from `go.mod` (PocketBase moved to `ganigeorgiev.com` in v0.41; GitHub is frozen at v0.40.6), takes the baseline and prints only the needed reference sections → `verify` → `step` → `finish`; `doctor`/`env`/`route` remain for diagnosis.
- **Code**: 12 `go/analysis` analyzers with analysistest good/bad cases ([catalog](skills/pocketbase-go/references/rules.md)) — `e.Next()`, `txApp`/`e.App`, bound filters, `{param}` routes, closed filesystems, reversible migrations, Automigrate, cron ids, ignored errors, mail sender, settings cache, route auth — plus pinned staticcheck and gofmt, built with the project's Go toolchain.
- **Runtime**: an ephemeral PocketBase built from the project (never under `/tmp`, so Automigrate stays off) validates every API rule, runs `pb-access.json` — the access specification, blocking: every collection with rules is covered for anon/owner/other plus spoofing and ownership probes — and checks that reverting the task's new migrations gives back exactly the baseline schema. Deny statuses were measured on v0.42.3, not copied from docs.
- Requires `strict-core`, `fix-root` and `naming-convention` (which now reads `.go` and `.svelte`).

### shoulder

Share a live terminal or browser with an agent through the [`shoulder`](https://github.com/boldsoftware/shoulder) CLI: connecting to a pasted line, starting sessions, every terminal and browser endpoint. Plain `curl`, so it works in any harness.

## How It Works

Each skill is a `SKILL.md` with YAML frontmatter that tells the agent **when** and **how** to activate. Skills are triggered on-demand from the `description` field — e.g. `fix-root` activates on "fix this bug", "corrige ce bug", "root cause"; `naming-convention` on any naming/convention question.

## Testing

Two layers, both wired for CI:

- **Linter regression tests** — deterministic, free, run on every push (`.github/workflows/ci.yml`):

  ```bash
  npm test          # or: bash tests/run-linter-tests.sh
  ```

  Fixtures live in `tests/fixtures/` (`violations/` with known counts, `clean/` with zero, `custom-vocab/` proving `vocabulary/custom.md` is honored). Expected counts per check are pinned in `tests/expected.json`.

- **Skill trigger evals** — one prompt set per skill in `evals/*.json` (`naming-convention`, `done-gate`, `arch`, `fix-root`, `svelte-strict`, `pocketbase-go`), played through `claude -p` in a throwaway workspace (costs API budget; manual workflow `evals.yml`):

  ```bash
  python3 evals/run-evals.py fix-root --dry-run       # list cases, no API calls
  python3 evals/run-evals.py fix-root --trials 3
  python3 evals/run-evals.py fix-root --without-skill # retirement test (baseline)
  ```

  Each run reports tool calls, `total_tokens` (input + cache + output) and cost, and writes the medians to `evals/results/<skill>-<mode>.json`: compare a change against the stored run — tokens may only go down if the score does not.

  Each case asserts whether the skill should trigger and which regexes the final answer must (or must not) match. Cases cover nominal moves, guard rails (no drive-by refactor), and negative prompts that must NOT trigger. Run `--without-skill` quarterly: if the bare model passes, the skill section is absorbed — slim it down.

### Adding a Skill

1. Create `skills/<name>/SKILL.md` with frontmatter (`name`, `description`)
2. Add `references/` and `languages/` for deeper context (optional)
3. Add an eval spec `evals/<name>.json` and register the name in `.github/workflows/evals.yml` options
4. Update the table above

## License

MIT
