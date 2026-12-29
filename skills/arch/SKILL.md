---
name: arch
description: >-
  Script-gated software architecture workflow combining simple flat feature
  file structure, Functional Core / Imperative Shell, SOLID principles and
  functional design patterns, naming-convention and done-gate. Use whenever
  designing, scaffolding, structuring, splitting or refactoring modules, files,
  layers, ports/adapters or SOLID/FP patterns, or when the user mentions
  architecture, clean code, SOLID, functional core, design patterns, module
  boundaries or file structure. Bugs go through fix-root.
---

# arch — flat files, pure core, grounded FP

Every structural rule a script can decide is decided by `arch`, never by
claiming the code is clean. `arch` writes `.arch/state.json` itself;
never edit it.

Avoid abstractions as much as possible. Stay pragmatic, concrete and functional:
**the only encouraged abstraction is strict `type` definitions and type aliases**
(generics, unions, branded IDs). Plain data in, plain data out.

```bash
ARCH="node <skill-dir>/scripts/arch.mjs"
```

Resolve `<skill-dir>` from this file's path. Exit codes decide: **0** pass ·
**1** fail or unverified · **2** usage/environment · **3** only pre-existing
suite failures.

## Never lie, never guess

NEVER lie, to the user or in a report, not even by omission. "I don't know" is a
good answer; an invented one fails the task.

- State as fact only what you read or ran in this session, and say where: `path:line`, the command, its exit code.
- Never invent a file, function, flag, version, number, quote, test result or approval. Not sure it exists: look before you write it.
- Say first what failed, was skipped, blocked or not checked. "It passes" needs a run you saw finish.
- Call a guess a guess, and say what would settle it.
- Wrong earlier: correct it at once, in plain words, without being asked.

## Workflow (in this order, no step skipped)

Inside a `done-gate` task with `"strict": true` in `done-gate.json`, `gate start`
runs step 1 and `gate finish` runs step 7: do steps 2 to 6 only.

1. **Start** — `$ARCH start "<glob>" … --kind feature|refactor|scaffold|bug --files <files you will touch>`. One call: checks Node, git and sibling skills (`strict-core`, `naming-convention`, `fix-root`), detects languages, source roots, features and test runner, takes the git baseline (only NEW findings block; legacy debt is listed, never hidden), and prints only the needed sections of `references/`. `$ARCH doctor`, `env [--json]`, `route <files> [--full]` remain for diagnosis.
2. **Name & boundary first** — **always** load and apply **naming-convention** on every file, type, enum, constant, function, parameter and variable (never skip it, enforced again by `arch finish`). Place files using the flat feature layout below.
3. **Test first** — bugs follow **fix-root**. New behavior (`--kind feature`): record a red→green test with `$ARCH step test-first -- bash <fix-root-dir>/scripts/verify-test-first.sh "<test cmd>" -- <files…>`. Pure scaffolding (`--kind scaffold`) or behavior-preserving reshape (`--kind refactor`) still proves the suite at step 5.
4. **Verify** — `$ARCH verify <every touched source file>`. Fix every `GATE` finding (each rule's fix is printed once; `more: K — … --rule X` shows hidden ones). After 3 failing passes `arch` says STOP: ask the user, then `$ARCH start --resume`.
5. **Suite** — `$ARCH step suite -- bash <fix-root-dir>/scripts/verify-suite.sh "<suite cmd>" -- <files…>`.
6. **Encode boundaries** — `$ARCH sync --write` writes or updates the enforced module map (`modules`, `uses`, `entry`, `comments: "ban"`) for `done-gate.json` (drafted in `.done-gate/architecture.json` when none is declared yet, so the user adopts it with `gate approve architecture`).
7. **Finish** — `$ARCH finish`: scope, every changed source file verified on its current hash, cross-file entry and cycle checks against a baseline worktree, no added comment, no leftover `.md`/`.rst`/`.adoc` document, no lint/type suppression or `any` in core without a validated waiver, `naming-convention` clean on changed files, steps green on the current tree, all waivers validated.
8. **No comment, no leftover document** — never write a code comment, docstring or `archi-*.md` note. Types, names, tests and `done-gate.json` are the only documentation; `finish` refuses comments and created documents, then erases its own report once green.

A finding you believe is wrong: `$ARCH waive <rule> <file> <reason>` — written `non`; only the user turns it into `oui`. `$ARCH legacy-report` ranks existing SOLID/FP debt across the repo as a refactoring backlog.

## File structure — flat feature, pure core, thin shell

Organize by **feature** (domain capability), never by technical layer at the root:

```text
src/
  shared/
    index.ts
    result.ts
  order/
    index.ts
    order.ts
    order-pricing.ts
    order-repository.ts
    order.test.ts
```

- **Flat by default**: no nested sub-folders inside `src/<feature>/` (`flat-feature`). Split at most one level (`core/` and `adapters/`) only when a feature exceeds 7 source files.
- **One public door (`entry`)**: outside `src/order/`, callers import `src/order/index.ts` only (`feature-entry`). `index` wires adapters into pure core factories and re-exports the public contract.
- **No junk-drawer files**: `utils`, `helpers`, `common`, `misc` are forbidden (`no-junk-file`). Name every file after its entity or capability (`order-pricing.ts`, `currency-format.ts`). `shared/` holds only pure code used by 3+ features, with `uses: []`.
- **Simplest import structure**: keep imports in 3 ordered groups (external packages → `shared` / feature `index` → sibling files), at most 2 `../` levels (`no-deep-relative-import`), no `export *`, no cross-folder or non-entry re-export cascades (`no-import-cascade`).
- **No spaghetti, no magic values**: flatten control flow (`no-deep-nesting`, `dispatch-over-if-chain`, `function-size`) and group constants, magic numbers and repeated magic strings into `as const` enum objects + union types (TS), `StrEnum`/`IntEnum` (Python), or typed `const (...)` blocks (Go) (`no-magic-value`).
- **Functional Core vs Imperative Shell**:
  - Core files (`order.ts`, `order-pricing.ts`) are 100% pure: immutable data in, new data out, zero I/O (`pure-core-no-io`), zero `Date.now()` / `Math.random()` (`explicit-clock-random`), zero `any` (`no-any-outside-adapter`), zero parameter mutation (`no-param-mutation`).
  - Shell files (`*-repository`, `*-gateway`, `*-client`, `*-adapter`, `*-store`, `*-controller`, routes, `index`) own I/O, parse external payloads into domain types, and call the pure core.

## SOLID through Functional Programming

Classes and TypeScript `interface` declarations are not used. Prefer pure functions, `type` aliases, generics, immutable records, algebraic unions and function composition:

| Principle | OOP ceremony to avoid | Enforced FP pattern | Gate rule |
|:----------|:----------------------|:--------------------|:----------|
| **S** — Single Responsibility | 400-line service mixing I/O, branching and math; boolean mode flags | Short pure functions (one zoom level), cohesive files, separate functions instead of boolean flags | `file-size`, `function-size`, `no-boolean-flag-param` |
| **O** — Open / Closed | `BaseExporter` subclass hierarchy; long `if / else if` chains | Strategy passed as a function parameter; lookup dispatch table (`Record<Kind, Handler>`) or exhaustive union `switch`/`match` | `no-class-inheritance`, `dispatch-over-if-chain` |
| **L** — Liskov Substitution | Deep inheritance trees overriding base behavior; `interface extends` | Composition of functions, `type` aliases with generics and tagged unions (`Result<T, E>`, state unions) with explicit variants | `no-class-inheritance`, `no-interface` |
| **I** — Interface Segregation | 10-method `Repository` interface; 6-argument functions | Single-function port types (`type FetchOrder = (id: OrderId) => Promise<Order \| null>`) or 1–3 method consumer protocols; grouped `readonly` input records | `small-port-interface`, `max-params` |
| **D** — Dependency Inversion | `OrderService` class with constructor DI and 1 `execute()` method | Functional Core depends on nothing; factory closure `(deps) => (input) => output` wired once in `index` | `no-stateless-class`, `pure-core-no-io`, `no-module-let` |

## KISS, DRY, YAGNI & core practices

- **KISS** — flat folders, flat control flow, direct imports, no spaghetti (`flat-feature`, `no-deep-nesting`, `no-deep-relative-import`, `no-import-cascade`, `function-size`).
- **DRY (Rule of Three)** — group constants, magic numbers and repeated strings into enums / `as const` objects (`no-magic-value`); extract shared code to `shared/` only on the 3rd independent caller (no premature helper).
- **YAGNI / zero abstraction** — avoid abstractions altogether: no generic wrapper, no helper layer, no base/factory indirection with 1 caller, no speculative config flag (`no-boolean-flag-param`, `no-stateless-class`, `no-class-inheritance`). The only encouraged abstraction is **strict `type` definitions and aliases** (`no-interface`).
- **Fail fast & explicit errors** — parse once at the boundary into narrow `type` unions (`Result<T, E>`), never swallow errors or fall back silently; never mutate inputs (`no-param-mutation`, `no-any-outside-adapter`).
- **assertcheck (TS) / Negative Space Programming (other languages)** — every TypeScript module uses [assertcheck](https://thonymg.github.io/assertcheck/) (`assertcheck-new` / `assertcheck-existing`, [skills](https://thonymg.github.io/assertcheck/skills/)) as its baseline: **guards → logic → postconditions**, explicit invariant `msg`, no silent `?.`, `??` or `if (!x) return` inside the logic block. In Python, Go and other languages, apply the same **Negative Space Programming** pattern natively (explicit precondition guards, clean logic without silent fallbacks, postcondition assertions before return).
- **Composition over inheritance / Law of Demeter** — depend only on narrow consumer ports and sibling `index` entries (`feature-entry`, `small-port-interface`, `no-cycle`).

## Combining sibling skills

- **naming-convention** (required): pure functions start with `calculate`, `validate`, `parse`, `format`, `convert`, `map`, `filter`, `build`, `is`, `has`, `can`; boundary ports/adapters use `fetch`, `save`, `send`, `load`, `upload` and `Repository`, `Gateway`, `Client`, `Adapter`, `Store`; factories use `create` / `New`.
- **done-gate** (recommended): `$ARCH sync --write` encodes the feature boundaries in `done-gate.json` (`--strict` makes `gate` run `arch` automatically).
- **fix-root** (required): red→green test and suite verification gates.
- **assertcheck** (`assertcheck-new` / `assertcheck-existing`, recommended for TypeScript): baseline contract-first guards and postconditions (`import { assert, check } from "assertcheck"`). For other languages, enforce Negative Space Programming with explicit precondition/postcondition checks.
- **svelte-strict** / **pocketbase-go**: keep `.svelte` views and PocketBase hooks/routes as thin shells delegating business rules to pure core modules.

## References — `arch start` prints only what the touched files need

| Tag | File | Contents |
|:----|:-----|:---------|
| core, shell, entry, scaffold | [references/structure.md](references/structure.md) | Flat feature layout, Functional Core / Imperative Shell, pure core vs adapter contracts, compiling stubs |
| patterns, refactor | [references/patterns.md](references/patterns.md) | SOLID in FP, Strategy/Dispatch/Factory-DI/Pipeline/Parse-don't-validate in TS, Python and Go, slicing OOP refactors |
| — | [references/rules.md](references/rules.md) | Generated catalog of every `arch/*` gate, review rule and checklist item |

## Optional Claude Code hooks

```json
{ "hooks": {
  "PostToolUse": [{ "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "node <skill-dir>/scripts/arch.mjs hook post-tool-use" }] }],
  "Stop": [{ "hooks": [{ "type": "command", "command": "node <skill-dir>/scripts/arch.mjs hook stop" }] }]
} }
```

## Code graph (codebase-memory)

Optional; `arch` has its own import resolver. MCP names are bare: prefix
`mcp__codebase-memory-mcp__` under Claude Code, or `cbm_` under pi (where
`trace_path`, `query_graph`, `detect_changes`, `get_architecture` and
`get_graph_schema` need one `cbm_search_tools` call first). Check
`check_index_coverage` before relying on graph results; fall back to grep and
`$ARCH legacy-report` when unindexed.

- Before splitting or moving a module: `get_architecture` and `trace_path(direction="both")` to map callers.
- After refactoring: `detect_changes()` to confirm blast radius stays inside the feature boundary.
