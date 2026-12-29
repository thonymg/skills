import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildArchitectureConfig } from './analyzer.mjs';
import { ENCODING, MAX_GIT_BUFFER_BYTES, getFileLanguage, isAnalyzableFile } from './rules.mjs';

export const DONE_GATE_FILE = 'done-gate.json';
export const DONE_GATE_DRAFT = '.done-gate/architecture.json';

export function listRepoFiles(dir) {
  const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: dir, encoding: ENCODING.UTF8, maxBuffer: MAX_GIT_BUFFER_BYTES });
  if (r.status !== 0) return [];
  return [...new Set(r.stdout.split('\n'))]
    .filter((f) => f && !f.startsWith('.arch/') && !f.startsWith('.done-gate/') && fs.existsSync(path.join(dir, f)) && fs.statSync(path.join(dir, f)).isFile())
    .sort();
}

export function loadResolverOptions(dir, { posix, readJSON }) {
  const aliases = [['$lib', 'src/lib']];
  const tsFile = ['tsconfig.json', 'jsconfig.json'].map((n) => path.join(dir, n)).find((c) => fs.existsSync(c));
  if (tsFile) {
    try {
      const cleaned = fs.readFileSync(tsFile, ENCODING.UTF8).replace(/^\uFEFF/, '')
        .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith('"') ? m : ''))
        .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (m, tail) => (tail === undefined ? m : tail));
      const { baseUrl = '.', paths = {} } = JSON.parse(cleaned)?.compilerOptions ?? {};
      for (const [k, v] of Object.entries(paths)) {
        if (typeof v?.[0] === 'string') aliases.unshift([k.replace(/\/?\*$/, ''), posix(path.join(baseUrl, v[0].replace(/\/?\*$/, '')))]);
      }
    } catch { }
  }
  const goMod = path.join(dir, 'go.mod');
  return {
    aliases,
    goModule: fs.existsSync(goMod) ? fs.readFileSync(goMod, ENCODING.UTF8).match(/^module\s+(\S+)/m)?.[1] ?? null : null,
    declaredArchitecture: readJSON(path.join(dir, DONE_GATE_FILE))?.architecture ?? null,
  };
}

export const loadProjectEntries = (dir) => listRepoFiles(dir).filter(isAnalyzableFile).map((file) => ({ file, text: fs.readFileSync(path.join(dir, file), ENCODING.UTF8) }));

export function buildEnvironment(root, readJSON) {
  const files = listRepoFiles(root);
  const languages = [...new Set(files.map(getFileLanguage).filter(Boolean))].sort();
  const roots = [...new Set(files.filter(isAnalyzableFile).map((f) => f.split('/')[0]).filter((p) => !p.includes('.')))].sort();
  const pkg = readJSON(path.join(root, 'package.json'), {});
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const testRunner = ['vitest', 'jest', '@playwright/test'].find((n) => deps[n])
    ?? (pkg.scripts?.test ? 'npm test' : fs.existsSync(path.join(root, 'go.mod')) ? 'go test ./...' : files.some((f) => f.endsWith('.py')) ? 'pytest' : null);
  const gateCfg = readJSON(path.join(root, DONE_GATE_FILE));
  return { languages, roots, doneGate: Boolean(gateCfg), architectureDeclared: Boolean(gateCfg?.architecture), strictGate: Boolean(gateCfg?.architecture?.strict), testRunner };
}

export function syncArchitectureConfig(root, { isStrict, shouldWrite, posix, readJSON, sortKeys, writeJSON, die }) {
  const proposed = buildArchitectureConfig(loadProjectEntries(root), { ...loadResolverOptions(root, { posix, readJSON }), isStrict });
  if (!proposed) die(1, 'arch sync: no feature folders detected yet.');
  if (!shouldWrite) { console.log(JSON.stringify(sortKeys(proposed), null, 2)); return 0; }
  const gatePath = path.join(root, DONE_GATE_FILE);
  const existing = fs.existsSync(gatePath) ? readJSON(gatePath) : null;
  if (existing?.architecture) {
    const merged = { ...existing.architecture, source: proposed.source, modules: { ...proposed.modules, ...existing.architecture.modules }, comments: existing.architecture.comments ?? 'ban', ...(isStrict ? { strict: true } : {}) };
    for (const [k, v] of Object.entries(proposed.modules)) {
      if (!existing.architecture.modules[k]) merged.modules[k] = v;
      else if (v.entry && !merged.modules[k].entry) merged.modules[k] = { ...merged.modules[k], entry: v.entry };
    }
    writeJSON(gatePath, { ...existing, architecture: merged });
    console.log(`arch sync: updated ${DONE_GATE_FILE} (${Object.keys(merged.modules).length} module(s)) — if a done-gate task is open, the user approves rule updates with \`gate approve\`.`);
    return 0;
  }
  const draftPath = path.join(root, DONE_GATE_DRAFT);
  fs.mkdirSync(path.dirname(draftPath), { recursive: true });
  writeJSON(draftPath, proposed);
  console.log(`arch sync: drafted ${DONE_GATE_DRAFT} (${Object.keys(proposed.modules).length} module(s)) — the user adopts it into ${DONE_GATE_FILE} with \`gate approve architecture\`.`);
  return 0;
}
