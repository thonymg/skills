import path from 'node:path';

export const SEVERITY = Object.freeze({ GATE: 'gate', REVIEW: 'review' });
export const FILE_ROLE = Object.freeze({ CORE: 'core', SHELL: 'shell', ENTRY: 'entry', TEST: 'test' });
export const RULE_AREA = Object.freeze({ STRUCTURE: 'structure', PURITY: 'purity', FP: 'fp', SOLID: 'solid' });
export const TASK_KIND = Object.freeze({ BUG: 'bug', FEATURE: 'feature', REFACTOR: 'refactor', SCAFFOLD: 'scaffold' });
export const ENCODING = Object.freeze({ UTF8: 'utf8' });
export const CLI_OPTION = Object.freeze({ QUIET: '--quiet', JSON: '--json', FULL: '--full', WRITE: '--write', STRICT: '--strict', CHECK: '--check', RULE: '--rule' });
export const MAX_GIT_BUFFER_BYTES = 64 << 20;
export const NODE_MIN_VERSION = Object.freeze({ MAJOR_CURRENT: 24, MAJOR_LTS: 22, MINOR_LTS: 13, MAJOR_OLD: 20, MINOR_OLD: 19 });
export const PY_DOCSTRING_QUOTE_LEN = 3;

export const ANALYZABLE_RE = /\.((m|c)?(j|t)sx?|svelte|py|go)$/;
const TEST_PATH_RE = /(\.|_)(test|spec)\.[^/]+$|(^|\/)(tests?|__tests__|testdata|fixtures)\/|(^|\/)test_[^/]+\.py$/;
const ENTRY_PATH_RE = /(^|\/)(index|main|app|server|cli|mod|arch|svs|pbg|gate)\.[^/]+$|(^|\/)__init__\.py$|(^|\/)(\+(page|layout|server|error)[^/]*|hooks\.(server|client)\.[^/]+|[^/]+\.remote\.[^/]+)$|(^|\/)cmd\//;
const SHELL_DIR_RE = /(^|\/)(adapters?|infra|infrastructure|io|db|http|api|routes|controllers|repositories|gateways|clients|stores|ui|views|pages|components)\//;
const SHELL_FILE_RE = /[-_](repository|gateway|client|adapter|store|controller|router|middleware|mailer|queue|worker|logger|migration|handler|shell|cli)\.[^/]+$|(Repository|Gateway|Client|Adapter|Store|Controller|Router|Middleware|Mailer|Queue|Worker|Logger|Handler)\.[^/]+$|\.(svelte|tsx|jsx|vue)$/;
export const JUNK_STEMS = new Set(['utils', 'util', 'helpers', 'helper', 'common', 'misc', 'stuff', 'temp', 'tmp']);

export const LIMITS = {
  fileGateLines: 300,
  fileReviewLines: 200,
  fnGateLines: 60,
  fnReviewLines: 40,
  maxParams: 4,
  maxNesting: 3,
  ifChainGate: 4,
  ifChainReview: 3,
  portGateMethods: 5,
  portReviewMethods: 4,
  maxFeatureDepth: 1,
  maxRelativeParentSteps: 2,
  magicStringRepeatGate: 3,
  magicStringMinLength: 4,
};

export const IO_PATTERNS = {
  js: {
    imports: /^(node:)?(fs(\/promises)?|http|https|http2|net|tls|dgram|child_process|worker_threads|sqlite)$|^(axios|undici|node-fetch|pg|mysql2?|better-sqlite3|sqlite3|redis|ioredis|mongodb|mongoose|@prisma\/client|drizzle-orm)$/,
    calls: [[/\bfetch\s*\(/, 'fetch()'], [/\bprocess\.env\b/, 'process.env'], [/\b(localStorage|sessionStorage)\b/, 'web storage'], [/\b(document|window)\.[A-Za-z_$]/, 'DOM global']],
    nondet: [[/\bDate\.now\s*\(/, 'Date.now()'], [/\bnew\s+Date\s*\(\s*\)/, 'new Date()'], [/\bMath\.random\s*\(/, 'Math.random()'], [/\bcrypto\.randomUUID\s*\(/, 'crypto.randomUUID()']],
  },
  py: {
    imports: /^(requests|httpx|aiohttp|urllib\.request|sqlite3|psycopg2?|asyncpg|sqlalchemy|pymongo|redis|subprocess|socket|boto3)(\.|$)/,
    calls: [[/\bos\.environ\b/, 'os.environ'], [/\bopen\s*\(/, 'open()']],
    nondet: [[/\bdatetime\.(now|utcnow)\s*\(/, 'datetime.now()'], [/\btime\.time\s*\(/, 'time.time()'], [/\brandom\.(random|randint|randrange|choice|shuffle)\s*\(/, 'random.*'], [/\buuid\.uuid4\s*\(/, 'uuid.uuid4()']],
  },
  go: {
    imports: /^(net\/http|database\/sql|os\/exec|net|syscall)$/,
    calls: [[/\bos\.(Open|OpenFile|Create|ReadFile|WriteFile|Remove|RemoveAll|MkdirAll|Getenv|LookupEnv)\s*\(/, 'os I/O or env'], [/\bhttp\.(Get|Post|Head|Do|DefaultClient)\b/, 'net/http call']],
    nondet: [[/\btime\.Now\s*\(/, 'time.Now()'], [/\brand\.(Int|Intn|IntN|Int64|Float64|Read)\s*\(/, 'rand.*']],
  },
};

const buildRule = (area, description, fix) => ({ class: SEVERITY.GATE, area, description, fix });

export const RULES = {
  'no-junk-file': buildRule(RULE_AREA.STRUCTURE, 'Files are named after a domain entity or capability, never a generic junk drawer (`utils`, `helpers`, `common`, `misc`).', 'Rename and split by concept (e.g. `order-pricing.ts`, `date-format.ts`).'),
  'flat-feature': buildRule(RULE_AREA.STRUCTURE, 'Feature folders stay flat (`src/<feature>/<file>`), with at most one internal split (`core/` and `adapters/`) for large features.', 'Flatten nested sub-folders into `src/<feature>/` (or at most `core/` + `adapters/`).'),
  'file-size': buildRule(RULE_AREA.STRUCTURE, `Source files stay small and cohesive (review > ${LIMITS.fileReviewLines} non-blank lines, gate > ${LIMITS.fileGateLines}).`, 'Split the file along responsibility seams into sibling modules inside the feature.'),
  'feature-entry': buildRule(RULE_AREA.STRUCTURE, 'Cross-feature imports go exclusively through the target feature public entry (`index.*` / `__init__.py`).', 'Re-export the public contract from the target feature `index` and import from there.'),
  'no-deep-relative-import': buildRule(RULE_AREA.STRUCTURE, `Relative imports climb at most ${LIMITS.maxRelativeParentSteps} parent levels so import graphs stay simple and flat.`, 'Flatten the folder structure, import through the target feature `index` entry, or use a configured path alias.'),
  'no-import-cascade': buildRule(RULE_AREA.STRUCTURE, 'No cascading re-exports (`export *`, re-exporting from another folder, or relaying exports through non-entry files).', 'Use explicit named re-exports of sibling modules only inside `index.*`; import dependencies directly from their owning feature entry.'),
  'no-cycle': buildRule(RULE_AREA.STRUCTURE, 'No circular dependency between files or feature modules.', 'Extract shared pure types or functions into a leaf module or `shared/`, or invert the dependency via a port parameter.'),
  'pure-core-no-io': buildRule(RULE_AREA.PURITY, 'Functional Core modules perform zero direct I/O (filesystem, network, database, environment, DOM).', 'Move I/O into an adapter (`*-repository`, `*-gateway`, `*-client`, `*-store`) and pass plain values or port functions into the core.'),
  'explicit-clock-random': buildRule(RULE_AREA.PURITY, 'Functional Core modules do not read wall-clock time or random generators implicitly.', 'Pass `currentTimestamp`, `clock` or `generateId` as an explicit parameter.'),
  'no-any-outside-adapter': buildRule(RULE_AREA.PURITY, 'Weak escape-hatch types (`any`, `Any`, `interface{}`) are contained inside boundary adapters, never in Functional Core.', 'Parse `unknown` / raw payloads at the adapter boundary into narrow domain types.'),
  'no-class-inheritance': buildRule(RULE_AREA.FP, 'Implementation class inheritance (`extends`, concrete base classes) is replaced by function composition and tagged unions.', 'Compose pure functions, use discriminated unions, or inject a Strategy function instead of subclassing (custom `*Error` classes excluded).'),
  'no-stateless-class': buildRule(RULE_AREA.FP, 'Single-method or static-only classes add OOP ceremony where a function or factory closure suffices.', 'Replace the class with a plain function, or a factory closure `createX(ports) => (input) => output`.'),
  'no-interface': buildRule(RULE_AREA.FP, 'TypeScript `interface` declarations are forbidden; use `type` aliases, generics and union types.', 'Replace `interface Foo` with `type Foo = { ... }` (using generics `<T>` and unions `A | B` / intersections `A & B` instead of `extends`).'),
  'no-var': buildRule(RULE_AREA.FP, '`var` declarations are forbidden in JavaScript and TypeScript.', 'Use `const` by default (or `let` only for narrow local accumulators).'),
  'no-module-let': buildRule(RULE_AREA.FP, 'Mutable module-level state couples callers and breaks referential transparency.', 'Use immutable `const` bindings, or create state inside a factory called at the entry point.'),
  'no-param-mutation': buildRule(RULE_AREA.FP, 'Functional Core functions never mutate input parameters or arrays in place.', 'Return a new object or collection (`{ ...item, status }`, `[...list, next]`).'),
  'no-magic-value': buildRule(RULE_AREA.FP, `Magic numbers and repeated magic strings (>= ${LIMITS.magicStringRepeatGate} occurrences) are grouped into named constants or enums.`, 'Move literals into a grouped `as const` object + union type (TS), `StrEnum`/`IntEnum` (Python), or typed `const (...)` block (Go).'),
  'no-boolean-flag-param': buildRule(RULE_AREA.SOLID, 'Positional boolean flag parameters violate Single Responsibility by multiplexing two behaviors into one function.', 'Split into two named functions, pass a Strategy function, or use a named options object.'),
  'max-params': buildRule(RULE_AREA.SOLID, `Functions accept at most ${LIMITS.maxParams} parameters.`, 'Group cohesive inputs into a `readonly` record, or inject dependencies via a curried factory `(ports) => (input) => output`.'),
  'function-size': buildRule(RULE_AREA.SOLID, `Functions operate at one level of abstraction (review > ${LIMITS.fnReviewLines} non-blank lines, gate > ${LIMITS.fnGateLines}).`, 'Extract pure helper steps so the function reads as a short pipeline.'),
  'no-deep-nesting': buildRule(RULE_AREA.SOLID, `Control-flow nesting inside a function stays at or below ${LIMITS.maxNesting} levels.`, 'Flatten with early guard clauses at the top, extracted predicates, or `filter`/`map` pipelines.'),
  'dispatch-over-if-chain': buildRule(RULE_AREA.SOLID, `Chained \`if / else if\` ladders (review at ${LIMITS.ifChainReview} branches, gate at ${LIMITS.ifChainGate}+) violate Open/Closed.`, 'Replace the ladder with a lookup dispatch table (`Record<Kind, Handler>` / `dict` / `map`) or an exhaustive union `switch`/`match`.'),
  'small-port-interface': buildRule(RULE_AREA.SOLID, `Port contracts stay narrow under Interface Segregation (review at ${LIMITS.portReviewMethods}–${LIMITS.portGateMethods} methods, gate > ${LIMITS.portGateMethods}).`, 'Prefer single-function port types (`type FetchOrder = ...`) or 1–3 method consumer-owned `type` records (Go consumer interfaces / Python `Protocol`).'),
};

export const CHECKLIST = [
  { id: 'parse-at-boundary', when: FILE_ROLE.SHELL, text: 'External inputs (HTTP, DB, CLI, env) are parsed once in the adapter into narrow domain types; core functions never re-validate raw shapes.' },
  { id: 'linear-shell', when: FILE_ROLE.SHELL, text: 'Adapter and use-case factories read linearly (fetch → pure core calculation → persist/emit) without business branching in the shell.' },
  { id: 'exhaustive-unions', when: FILE_ROLE.CORE, text: 'State transitions and domain errors use discriminated unions / frozen records with exhaustive handling rather than nullable optional fields.' },
  { id: 'rule-of-three-shared', when: FILE_ROLE.CORE, text: '`shared/` only holds pure types/helpers used by 3+ features; two similar blocks stay in their features until the third appears.' },
  { id: 'single-composition-root', when: FILE_ROLE.ENTRY, text: 'Concrete adapters are wired into pure core factories only in `index` / `main`, never imported directly by domain modules.' },
  { id: 'pure-core-direct-tests', when: FILE_ROLE.TEST, text: 'Pure core functions are tested directly with values (and property tests where applicable), without mocks for I/O.' },
  { id: 'simple-import-structure', when: FILE_ROLE.CORE, text: 'Imports stay flat and ordered in 3 groups (external packages → `shared` / feature `index` → sibling files) with no barrel-of-barrels re-export chains.' },
  { id: 'grouped-constants-enums', when: FILE_ROLE.CORE, text: 'Domain constants, magic numbers and magic strings live together in a single `as const` enum object + union type, Python `Enum`, or Go typed `const (...)` block.' },
  { id: 'kiss-yagni', when: FILE_ROLE.CORE, text: 'Avoid abstractions and stay pragmatic/concrete in FP: no wrapper layer, single-use helper or premature generalization; the only encouraged abstraction is strict `type` definitions and aliases (KISS & YAGNI).' },
  { id: 'fail-fast-explicit', when: FILE_ROLE.SHELL, text: 'TypeScript uses `assertcheck` (guards → logic → postconditions, no silent `?.`/`??`/`if (!x) return` in logic). Other languages apply Negative Space Programming (explicit preconditions and postconditions, no swallowed errors or silent fallback defaults).' },
];

export const isAnalyzableFile = (relFile) => ANALYZABLE_RE.test(relFile) && !relFile.endsWith('.d.ts');

const EXTENSION_LANGUAGE = [
  [(file) => file.endsWith('.py'), 'py'],
  [(file) => file.endsWith('.go'), 'go'],
  [(file) => file.endsWith('.svelte'), 'svelte'],
  [(file) => ANALYZABLE_RE.test(file), 'js'],
];

export function getFileLanguage(relFile) {
  const hit = EXTENSION_LANGUAGE.find(([matches]) => matches(relFile));
  return hit ? hit[1] : null;
}

export function isTypeScriptFile(relFile, text = '') {
  if (/\.(m|c)?tsx?$/.test(relFile)) return true;
  return relFile.endsWith('.svelte') && /<script\b[^>]*\blang\s*=\s*["']ts["']/.test(text);
}

export const formatCatalogMarkdown = () => [
  '# Architecture rule catalog (generated — `arch gen-references`, do not edit)', '',
  'Gate rules block `arch verify` and `arch finish` when NEW against the git baseline. Review findings and the checklist are reported without blocking.', '',
  '## `arch/*` rules', '', '| rule | class | area | what it enforces | fix |', '|---|---|---|---|---|',
  ...Object.entries(RULES).sort(([a], [b]) => a.localeCompare(b)).map(([n, m]) => `| \`arch/${n}\` | ${m.class} | ${m.area} | ${m.description} | ${m.fix} |`), '',
  '## Review checklist (not decidable by a script)', '', '| id | applies to | check |', '|---|---|---|',
  ...CHECKLIST.map((c) => `| ${c.id} | ${c.when} | ${c.text} |`), '',
].join('\n');

export function getFileRole(relFile) {
  const base = path.posix.basename(relFile);
  if (TEST_PATH_RE.test(relFile) || /^test_/.test(base)) return 'test';
  if (ENTRY_PATH_RE.test(relFile)) return 'entry';
  if (SHELL_DIR_RE.test(relFile) || SHELL_FILE_RE.test(relFile)) return 'shell';
  return 'core';
}
