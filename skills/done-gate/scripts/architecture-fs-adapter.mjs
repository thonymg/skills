import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { posix } from '../../strict-core/lib/core.mjs';
import {
  ARCH_CONSTANT, JS_SUFFIXES, SOURCE_RE, buildArchitectureFromGraph,
  buildMatcher, findViolationsFromGraph, listFolderImportsFromGraph, parseImports,
} from './architecture-core.mjs';

function listSourceFiles(dir, isSource) {
  const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: dir, encoding: ARCH_CONSTANT.ENCODING_UTF8, maxBuffer: ARCH_CONSTANT.MAX_BUFFER });
  return [...new Set(r.stdout.split('\n'))].filter((f) => SOURCE_RE.test(f) && isSource(f) && fs.existsSync(path.join(dir, f))).sort();
}

function parseJsonc(text) {
  const stripped = text.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) => (match.startsWith('"') ? match : ''));
  const normalized = stripped.replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail) => (tail === undefined ? match : tail));
  return JSON.parse(normalized);
}

function loadJsonc(file) {
  try { return parseJsonc(fs.readFileSync(file, ARCH_CONSTANT.ENCODING_UTF8)); } catch { return null; }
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
  const goModFile = path.join(dir, 'go.mod');
  const goModule = fs.existsSync(goModFile) ? fs.readFileSync(goModFile, ARCH_CONSTANT.ENCODING_UTF8).match(/^module\s+(\S+)/m)?.[1] : null;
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

export function buildGraph(dir, isSource) {
  const files = listSourceFiles(dir, isSource);
  const resolver = buildResolver(dir, files);
  return files.map((file) => {
    const text = fs.readFileSync(path.join(dir, file), ARCH_CONSTANT.ENCODING_UTF8);
    return { file, text, imports: parseImports(file, text, resolver) };
  });
}

export const findViolations = (dir, arch) => findViolationsFromGraph(buildGraph(dir, buildMatcher(arch.source)), arch);
export const buildArchitecture = (dir) => buildArchitectureFromGraph(buildGraph(dir, (f) => f.includes('/')));
export const listFolderImports = (dir, source) => listFolderImportsFromGraph(buildGraph(dir, source ? buildMatcher(source) : () => true));
