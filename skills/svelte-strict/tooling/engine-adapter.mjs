import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { PLUGIN_CONST, isServerOnly } from './plugin/svelte-ast.js';
import { ENGINE_CONSTANT, LINTABLE, buildConfig, isVersionSatisfied, parseSemver } from './engine-config.mjs';

const linters = new Map();
const compilers = new Map();

function getLinter(env, reachable) {
  const key = JSON.stringify([env, reachable]);
  if (!linters.has(key)) {
    linters.set(key, new ESLint({ cwd: env.root, overrideConfigFile: true, overrideConfig: buildConfig(env, reachable), ignore: false }));
  }
  return linters.get(key);
}

function getProjectCompiler(env) {
  if (!compilers.has(env.root)) {
    compilers.set(env.root, createRequire(path.join(env.root, 'package.json'))('svelte/compiler'));
  }
  return compilers.get(env.root);
}

export function listCompileFindings(env, abs, code) {
  const isComponent = abs.endsWith(PLUGIN_CONST.EXT_SVELTE);
  const isModule = /\.svelte\.[jt]s$/.test(abs);
  if (!isComponent && !isModule) return [];
  const { compile, compileModule } = getProjectCompiler(env);
  const options = { filename: path.basename(abs), generate: false };
  if (env.runes != null) options.runes = env.runes;
  if (env.async && isVersionSatisfied(env.svelte, '>=5.36.0')) options.experimental = { async: true };
  let source = code;
  if (isModule && abs.endsWith('.ts')) source = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true } }).outputText;
  try {
    const result = isComponent ? compile(source, options) : compileModule(source, { filename: options.filename, generate: false });
    return result.warnings.map((w) => ({ line: w.start?.line ?? 0, column: (w.start?.column ?? 0) + 1, rule: `compile/${w.code}`, message: w.message.split('\n')[0], class: PLUGIN_CONST.CLASS_GATE }));
  } catch (e) {
    return [{ line: e.start?.line ?? 0, column: (e.start?.column ?? 0) + 1, rule: `compile/${e.code ?? ENGINE_CONSTANT.LEVEL_ERROR}`, message: String(e.message).split('\n')[0], class: PLUGIN_CONST.CLASS_GATE }];
  }
}

export async function processSourceAnalysis(env, abs, code, reachable = []) {
  const rel = path.relative(env.root, abs).split(path.sep).join('/');
  const out = listCompileFindings(env, abs, code);
  const [result] = await getLinter(env, reachable).lintText(code, { filePath: abs });
  for (const m of result?.messages ?? []) {
    out.push({
      line: m.line ?? 0, column: m.column ?? 0, rule: m.ruleId ?? 'eslint/parse', message: m.message,
      class: m.severity === ENGINE_CONSTANT.ESLINT_ERR_SEV ? PLUGIN_CONST.CLASS_GATE : PLUGIN_CONST.CLASS_REVIEW,
    });
  }
  return out.map((f) => ({ file: rel, ...f }))
    .sort((a, b) => a.line - b.line || a.column - b.column || a.rule.localeCompare(b.rule) || a.message.localeCompare(b.message));
}

const SKIP_DIRS = new Set(['node_modules', '.svelte-kit', '.git', 'build', 'dist', '.svelte-strict']);
export function listSourceFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listSourceFiles(p));
    else if (LINTABLE.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out.sort();
}

const IMPORT_RE = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
const SPEC_ALTERNATIVE_GROUP = 3;

function findImportTarget(env, fromFile, spec) {
  let target;
  const lib = env.libAlias ?? '$lib';
  if (spec.startsWith('.')) target = path.resolve(path.dirname(fromFile), spec);
  else if (spec === lib || spec.startsWith(`${lib}/`)) target = path.join(env.root, 'src/lib', spec.slice(lib.length));
  else return null;
  for (const c of [target, `${target}.ts`, `${target}.js`, `${target}.svelte.ts`, `${target}.svelte.js`, path.join(target, 'index.ts'), path.join(target, 'index.js')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

export function listServerReachable(env) {
  if (!env.kit) return [];
  const kitMajor = parseSemver(env.kit)[0];
  const files = listSourceFiles(path.join(env.root, 'src'));
  const seen = new Set(files.filter((f) => isServerOnly(f, kitMajor) || /(^|[\\/])hooks\.server\.[jt]s$/.test(f)));
  const queue = [...seen];
  while (queue.length) {
    const f = queue.pop();
    for (const m of fs.readFileSync(f, ENGINE_CONSTANT.ENCODING_UTF8).matchAll(IMPORT_RE)) {
      const r = findImportTarget(env, f, m[1] ?? m[2] ?? m[SPEC_ALTERNATIVE_GROUP]);
      if (r && !seen.has(r)) { seen.add(r); queue.push(r); }
    }
  }
  return [...seen].sort();
}
