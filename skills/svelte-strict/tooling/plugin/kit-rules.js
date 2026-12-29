import {
  AST_NODE, PLUGIN_CONST, findVariable, getBaseFilename, getCalleeName,
  hasAstMatch, isFunction, isHooksServer, isLoadFile, isRemoteFile, isRuneCall, isScriptTs, isTestFile,
} from './svelte-ast.js';
import { findSvelteAttribute } from './svelte-template-ast.js';
import { buildRule } from './barrel-adapter.js';

export function listExportedFunctions(program, name) {
  const out = [];
  for (const node of program.body) {
    if (node.type !== 'ExportNamedDeclaration' || !node.declaration) continue;
    const d = node.declaration;
    if (d.type === 'FunctionDeclaration' && d.id?.name === name) out.push({ fn: d, decl: d });
    if (d.type === 'VariableDeclaration') {
      for (const v of d.declarations) {
        if (v.id.name !== name) continue;
        const init = v.init?.type === 'TSSatisfiesExpression' ? v.init.expression : v.init;
        out.push({ fn: isFunction(init) ? init : null, decl: v });
      }
    }
  }
  return out;
}

const isImportedFrom = (variable, source) =>
  variable?.defs?.[0]?.type === 'ImportBinding' && variable.defs[0].parent.source.value === source;

export const kitRules = {
  'load-use-event-fetch': buildRule(
    { description: '`load` must use the `fetch` it receives', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_KIT, needs: PLUGIN_CONST.NEEDS_KIT, fix: 'Destructure `fetch` from the load event: `load({ fetch })`.' },
    { global: 'Global `fetch` in `load`: no cookies forwarding, no SSR response inlining, double request on hydration. Use the event `fetch`.' },
    (context) => {
      if (!isLoadFile(context.filename)) return {};
      return {
        [AST_NODE.PROGRAM_EXIT]: (program) => {
          for (const { fn } of listExportedFunctions(program, 'load')) {
            if (!fn) continue;
            hasAstMatch(fn.body, (n) => {
              if (n.type === AST_NODE.CALL_EXPRESSION && n.callee.type === AST_NODE.IDENTIFIER && n.callee.name === PLUGIN_CONST.FETCH) {
                const v = findVariable(context.sourceCode.getScope(n), PLUGIN_CONST.FETCH);
                if (!v || v.defs.length === 0) context.report({ node: n, messageId: 'global' });
              }
              return false;
            }, context.sourceCode);
          }
        },
      };
    },
  ),

  'no-swallowed-redirect': buildRule(
    { description: '`redirect()`/`error()` throw: a `catch` that does not rethrow swallows them', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_KIT, needs: PLUGIN_CONST.NEEDS_KIT, fix: 'Call it outside the `try`, or rethrow in the `catch` (`if (isRedirect(e)) throw e`).' },
    { swallowed: '`{{name}}()` throws inside a `try` whose `catch` never rethrows: the {{name}} is silently swallowed.' },
    (context) => ({
      [AST_NODE.CALL_EXPRESSION]: (node) => {
        const name = getCalleeName(node);
        if (name !== 'redirect' && name !== 'error') return;
        if (!isImportedFrom(findVariable(context.sourceCode.getScope(node), name), '@sveltejs/kit')) return;
        for (let child = node, p = node.parent; p && !isFunction(p); child = p, p = p.parent) {
          if (p.type === 'TryStatement' && p.block === child && p.handler) {
            const rethrows = hasAstMatch(p.handler.body, (n) => n.type === 'ThrowStatement', context.sourceCode, { skipFunctions: true });
            if (!rethrows) context.report({ node, messageId: 'swallowed', data: { name } });
            return;
          }
        }
      },
    }),
  ),

  'form-post-enhance': buildRule(
    { description: 'A POST `<form>` should be progressively enhanced', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_KIT, needs: PLUGIN_CONST.NEEDS_KIT, fix: 'Add `use:enhance` (from `$app/forms`), or spread a remote `form`.' },
    { enhance: '`<form method="POST">` without `use:enhance`: full page reload and lost client state on submit.' },
    (context) => ({
      [AST_NODE.SVELTE_ELEMENT]: (node) => {
        if (node.kind !== 'html' || node.name.name !== 'form') return;
        const method = findSvelteAttribute(node, 'method');
        const value = method?.value?.[0]?.type === AST_NODE.SVELTE_LITERAL ? method.value[0].value : '';
        if (value.toLowerCase() !== 'post') return;
        const attrs = node.startTag.attributes;
        const enhanced = attrs.some((a) => (a.type === AST_NODE.SVELTE_DIRECTIVE && a.kind === 'Action' && a.key.name.name === 'enhance') || a.type === 'SvelteSpreadAttribute' || a.type === 'SvelteAttachTag');
        if (!enhanced) context.report({ node: node.startTag, messageId: 'enhance' });
      },
    }),
  ),

  'remote-needs-schema': buildRule(
    { description: 'A remote function that takes an argument must validate it', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_KIT, needs: PLUGIN_CONST.NEEDS_REMOTE, since: { kit: '>=2.27.0' }, fix: 'Pass a Standard Schema first: `query(v.string(), async (id) => …)`.' },
    { schema: 'Remote `{{name}}` takes an argument but has no validation schema: the client controls it.' },
    (context) => {
      if (!isRemoteFile(context.filename)) return {};
      return {
        [AST_NODE.CALL_EXPRESSION]: (node) => {
          const name = getCalleeName(node);
          if (!['query', 'command', 'form', 'prerender', 'query.batch'].includes(name)) return;
          const v = findVariable(context.sourceCode.getScope(node), name.split('.')[0]);
          if (!isImportedFrom(v, '$app/server')) return;
          const [first] = node.arguments;
          if (node.arguments.length === 1 && isFunction(first) && first.params.length > 0) context.report({ node, messageId: 'schema', data: { name } });
        },
      };
    },
  ),

  'locals-only-in-handle': buildRule(
    { description: '`event.locals` is written in `handle` only', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_KIT, needs: PLUGIN_CONST.NEEDS_KIT, fix: 'Populate `locals` in `hooks.server` `handle`; read it elsewhere.' },
    { locals: '`locals` written outside `handle`: order-dependent and invisible to other loads. Set it in `hooks.server`.' },
    (context) => {
      if (isHooksServer(context.filename)) return {};
      const hasLocalsTarget = (left) => {
        for (let m = left.object; m; m = m.type === AST_NODE.MEMBER_EXPRESSION ? m.object : null) {
          if (m.type === AST_NODE.IDENTIFIER) return m.name === PLUGIN_CONST.LOCALS;
          if (m.type === AST_NODE.MEMBER_EXPRESSION && !m.computed && m.property.name === PLUGIN_CONST.LOCALS) return true;
        }
        return false;
      };
      return {
        [AST_NODE.ASSIGNMENT_EXPRESSION]: (node) => {
          if (node.left.type === AST_NODE.MEMBER_EXPRESSION && hasLocalsTarget(node.left)) context.report({ node, messageId: 'locals' });
        },
      };
    },
  ),

  'handle-calls-resolve': buildRule(
    { description: '`handle` must call `resolve(event)`', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_KIT, needs: PLUGIN_CONST.NEEDS_KIT, fix: 'Return `resolve(event)` (or use `sequence`).' },
    { resolve: '`handle` never calls `resolve`: every request would hang or bypass rendering.' },
    (context) => {
      if (!isHooksServer(context.filename)) return {};
      return {
        [AST_NODE.PROGRAM_EXIT]: (program) => {
          for (const { fn, decl } of listExportedFunctions(program, 'handle')) {
            if (!fn) continue;
            let name = null;
            const [first, second] = fn.params;
            if (first?.type === AST_NODE.OBJECT_PATTERN) name = first.properties.find((p) => p.key?.name === 'resolve')?.value?.name ?? null;
            if (!name && second?.type === AST_NODE.IDENTIFIER) name = second.name;
            const calls = name && hasAstMatch(fn.body, (n) => n.type === AST_NODE.CALL_EXPRESSION && n.callee.type === AST_NODE.IDENTIFIER && n.callee.name === name, context.sourceCode);
            if (!calls) context.report({ node: decl, messageId: 'resolve' });
          }
        },
      };
    },
  ),

  'csrf-safe': buildRule(
    { description: 'CSRF origin check must stay enabled', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_SECURITY, needs: PLUGIN_CONST.NEEDS_KIT, fix: 'Remove `checkOrigin: false` / the `*` trusted origin; list real origins in `trustedOrigins`.' },
    { off: 'CSRF protection disabled (`{{what}}`).' },
    (context) => {
      if (!/(^|[\\/])(svelte|vite)\.config\.[cm]?[jt]s$/.test(context.filename)) return {};
      return {
        [AST_NODE.PROPERTY]: (node) => {
          const key = node.key.name ?? node.key.value;
          if (key === 'checkOrigin' && node.value.type === AST_NODE.LITERAL && node.value.value === false) context.report({ node, messageId: 'off', data: { what: 'checkOrigin: false' } });
          if (key === 'trustedOrigins' && node.value.type === 'ArrayExpression' && node.value.elements.some((e) => e?.type === AST_NODE.LITERAL && e.value === '*')) {
            context.report({ node, messageId: 'off', data: { what: "trustedOrigins: ['*']" } });
          }
        },
      };
    },
  ),
};

export const typingRules = {
  'typed-props': buildRule(
    { description: '`$props()` must be typed in a TypeScript component', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_TYPING, fix: 'Annotate: `let { a }: Props = $props();` (or `PageProps`/`LayoutProps` for routes).' },
    { untyped: '`$props()` is untyped in a `lang="ts"` component.' },
    (context) => {
      if (!context.filename.endsWith(PLUGIN_CONST.EXT_SVELTE) || !isScriptTs(context.sourceCode, context.filename)) return {};
      return {
        [AST_NODE.VARIABLE_DECLARATOR]: (node) => {
          if (isRuneCall(node.init, '$props') && !node.id.typeAnnotation && !node.init.typeArguments) context.report({ node, messageId: 'untyped' });
        },
      };
    },
  ),

  'kit-typed-page-props': buildRule(
    { description: 'Route components type their props with `PageProps`/`LayoutProps`', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_TYPING, needs: PLUGIN_CONST.NEEDS_KIT, since: { kit: '>=2.16.0' }, fix: "`let { data }: PageProps = $props();` with `import type { PageProps } from './$types'`." },
    { type: '`{{file}}` props should be typed `{{expected}}` (from `./$types`).' },
    (context) => {
      const baseName = getBaseFilename(context.filename);
      const m = /^\+(page|layout)\.svelte$/.exec(baseName);
      if (!m || !isScriptTs(context.sourceCode, context.filename)) return {};
      const expected = m[1] === 'page' ? 'PageProps' : 'LayoutProps';
      return {
        [AST_NODE.VARIABLE_DECLARATOR]: (node) => {
          if (!isRuneCall(node.init, '$props') || !node.id.typeAnnotation) return;
          if (!context.sourceCode.getText(node.id.typeAnnotation).includes(expected)) context.report({ node, messageId: 'type', data: { file: baseName, expected } });
        },
      };
    },
  ),

  'kit-typed-load': buildRule(
    { description: '`load`/`actions` exports are typed with the generated `./$types`', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_TYPING, needs: PLUGIN_CONST.NEEDS_KIT, fix: '`export const load: PageLoad = …` / `satisfies Actions`.' },
    { untyped: '`{{name}}` is untyped: annotate it with the matching type from `./$types`.' },
    (context) => {
      if (!isLoadFile(context.filename) || !context.filename.endsWith('.ts')) return {};
      return {
        [AST_NODE.PROGRAM_EXIT]: (program) => {
          for (const name of ['load', 'actions']) {
            for (const { fn, decl } of listExportedFunctions(program, name)) {
              const typed = decl.type === AST_NODE.VARIABLE_DECLARATOR
                ? !!decl.id.typeAnnotation || decl.init?.type === 'TSSatisfiesExpression' || !!fn?.params[0]?.typeAnnotation
                : !!fn?.params[0]?.typeAnnotation;
              if (!typed) context.report({ node: decl, messageId: 'untyped', data: { name } });
            }
          }
        },
      };
    },
  ),

  'test-no-sleep': buildRule(
    { description: 'Tests wait on state, not on time', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_TESTS, fix: 'Use `flushSync()`, `await tick()` or `expect.poll(…)`.' },
    { sleep: '`setTimeout` in a test: timing-dependent and flaky. Use `flushSync`, `tick` or `expect.poll`.' },
    (context) => (!isTestFile(context.filename) ? {} : {
      [AST_NODE.CALL_EXPRESSION]: (node) => { if (getCalleeName(node) === 'setTimeout') context.report({ node, messageId: 'sleep' }); },
    }),
  ),
};
