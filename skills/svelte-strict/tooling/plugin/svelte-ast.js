import path from 'node:path';

export const PLUGIN_CONST = Object.freeze({
  CLASS_GATE: 'gate',
  CLASS_REVIEW: 'review',
  AREA_RUNES: 'runes',
  AREA_STATE: 'state',
  AREA_SSR: 'ssr',
  AREA_KIT: 'kit',
  AREA_SECURITY: 'security',
  AREA_TYPING: 'typing',
  AREA_TESTS: 'tests',
  AREA_SHADCN: 'shadcn',
  NEEDS_KIT: 'kit',
  NEEDS_REMOTE: 'remote',
  NEEDS_SHADCN: 'shadcn',
  PKG_SVELTE: 'svelte',
  PKG_SVELTE_STORE: 'svelte/store',
  EXT_SVELTE: '.svelte',
  WRITABLE: 'writable',
  FETCH: 'fetch',
  LOCALS: 'locals',
  CLASS_ATTR: 'class',
  TYPE_KIND: 'type',
  KIT_V3_MAJOR: 3,
  ENCODING_UTF8: 'utf8',
});

export const AST_NODE = Object.freeze({
  IDENTIFIER: 'Identifier',
  LITERAL: 'Literal',
  MEMBER_EXPRESSION: 'MemberExpression',
  CALL_EXPRESSION: 'CallExpression',
  VARIABLE_DECLARATOR: 'VariableDeclarator',
  IMPORT_DECLARATION: 'ImportDeclaration',
  IMPORT_SPECIFIER: 'ImportSpecifier',
  IMPORT_NAMESPACE: 'ImportNamespaceSpecifier',
  SVELTE_ELEMENT: 'SvelteElement',
  SVELTE_DIRECTIVE: 'SvelteDirective',
  SVELTE_ATTRIBUTE: 'SvelteAttribute',
  SVELTE_LITERAL: 'SvelteLiteral',
  SVELTE_MUSTACHE: 'SvelteMustacheTag',
  PROGRAM_EXIT: 'Program:exit',
  PROPERTY: 'Property',
  ASSIGNMENT_EXPRESSION: 'AssignmentExpression',
  UPDATE_EXPRESSION: 'UpdateExpression',
  BLOCK_STATEMENT: 'BlockStatement',
  OBJECT_PATTERN: 'ObjectPattern',
});

export const RUNES = new Set([
  '$state', '$state.raw', '$state.snapshot', '$state.eager', '$derived', '$derived.by',
  '$effect', '$effect.pre', '$effect.root', '$effect.tracking', '$effect.pending',
  '$props', '$props.id', '$bindable', '$inspect', '$inspect.trace', '$host',
]);

export function getCalleeName(call) {
  const c = call?.callee;
  if (!c) return null;
  if (c.type === AST_NODE.IDENTIFIER) return c.name;
  if (c.type === AST_NODE.MEMBER_EXPRESSION && !c.computed && c.object.type === AST_NODE.IDENTIFIER && c.property.type === AST_NODE.IDENTIFIER) {
    return `${c.object.name}.${c.property.name}`;
  }
  return null;
}

export const isRuneCall = (node, ...names) =>
  node?.type === AST_NODE.CALL_EXPRESSION && (names.length ? names.includes(getCalleeName(node)) : RUNES.has(getCalleeName(node)));

export const isFunction = (n) =>
  n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration');

export function processAst(node, visit, keys, { skipFunctions = false } = {}) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node) === false) return;
  for (const key of keys[node.type] ?? Object.keys(node)) {
    if (key === 'parent') continue;
    const child = node[key];
    for (const c of Array.isArray(child) ? child : [child]) {
      if (!c || typeof c.type !== 'string') continue;
      if (skipFunctions && isFunction(c)) continue;
      processAst(c, visit, keys, { skipFunctions });
    }
  }
}

export function hasAstMatch(node, pred, sourceCode, opts) {
  let hit = false;
  processAst(node, (n) => { if (hit) return false; if (pred(n)) { hit = true; return false; } return true; }, sourceCode.visitorKeys, opts);
  return hit;
}

export function findVariable(scope, name) {
  for (let s = scope; s; s = s.upper) {
    const v = s.set.get(name);
    if (v) return v;
  }
  return null;
}

export function getRootIdentifier(node) {
  let n = node;
  while (n && (n.type === AST_NODE.MEMBER_EXPRESSION || n.type === 'ChainExpression')) n = n.type === 'ChainExpression' ? n.expression : n.object;
  return n?.type === AST_NODE.IDENTIFIER ? n : null;
}

export const getDeclaratorNode = (variable) => (variable?.defs?.[0]?.type === 'Variable' ? variable.defs[0].node : null);

export function listPropsVariables(sourceCode) {
  const out = new Map();
  processAst(sourceCode.ast, (n) => {
    if (n.type !== AST_NODE.VARIABLE_DECLARATOR || !isRuneCall(n.init, '$props')) return true;
    const bindable = new Map();
    if (n.id.type === AST_NODE.OBJECT_PATTERN) {
      for (const p of n.id.properties) {
        if (p.type === 'RestElement') { if (p.argument.type === AST_NODE.IDENTIFIER) bindable.set(p.argument.name, false); continue; }
        const v = p.value;
        if (v.type === AST_NODE.IDENTIFIER) bindable.set(v.name, false);
        else if (v.type === 'AssignmentPattern' && v.left.type === AST_NODE.IDENTIFIER) bindable.set(v.left.name, isRuneCall(v.right, '$bindable'));
      }
    } else if (n.id.type === AST_NODE.IDENTIFIER) bindable.set(n.id.name, false);
    for (const variable of sourceCode.getDeclaredVariables(n)) {
      if (bindable.has(variable.name)) out.set(variable, { bindable: bindable.get(variable.name) });
    }
    return false;
  }, sourceCode.visitorKeys, { skipFunctions: true });
  return out;
}

export function isBrowserCheck(test) {
  if (!test) return false;
  if (test.type === AST_NODE.IDENTIFIER) return test.name === 'browser';
  if (test.type === 'UnaryExpression' && test.operator === '!') return isBrowserCheck(test.argument);
  if (test.type === 'BinaryExpression') {
    const isWindowSide = (s) => s.type === 'UnaryExpression' && s.operator === 'typeof' && s.argument.type === AST_NODE.IDENTIFIER && ['window', 'document'].includes(s.argument.name);
    return isWindowSide(test.left) || isWindowSide(test.right);
  }
  if (test.type === 'LogicalExpression') return isBrowserCheck(test.left) || isBrowserCheck(test.right);
  return false;
}

export const getBaseFilename = (filename) => path.basename(filename);
export const isSvelteFile = (f) => f.endsWith(PLUGIN_CONST.EXT_SVELTE);
export const isSvelteModule = (f) => /\.svelte\.(ts|js)$/.test(f);
export const isTestFile = (f) => /\.(test|spec)\.[cm]?[jt]s$/.test(f);
export const isRemoteFile = (f) => /\.remote\.[jt]s$/.test(f);
export const isHooksServer = (f) => /(^|[\\/])hooks\.server\.[jt]s$/.test(f);
export const isLoadFile = (f) => /(^|[\\/])\+(page|layout)(\.server)?\.[jt]s$/.test(f);
export const isScriptTs = (sourceCode, filename) =>
  /\.ts$/.test(filename) || /<script\b[^>]*\blang\s*=\s*["']ts["']/.test(sourceCode.text);

export function isServerOnly(filename, kitMajor = 2) {
  const f = filename.split(path.sep).join('/');
  if (/\.server\.[jt]s$/.test(f) || /(^|\/)\+server\.[jt]s$/.test(f) || /\.remote\.[jt]s$/.test(f)) return true;
  if (kitMajor >= PLUGIN_CONST.KIT_V3_MAJOR) return /\/server\//.test(f) && !/\/src\/routes\//.test(f);
  return /\/src\/lib\/server\//.test(f);
}

export const getStrictSettings = (context) => context.settings?.svelteStrict ?? {};
