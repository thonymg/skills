import path from 'node:path';
import svelte from 'eslint-plugin-svelte';
import tseslint from 'typescript-eslint';
import strictPlugin, { checklist, rules as strictRules } from './plugin/index.js';
import { PLUGIN_CONST } from './plugin/svelte-ast.js';

export const ENGINE_CONSTANT = Object.freeze({
  LEVEL_ERROR: 'error',
  LEVEL_WARN: 'warn',
  LEVEL_OFF: 'off',
  SEMVER_PARTS: 3,
  KIT_V3_MAJOR: 3,
  ESLINT_ERR_SEV: 2,
  ENCODING_UTF8: 'utf8',
});

export const LINTABLE = /\.(svelte|[cm]?[jt]s)$/;

export const parseSemver = (v) => (String(v).match(/\d+/g) ?? []).slice(0, ENGINE_CONSTANT.SEMVER_PARTS).map(Number).concat([0, 0, 0]).slice(0, ENGINE_CONSTANT.SEMVER_PARTS);

function calculateSemverDiff(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  for (let i = 0; i < ENGINE_CONSTANT.SEMVER_PARTS; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export function isVersionSatisfied(version, range) {
  if (!version) return false;
  return range.trim().split(/\s+/).every((c) => {
    const m = /^(>=|<=|>|<|=)?(.+)$/.exec(c);
    const d = calculateSemverDiff(version, m[2]);
    return { '>=': d >= 0, '<=': d <= 0, '>': d > 0, '<': d < 0, '=': d === 0, undefined: d === 0 }[m[1]];
  });
}

export function isRuleActive(meta, env) {
  const d = meta.docs;
  if (d.needs === PLUGIN_CONST.NEEDS_KIT && !env.kit) return false;
  if (d.needs === PLUGIN_CONST.NEEDS_SHADCN && !env.shadcn) return false;
  if (d.needs === PLUGIN_CONST.NEEDS_REMOTE && !env.remoteFunctions) return false;
  if (d.since?.svelte && !isVersionSatisfied(env.svelte, d.since.svelte)) return false;
  if (d.since?.kit && !isVersionSatisfied(env.kit, d.since.kit)) return false;
  return true;
}

const buildServerGlobs = (kitMajor) => ['**/*.server.*', '**/+server.*', '**/*.remote.*', kitMajor >= ENGINE_CONSTANT.KIT_V3_MAJOR ? '**/server/**' : 'src/lib/server/**'];

function buildSvelteRuleMap(env) {
  const recommended = {};
  for (const c of svelte.configs.recommended) Object.assign(recommended, c.rules ?? {});
  const svelteRules = {};
  for (const [k, v] of Object.entries(recommended)) {
    if (!k.startsWith('svelte/')) continue;
    const level = Array.isArray(v) ? v[0] : v;
    svelteRules[k] = level === ENGINE_CONSTANT.LEVEL_OFF || level === 0 ? ENGINE_CONSTANT.LEVEL_OFF : Array.isArray(v) ? [ENGINE_CONSTANT.LEVEL_ERROR, ...v.slice(1)] : ENGINE_CONSTANT.LEVEL_ERROR;
  }
  Object.assign(svelteRules, {
    'svelte/valid-compile': ENGINE_CONSTANT.LEVEL_OFF,
    'svelte/prefer-class-directive': ENGINE_CONSTANT.LEVEL_OFF,
    'svelte/no-at-debug-tags': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/no-inspect': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/no-target-blank': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/no-top-level-browser-globals': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/no-add-event-listener': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/prefer-derived-over-derived-by': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/no-ignored-unsubscribe': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/require-stores-init': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/button-has-type': ENGINE_CONSTANT.LEVEL_ERROR,
    'svelte/no-navigation-without-resolve': isVersionSatisfied(env.kit, '>=2.26.0') ? ENGINE_CONSTANT.LEVEL_ERROR : ENGINE_CONSTANT.LEVEL_OFF,
  });
  if (env.shadcn) svelteRules['svelte/no-restricted-html-elements'] = [ENGINE_CONSTANT.LEVEL_ERROR, { elements: ['hr'], message: 'Use the shadcn `Separator` component.' }];
  return svelteRules;
}

function buildLegacySyntaxRules(env) {
  const legacySyntax = [
    { selector: "SvelteDirective[kind='EventHandler']", message: 'Legacy `on:` directive: use the `onclick={…}` attribute.' },
    { selector: "SvelteElement[kind='html'][name.name='slot']", message: 'Legacy `<slot>`: use `{@render children()}` / snippets.' },
    { selector: "SvelteAttribute[key.name='slot']", message: 'Legacy `slot="…"`: pass a snippet instead.' },
    { selector: "SvelteElement[kind='special'][name.name=/^svelte:(component|self|fragment)$/]", message: 'Legacy special element: render the component variable directly / import itself / use a snippet.' },
    { selector: 'SvelteReactiveStatement', message: 'Legacy `$:`: use `$derived` (or `$effect` only for side effects).' },
    { selector: "ExportNamedDeclaration > VariableDeclaration[kind='let']", message: 'Legacy `export let`: use `let { … } = $props()`.' },
    { selector: 'Identifier[name=/^\\$\\$(props|restProps|slots)$/]', message: 'Legacy `$$props`/`$$restProps`/`$$slots`: use `$props()` with a rest element / snippets.' },
  ];
  if (isVersionSatisfied(env.svelte, '>=5.29.0')) legacySyntax.push({ selector: "SvelteDirective[kind='Action']:not([key.name.name='enhance'])", message: 'Legacy `use:` action: use `{@attach …}` (wrap existing actions with `fromAction`).' });
  if (isVersionSatisfied(env.svelte, '>=5.16.0')) legacySyntax.push({ selector: "SvelteDirective[kind='Class']", message: 'Legacy `class:` directive: use a clsx array/object in `class` (or `cn()`).' });
  return legacySyntax;
}

export function buildConfig(env, serverReachable = []) {
  const svelteRules = buildSvelteRuleMap(env);
  const custom = {};
  for (const [name, r] of Object.entries(strictRules)) {
    custom[`svelte-strict/${name}`] = isRuleActive(r.meta, env) ? (r.meta.docs.class === PLUGIN_CONST.CLASS_GATE ? ENGINE_CONSTANT.LEVEL_ERROR : ENGINE_CONSTANT.LEVEL_WARN) : ENGINE_CONSTANT.LEVEL_OFF;
  }
  const legacyImports = [{ name: PLUGIN_CONST.PKG_SVELTE, importNames: ['createEventDispatcher', 'beforeUpdate', 'afterUpdate'], message: 'Legacy API: callback props instead of createEventDispatcher, $effect.pre/$effect instead of beforeUpdate/afterUpdate.' }];
  if (isVersionSatisfied(env.kit, '>=2.12.0')) legacyImports.push({ name: '$app/stores', message: 'Use `$app/state` (runes) instead of `$app/stores`.' });
  const privateEnv = ['$env/static/private', '$env/dynamic/private'].map((name) => ({ name, message: 'Private env in code that can reach the client: move it to a *.server.* file.' }));
  const legacySyntax = buildLegacySyntaxRules(env);

  return [
    ...svelte.configs.recommended,
    {
      files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
      languageOptions: {
        parserOptions: {
          parser: tseslint.parser,
          extraFileExtensions: [PLUGIN_CONST.EXT_SVELTE],
          svelteConfig: { compilerOptions: { runes: env.runes ?? undefined, experimental: { async: !!env.async } } },
        },
      },
    },
    { files: ['**/*.{ts,mts,cts,js,mjs,cjs}'], ignores: ['**/*.svelte.ts', '**/*.svelte.js'], languageOptions: { parser: tseslint.parser } },
    {
      linterOptions: { reportUnusedDisableDirectives: ENGINE_CONSTANT.LEVEL_ERROR },
      plugins: { 'svelte-strict': strictPlugin },
      settings: {
        svelteStrict: {
          kit: env.kit, kitMajor: parseSemver(env.kit ?? 0)[0], serverReachable,
          shadcn: env.shadcn && { ...env.shadcn, uiDir: env.shadcn.uiDir && path.resolve(env.root, env.shadcn.uiDir) },
        },
      },
      rules: { ...svelteRules, ...custom, 'no-restricted-imports': [ENGINE_CONSTANT.LEVEL_ERROR, { paths: legacyImports }] },
    },
    { files: ['**/*.svelte'], rules: { 'no-restricted-syntax': [ENGINE_CONSTANT.LEVEL_ERROR, ...legacySyntax] } },
    ...(env.kit ? [{ files: ['**/*'], ignores: buildServerGlobs(parseSemver(env.kit)[0]), rules: { 'no-restricted-imports': [ENGINE_CONSTANT.LEVEL_ERROR, { paths: [...legacyImports, ...privateEnv] }] } }] : []),
  ];
}

export { checklist, strictRules };
