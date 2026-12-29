import {
  AST_NODE, PLUGIN_CONST, findVariable, getCalleeName, getDeclaratorNode, getRootIdentifier,
  hasAstMatch, isBrowserCheck, isFunction, isRuneCall, listPropsVariables, processAst,
} from './svelte-ast.js';
import { buildRule } from './barrel-adapter.js';

const getEffectCallback = (call) => (isRuneCall(call, '$effect', '$effect.pre') && isFunction(call.arguments[0]) ? call.arguments[0] : null);
const hasTopLevelReturn = (fn) =>
  fn.body.type === AST_NODE.BLOCK_STATEMENT && fn.body.body.some((s) => s.type === 'ReturnStatement' && s.argument);
const isStateVariable = (variable, ...runes) => isRuneCall(getDeclaratorNode(variable)?.init, ...runes);

export const runesRules = {
  'derived-with-function': buildRule(
    { description: '`$derived` takes an expression, not a function', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Use `$derived.by(() => …)` or pass the expression directly.' },
    { fn: '`$derived` received a function: it would store the function itself. Use `$derived.by(fn)`.' },
    (context) => ({
      [AST_NODE.CALL_EXPRESSION]: (node) => {
        if (isRuneCall(node, '$derived') && isFunction(node.arguments[0])) context.report({ node, messageId: 'fn' });
      },
    }),
  ),

  'no-destructure-reactive': buildRule(
    { description: 'Destructuring a `$state`/`$props()` object at top level loses reactivity', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Read through the object (`props.x`) or wrap each field in `$derived`.' },
    { lost: 'Destructuring `{{name}}` copies its current values once: they will not update. Read `{{name}}.x` or use `$derived`.' },
    (context) => {
      const sc = context.sourceCode;
      return {
        [AST_NODE.VARIABLE_DECLARATOR]: (node) => {
          if (![AST_NODE.OBJECT_PATTERN, 'ArrayPattern'].includes(node.id.type) || !node.init || isRuneCall(node.init)) return;
          const scope = sc.getScope(node);
          if (scope.type === 'function' || scope.upper?.type === 'function') return;
          const root = getRootIdentifier(node.init);
          const variable = root && findVariable(scope, root.name);
          if (variable && isStateVariable(variable, '$state', '$props')) context.report({ node, messageId: 'lost', data: { name: root.name } });
        },
      };
    },
  ),

  'prop-derived-without-derived': buildRule(
    { description: 'A value computed from props at top level must use `$derived`', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Wrap the expression in `$derived(…)`.' },
    { stale: '`{{name}}` is computed from prop `{{prop}}` once: it will not update when the prop changes. Use `$derived(…)`.' },
    (context) => {
      const sc = context.sourceCode;
      let props;
      return {
        [AST_NODE.VARIABLE_DECLARATOR]: (node) => {
          if (!node.init || isRuneCall(node.init) || isFunction(node.init) || node.id.type !== AST_NODE.IDENTIFIER) return;
          const scope = sc.getScope(node);
          if (scope.type === 'function') return;
          props ??= listPropsVariables(sc);
          const [s, e] = node.init.range;
          const ref = scope.references.find((r) => r.identifier.range[0] >= s && r.identifier.range[1] <= e && props.has(r.resolved));
          if (ref) context.report({ node, messageId: 'stale', data: { name: node.id.name, prop: ref.identifier.name } });
        },
      };
    },
  ),

  'no-prop-mutation': buildRule(
    { description: 'Mutating a prop that is not `$bindable`', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Declare the prop with `$bindable()`, or emit a callback prop and let the owner mutate.' },
    { mutate: 'Prop `{{name}}` is mutated but not declared `$bindable()`: the owner does not own this change.' },
    (context) => {
      const sc = context.sourceCode;
      let props;
      const validateTarget = (target, node) => {
        if (target.type !== AST_NODE.MEMBER_EXPRESSION) return;
        const root = getRootIdentifier(target);
        if (!root) return;
        props ??= listPropsVariables(sc);
        const v = findVariable(sc.getScope(node), root.name);
        if (v && props.has(v) && !props.get(v).bindable) context.report({ node, messageId: 'mutate', data: { name: root.name } });
      };
      return {
        [AST_NODE.ASSIGNMENT_EXPRESSION]: (n) => validateTarget(n.left, n),
        [AST_NODE.UPDATE_EXPRESSION]: (n) => validateTarget(n.argument, n),
      };
    },
  ),

  'no-bind-non-bindable-prop': buildRule(
    { description: '`bind:` on a prop that is not `$bindable` does not propagate to the owner', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Declare the prop with `$bindable()`.' },
    { bind: '`bind:` targets prop `{{name}}`, which is not `$bindable()`: updates stay local.' },
    (context) => {
      const sc = context.sourceCode;
      let props;
      return {
        [AST_NODE.SVELTE_DIRECTIVE]: (node) => {
          if (node.kind !== 'Binding' || !node.expression) return;
          const root = getRootIdentifier(node.expression);
          if (!root) return;
          props ??= listPropsVariables(sc);
          const v = findVariable(sc.getScope(node.expression), root.name);
          if (v && props.has(v) && !props.get(v).bindable) context.report({ node, messageId: 'bind', data: { name: root.name } });
        },
      };
    },
  ),

  'effect-needs-cleanup': buildRule(
    { description: 'An effect that starts a timer, observer or subscription must return a cleanup', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Return a function that clears the timer / disconnects the observer / unsubscribes.' },
    { cleanup: 'This effect starts `{{what}}` but returns no cleanup: it leaks on every re-run and on unmount.' },
    (context) => {
      const sc = context.sourceCode;
      return {
        [AST_NODE.CALL_EXPRESSION]: (node) => {
          const fn = getEffectCallback(node);
          if (!fn || hasTopLevelReturn(fn)) return;
          let what = null;
          processAst(fn.body, (n) => {
            if (what) return false;
            if (n.type === AST_NODE.CALL_EXPRESSION) {
              const name = getCalleeName(n) ?? (n.callee.type === AST_NODE.MEMBER_EXPRESSION && n.callee.property.type === AST_NODE.IDENTIFIER ? `.${n.callee.property.name}` : null);
              if (['setInterval', 'setTimeout', 'requestAnimationFrame', 'requestIdleCallback'].includes(name) || name?.endsWith('.subscribe')) what = name;
            }
            if (n.type === 'NewExpression' && n.callee.type === AST_NODE.IDENTIFIER && /Observer$/.test(n.callee.name)) what = `new ${n.callee.name}`;
            return true;
          }, sc.visitorKeys);
          if (what) context.report({ node, messageId: 'cleanup', data: { what } });
        },
      };
    },
  ),

  'effect-fetch-needs-abort': buildRule(
    { description: '`fetch` inside an effect must be abortable', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Create an `AbortController`, pass `signal`, and `return () => controller.abort()`.' },
    { abort: '`fetch` in an effect without an AbortController: a stale response can overwrite a newer one.' },
    (context) => {
      const sc = context.sourceCode;
      return {
        [AST_NODE.CALL_EXPRESSION]: (node) => {
          const fn = getEffectCallback(node);
          if (!fn) return;
          const hasFetch = hasAstMatch(fn.body, (n) => n.type === AST_NODE.CALL_EXPRESSION && getCalleeName(n) === PLUGIN_CONST.FETCH, sc);
          if (hasFetch && !/\bAbortController\b|\bsignal\b/.test(sc.getText(fn))) context.report({ node, messageId: 'abort' });
        },
      };
    },
  ),

  'no-browser-guard-in-effect': buildRule(
    { description: 'Effects never run on the server: a `browser` guard around or inside them is dead code', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Remove the guard.' },
    { guard: 'Effects do not run during SSR: this `browser`/`typeof window` guard is useless.' },
    (context) => ({
      [AST_NODE.CALL_EXPRESSION]: (node) => {
        if (!isRuneCall(node, '$effect', '$effect.pre')) return;
        const fn = node.arguments[0];
        const first = isFunction(fn) && fn.body.type === AST_NODE.BLOCK_STATEMENT ? fn.body.body[0] : null;
        if (first?.type === 'IfStatement' && isBrowserCheck(first.test)) { context.report({ node: first, messageId: 'guard' }); return; }
        for (let p = node.parent; p && !isFunction(p); p = p.parent) {
          if (p.type === 'IfStatement' && isBrowserCheck(p.test)) { context.report({ node, messageId: 'guard' }); return; }
        }
      },
    }),
  ),

  'effect-root-dispose': buildRule(
    { description: '`$effect.root` returns a dispose function that must be kept', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Store the return value and call it when done (`const dispose = $effect.root(…)`).' },
    { dispose: 'The dispose function returned by `$effect.root` is discarded: these effects can never be stopped.' },
    (context) => ({
      [AST_NODE.CALL_EXPRESSION]: (node) => {
        if (isRuneCall(node, '$effect.root') && node.parent.type === 'ExpressionStatement') context.report({ node, messageId: 'dispose' });
      },
    }),
  ),

  'snapshot-before-clone': buildRule(
    { description: '`structuredClone`/`postMessage` of a `$state` proxy throws', class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_RUNES, fix: 'Pass `$state.snapshot(value)`.' },
    { snapshot: '`{{name}}` is a `$state` proxy: `{{fn}}` cannot clone it. Pass `$state.snapshot({{name}})`.' },
    (context) => ({
      [AST_NODE.CALL_EXPRESSION]: (node) => {
        const name = getCalleeName(node);
        const fn = name === 'structuredClone' ? name : (node.callee.type === AST_NODE.MEMBER_EXPRESSION && node.callee.property.name === 'postMessage' ? 'postMessage' : null);
        if (!fn || !node.arguments[0]) return;
        const root = getRootIdentifier(node.arguments[0]);
        const v = root && findVariable(context.sourceCode.getScope(node), root.name);
        if (v && isStateVariable(v, '$state')) context.report({ node, messageId: 'snapshot', data: { name: root.name, fn } });
      },
    }),
  ),
};
