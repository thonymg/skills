import path from 'node:path';
import { globRe } from '../../strict-core/lib/core.mjs';
import { FILE_ROLE, JUNK_STEMS, LIMITS, SEVERITY, getFileLanguage, getFileRole, isAnalyzableFile } from './rules.mjs';
import { validateSourceText } from './scanner.mjs';

const JS_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.svelte.ts', '.svelte.js', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.svelte'];
const SOURCE_ROOTS = new Set(['src', 'internal', 'lib', 'app', 'pkg', 'packages']);
const ENTRY_NAMES = ['index.ts', 'index.tsx', 'index.js', 'index.mjs', '__init__.py'];
const ROUTE_TREES_RE = /^(src\/routes|app\/routes|pages)\//;

export function validateSingleFile(relFile, text) {
  if (!isAnalyzableFile(relFile)) return [];
  const role = getFileRole(relFile);
  const findings = [];
  if (role !== FILE_ROLE.TEST) {
    const stem = path.posix.basename(relFile).split('.')[0].replace(/^_+/, '').toLowerCase();
    if (JUNK_STEMS.has(stem)) {
      findings.push({ file: relFile, line: 1, column: 1, rule: 'arch/no-junk-file', class: SEVERITY.GATE, message: `Generic filename \`${path.posix.basename(relFile)}\`: name the module after its domain entity or capability.` });
    }
    const parts = relFile.split('/');
    if (SOURCE_ROOTS.has(parts[0]) && !ROUTE_TREES_RE.test(relFile) && parts.length > 3 + LIMITS.maxFeatureDepth) {
      findings.push({ file: relFile, line: 1, column: 1, rule: 'arch/flat-feature', class: SEVERITY.GATE, message: `Nested ${parts.length - 3} folders deep inside \`${parts[0]}/${parts[1]}/\`: keep feature folders flat (at most 1 subfolder level).` });
    }
  }
  const scanned = validateSourceText(relFile, text, role);
  return sortFindings([...findings, ...scanned.findings]);
}

function getFeatureScope(relFile) {
  const parts = relFile.split('/');
  if (SOURCE_ROOTS.has(parts[0]) && parts.length >= 3 && !ROUTE_TREES_RE.test(relFile)) {
    return { root: parts[0], feature: `${parts[0]}/${parts[1]}`, name: parts[1] };
  }
  return null;
}

function buildImportResolver(knownFiles, { aliases = [['$lib', 'src/lib']], goModule = null } = {}) {
  const known = new Set(knownFiles);
  const folders = new Set(knownFiles.map((file) => path.posix.dirname(file)));
  const findJsTarget = (base) => [...JS_SUFFIXES.map((s) => base + s), base.replace(/\.(m|c)?jsx?$/, '.ts'), base.replace(/\.jsx?$/, '.tsx')].find((c) => known.has(c));
  const findPyTarget = (base) => ['', 'src/'].flatMap((p) => [`${p}${base}.py`, `${p}${base}/__init__.py`]).find((c) => known.has(c));

  const resolvers = {
    js: (fromFile, imp) => {
      if (imp.spec.startsWith('.')) return findJsTarget(path.posix.join(path.posix.dirname(fromFile), imp.spec));
      const hit = aliases.find(([prefix]) => prefix && (imp.spec === prefix || imp.spec.startsWith(`${prefix}/`)));
      return hit ? findJsTarget(path.posix.join(hit[1], imp.spec.slice(hit[0].length))) : null;
    },
    svelte: (fromFile, imp) => resolvers.js(fromFile, imp),
    py: (fromFile, imp) => {
      const dots = imp.spec.match(/^\.*/)[0].length;
      const tail = imp.spec.slice(dots).replaceAll('.', '/');
      const base = dots ? path.posix.join(path.posix.dirname(fromFile), '../'.repeat(dots - 1), tail) : tail;
      if (imp.symbols) {
        const subTargets = imp.symbols.replace(/[()]/g, '').split(',').map((item) => item.trim().split(/\s+/)[0]).filter(Boolean)
          .map((sym) => findPyTarget(base ? `${base}/${sym}` : sym)).filter(Boolean);
        if (subTargets.length) return subTargets;
      }
      return findPyTarget(base);
    },
    go: (_, imp) => {
      if (!goModule || !imp.spec.startsWith(`${goModule}/`)) return null;
      const relFolder = imp.spec.slice(goModule.length + 1);
      return folders.has(relFolder) ? relFolder : null;
    },
  };
  return (fromFile, imp, language) => resolvers[language]?.(fromFile, imp) ?? null;
}

function findGraphCycles(nodes) {
  const byFolder = new Map();
  for (const { file } of nodes) {
    const folder = path.posix.dirname(file);
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder).push(file);
  }
  const edges = new Map(nodes.map((node) => [
    node.file,
    [...new Set(node.edges.flatMap((edge) => (byFolder.has(edge.target) ? byFolder.get(edge.target) : [edge.target])))].filter((t) => t !== node.file),
  ]));
  const order = new Map();
  const low = new Map();
  const stack = [];
  const cycles = [];
  const processNode = (file) => {
    order.set(file, order.size);
    low.set(file, order.get(file));
    stack.push(file);
    for (const target of edges.get(file) ?? []) {
      if (!edges.has(target)) continue;
      if (!order.has(target)) { processNode(target); low.set(file, Math.min(low.get(file), low.get(target))); }
      else if (stack.includes(target)) low.set(file, Math.min(low.get(file), order.get(target)));
    }
    if (low.get(file) !== order.get(file)) return;
    const group = stack.splice(stack.indexOf(file));
    if (group.length > 1) cycles.push(group.sort());
  };
  for (const file of edges.keys()) if (!order.has(file)) processNode(file);
  return cycles;
}

function findEntryViolations({ file, edges, featureEntries, findDeclaredModule }) {
  const ownFeature = getFeatureScope(file);
  const ownModule = findDeclaredModule(file);
  const findings = [];
  for (const edge of edges) {
    const targetModule = ownModule ? findDeclaredModule(edge.target) : null;
    if (ownModule && targetModule && targetModule !== ownModule) {
      const okEntry = !targetModule.entries.length || targetModule.entries.some((e) => e === edge.target || globRe(e).test(edge.target));
      if (!okEntry) findings.push({ file, line: edge.line, column: 1, rule: 'arch/feature-entry', class: SEVERITY.GATE, message: `Import module \`${targetModule.name}\` through \`${targetModule.entries.join(' or ')}\`, not \`${edge.target}\`.` });
      continue;
    }
    const targetFeature = getFeatureScope(edge.target);
    const entryFile = targetFeature ? featureEntries.get(targetFeature.feature) : null;
    if (ownFeature && targetFeature && ownFeature.feature !== targetFeature.feature && entryFile && edge.target !== entryFile) {
      findings.push({ file, line: edge.line, column: 1, rule: 'arch/feature-entry', class: SEVERITY.GATE, message: `Import feature \`${targetFeature.name}\` through \`${entryFile}\`, not internal module \`${edge.target}\`.` });
    }
  }
  return findings;
}

export function validateProjectGraph(fileEntries, options = {}) {
  const sourceEntries = fileEntries.filter(({ file }) => isAnalyzableFile(file) && getFileRole(file) !== FILE_ROLE.TEST);
  const knownFiles = sourceEntries.map(({ file }) => file);
  const knownSet = new Set(knownFiles);
  const findTarget = buildImportResolver(knownFiles, options);

  const featureEntries = new Map();
  for (const file of knownFiles) {
    const featureScope = getFeatureScope(file);
    if (!featureScope || featureEntries.has(featureScope.feature)) continue;
    const entry = ENTRY_NAMES.map((name) => `${featureScope.feature}/${name}`).find((c) => knownSet.has(c));
    if (entry) featureEntries.set(featureScope.feature, entry);
  }

  const declaredModules = Object.entries(options.declaredArchitecture?.modules ?? {}).map(([name, mod]) => ({
    name,
    isMember: (f) => [mod.files].flat().some((g) => globRe(g).test(f)),
    entries: [mod.entry ?? []].flat(),
  }));
  const findDeclaredModule = (target) => declaredModules.find((mod) => mod.isMember(target) || mod.isMember(`${target}/_`));

  const findings = [];
  const graphNodes = [];
  for (const { file, text } of sourceEntries) {
    const language = getFileLanguage(file);
    const { imports } = validateSourceText(file, text, FILE_ROLE.TEST);
    const edges = imports.flatMap((imp) => [findTarget(file, imp, language) ?? []].flat().filter((t) => t && t !== file).map((target) => ({ target, line: imp.line })));
    graphNodes.push({ file, edges });
    findings.push(...findEntryViolations({ file, edges, featureEntries, findDeclaredModule }));
  }

  for (const cycle of findGraphCycles(graphNodes)) {
    const first = graphNodes.find((node) => node.file === cycle[0]);
    const backEdge = first?.edges.find((edge) => cycle.some((m) => edge.target === m || m.startsWith(`${edge.target}/`)));
    findings.push({ file: cycle[0], line: backEdge?.line ?? 1, column: 1, rule: 'arch/no-cycle', class: SEVERITY.GATE, message: `Circular dependency: ${cycle.join(' ↔ ')}.` });
  }
  return sortFindings(findings);
}

export function buildArchitectureConfig(fileEntries, options = {}) {
  const sourceEntries = fileEntries.filter(({ file }) => isAnalyzableFile(file) && getFileRole(file) !== FILE_ROLE.TEST);
  const knownFiles = sourceEntries.map(({ file }) => file);
  const knownSet = new Set(knownFiles);
  const findTarget = buildImportResolver(knownFiles, options);

  const groups = new Map();
  for (const { file, text } of sourceEntries) {
    const parts = file.split('/');
    if (parts.length < 2) continue;
    const prefix = SOURCE_ROOTS.has(parts[0]) && parts.length >= 3 ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!groups.has(prefix)) groups.set(prefix, { prefix, root: parts[0], edges: [] });
    const { imports } = validateSourceText(file, text, FILE_ROLE.TEST);
    const targets = imports.flatMap((imp) => [findTarget(file, imp, getFileLanguage(file)) ?? []].flat()).filter(Boolean);
    groups.get(prefix).edges.push(...targets);
  }
  if (groups.size === 0) return null;

  const baseCounts = new Map();
  for (const prefix of groups.keys()) baseCounts.set(path.posix.basename(prefix), (baseCounts.get(path.posix.basename(prefix)) ?? 0) + 1);
  const getModuleName = (prefix) => ((baseCounts.get(path.posix.basename(prefix)) ?? 0) > 1 ? prefix.replaceAll('/', '-') : path.posix.basename(prefix));
  const findOwner = (target) => [...groups.values()].find((g) => target === g.prefix || target.startsWith(`${g.prefix}/`));

  const modules = {};
  for (const group of [...groups.values()].sort((a, b) => a.prefix.localeCompare(b.prefix))) {
    const modName = getModuleName(group.prefix);
    const usedNames = [...new Set(group.edges.map(findOwner).filter((other) => other && other !== group).map((other) => getModuleName(other.prefix)))].sort();
    const entry = ENTRY_NAMES.map((name) => `${group.prefix}/${name}`).find((c) => knownSet.has(c));
    modules[modName] = { files: `${group.prefix}/**`, uses: modName === 'shared' ? [] : usedNames, ...(entry ? { entry } : {}) };
  }
  const sourceGlobs = [...new Set([...groups.values()].map((g) => `${g.root}/**`))].sort();
  return { source: sourceGlobs.length === 1 ? sourceGlobs[0] : sourceGlobs, modules, comments: 'ban', ...(options.isStrict ? { strict: true } : {}) };
}

export function sortFindings(list) {
  const seen = new Set();
  return list
    .filter((item) => { const k = `${item.file}|${item.line}|${item.rule}|${item.message}`; return !seen.has(k) && seen.add(k); })
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
}
