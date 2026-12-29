import path from 'node:path';
import { globRe } from '../../strict-core/lib/core.mjs';
import { findComments } from '../../strict-core/lib/comments.mjs';
import { ARCH_CONSTANT, JS_SUFFIXES, SOURCE_RE, buildMatcher, listGlobs, parseImports, validateArchitecture } from './architecture-lexer.mjs';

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
  const order = new Map();
  const low = new Map();
  const stack = [];
  const cycles = [];
  const processNode = (f) => {
    order.set(f, order.size);
    low.set(f, order.get(f));
    stack.push(f);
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

export function findViolationsFromGraph(graph, arch) {
  const modules = Object.entries(arch.modules).map(([name, m]) => ({ name, ...m, isMember: buildMatcher(m.files), entries: listGlobs(m.entry) }));
  const findModule = (target) => modules.find((m) => m.isMember(target)) ?? modules.find((m) => m.isMember(`${target}/_`));
  const bans = (arch.bans ?? []).map((b) => ({ ...b, re: new RegExp(b.pattern), isTarget: buildMatcher(b.files), isExempt: buildMatcher(b.except) }));
  const violations = [];
  const addViolation = (file, line, opts) => violations.push({ file, line, rule: opts.rule, message: opts.message, text: opts.text ?? '', target: opts.target ?? null });

  for (const { file, text, imports } of graph) {
    const own = findModule(file);
    if (!own) addViolation(file, 1, { rule: 'module', message: 'belongs to no module — move it into one, or ask the user to declare a new module' });
    for (const { target, line } of own ? imports : []) {
      const used = findModule(target);
      if (!used || used === own) continue;
      if (!own.uses.includes(used.name)) addViolation(file, line, { rule: 'import', message: `${own.name} must not import ${used.name} (${target}) — ${own.name} may use: ${own.uses.join(', ') || 'nothing'}; pass the value in, or move the code`, target });
      else if (used.entries.length && !used.entries.some((e) => e === target || globRe(e).test(target))) addViolation(file, line, { rule: 'entry', message: `import ${used.name} through ${used.entries.join(' or ')}, not ${target}` });
    }
    text.split('\n').forEach((content, i) => {
      for (const b of bans) if (b.isTarget(file) && !b.isExempt(file) && b.re.test(content)) addViolation(file, i + 1, { rule: b.id, message: b.fix, text: content.trim() });
    });
    if (arch.comments === 'ban') for (const c of findComments(file, text)) addViolation(file, c.line, { rule: 'comment', message: 'comment banned — fix the cause, or turn the rule into a check', text: c.text });
  }
  for (const group of findCycles(graph)) {
    const { imports } = graph.find((n) => n.file === group[0]);
    const edge = imports.find((i) => group.some((other) => i.target === other || other.startsWith(`${i.target}/`)));
    addViolation(group[0], edge?.line ?? 1, { rule: 'cycle', message: `import cycle: ${group.join(' ↔ ')}` });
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

export function buildArchitectureFromGraph(graph) {
  let groups = buildGroups({ folder: '', files: graph.map((n) => n.file) });
  while (groups.length < ARCH_CONSTANT.DRAFT_ENOUGH) {
    const [widest] = groups.map((g) => ({ g, parts: g.isDirect ? [] : buildGroups(g) }))
      .filter(({ parts }) => parts.some((p) => !p.isDirect) && groups.length - 1 + parts.length <= ARCH_CONSTANT.DRAFT_MOST)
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

export function listFolderImportsFromGraph(graph) {
  const counts = new Map();
  for (const { file, imports } of graph) {
    for (const { target } of imports) {
      const from = path.posix.dirname(file);
      const to = SOURCE_RE.test(target) ? path.posix.dirname(target) : target;
      if (from !== to) counts.set(`${from} → ${to}`, (counts.get(`${from} → ${to}`) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const listTokens = (text) => (text.match(/\w+|[^\w\s]/g) ?? []).map((t) => (/^[A-Za-z_]\w*$/.test(t) ? 'id' : t));

export function hasCopiedCode(added, source, size = ARCH_CONSTANT.COPY_TOKEN_WINDOW) {
  const listRuns = (text) => { const t = listTokens(text); return t.slice(size - 1).map((_, i) => t.slice(i, i + size)); };
  const isTelling = (run) => run.filter((t) => t !== 'id' && !/[(),.;{}[\]=>'"`:]/.test(t)).length > 0;
  const known = new Set(listRuns(source).filter(isTelling).map((r) => r.join(' ')));
  return listRuns(added).some((r) => known.has(r.join(' ')));
}

export { ARCH_CONSTANT, JS_SUFFIXES, SOURCE_RE, buildMatcher, parseImports, validateArchitecture };
