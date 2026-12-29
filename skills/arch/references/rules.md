# Architecture rule catalog (generated — `arch gen-references`, do not edit)

Gate rules block `arch verify` and `arch finish` when NEW against the git baseline. Review findings and the checklist are reported without blocking.

## `arch/*` rules

| rule | class | area | what it enforces | fix |
|---|---|---|---|---|
| `arch/dispatch-over-if-chain` | gate | solid | Chained `if / else if` ladders (review at 3 branches, gate at 4+) violate Open/Closed. | Replace the ladder with a lookup dispatch table (`Record<Kind, Handler>` / `dict` / `map`) or an exhaustive union `switch`/`match`. |
| `arch/explicit-clock-random` | gate | purity | Functional Core modules do not read wall-clock time or random generators implicitly. | Pass `currentTimestamp`, `clock` or `generateId` as an explicit parameter. |
| `arch/feature-entry` | gate | structure | Cross-feature imports go exclusively through the target feature public entry (`index.*` / `__init__.py`). | Re-export the public contract from the target feature `index` and import from there. |
| `arch/file-size` | gate | structure | Source files stay small and cohesive (review > 200 non-blank lines, gate > 300). | Split the file along responsibility seams into sibling modules inside the feature. |
| `arch/flat-feature` | gate | structure | Feature folders stay flat (`src/<feature>/<file>`), with at most one internal split (`core/` and `adapters/`) for large features. | Flatten nested sub-folders into `src/<feature>/` (or at most `core/` + `adapters/`). |
| `arch/function-size` | gate | solid | Functions operate at one level of abstraction (review > 40 non-blank lines, gate > 60). | Extract pure helper steps so the function reads as a short pipeline. |
| `arch/max-params` | gate | solid | Functions accept at most 4 parameters. | Group cohesive inputs into a `readonly` record, or inject dependencies via a curried factory `(ports) => (input) => output`. |
| `arch/no-any-outside-adapter` | gate | purity | Weak escape-hatch types (`any`, `Any`, `interface{}`) are contained inside boundary adapters, never in Functional Core. | Parse `unknown` / raw payloads at the adapter boundary into narrow domain types. |
| `arch/no-boolean-flag-param` | gate | solid | Positional boolean flag parameters violate Single Responsibility by multiplexing two behaviors into one function. | Split into two named functions, pass a Strategy function, or use a named options object. |
| `arch/no-class-inheritance` | gate | fp | Implementation class inheritance (`extends`, concrete base classes) is replaced by function composition and tagged unions. | Compose pure functions, use discriminated unions, or inject a Strategy function instead of subclassing (custom `*Error` classes excluded). |
| `arch/no-cycle` | gate | structure | No circular dependency between files or feature modules. | Extract shared pure types or functions into a leaf module or `shared/`, or invert the dependency via a port parameter. |
| `arch/no-deep-nesting` | gate | solid | Control-flow nesting inside a function stays at or below 3 levels. | Flatten with early guard clauses at the top, extracted predicates, or `filter`/`map` pipelines. |
| `arch/no-deep-relative-import` | gate | structure | Relative imports climb at most 2 parent levels so import graphs stay simple and flat. | Flatten the folder structure, import through the target feature `index` entry, or use a configured path alias. |
| `arch/no-import-cascade` | gate | structure | No cascading re-exports (`export *`, re-exporting from another folder, or relaying exports through non-entry files). | Use explicit named re-exports of sibling modules only inside `index.*`; import dependencies directly from their owning feature entry. |
| `arch/no-interface` | gate | fp | TypeScript `interface` declarations are forbidden; use `type` aliases, generics and union types. | Replace `interface Foo` with `type Foo = { ... }` (using generics `<T>` and unions `A | B` / intersections `A & B` instead of `extends`). |
| `arch/no-junk-file` | gate | structure | Files are named after a domain entity or capability, never a generic junk drawer (`utils`, `helpers`, `common`, `misc`). | Rename and split by concept (e.g. `order-pricing.ts`, `date-format.ts`). |
| `arch/no-magic-value` | gate | fp | Magic numbers and repeated magic strings (>= 3 occurrences) are grouped into named constants or enums. | Move literals into a grouped `as const` object + union type (TS), `StrEnum`/`IntEnum` (Python), or typed `const (...)` block (Go). |
| `arch/no-module-let` | gate | fp | Mutable module-level state couples callers and breaks referential transparency. | Use immutable `const` bindings, or create state inside a factory called at the entry point. |
| `arch/no-param-mutation` | gate | fp | Functional Core functions never mutate input parameters or arrays in place. | Return a new object or collection (`{ ...item, status }`, `[...list, next]`). |
| `arch/no-stateless-class` | gate | fp | Single-method or static-only classes add OOP ceremony where a function or factory closure suffices. | Replace the class with a plain function, or a factory closure `createX(ports) => (input) => output`. |
| `arch/no-var` | gate | fp | `var` declarations are forbidden in JavaScript and TypeScript. | Use `const` by default (or `let` only for narrow local accumulators). |
| `arch/pure-core-no-io` | gate | purity | Functional Core modules perform zero direct I/O (filesystem, network, database, environment, DOM). | Move I/O into an adapter (`*-repository`, `*-gateway`, `*-client`, `*-store`) and pass plain values or port functions into the core. |
| `arch/small-port-interface` | gate | solid | Port contracts stay narrow under Interface Segregation (review at 4–5 methods, gate > 5). | Prefer single-function port types (`type FetchOrder = ...`) or 1–3 method consumer-owned `type` records (Go consumer interfaces / Python `Protocol`). |

## Review checklist (not decidable by a script)

| id | applies to | check |
|---|---|---|
| parse-at-boundary | shell | External inputs (HTTP, DB, CLI, env) are parsed once in the adapter into narrow domain types; core functions never re-validate raw shapes. |
| linear-shell | shell | Adapter and use-case factories read linearly (fetch → pure core calculation → persist/emit) without business branching in the shell. |
| exhaustive-unions | core | State transitions and domain errors use discriminated unions / frozen records with exhaustive handling rather than nullable optional fields. |
| rule-of-three-shared | core | `shared/` only holds pure types/helpers used by 3+ features; two similar blocks stay in their features until the third appears. |
| single-composition-root | entry | Concrete adapters are wired into pure core factories only in `index` / `main`, never imported directly by domain modules. |
| pure-core-direct-tests | test | Pure core functions are tested directly with values (and property tests where applicable), without mocks for I/O. |
| simple-import-structure | core | Imports stay flat and ordered in 3 groups (external packages → `shared` / feature `index` → sibling files) with no barrel-of-barrels re-export chains. |
| grouped-constants-enums | core | Domain constants, magic numbers and magic strings live together in a single `as const` enum object + union type, Python `Enum`, or Go typed `const (...)` block. |
| kiss-yagni | core | Avoid abstractions and stay pragmatic/concrete in FP: no wrapper layer, single-use helper or premature generalization; the only encouraged abstraction is strict `type` definitions and aliases (KISS & YAGNI). |
| fail-fast-explicit | shell | TypeScript uses `assertcheck` (guards → logic → postconditions, no silent `?.`/`??`/`if (!x) return` in logic). Other languages apply Negative Space Programming (explicit preconditions and postconditions, no swallowed errors or silent fallback defaults). |
