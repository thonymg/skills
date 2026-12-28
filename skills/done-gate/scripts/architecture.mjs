import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { globRe, posix } from '../../strict-core/lib/core.mjs';
import { findComments, isRegexStart } from '../../strict-core/lib/comments.mjs';

const JS_RE = /\.((m|c)?(j|t)sx?|svelte)$/;
const SOURCE_RE = /\.((m|c)?(j|t)sx?|svelte|py|go)$/;
const JS_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.svelte.ts', '.svelte.js', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.svelte'];
const JS_IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"]([^'"\n]+)['"]/g;
const PY_IMPORT_RE = /^[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+([^\n#]+)|import[ \t]+([\w., \t]+))/gm;
const GO_IMPORT_RE = /^[ \t]*(?:import[ \t]+)?(?:[\w.]+[ \t]+)?"([^"\n]+)"[ \t]*$/gm;

const DRAFT = { enough: 3, most: 12 };
const formatBlank = (span) => span.replace(/[^\n]/g, ' ');
const listGlobs = (globs) => [globs ?? []].flat();
export const buildMatcher = (globs) => { const res = listGlobs(globs).map(globRe); return (f) => res.some((re) => re.test(f)); };
const countLine = (text, index) => text.slice(0, index).split('\n').length;

export function validateArchitecture(arch) {
  const problems = [];
  const names = Object.keys(arch.modules ?? {});
  if (!listGlobs(arch.source).length) problems.push('"source" is missing');
  if (!names.length) problems.push('"modules" is empty');
  for (const name of names) {
    const m = arch.modules[name];
    if (!listGlobs(m.files).length) problems.push(`module ${name}: "files" is missing`);
    if (!Array.isArray(m.uses)) problems.push(`module ${name}: "uses" must be a list`);
    for (const used of m.uses ?? []) if (!names.includes(used)) problems.push(`module ${name}: uses unknown module ${used}`);
  }
  for (const b of arch.bans ?? []) {
    if (!b.id || !b.pattern || !b.files || !b.fix) problems.push(`a ban needs id, pattern, files and fix: ${JSON.stringify(b)}`);
    try { new RegExp(b.pattern); } catch { problems.push(`ban ${b.id}: invalid pattern`); }
  }
  return problems;
}

function listSourceFiles(dir, isSource) {
  const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 << 20 });
  return [...new Set(r.stdout.split('\n'))].filter((f) => SOURCE_RE.test(f) && isSource(f) && fs.existsSync(path.join(dir, f))).sort();
}

function parseJsonc(text) {
  const stripped = text.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) => (match.startsWith('"') ? match : ''));
  const normalized = stripped.replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail) => (tail === undefined ? match : tail));
  return JSON.parse(normalized);
}

function loadJsonc(file) {
  try { return parseJsonc(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function loadTsOptions(file, seen = new Set()) {
  const resolved = path.resolve(file);
  if (seen.has(resolved) || !fs.existsSync(resolved)) return { base: null, entries: new Map() };
  seen.add(resolved);
  const config = loadJsonc(resolved);
  if (!config || typeof config !== 'object') return { base: null, entries: new Map() };
  const options = config.compilerOptions ?? {};
  const fileDir = path.dirname(resolved);
  let base = null;
  const entries = new Map();
  for (const ext of [config.extends ?? []].flat()) {
    if (typeof ext !== 'string' || !ext.startsWith('.')) continue;
    const candidate = path.resolve(fileDir, ext);
    const target = fs.existsSync(candidate) ? candidate : `${candidate}.json`;
    const parent = loadTsOptions(target, seen);
    if (parent.base) base = parent.base;
    for (const [key, item] of parent.entries) entries.set(key, item);
  }
  if (options.baseUrl) base = path.resolve(fileDir, options.baseUrl);
  for (const [key, targets] of Object.entries(options.paths ?? {})) {
    if (Array.isArray(targets) && typeof targets[0] === 'string') entries.set(key, { target: targets[0], fileDir });
  }
  return { base, entries };
}

function loadAliases(dir) {
  const file = ['tsconfig.json', 'jsconfig.json'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  const aliases = [];
  if (file) {
    const { base, entries } = loadTsOptions(file);
    for (const [key, { target, fileDir }] of entries) {
      const anchor = base ?? fileDir;
      const mapped = posix(path.relative(dir, path.resolve(anchor, target.replace(/\/?\*$/, '')))) || '.';
      aliases.push([key.replace(/\/?\*$/, ''), mapped]);
    }
  }
  aliases.push(['$lib', 'src/lib']);
  return aliases;
}

function buildResolver(dir, files) {
  const known = new Set(files);
  const folders = new Set(files.map((f) => path.posix.dirname(f)));
  const aliases = loadAliases(dir);
  const goModule = fs.existsSync(path.join(dir, 'go.mod')) ? fs.readFileSync(path.join(dir, 'go.mod'), 'utf8').match(/^module\s+(\S+)/m)?.[1] : null;
  const findJs = (base) => [...JS_SUFFIXES.map((s) => base + s), base.replace(/\.(m|c)?jsx?$/, '.ts'), base.replace(/\.jsx?$/, '.tsx')].find((f) => known.has(f));
  const findPython = (base) => ['', 'src/'].flatMap((root) => [`${root}${base}.py`, `${root}${base}/__init__.py`]).find((f) => known.has(f))
    ?? ['', 'src/'].map((root) => root + base).find((f) => folders.has(f));

  return {
    findJs(file, spec) {
      if (spec.startsWith('.')) return findJs(path.posix.join(path.posix.dirname(file), spec));
      const alias = aliases.find(([prefix]) => prefix && (spec === prefix || spec.startsWith(`${prefix}/`)));
      return alias && findJs(path.posix.join(alias[1], spec.slice(alias[0].length)));
    },
    findPython(file, dotted) {
      const dots = dotted.match(/^\.*/)[0].length;
      const tail = dotted.slice(dots).replaceAll('.', '/');
      if (!dots) return findPython(tail);
      return findPython(path.posix.join(path.posix.dirname(file), '../'.repeat(dots - 1), tail));
    },
    findGo: (spec) => (goModule && spec.startsWith(`${goModule}/`) ? [spec.slice(goModule.length + 1)].find((f) => folders.has(f)) : undefined),
  };
}

function filterCodeComments(text, { isPython = false, isGo = false, hasRegex = false }) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (!isPython && text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : close + 2;
      out += formatBlank(text.slice(i, end));
      i = end;
      continue;
    }
    if ((!isPython && text.startsWith('//', i)) || (isPython && c === '#')) {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      out += formatBlank(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (hasRegex && c === '/' && isRegexStart(text, i)) {
      const start = i;
      let isClass = false;
      for (i += 1; i < text.length && text[i] !== '\n' && (isClass || text[i] !== '/'); i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '[') isClass = true;
        else if (text[i] === ']') isClass = false;
      }
      if (i < text.length && text[i] === '/') i++;
      out += text.slice(start, i);
      continue;
    }
    if (isPython && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const quote = text.slice(i, i + 3);
      const start = i;
      i += 3;
      while (i < text.length && !text.startsWith(quote, i)) i += text[i] === '\\' ? 2 : 1;
      if (text.startsWith(quote, i)) i += 3;
      out += formatBlank(text.slice(start, i));
      continue;
    }
    if (c === '"' || c === "'" || (!isPython && c === '`')) {
      const start = i;
      const isRaw = isGo && c === '`';
      const isMulti = c === '`';
      for (i += 1; i < text.length && text[i] !== c; i++) {
        if (text[i] === '\\' && !isRaw) i++;
        else if (text[i] === '\n' && !isMulti) break;
      }
      if (i < text.length && text[i] === c) i++;
      out += text.slice(start, i);
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function filterComments(file, text) {
  if (file.endsWith('.svelte')) {
    return text.replace(/<!--[\s\S]*?(-->|$)|(<script\b[^>]*>)([\s\S]*?)(<\/script>)/g, (match, commentEnd, open, body, close) => (
      open ? `${open}${filterCodeComments(body, { hasRegex: true })}${close}` : formatBlank(match)
    ));
  }
  if (file.endsWith('.py')) return filterCodeComments(text, { isPython: true });
  if (file.endsWith('.go')) return filterCodeComments(text, { isGo: true });
  return filterCodeComments(text, { hasRegex: true });
}

function parseImports(file, text, resolver) {
  const cleaned = filterComments(file, text);
  const found = [];
  const addTarget = (target, index) => { if (target && target !== file) found.push({ target, line: countLine(cleaned, index) }); };
  if (JS_RE.test(file)) {
    for (const m of cleaned.matchAll(JS_IMPORT_RE)) addTarget(resolver.findJs(file, m[1]), m.index + m[0].length);
  } else if (file.endsWith('.py')) {
    for (const m of cleaned.matchAll(PY_IMPORT_RE)) {
      const end = m.index + m[0].length;
      if (m[3]) { for (const name of m[3].split(',')) addTarget(resolver.findPython(file, name.trim().split(/\s/)[0]), end); continue; }
      const submodules = m[2].replace(/[()]/g, '').split(',').map((n) => n.trim().split(/\s/)[0]).filter(Boolean)
        .map((n) => resolver.findPython(file, `${m[1]}${/^\.*$/.test(m[1]) ? '' : '.'}${n}`)).filter(Boolean);
      if (submodules.length) for (const target of submodules) addTarget(target, end);
      else addTarget(resolver.findPython(file, m[1]), end);
    }
  } else {
    for (const m of cleaned.matchAll(GO_IMPORT_RE)) addTarget(resolver.findGo(m[1]), m.index + m[0].length);
  }
  return found;
}

function buildGraph(dir, isSource) {
  const files = listSourceFiles(dir, isSource);
  const resolver = buildResolver(dir, files);
  return files.map((file) => {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    return { file, text, imports: parseImports(file, text, resolver) };
  });
}

function findCycles(graph) {
  const byFolder = new Map();
  for (const { file } of graph) {
    const folder = path.posix.dirname(file);
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder).push(file);
  }
  const edges = new Map(graph.map((n) => [
    n.file,
    [...new Set(n.imports.flatMap((i) => (byFolder.has(i.target) ? byFolder.get(i.target) : [i.target])))].filter((t) => t !== n.file),
  ]));
  const order = new Map(); const low = new Map(); const stack = []; const cycles = [];
  const processNode = (f) => {
    order.set(f, order.size); low.set(f, order.get(f)); stack.push(f);
    for (const t of edges.get(f)) {
      if (!edges.has(t)) continue;
      if (!order.has(t)) { processNode(t); low.set(f, Math.min(low.get(f), low.get(t))); }
      else if (stack.includes(t)) low.set(f, Math.min(low.get(f), order.get(t)));
    }
    if (low.get(f) !== order.get(f)) return;
    const group = stack.splice(stack.indexOf(f));
    if (group.length > 1) cycles.push(group.sort());
  };
  for (const f of edges.keys()) if (!order.has(f)) processNode(f);
  return cycles;
}

export function findViolations(dir, arch) {
  const graph = buildGraph(dir, buildMatcher(arch.source));
  const modules = Object.entries(arch.modules).map(([name, m]) => ({ name, ...m, isMember: buildMatcher(m.files), entries: listGlobs(m.entry) }));
  const findModule = (target) => modules.find((m) => m.isMember(target)) ?? modules.find((m) => m.isMember(`${target}/_`));
  const bans = (arch.bans ?? []).map((b) => ({ ...b, re: new RegExp(b.pattern), isTarget: buildMatcher(b.files), isExempt: buildMatcher(b.except) }));
  const violations = [];
  const addViolation = (file, line, rule, message, text = '', target = null) => violations.push({ file, line, rule, message, text, target });

  for (const { file, text, imports } of graph) {
    const own = findModule(file);
    if (!own) addViolation(file, 1, 'module', 'belongs to no module — move it into one, or ask the user to declare a new module');
    for (const { target, line } of own ? imports : []) {
      const used = findModule(target);
      if (!used || used === own) continue;
      if (!own.uses.includes(used.name)) addViolation(file, line, 'import', `${own.name} must not import ${used.name} (${target}) — ${own.name} may use: ${own.uses.join(', ') || 'nothing'}; pass the value in, or move the code`, '', target);
      else if (used.entries.length && !used.entries.some((e) => e === target || globRe(e).test(target))) addViolation(file, line, 'entry', `import ${used.name} through ${used.entries.join(' or ')}, not ${target}`);
    }
    text.split('\n').forEach((content, i) => {
      for (const b of bans) if (b.isTarget(file) && !b.isExempt(file) && b.re.test(content)) addViolation(file, i + 1, b.id, b.fix, content.trim());
    });
    if (arch.comments === 'ban') for (const c of findComments(file, text)) addViolation(file, c.line, 'comment', 'comment banned — fix the cause, or turn the rule into a check', c.text);
  }
  for (const group of findCycles(graph)) {
    const { imports } = graph.find((n) => n.file === group[0]);
    const edge = imports.find((i) => group.some((other) => i.target === other || other.startsWith(`${i.target}/`)));
    addViolation(group[0], edge?.line ?? 1, 'cycle', `import cycle: ${group.join(' ↔ ')}`);
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
}

export const buildViolationKey = (v) => `${v.file}|${v.rule}|${v.message}|${v.text}`;
export const formatViolation = (v) => `${v.file}:${v.line} [${v.rule}] ${v.message}`;

function buildGroups({ folder, files }) {
  const getRest = (f) => f.slice(folder.length);
  const direct = files.filter((f) => !getRest(f).includes('/'));
  const names = [...new Set(files.filter((f) => getRest(f).includes('/')).map((f) => getRest(f).split('/')[0]))];
  return [
    ...names.map((name) => ({ folder: `${folder}${name}/`, files: files.filter((f) => f.startsWith(`${folder}${name}/`)) })),
    ...(direct.length ? [{ folder, files: direct, isDirect: true }] : []),
  ];
}

export function buildArchitecture(dir) {
  const graph = buildGraph(dir, (f) => f.includes('/'));
  let groups = buildGroups({ folder: '', files: graph.map((n) => n.file) });
  while (groups.length < DRAFT.enough) {
    const [widest] = groups.map((g) => ({ g, parts: g.isDirect ? [] : buildGroups(g) }))
      .filter(({ parts }) => parts.some((p) => !p.isDirect) && groups.length - 1 + parts.length <= DRAFT.most)
      .sort((a, b) => b.g.files.length - a.g.files.length);
    if (!widest) break;
    groups = groups.flatMap((g) => (g === widest.g ? widest.parts : [g]));
  }
  if (groups.length < 2) return null;
  const getBase = ({ folder }) => path.posix.basename(folder);
  const getName = (g) => (groups.filter((other) => getBase(other) === getBase(g)).length > 1 ? `${g.folder.slice(0, -1).replaceAll('/', '-')}${g.isDirect ? '-root' : ''}` : getBase(g));
  const findGroup = (target) => groups.find((g) => (g.isDirect ? [`${target}/`, `${path.posix.dirname(target)}/`].includes(g.folder) : `${target}/`.startsWith(g.folder)));
  const importsOf = new Map(graph.map((n) => [n.file, n.imports]));
  const modules = Object.fromEntries(groups.map((g) => {
    const used = g.files.flatMap((f) => importsOf.get(f)).map((i) => findGroup(i.target)).filter((other) => other && other !== g);
    return [getName(g), { files: `${g.folder}${g.isDirect ? '*' : '**'}`, uses: [...new Set(used.map(getName))].sort() }];
  }));
  return { source: [...new Set(groups.map((g) => `${g.folder.split('/')[0]}/**`))].sort(), modules };
}

export function listMutualImports({ modules }) {
  return Object.entries(modules).flatMap(([name, { uses }]) => uses.filter((other) => name < other && modules[other].uses.includes(name)).map((other) => `${name} ↔ ${other}`));
}

export function listFolderImports(dir, source) {
  const counts = new Map();
  for (const { file, imports } of buildGraph(dir, source ? buildMatcher(source) : () => true)) {
    for (const { target } of imports) {
      const from = path.posix.dirname(file);
      const to = SOURCE_RE.test(target) ? path.posix.dirname(target) : target;
      if (from !== to) counts.set(`${from} → ${to}`, (counts.get(`${from} → ${to}`) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const listTokens = (text) => (text.match(/\w+|[^\w\s]/g) ?? []).map((t) => (/^[A-Za-z_]\w*$/.test(t) ? 'id' : t));

export function hasCopiedCode(added, source, size = 8) {
  const listRuns = (text) => { const t = listTokens(text); return t.slice(size - 1).map((_, i) => t.slice(i, i + size)); };
  const isTelling = (run) => run.filter((t) => t !== 'id' && !/[(),.;{}[\]=>'"`:]/.test(t)).length > 0;
  const known = new Set(listRuns(source).filter(isTelling).map((r) => r.join(' ')));
  return listRuns(added).some((r) => known.has(r.join(' ')));
}
