import { AST_NODE, PLUGIN_CONST, getStrictSettings } from './svelte-ast.js';
import {
  ICON_PACKAGES, findSvelteAttribute, getCanonicalComponent, getElementName,
  isIconSource, isInUiDir, listClassTokens, listUiImports, parseVariantToken,
} from './svelte-template-ast.js';
import { getBarrelKind } from './barrel-adapter.js';

export const buildShadcnRule = (docs, messages, create) => ({
  meta: { type: 'problem', docs: { class: PLUGIN_CONST.CLASS_GATE, area: PLUGIN_CONST.AREA_SHADCN, needs: PLUGIN_CONST.NEEDS_SHADCN, ...docs }, messages, schema: [] },
  create: (context) => (isInUiDir(context) || !getStrictSettings(context).shadcn ? {} : create(context)),
});

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white|mauve|olive|mist|taupe';
const COLOR_UTIL = 'bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|decoration|divide|placeholder|caret|accent|shadow';
const RAW_COLOR = new RegExp(`^(?:${COLOR_UTIL})-(?:(?:${PALETTE})(?:-\\d{2,3})?(?:/\\d+)?|\\[(?:#|rgba?\\(|hsla?\\(|oklch\\(|oklab\\(|color\\())`);
const COLOR_PREFIX = new RegExp(`^(?:${COLOR_UTIL})-`);
const OVERLAYS = new Set(['dialog', 'sheet', 'popover', 'drawer', 'tooltip', 'dropdown-menu', 'alert-dialog', 'hover-card', 'context-menu', 'select']);
const TOASTS = ['svelte-french-toast', '@zerodevx/svelte-toast', 'svelte-toasts', 'svelte-toast', '@svelte-put/toast'];

export const onClass = (cb) => ({
  [AST_NODE.SVELTE_ELEMENT]: (el) => {
    const attr = findSvelteAttribute(el, PLUGIN_CONST.CLASS_ATTR);
    if (attr) cb(el, attr, listClassTokens(attr));
  },
});

export const getContextUiImports = (context) => listUiImports(context.sourceCode, getStrictSettings(context).shadcn.uiAlias);

export const shadcnStyleRules = {
  'shadcn-no-space-utils': buildShadcnRule(
    { description: 'No `space-x-*`/`space-y-*`: use `flex` + `gap-*`', fix: '`flex flex-col gap-4` instead of `space-y-4`.' },
    { space: '`{{token}}`: use `flex` (or `flex flex-col`) with `gap-*`.' },
    (context) => onClass((_el, attr, tokens) => {
      for (const t of tokens) if (/^-?space-[xy]-/.test(parseVariantToken(t).util)) context.report({ node: attr, messageId: 'space', data: { token: t } });
    }),
  ),

  'shadcn-size-truncate': buildShadcnRule(
    { description: 'Shorthands: `size-*` for equal width/height, `truncate` for the ellipsis triplet', fix: '`size-10` / `truncate`.' },
    { size: '`{{w}} {{h}}`: use `size-{{n}}`.', truncate: 'Use `truncate` instead of overflow-hidden + text-ellipsis + whitespace-nowrap.' },
    (context) => onClass((_el, attr, tokens) => {
      const byVariant = new Map();
      for (const t of tokens) {
        const { variants, util } = parseVariantToken(t);
        const m = /^([wh])-(.+)$/.exec(util);
        if (!m) continue;
        const key = `${variants.join(':')}|${m[2]}`;
        byVariant.set(key, { ...(byVariant.get(key) ?? {}), [m[1]]: t, n: m[2] });
      }
      for (const v of byVariant.values()) if (v.w && v.h) context.report({ node: attr, messageId: 'size', data: v });
      const utils = new Set(tokens.map((t) => parseVariantToken(t).util));
      if (['overflow-hidden', 'text-ellipsis', 'whitespace-nowrap'].every((u) => utils.has(u))) context.report({ node: attr, messageId: 'truncate' });
    }),
  ),

  'shadcn-semantic-colors': buildShadcnRule(
    { description: 'Semantic color tokens only: no palette colors, no `dark:` color overrides', fix: '`bg-primary`, `text-muted-foreground`, `border-destructive`… (theme in the CSS variables).' },
    { raw: '`{{token}}` is a raw color: use a semantic token (bg-primary, text-muted-foreground…).', dark: '`{{token}}`: no manual `dark:` color override, semantic tokens already switch.' },
    (context) => onClass((_el, attr, tokens) => {
      for (const t of tokens) {
        const { variants, util } = parseVariantToken(t);
        if (variants.includes('dark') && COLOR_PREFIX.test(util)) context.report({ node: attr, messageId: 'dark', data: { token: t } });
        else if (RAW_COLOR.test(util)) context.report({ node: attr, messageId: 'raw', data: { token: t } });
      }
    }),
  ),

  'shadcn-no-overlay-z': buildShadcnRule(
    { description: 'Overlay components manage their own stacking', fix: 'Remove the `z-*` class.' },
    { z: '`{{token}}` on `{{name}}`: overlays handle their own z-index.' },
    (context) => {
      const imports = getContextUiImports(context);
      return onClass((el, attr, tokens) => {
        const c = getCanonicalComponent(el, imports);
        if (!c || !OVERLAYS.has(c.split('.')[0])) return;
        for (const t of tokens) if (/^-?z-/.test(parseVariantToken(t).util)) context.report({ node: attr, messageId: 'z', data: { token: t, name: getElementName(el) } });
      });
    },
  ),

  'shadcn-class-cn': buildShadcnRule(
    { description: 'Conditional classes go through `cn()` (or a clsx array), not string interpolation', fix: "`class={cn('base', cond && 'extra')}`." },
    { cn: 'Conditional class built by string interpolation: use `cn()` or a class array.' },
    (context) => ({
      [AST_NODE.SVELTE_ELEMENT]: (el) => {
        const attr = findSvelteAttribute(el, PLUGIN_CONST.CLASS_ATTR);
        if (!attr) return;
        const isConditional = (e) => e && ['ConditionalExpression', 'LogicalExpression'].includes(e.type);
        const mixed = attr.value.length > 1 && attr.value.some((v) => v.type === AST_NODE.SVELTE_MUSTACHE && isConditional(v.expression));
        const template = attr.value.some((v) => v.type === AST_NODE.SVELTE_MUSTACHE && v.expression.type === 'TemplateLiteral' && v.expression.expressions.some(isConditional));
        if (mixed || template) context.report({ node: attr, messageId: 'cn' });
      },
    }),
  ),

  'shadcn-icon-library': buildShadcnRule(
    { description: 'Icons come from the `iconLibrary` set in components.json', fix: 'Import from the configured icon package.' },
    { lib: '`{{src}}` is not the configured icon library (`{{lib}}`: {{pkgs}}).' },
    (context) => {
      const lib = getStrictSettings(context).shadcn.iconLibrary;
      const allowed = ICON_PACKAGES[lib];
      if (!allowed) return {};
      return {
        [AST_NODE.IMPORT_DECLARATION]: (node) => {
          const src = node.source.value;
          if (isIconSource(src) && !allowed.some((p) => src === p || src.startsWith(`${p}/`))) {
            context.report({ node, messageId: 'lib', data: { src, lib, pkgs: allowed.join(', ') } });
          }
        },
      };
    },
  ),

  'shadcn-imports': buildShadcnRule(
    { description: 'ui imports use the components.json alias; multi-part = `import * as X`, single = `import { X }`', fix: "`import * as Dialog from '<ui alias>/dialog'`, `import { Button } from '<ui alias>/button'`." },
    { alias: '`{{src}}`: import ui components through the `{{alias}}` alias.', ns: '`{{folder}}` exports a single component: `import { … }`, not `import * as`.', named: '`{{folder}}` is multi-part: `import * as X from …` and use `X.{{name}}`.' },
    (context) => {
      const { uiAlias, uiDir } = getStrictSettings(context).shadcn;
      return {
        [AST_NODE.IMPORT_DECLARATION]: (node) => {
          const src = node.source.value;
          if (node.importKind === PLUGIN_CONST.TYPE_KIND) return;
          if (/(^|\/)components\/ui\/[\w-]+/.test(src) && !src.startsWith(`${uiAlias}/`)) { context.report({ node, messageId: 'alias', data: { src, alias: uiAlias } }); return; }
          if (!src.startsWith(`${uiAlias}/`) || !uiDir) return;
          const folder = src.slice(uiAlias.length + 1).split('/')[0];
          const kind = getBarrelKind(uiDir, folder);
          for (const s of node.specifiers) {
            if (s.type === AST_NODE.IMPORT_NAMESPACE && kind === 'single') context.report({ node: s, messageId: 'ns', data: { folder } });
            const name = s.imported?.name;
            if (s.type === AST_NODE.IMPORT_SPECIFIER && s.importKind !== PLUGIN_CONST.TYPE_KIND && kind === 'multi' && /^[A-Z]/.test(name)) context.report({ node: s, messageId: 'named', data: { folder, name } });
          }
        },
      };
    },
  ),

  'shadcn-toast-sonner': buildShadcnRule(
    { description: 'Toasts use `svelte-sonner`', fix: "`import { toast } from 'svelte-sonner'` + the ui Sonner component." },
    { toast: '`{{src}}`: use `toast()` from `svelte-sonner`.' },
    (context) => ({
      [AST_NODE.IMPORT_DECLARATION]: (node) => { if (TOASTS.includes(node.source.value)) context.report({ node, messageId: 'toast', data: { src: node.source.value } }); },
    }),
  ),

  'shadcn-skeleton': buildShadcnRule(
    { description: 'Loading placeholders use `Skeleton`, not `animate-pulse`', fix: '`<Skeleton class="h-4 w-32" />`.' },
    { pulse: '`animate-pulse` placeholder: use the `Skeleton` component.' },
    (context) => {
      const imports = getContextUiImports(context);
      return onClass((el, attr, tokens) => {
        if (tokens.some((t) => parseVariantToken(t).util === 'animate-pulse') && !getCanonicalComponent(el, imports)?.startsWith('skeleton.')) context.report({ node: attr, messageId: 'pulse' });
      });
    },
  ),
};
