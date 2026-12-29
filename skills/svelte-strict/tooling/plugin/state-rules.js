import {
  AST_NODE, PLUGIN_CONST, getStrictSettings, isRuneCall, isServerOnly, isSvelteModule,
} from './svelte-ast.js';
import { buildRule } from './barrel-adapter.js';

function isInModuleScript(sc, node) {
  const before = sc.text.slice(0, node.range[0]);
  const open = before.lastIndexOf('<script');
  return open >= 0 && /<script\b[^>]*\b(module|context\s*=\s*["']module["'])/.test(before.slice(open, before.indexOf('>', open) + 1));
}

function buildModuleStateVisitor(context, report, stateOnly) {
  const sc = context.sourceCode;
  const isModuleScope = (scope) => scope.type === 'module' || (scope.type === 'global' && !context.filename.endsWith(PLUGIN_CONST.EXT_SVELTE));
  return {
    [AST_NODE.VARIABLE_DECLARATOR]: (node) => {
      const scope = sc.getScope(node);
      if (!isModuleScope(scope)) return;
      if (context.filename.endsWith(PLUGIN_CONST.EXT_SVELTE) && !isInModuleScript(sc, node)) return;
      if (isRuneCall(node.init, '$state', '$state.raw')) { report(node, node.id.name ?? '?'); return; }
      if (stateOnly || node.parent.kind !== 'let') return;
      for (const v of sc.getDeclaredVariables(node)) {
        if (v.references.some((r) => r.isWrite() && r.identifier !== node.id)) { report(node, v.name); return; }
      }
    },
  };
}

export const stateRules = {
  'no-export-primitive-state': buildRule(
    { description: 'Exporting a primitive `$state` from a module never updates importers', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_STATE, fix: 'Export an object, a class instance with `$state` fields, or getter/setter functions.' },
    { primitive: 'Exported primitive `$state` cannot be reassigned by importers and never propagates. Export an object/class or accessor functions.' },
    (context) => {
      if (!isSvelteModule(context.filename)) return {};
      const isPrimitive = (a) => a && (a.type === AST_NODE.LITERAL || (a.type === 'TemplateLiteral' && !a.expressions.length) || (a.type === 'UnaryExpression' && a.argument.type === AST_NODE.LITERAL));
      return {
        'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator': (node) => {
          if (isRuneCall(node.init, '$state', '$state.raw') && (node.init.arguments.length === 0 || isPrimitive(node.init.arguments[0]))) {
            context.report({ node, messageId: 'primitive' });
          }
        },
      };
    },
  ),

  'no-imported-runes': buildRule(
    { description: 'Runes are compiler keywords, never imports', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Remove the import; use `$state(…)` directly.' },
    { imported: '`{{name}}` is a rune: do not import it.' },
    (context) => ({
      [AST_NODE.IMPORT_SPECIFIER]: (node) => {
        const name = node.imported.name ?? node.imported.value;
        if (node.parent.source.value === PLUGIN_CONST.PKG_SVELTE && name.startsWith('$')) context.report({ node, messageId: 'imported', data: { name } });
      },
    }),
  ),

  'no-store-as-state': buildRule(
    { description: '`writable` used as shared state: use a class with `$state` fields or `createContext`', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_STATE, fix: 'See references/svelte.md: class with `$state` fields, or `createContext` for SSR-safe sharing.' },
    { writable: '`writable` as shared state is legacy in Svelte 5: use a class with `$state` fields (or `createContext`).' },
    (context) => ({
      [AST_NODE.IMPORT_SPECIFIER]: (node) => {
        if (node.parent.source.value === PLUGIN_CONST.PKG_SVELTE_STORE && (node.imported.name ?? node.imported.value) === PLUGIN_CONST.WRITABLE) context.report({ node, messageId: 'writable' });
      },
    }),
  ),

  'store-usage': buildRule(
    { description: 'Store API in use: legitimate for external streams/interop, otherwise migrate', class: PLUGIN_CONST.CLASS_REVIEW, area: PLUGIN_CONST.AREA_STATE, fix: 'Keep `readable`/`fromStore`/`toStore` for external sources; migrate plain shared state to `$state`.' },
    { store: '`{{name}}` from svelte/store: check it wraps an external source (else migrate to `$state`).' },
    (context) => ({
      [AST_NODE.IMPORT_SPECIFIER]: (node) => {
        const name = node.imported.name ?? node.imported.value;
        if (node.parent.source.value === PLUGIN_CONST.PKG_SVELTE_STORE && name !== PLUGIN_CONST.WRITABLE) context.report({ node, messageId: 'store', data: { name } });
      },
    }),
  ),

  'ssr-shared-state': buildRule(
    { description: 'Module-level `$state` in code that runs on the server is shared by every request', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_SSR, fix: 'Move it into `createContext` (per request tree) or into `event.locals`.' },
    { shared: 'Module-level `$state` here is reachable from server code: one instance is shared by all users. Use `createContext` or `event.locals`.' },
    (context) => {
      const s = getStrictSettings(context);
      const reachable = isServerOnly(context.filename, s.kitMajor) || (s.serverReachable ?? []).includes(context.filename);
      return reachable ? buildModuleStateVisitor(context, (node) => context.report({ node, messageId: 'shared' }), true) : {};
    },
  ),

  'ssr-module-state': buildRule(
    { description: 'Module-level state in universal code is shared during SSR', class: PLUGIN_CONST.CLASS_REVIEW, area: PLUGIN_CONST.AREA_SSR, fix: 'Only mutate it in the browser (event handlers/effects), or use `createContext`.' },
    { module: 'Module-level state `{{name}}`: shared by all requests during SSR. Make sure it is only mutated in the browser, or use `createContext`.' },
    (context) => {
      const s = getStrictSettings(context);
      if (!s.kit || isServerOnly(context.filename, s.kitMajor) || (s.serverReachable ?? []).includes(context.filename)) return {};
      return buildModuleStateVisitor(context, (node, name) => context.report({ node, messageId: 'module', data: { name } }), false);
    },
  ),
};
