import { AST_NODE, PLUGIN_CONST } from './svelte-ast.js';
import {
  findSvelteAttribute, getCanonicalComponent, getElementName,
  listClassTokens, listIconLocals, parseVariantToken,
} from './svelte-template-ast.js';
import { buildShadcnRule, getContextUiImports, shadcnStyleRules } from './shadcn-style-rules.js';

function listAncestorElements(el) {
  const out = [];
  for (let p = el.parent; p; p = p.parent) if (p.type === AST_NODE.SVELTE_ELEMENT) out.push(p);
  return out;
}

function findDescendant(el, pred) {
  const stack = [...el.children];
  while (stack.length) {
    const n = stack.pop();
    if (pred(n)) return n;
    if (n.children) stack.push(...n.children);
    for (const k of ['else', 'pending', 'then', 'catch']) {
      const c = n[k];
      if (c && typeof c === 'object') (Array.isArray(c) ? c : [c]).forEach((x) => x && stack.push(x));
    }
  }
  return null;
}

const hasAttr = (el, name) => el.startTag.attributes.some((a) => (a.type === AST_NODE.SVELTE_ATTRIBUTE || a.type === 'SvelteShorthandAttribute') && a.key.name === name);

const shadcnComponentRules = {
  'shadcn-item-in-group': buildShadcnRule(
    { description: '`Item` always sits inside its `Group` (Select, DropdownMenu, Command, ContextMenu)', fix: 'Wrap items in `X.Group`.' },
    { group: '`{{name}}` must be inside `{{group}}`.' },
    (context) => {
      const imports = getContextUiImports(context);
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          const c = getCanonicalComponent(el, imports);
          const m = c && /^(select|dropdown-menu|command|context-menu)\.Item$/.exec(c);
          if (!m) return;
          if (!listAncestorElements(el).some((a) => getCanonicalComponent(a, imports) === `${m[1]}.Group`)) {
            context.report({ node: el.startTag, messageId: 'group', data: { name: getElementName(el), group: getElementName(el).replace(/Item$/, 'Group') } });
          }
        },
      };
    },
  ),

  'shadcn-overlay-title': buildShadcnRule(
    { description: 'Dialog, Sheet, Drawer and AlertDialog content needs a Title (accessibility)', fix: 'Add `X.Title` (with `class="sr-only"` if visually hidden).' },
    { title: '`{{name}}` has no `{{title}}`: screen readers cannot announce it.' },
    (context) => {
      const imports = getContextUiImports(context);
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          const c = getCanonicalComponent(el, imports);
          const m = c && /^(dialog|sheet|drawer|alert-dialog)\.Content$/.exec(c);
          if (!m) return;
          if (!findDescendant(el, (n) => getCanonicalComponent(n, imports) === `${m[1]}.Title`)) {
            context.report({ node: el.startTag, messageId: 'title', data: { name: getElementName(el), title: getElementName(el).replace(/Content$/, 'Title') } });
          }
        },
      };
    },
  ),

  'shadcn-tabs-trigger-in-list': buildShadcnRule(
    { description: '`Tabs.Trigger` must be inside `Tabs.List`', fix: 'Wrap triggers in `Tabs.List`.' },
    { list: '`Tabs.Trigger` outside `Tabs.List`.' },
    (context) => {
      const imports = getContextUiImports(context);
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          if (getCanonicalComponent(el, imports) !== 'tabs.Trigger') return;
          if (!listAncestorElements(el).some((a) => getCanonicalComponent(a, imports) === 'tabs.List')) context.report({ node: el.startTag, messageId: 'list' });
        },
      };
    },
  ),

  'shadcn-avatar-fallback': buildShadcnRule(
    { description: '`Avatar` always has an `Avatar.Fallback`', fix: 'Add `<Avatar.Fallback>` for when the image fails.' },
    { fallback: '`Avatar.Root` without `Avatar.Fallback`.' },
    (context) => {
      const imports = getContextUiImports(context);
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          if (getCanonicalComponent(el, imports) !== 'avatar.Root') return;
          if (!findDescendant(el, (n) => getCanonicalComponent(n, imports) === 'avatar.Fallback')) context.report({ node: el.startTag, messageId: 'fallback' });
        },
      };
    },
  ),

  'shadcn-button-no-loading-prop': buildShadcnRule(
    { description: '`Button` has no loading prop: compose `Spinner` + `disabled`', fix: '`<Button disabled={pending}><Spinner data-icon="inline-start" />Save</Button>`.' },
    { loading: '`Button` has no `{{prop}}` prop: render a `Spinner` inside and set `disabled`.' },
    (context) => {
      const imports = getContextUiImports(context);
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          if (getCanonicalComponent(el, imports) !== 'button.Button') return;
          for (const prop of ['isPending', 'isLoading', 'loading']) if (hasAttr(el, prop)) context.report({ node: el.startTag, messageId: 'loading', data: { prop } });
        },
      };
    },
  ),

  'shadcn-inputgroup-controls': buildShadcnRule(
    { description: 'Inside `InputGroup` use `InputGroup.Input`/`InputGroup.Textarea`', fix: 'Replace `Input` by `InputGroup.Input`.' },
    { control: '`{{name}}` inside `InputGroup.Root`: use `InputGroup.{{part}}`.' },
    (context) => {
      const imports = getContextUiImports(context);
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          const c = getCanonicalComponent(el, imports);
          if (c !== 'input.Input' && c !== 'textarea.Textarea') return;
          if (listAncestorElements(el).some((a) => getCanonicalComponent(a, imports) === 'input-group.Root')) {
            context.report({ node: el.startTag, messageId: 'control', data: { name: getElementName(el), part: c.split('.')[1] } });
          }
        },
      };
    },
  ),

  'shadcn-field-state-pair': buildShadcnRule(
    { description: 'Field state is set on both sides: `data-invalid` on `Field` + `aria-invalid` on the control (same for disabled)', fix: 'Set both attributes from the same condition.' },
    { pair: '`{{have}}` on `{{where}}` without `{{missing}}` on {{other}}.' },
    (context) => {
      const imports = getContextUiImports(context);
      const PAIRS = [['data-invalid', 'aria-invalid'], ['data-disabled', 'disabled']];
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          const c = getCanonicalComponent(el, imports);
          if (c === 'field.Field') {
            for (const [onField, onControl] of PAIRS) {
              if (hasAttr(el, onField) && !findDescendant(el, (n) => n.type === AST_NODE.SVELTE_ELEMENT && hasAttr(n, onControl))) {
                context.report({ node: el.startTag, messageId: 'pair', data: { have: onField, where: 'Field', missing: onControl, other: 'its control' } });
              }
            }
            return;
          }
          if (el.type !== AST_NODE.SVELTE_ELEMENT || !el.startTag) return;
          const field = listAncestorElements(el).find((a) => getCanonicalComponent(a, imports) === 'field.Field');
          if (!field) return;
          const [onField, onControl] = PAIRS[0];
          if (hasAttr(el, onControl) && !hasAttr(field, onField)) {
            context.report({ node: el.startTag, messageId: 'pair', data: { have: onControl, where: getElementName(el), missing: onField, other: 'the enclosing Field' } });
          }
        },
      };
    },
  ),

  'shadcn-button-icon': buildShadcnRule(
    { description: 'Icons in a labelled `Button` carry `data-icon` and no sizing classes', fix: '`<SearchIcon data-icon="inline-start" />` without `size-4`.' },
    { dataIcon: 'Icon in a labelled `Button` needs `data-icon="inline-start|inline-end"`.', size: 'No sizing class (`{{token}}`) on icons inside components: the component sizes them.' },
    (context) => {
      const imports = getContextUiImports(context);
      const icons = listIconLocals(context.sourceCode);
      const isIcon = (n) => n?.type === AST_NODE.SVELTE_ELEMENT && n.kind === 'component' && n.name.type === AST_NODE.IDENTIFIER && icons.has(n.name.name);
      return {
        [AST_NODE.SVELTE_ELEMENT]: (el) => {
          if (getCanonicalComponent(el, imports) !== 'button.Button') return;
          const kids = el.children.filter((n) => !(n.type === 'SvelteText' && !n.value.trim()));
          const labelled = kids.some((n) => !isIcon(n));
          for (const icon of kids.filter(isIcon)) {
            if (labelled && !hasAttr(icon, 'data-icon')) context.report({ node: icon.startTag, messageId: 'dataIcon' });
            for (const t of listClassTokens(findSvelteAttribute(icon, PLUGIN_CONST.CLASS_ATTR))) {
              if (/^(size|w|h)-/.test(parseVariantToken(t).util)) context.report({ node: icon.startTag, messageId: 'size', data: { token: t } });
            }
          }
        },
      };
    },
  ),
};

export const shadcnRules = { ...shadcnStyleRules, ...shadcnComponentRules };
