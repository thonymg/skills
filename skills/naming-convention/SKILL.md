---
name: naming-convention
description: Structured naming convention system for code identifiers.
  Use when naming or renaming variables, functions, methods, classes, files,
  directories, DB tables/columns, routes, links, host labels, or CSS classes;
  when validating identifiers against a convention; or when the user mentions
  naming, camelCase, snake_case, kebab-case, prefixes, suffixes, folders,
  subdomains, or slugs. Enforces a closed vocabulary
  (prefix + entity + suffix) with per-language casing rules.
---

# Naming Convention

## Never lie, never guess

NEVER lie, to the user or in a report, not even by omission. "I don't know" is a
good answer; an invented one fails the task.

- State as fact only what you read or ran in this session, and say where: `path:line`, the command, its exit code.
- Never invent a file, function, flag, version, number, quote, test result or approval. Not sure it exists: look before you write it.
- Say first what failed, was skipped, blocked or not checked. "It passes" needs a run you saw finish.
- Call a guess a guess, and say what would settle it.
- Wrong earlier: correct it at once, in plain words, without being asked.

## QUICK REFERENCE — approved vocabulary (flat list)

For simple naming, use this table directly. Load the `vocabulary/` files only in
the cases listed under « When to load the vocabulary files » below.

| Category | Approved words |
|:---------|:---------------|
| **Prefixes (read)** | get, fetch, find, list |
| **Prefixes (write)** | create, update, delete, add, remove, set, send, upload |
| **Prefixes (verify)** | is, has, can, validate |
| **Prefixes (compute/transform)** | calculate, count, format, convert, parse, map, filter, serialize |
| **Prefixes (orchestrate/init)** | handle, process, execute, sync, init, build, generate, reset, new, must |
| **Prefixes (lifecycle)** | run, start, stop, open, close, load, save, apply, refresh, retry |
| **Prefixes (events/hooks)** | register, subscribe, unsubscribe, emit, connect, disconnect, toggle, notify, render, use, on |
| **Entities** | User, Session, Token, Role, Permission, Order, Cart, Item, Product, Payment, Invoice, Subscription, Message, Notification, Document, Report, Team, Project, Task, Event, Config, Log, Job, Request, Response, Error, Cache, Query |
| **Collections** | List, Page, Batch, Results |
| **Attributes** | Id, Code, Key, Hash, Password, Token, Name, Title, Description, Summary, Content, Status, Type, Priority, Count, Amount, Total, Price, Quantity, Limit, Offset, Date, Timestamp, Duration, Url, Path, Payload, Metadata, Version |
| **Infra suffixes** | Service, Repository, Controller, Middleware, Router, Gateway, Client, Adapter, Queue, Worker, Factory, Builder, Mapper, Validator, Processor, Handler, Provider, Store, Reducer, Model, DTO, Schema, Enum, Util, Config, Logger, Constant, Mock, Stub, Fixture, Mailer, Migration, Policy, Serializer, Job |
| **UI suffixes** | Page, Screen, Layout, Header, Footer, Sidebar, Card, List, Item, Table, Badge, Avatar, Chart, Nav, Menu, Tabs, Breadcrumb, Pagination, Modal, Drawer, Toast, Tooltip, Spinner, Skeleton, Form, Input, Select, Button, Toggle, Checkbox, Icon |
| **Connectors** | To, From, In, By, Per, Of (patterns 5 and 8 only) |

Exemptions (never flag): language/framework lifecycle (`constructor`, `render`,
`ngOnInit`, …), entry points (`main`), test conventions (`test_*`, `describe`, `it`),
Rails REST actions (`index`, `show`, `new`, `edit`, `create`, `update`, `destroy`),
Ruby predicates — a trailing `?` replaces the verify prefix (`active?`, not `is_active`).

## When to load the vocabulary files

| Situation | Files to read |
|:----------|:--------------|
| Formal validation of identifiers requested | The files matching the element type (below) |
| A candidate token is NOT in the quick reference | The matching category file + `vocabulary/custom.md` |
| The project may define extra words | `vocabulary/custom.md` |
| Method / function (deep check) | `vocabulary/prefixes.md` + relevant entity file |
| Variable / property (deep check) | `vocabulary/suffixes-attributes.md` + `vocabulary/suffixes-entities.md` |
| Class / module (deep check) | `vocabulary/suffixes-infrastructure.md` + `vocabulary/suffixes-entities.md` |
| UI component (deep check) | `vocabulary/suffixes-ui.md` + `vocabulary/suffixes-entities.md` |
| DB table / column (deep check) | `vocabulary/suffixes-entities.md` + `vocabulary/suffixes-attributes.md` |

Never invent a word: if a token is in neither the quick reference nor the loaded
files nor `custom.md`, the name is invalid — propose adding the word to `custom.md`.

---

## CASING — one rule per element type

| Element | Rule | Example |
|:--------|:-----|:--------|
| Variable / function — JS, TS, Java, C#, Dart | `camelCase` | `orderStatus`, `fetchUser()` |
| Variable / function — Python, Ruby | `snake_case` | `order_status`, `fetch_user()` |
| Variable / function / type — Go | `MixedCaps` | `orderStatus`, `FetchUser()`, `NewOrderService()` |
| Class / type / component — all languages | `PascalCase` | `UserService`, `OrderCard` |
| File — JS/TS modules, CSS, routes | `kebab-case` | `user-service.ts`, `order-card.css` |
| File — React/Vue/Flutter-web component | `PascalCase` | `UserCard.tsx` |
| File — Svelte component | `PascalCase` or `kebab-case` | `UserCard.svelte`, `order-list.svelte` |
| File — Go | `snake_case` | `order_service.go` |
| File — Python, Ruby, Dart | `snake_case` | `order_repository.py`, `user_service.dart` |
| File — Rails migration | timestamp + `snake_case` | `20240101120000_create_orders.rb` |
| File — Java, Kotlin, C# | `PascalCase` (= class name) | `UserService.java` |
| DB column / table | `snake_case` | `order_status`, `created_timestamp` |
| Global immutable constant | `SCREAMING_SNAKE_CASE` | `MAX_RETRY_COUNT` |
| Directory | same casing as the file rule for that language | `user-service/` (TS), `UserCard/` (React), `order_repository/` (Python) |
| URL path / link slug / CSS class | `kebab-case` | `/api/user-list`, `.order-card` |
| Host label (subdomain or hostname) | `kebab-case`, one label, no underscore | `order-service` in `order-service.example.com` |
| Env var derived from those tokens | `SCREAMING_SNAKE_CASE` | `ORDER_SERVICE_URL` |

⚠ Never apply kebab-case to Python/Dart/Ruby files or packages: `order-repository.py`
is not importable. The casing follows the language, the vocabulary stays identical.

## PATHS, LINKS, AND HOST LABELS

Same tokens on every surface. Only the casing changes. Do not invent a second name.

- A directory uses the file rule of its language. TypeScript: `user-service/`. React component directory: `UserCard/`. Python package: `order_repository/`.
- A link, route, or other URL path is kebab-case segments: `/api/user-list`. Do not put `userList` or `user_list` in a path.
- A host label is the single word between dots. It is kebab-case: `order-service.example.com`. Underscores are not a valid hostname label. The dot separates labels; it is not part of the name.
- An environment variable built from those tokens is `SCREAMING_SNAKE_CASE`: `ORDER_SERVICE_URL`.
- Tokens still come from the vocabulary. `order-service` is valid. `stuff-service` is not.
- Do not put account names, machine names, secret values, or a private inventory into the name.

A project whose files already follow another casing (Vue composables `useCart.ts` in
camelCase) declares it in `vocabulary/custom.md` under `## Custom File Casing` — match
the existing files rather than introducing a second convention.

---

## NAME PATTERNS — pick the first that fits

| # | Pattern | Example |
|:--|:--------|:--------|
| 1 | `[Prefix] + [Entity]` | `fetchUser()`, `deleteOrder()` |
| 2 | `[Prefix] + [Entity] + [Attribute]` | `getOrderStatus()`, `updateUserName()` |
| 3 | `[is/has/can/validate] + [Entity] + [Attribute?]` | `isUserActive()`, `hasPermission()` |
| 4 | `[Prefix] + [Entity] + [Collection]` | `fetchUserList()`, `listOrderPage()` |
| 5 | `[Prefix] + [EntityA] + To/From + [EntityB]` | `addItemToCart()` |
| 6 | `[Entity] + [Infra suffix]` | `UserService`, `OrderRepository` |
| 7 | `[Entity] + [UI suffix]` | `UserCard`, `PaymentForm` |
| 8 | `[Action] + [Entity] + DTO` | `CreateOrderDTO`, `UpdateUserNameDTO` |

---

## VALIDATION PROTOCOL — run on every name before delivering it

A name that needs an explanation is the wrong name: never add a comment to explain it, rename.

Decompose the identifier into tokens. Verify each token against the vocabulary.

```
fetchUserOrderList  →  fetch | User | Order | List
                          ↓       ↓       ↓      ↓
                       prefix  entity  entity  collection
                         ✅      ✅      ✅      ✅
```

**For each token ask:**
1. Is it a **prefix**? → present in the prefix list. One max, always first.
2. Is it an **entity**? → present in the entity list or `custom.md`.
3. Is it an **attribute / infra / UI / collection word**? → present in the matching category.
4. Is it a **connector** (`To`, `From`, `In`, `By`, `Per`, `Of`)? → allowed only in patterns 5 and 8.
5. **Token not found anywhere → name is INVALID. Do not deliver it.**

---

## MECHANICAL CHECK — run the linter

The protocol above is the judgment half; the scripted half runs **after** it, not instead
of it — a clean run does not mean the names are right.

```bash
<skill-dir>/linter/lint.sh <file-or-dir> [--since HEAD] [--json]
```

Run it after writing or renaming identifiers (the single file, not the repo), on an audit
request, and before reporting a rename as done. Exit 0 clean · 1 error · 2 usage.

- **Refactor or audit → no `--since`**: every finding is in scope; rename until clean,
  updating every call site.
- **Scoped change in an existing file → `--since HEAD`**: only what this change
  introduced; pre-existing violations go into the report, not into this diff.
- `--json` keeps output short. **Errors** (`CASING` `SCREAMING` `PREFIX` `COMPOUND`
  `VAGUE` `NUMBERED` `SUFFIX` `STANDALONE`) are fixed before delivering; **warnings**
  (`VOCAB?` `UNIT` `ENTITY?`) get an approved word or a `custom.md` proposal.

It checks declared identifiers only. You still judge `get` vs `fetch` vs `find`,
contextual redundancy, the right entity, directories, URL segments, host labels, and
identifiers it does not extract (parameters, locals, object-literal methods). Rules,
flags and exemptions: `linter/README.md`.

---

## AMBIGUOUS TOKENS — one canonical category each

These words appear in several categories. Resolve them with this table:

| Token | Canonical category | The other reading is allowed only when |
|:------|:-------------------|:---------------------------------------|
| `Item` | Entity (line item in a cart/order) | UI: last token of a list-row component (`UserListItem`) |
| `List` | Collection (end of a data name: `fetchUserList`) | UI: the whole PascalCase component is the list (`UserList`) |
| `Page` | UI (routed PascalCase component) | Collection: paginated data subset (`fetchOrderPage`) |
| `Config` | Infra suffix (`AppConfig` class/module) | Entity: a persisted configuration record |
| `Token` | Attribute (`sessionToken` field) | Entity: the auth domain itself (`TokenService`) |
| `Error` | Entity — any class ending in `Error` is valid | — |
| `Job` | Entity (a background process record) | Infra suffix: ActiveJob class (`ProcessPaymentJob`) |

---

## HARD RULES

- **One prefix per method.** `processAndSave()` ❌ — split into two methods.
- **No word outside the vocabulary.** Add it to `custom.md` first, then use it.
- **No contextual redundancy.** `user.getUserName()` ❌ → `user.getName()` ✅
- **No vague words.** `data`, `info`, `temp`, `flag`, `misc`, `stuff`, `thing` are forbidden everywhere.
- **One name across surfaces.** The directory, the link segment, and the host label use the same tokens. `user-svc` next to `user-service` is invalid.
- **No numbered identifiers.** `status2`, `error3` ❌ — name the actual concept.
- **No standalone infra suffix.** `Handler` ❌ → `OrderHandler` ✅
- **SCREAMING_SNAKE_CASE** only for true immutable constants. Never on `var` / `let`.
- **Units when ambiguous.** `duration` ❌ → `durationInSeconds` ✅ (the linter only
  enforces this on time units — `width`/`height`/`size` have a platform-implicit unit)
- **Classes are substantive nouns only.** `Ordering` ❌, `ManageUser` ❌

---

## RENAMING AN EXISTING IDENTIFIER — use the codebase graph

Grep misses re-exports, aliases and cross-service callers. With `codebase-memory-mcp`
(a stale index gives false « zero hits »: `index_status`, re-index if needed):
`search_graph(name_pattern=".*oldName.*")` for every occurrence, `trace_path(function_name="oldName", direction="both", depth=3)`
for callers and callees, rename every site, then `search_graph` again — zero hits = clean.
No MCP → Grep the repo and check re-export / barrel files by hand.

MCP names are bare, not callable as written. Prefix `cbm_` under pi,
`mcp__codebase-memory-mcp__` under Claude Code. Under pi, `trace_path`,
`query_graph`, `detect_changes`, `get_architecture` and `get_graph_schema`
need one `cbm_search_tools` call first.

## EXTENDING THE VOCABULARY

If a word is missing from the vocabulary, do not invent it.
Propose adding it to `vocabulary/custom.md` **in the target repo** (not in the skill) with
its category and definition — that is the file the linter reads, and each word only counts
for the section it sits under (a custom entity is not a valid prefix). Use the skill's own
`vocabulary/custom.md` as the template to create it.
Wait for confirmation before using it in any name.

---

## REFERENCE FILES — load only on demand

| File | Load when |
|:-----|:----------|
| `references/examples-by-domain.md` | User asks for examples |
| `references/language-specific-rules.md` | User asks about a specific language |
| `references/bootstrap-from-types.md` | User provides existing code to derive convention from |
| `references/extending-vocabulary.md` | User wants to add words via CLI |
| `linter/README.md` | You need the linter's rules, flags, or CI integration |
