import path from 'node:path';
import { AST_NODE, getStrictSettings } from './svelte-ast.js';

export const ICON_PACKAGES = {
  lucide: ['@lucide/svelte', 'lucide-svelte'],
  tabler: ['@tabler/icons-svelte'],
  hugeicons: ['@hugeicons/svelte', '@hugeicons/core-free-icons'],
  phosphor: ['phosphor-svelte'],
  remixicon: ['svelte-remixicon'],
  radix: ['svelte-radix'],
};
export const ALL_ICON_PACKAGES = Object.values(ICON_PACKAGES).flat();
export const isIconSource = (src) => ALL_ICON_PACKAGES.some((p) => src === p || src.startsWith(`${p}/`));

export function isInUiDir(context) {
  const ui = getStrictSettings(context).shadcn?.uiDir;
  return !!ui && path.resolve(context.filename).startsWith(path.resolve(ui) + path.sep);
}

export const listAstStatements = (ast) => ast.body.flatMap((n) => (n.type === 'SvelteScriptElement' ? n.body : [n]));

export function listUiImports(sourceCode, alias) {
  const map = new Map();
  if (!alias) return map;
  for (const node of listAstStatements(sourceCode.ast)) {
    if (node.type !== AST_NODE.IMPORT_DECLARATION) continue;
    const src = node.source.value;
    if (!src.startsWith(`${alias}/`)) continue;
    const folder = src.slice(alias.length + 1).split('/')[0];
    for (const s of node.specifiers) {
      if (s.type === AST_NODE.IMPORT_NAMESPACE) map.set(s.local.name, { folder, ns: true });
      else if (s.type === AST_NODE.IMPORT_SPECIFIER) map.set(s.local.name, { folder, imported: s.imported.name ?? s.imported.value });
      else map.set(s.local.name, { folder, imported: 'default' });
    }
  }
  return map;
}

export function listIconLocals(sourceCode) {
  const names = new Set();
  for (const node of listAstStatements(sourceCode.ast)) {
    if (node.type === AST_NODE.IMPORT_DECLARATION && isIconSource(node.source.value)) node.specifiers.forEach((s) => names.add(s.local.name));
  }
  return names;
}

export function getCanonicalComponent(el, imports) {
  if (el?.type !== AST_NODE.SVELTE_ELEMENT || el.kind !== 'component') return null;
  const n = el.name;
  if (n.type === 'SvelteMemberExpressionName' && n.object.type === AST_NODE.IDENTIFIER) {
    const imp = imports.get(n.object.name);
    return imp?.ns ? `${imp.folder}.${n.property.name}` : null;
  }
  if (n.type === AST_NODE.IDENTIFIER) {
    const imp = imports.get(n.name);
    return imp && !imp.ns ? `${imp.folder}.${imp.imported}` : null;
  }
  return null;
}

export const getElementName = (el) => {
  const n = el?.name;
  if (!n) return '';
  if (n.type === 'SvelteMemberExpressionName') return `${getElementName({ name: n.object })}.${n.property.name}`;
  return n.name ?? '';
};

export const findSvelteAttribute = (el, name) =>
  el.startTag.attributes.find((a) => a.type === AST_NODE.SVELTE_ATTRIBUTE && a.key.name === name);

export function listClassTokens(attr) {
  const out = [];
  const addTokens = (s) => s.split(/\s+/).filter(Boolean).forEach((t) => out.push(t));
  const parseClassExpr = (e) => {
    if (!e) return;
    switch (e.type) {
      case AST_NODE.LITERAL: if (typeof e.value === 'string') addTokens(e.value); break;
      case 'TemplateLiteral': e.quasis.forEach((q) => addTokens(q.value.cooked ?? '')); e.expressions.forEach(parseClassExpr); break;
      case 'ConditionalExpression': parseClassExpr(e.consequent); parseClassExpr(e.alternate); break;
      case 'LogicalExpression': parseClassExpr(e.left); parseClassExpr(e.right); break;
      case 'ArrayExpression': e.elements.forEach(parseClassExpr); break;
      case 'ObjectExpression': e.properties.forEach((p) => { if (p.type === AST_NODE.PROPERTY) parseClassExpr(p.key.type === AST_NODE.IDENTIFIER ? { type: AST_NODE.LITERAL, value: p.key.name } : p.key); }); break;
      case AST_NODE.CALL_EXPRESSION: e.arguments.forEach(parseClassExpr); break;
    }
  };
  for (const v of attr?.value ?? []) {
    if (v.type === AST_NODE.SVELTE_LITERAL) addTokens(v.value);
    else if (v.type === AST_NODE.SVELTE_MUSTACHE) parseClassExpr(v.expression);
  }
  return out;
}

export function parseVariantToken(token) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of token) {
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (ch === ':' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  return { variants: parts, util: cur.replace(/^!/, '') };
}
