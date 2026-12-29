import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const SVS_CONSTANT = Object.freeze({
  ENCODING_UTF8: 'utf8',
  MAX_BUFFER: 64 << 20,
  KIT_V3_MAJOR: 3,
  NODE_MAJOR_CUR: 24,
  NODE_MAJOR_LTS: 22,
  NODE_MINOR_LTS: 13,
  NODE_MAJOR_OLD: 20,
  NODE_MINOR_OLD: 19,
  EXIT_PASS: 0,
  EXIT_FAIL: 1,
  EXIT_USAGE: 2,
  NODE_MODULES: 'node_modules',
  PACKAGE_JSON: 'package.json',
  SVELTE_PKG: 'svelte',
  SVELTE_CHECK: 'svelte-check',
  SHADCN_REGISTRY_RULE: 'shadcn-registry-url',
  SHADCN_OVERWRITE_RULE: 'shadcn-overwrite',
  CLASS_GATE: 'gate',
  CLASS_REVIEW: 'review',
  QUIET_OPT: '--quiet',
  JSON_OPT: '--json',
});

const REGEX_CLASS_MAP = Object.freeze({ '[': true, ']': false });

function parseQuotedSpan(text, start) {
  const quote = text[start];
  let i = start + 1;
  let chunk = quote;
  while (i < text.length) {
    if (text[i] === '\\' && i + 1 < text.length) { chunk += text[i++] + text[i++]; continue; }
    const ch = text[i++];
    chunk += ch;
    if (ch === quote) break;
  }
  return { end: i, chunk };
}

function parseRegexSpan(text, start) {
  let inClass = false;
  let i = start + 1;
  let chunk = text[start];
  while (i < text.length && text[i] !== '\n') {
    if (text[i] === '\\' && i + 1 < text.length) { chunk += text[i++] + text[i++]; continue; }
    const ch = text[i++];
    chunk += ch;
    if (Object.hasOwn(REGEX_CLASS_MAP, ch)) inClass = REGEX_CLASS_MAP[ch];
    else if (ch === '/' && !inClass) break;
  }
  return { end: i, chunk };
}

export function filterJsComments(text, isRegexStart) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') { const s = parseQuotedSpan(text, i); out += s.chunk; i = s.end; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; out += ' '; continue; }
    if (c === '/' && isRegexStart(out, out.length)) { const s = parseRegexSpan(text, i); out += s.chunk; i = s.end; continue; }
    out += text[i++];
  }
  return out;
}

export function findInNodeModules(rootDir, subpath) {
  for (let d = rootDir; ; d = path.dirname(d)) {
    const p = path.join(d, SVS_CONSTANT.NODE_MODULES, subpath);
    if (fs.existsSync(p)) return p;
    if (path.dirname(d) === d) return null;
  }
}

export function findPackageVersion(rootDir, readJSON, name) {
  const p = findInNodeModules(rootDir, path.join(name, SVS_CONSTANT.PACKAGE_JSON));
  return p ? readJSON(p)?.version ?? null : null;
}

export function buildDetectedEnv(ctx) {
  const { ROOT, readJSON, isRegexStart } = ctx;
  const pkg = readJSON(path.join(ROOT, SVS_CONSTANT.PACKAGE_JSON), {});
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const loadConfigs = (names) => names.map((f) => path.join(ROOT, f)).filter(fs.existsSync).map((f) => filterJsComments(fs.readFileSync(f, SVS_CONSTANT.ENCODING_UTF8), isRegexStart)).join('\n');
  const svelteConfigText = loadConfigs(['svelte.config.js', 'svelte.config.ts', 'svelte.config.mjs', 'svelte.config.cjs']);
  const viteConfigText = loadConfigs(['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs']);
  const optionsText = svelteConfigText.trim() ? svelteConfigText : viteConfigText;
  const configText = [svelteConfigText, viteConfigText].filter(Boolean).join('\n');
  const hasOptionEnabled = (name) => new RegExp(`\\b${name}\\s*:\\s*true\\b`).test(optionsText);
  const runesMatch = /\brunes\s*:\s*(true|false)\b/.exec(optionsText);
  const kit = findPackageVersion(ROOT, readJSON, '@sveltejs/kit');
  const components = readJSON(path.join(ROOT, 'components.json'));
  const kitMajor = kit ? Number(kit.split('.')[0]) : 0;
  const libAlias = kitMajor >= SVS_CONSTANT.KIT_V3_MAJOR ? '#lib' : '$lib';
  let shadcn = null;
  if (components) {
    const uiAlias = components.aliases?.ui ?? `${components.aliases?.components ?? `${libAlias}/components`}/ui`;
    const uiDir = uiAlias.startsWith(libAlias) ? `src/lib${uiAlias.slice(libAlias.length)}` : null;
    shadcn = {
      uiAlias, uiDir, iconLibrary: components.iconLibrary ?? 'lucide', style: components.style ?? null,
      tailwindCss: components.tailwind?.css ?? null, installed: uiDir && fs.existsSync(path.join(ROOT, uiDir)) ? fs.readdirSync(path.join(ROOT, uiDir)).sort() : [],
    };
  }
  return {
    svelte: findPackageVersion(ROOT, readJSON, SVS_CONSTANT.SVELTE_PKG), kit, libAlias,
    runes: runesMatch ? runesMatch[1] === 'true' : null,
    async: hasOptionEnabled('async'), remoteFunctions: hasOptionEnabled('remoteFunctions'),
    adapter: /@sveltejs\/adapter-([\w-]+)/.exec(configText)?.[1] ?? null,
    ts: fs.existsSync(path.join(ROOT, 'tsconfig.json')),
    tailwind: findPackageVersion(ROOT, readJSON, 'tailwindcss'), bitsUi: findPackageVersion(ROOT, readJSON, 'bits-ui'),
    testRunner: ['vitest', 'jest', '@playwright/test'].find((d) => deps[d]) ?? null,
    configParsing: 'regex',
    shadcn,
  };
}

export function executeDoctor(ctx, args) {
  const { TOOLING, core, posix } = ctx;
  const problems = [];
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major >= SVS_CONSTANT.NODE_MAJOR_CUR || (major === SVS_CONSTANT.NODE_MAJOR_LTS && minor >= SVS_CONSTANT.NODE_MINOR_LTS) || (major === SVS_CONSTANT.NODE_MAJOR_OLD && minor >= SVS_CONSTANT.NODE_MINOR_OLD))) problems.push(`node ${process.versions.node}: need ^20.19 || ^22.13 || >=24`);
  if (!fs.existsSync(path.join(TOOLING, SVS_CONSTANT.NODE_MODULES))) {
    if (args.includes('--install')) {
      const r = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: TOOLING, stdio: 'inherit' });
      if (r.status !== 0) problems.push('npm ci failed in tooling/');
    } else problems.push(`tooling not installed: svs doctor --install (runs npm ci in ${posix(TOOLING)})`);
  }
  for (const [skill, file] of [['fix-root', 'scripts/verify-suite.sh'], ['naming-convention', 'linter/lint.sh']]) {
    if (!core.siblingSkill(skill, file)) problems.push(`required skill missing: ${skill} (${file}) — install it next to svelte-strict`);
  }
  if (spawnSync('git', ['--version']).status !== 0) problems.push('git not found');
  for (const p of problems) console.error(`✗ ${p}`);
  if (problems.length) return SVS_CONSTANT.EXIT_USAGE;
  if (!args.includes(SVS_CONSTANT.QUIET_OPT)) console.log('svs doctor: ok (graph: use codebase-memory if connected, else svs falls back to its own import resolver)');
  return SVS_CONSTANT.EXIT_PASS;
}

function buildDirectorySnapshot(ctx, dirs) {
  const out = {};
  for (const d of dirs) {
    const abs = path.join(ctx.ROOT, d);
    if (!fs.existsSync(abs)) continue;
    const stack = [abs];
    while (stack.length) {
      const p = stack.pop();
      if (fs.statSync(p).isDirectory()) {
        if (![SVS_CONSTANT.NODE_MODULES, '.git', '.svelte-strict'].includes(path.basename(p))) stack.push(...fs.readdirSync(p).map((n) => path.join(p, n)));
      } else out[ctx.core.rel(p)] = ctx.sha(fs.readFileSync(p));
    }
  }
  return out;
}

export function executeShadcn(ctx, args) {
  const { ROOT, TOOLING, core, die, readJSON, loadEnv } = ctx;
  const pkgDir = path.join(TOOLING, SVS_CONSTANT.NODE_MODULES, 'shadcn-svelte');
  const pkg = readJSON(path.join(pkgDir, SVS_CONSTANT.PACKAGE_JSON));
  if (!pkg) die(SVS_CONSTANT.EXIT_USAGE, 'svs shadcn: tooling not installed (svs doctor --install).');
  const shadcnBin = path.join(pkgDir, typeof pkg.bin === 'string' ? pkg.bin : Object.values(pkg.bin)[0]);
  const [command, ...rest] = args;
  const help = spawnSync(process.execPath, [shadcnBin, '--help'], { encoding: SVS_CONSTANT.ENCODING_UTF8 }).stdout ?? '';
  const commands = [...help.matchAll(/^\s{2}(\w[\w-]*)\b/gm)].map((m) => m[1]).filter((c) => c !== 'help');
  if (!command || !commands.includes(command)) die(SVS_CONSTANT.EXIT_USAGE, `svs shadcn: unknown command \`${command ?? ''}\`. The pinned CLI offers: ${commands.join(', ')}`);
  if (rest.some((a) => a === '--overwrite' || a === '-o') && !core.waived(SVS_CONSTANT.SHADCN_OVERWRITE_RULE, '*')) die(SVS_CONSTANT.EXIT_FAIL, 'svs shadcn: --overwrite destroys local edits — needs a validated `shadcn-overwrite` waiver.');
  for (const url of rest.filter((a) => /^https?:\/\//.test(a))) if (!core.waived(SVS_CONSTANT.SHADCN_REGISTRY_RULE, url) && !core.waived(SVS_CONSTANT.SHADCN_REGISTRY_RULE, '*')) die(SVS_CONSTANT.EXIT_FAIL, `svs shadcn: ${url} is a third-party registry item — needs a validated \`shadcn-registry-url\` waiver for it.`);
  const s = core.loadState();
  core.openTask(s);
  const env = loadEnv();
  const watched = ['src', 'components.json', SVS_CONSTANT.PACKAGE_JSON, 'package-lock.json', 'pnpm-lock.yaml', 'bun.lock', 'yarn.lock'];
  const before = buildDirectorySnapshot(ctx, watched);
  const r = spawnSync(process.execPath, [shadcnBin, command, ...rest, '--cwd', ROOT], { stdio: 'inherit' });
  const after = buildDirectorySnapshot(ctx, watched);
  const written = Object.keys(after).filter((f) => after[f] !== before[f]).sort();
  for (const f of written) s.shadcn[f] = after[f];
  core.saveState(s);
  console.log(`svs shadcn: exit ${r.status}; ${written.length} file(s) recorded as written by the CLI.`);
  if (r.status !== 0) return SVS_CONSTANT.EXIT_FAIL;
  const lint = written.filter((f) => /\.(svelte|ts|js)$/.test(f) && env.shadcn?.uiDir && f.startsWith(env.shadcn.uiDir));
  if (lint.length) console.log(`Next: svs verify ${lint.join(' ')}`);
  return SVS_CONSTANT.EXIT_PASS;
}

export function executeDocs(ctx, args) {
  const { STATE_DIR, die, posix, loadEnv } = ctx;
  const [sub] = args;
  const env = loadEnv();
  const dir = path.join(STATE_DIR, 'docs');
  const targets = [[SVS_CONSTANT.SVELTE_PKG, `svelte@${env.svelte}`, 'documentation/docs']];
  if (env.kit) targets.push(['kit', `@sveltejs/kit@${env.kit}`, 'documentation/docs']);
  if (sub === 'path') { console.log(posix(dir)); return SVS_CONSTANT.EXIT_PASS; }
  if (sub !== 'sync') die(SVS_CONSTANT.EXIT_USAGE, 'svs docs: usage `svs docs sync [--dry-run]` or `svs docs path`');
  for (const [repo, tag, docsSubdir] of targets) {
    const url = `https://codeload.github.com/sveltejs/${repo}/tar.gz/refs/tags/${encodeURIComponent(tag)}`;
    const out = path.join(dir, repo);
    if (args.includes('--dry-run')) { console.log(`${url} -> ${posix(out)} (${docsSubdir})`); continue; }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'svs-docs-'));
    const r = spawnSync('bash', ['-c', 'set -o pipefail; curl -fsSL "$1" | tar -xz -C "$2"', '_', url, tempDir], { stdio: 'inherit' });
    const top = r.status === 0 ? fs.readdirSync(tempDir)[0] : null;
    if (!top || !fs.existsSync(path.join(tempDir, top, docsSubdir))) { fs.rmSync(tempDir, { recursive: true, force: true }); die(SVS_CONSTANT.EXIT_FAIL, `svs docs: download failed for ${tag}`); }
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.cpSync(path.join(tempDir, top, docsSubdir), out, { recursive: true });
    fs.rmSync(tempDir, { recursive: true, force: true });
    console.log(`docs: ${tag} -> ${posix(out)}`);
  }
  return SVS_CONSTANT.EXIT_PASS;
}

export function runSvelteCheck(TOOLING, posix, dir) {
  const bin = path.join(TOOLING, SVS_CONSTANT.NODE_MODULES, SVS_CONSTANT.SVELTE_CHECK, 'bin', SVS_CONSTANT.SVELTE_CHECK);
  const r = spawnSync(process.execPath, [bin, '--workspace', dir, '--output', 'machine-verbose'], { cwd: dir, encoding: SVS_CONSTANT.ENCODING_UTF8, maxBuffer: SVS_CONSTANT.MAX_BUFFER });
  const diags = [];
  for (const line of (r.stdout ?? '').split('\n')) {
    const j = line.indexOf('{');
    if (j < 0) continue;
    try {
      const d = JSON.parse(line.slice(j));
      if (d.type === 'ERROR' || d.type === 'WARNING') diags.push({ file: posix(d.filename), code: String(d.code ?? ''), message: String(d.message).split('\n')[0], line: (d.start?.line ?? 0) + 1 });
    } catch { }
  }
  return { diags, completed: /COMPLETED/.test(r.stdout ?? '') };
}
