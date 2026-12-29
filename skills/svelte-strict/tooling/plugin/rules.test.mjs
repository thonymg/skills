import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RuleTester } from 'eslint';
import svelteParser from 'svelte-eslint-parser';
import tseslint from 'typescript-eslint';
import { rules } from './index.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const UI = fs.mkdtempSync(path.join(os.tmpdir(), 'svs-ui-'));
for (const [folder, index] of Object.entries({
  dialog: "export { Root, Content, Title } from './x';", button: "export { Button, buttonVariants } from './x';",
  sidebar: "export { Root, useSidebar } from './x';",
})) { fs.mkdirSync(path.join(UI, folder)); fs.writeFileSync(path.join(UI, folder, 'index.ts'), index); }

const KIT = { svelteStrict: { kit: '2.50.0', kitMajor: 2 } };
const SHADCN = { svelteStrict: { kit: '2.50.0', kitMajor: 2, shadcn: { uiAlias: '$lib/components/ui', uiDir: UI, iconLibrary: 'lucide' } } };
const C = '/p/src/routes/C.svelte';
const buildSv = (code, extra = {}) => ({ code, filename: C, ...extra });
const buildTsf = (code, filename, extra = {}) => ({ code, filename, languageOptions: { parser: tseslint.parser }, ...extra });
const buildErr = (n = 1) => ({ errors: n });
const imp = `<script>import * as Dialog from '$lib/components/ui/dialog'; import * as Select from '$lib/components/ui/select'; import { Button } from '$lib/components/ui/button'; import * as Tabs from '$lib/components/ui/tabs'; import * as Avatar from '$lib/components/ui/avatar'; import * as Field from '$lib/components/ui/field'; import * as InputGroup from '$lib/components/ui/input-group'; import { Input } from '$lib/components/ui/input'; import { Skeleton } from '$lib/components/ui/skeleton'; import SearchIcon from '@lucide/svelte/icons/search';</script>`;
const buildUi = (markup, extra = {}) => buildSv(imp + markup, { settings: SHADCN, ...extra });

const cases = {
  'derived-with-function': {
    valid: [buildSv('<script>let a = $state(1); let b = $derived(a * 2); let c = $derived.by(() => a);</script>')],
    invalid: [{ ...buildSv('<script>let a = $state(1); let b = $derived(() => a * 2);</script>'), ...buildErr() }],
  },
  'no-destructure-reactive': {
    valid: [buildSv('<script>let s = $state({ a: 1 }); function f() { const { a } = s; return a; } let { x } = $props();</script>')],
    invalid: [
      { ...buildSv('<script>let s = $state({ a: 1 }); const { a } = s;</script>'), ...buildErr() },
      { ...buildSv('<script>let props = $props(); const { a } = props;</script>'), ...buildErr() },
    ],
  },
  'no-export-primitive-state': {
    valid: [buildTsf('export const store = $state({ count: 0 });', '/p/src/lib/s.svelte.ts'), buildTsf('export const n = $state(0);', '/p/src/lib/plain.ts')],
    invalid: [{ ...buildTsf('export const count = $state(0);', '/p/src/lib/s.svelte.ts'), ...buildErr() }],
  },
  'prop-derived-without-derived': {
    valid: [buildSv("<script>let { type } = $props(); let color = $derived(type === 'x' ? 'a' : 'b'); const f = () => type; let init = $state(type);</script>")],
    invalid: [{ ...buildSv("<script>let { type } = $props(); let color = type === 'x' ? 'a' : 'b';</script>"), ...buildErr() }],
  },
  'no-prop-mutation': {
    valid: [buildSv('<script>let { item = $bindable() } = $props(); function f() { item.count++; }</script>'), buildSv('<script>let { item } = $props(); let local = $state({ n: 0 }); function f() { local.n++; }</script>')],
    invalid: [{ ...buildSv('<script>let { item } = $props(); function f() { item.count += 1; }</script>'), ...buildErr() }],
  },
  'no-bind-non-bindable-prop': {
    valid: [buildSv('<script>let { value = $bindable() } = $props();</script><input bind:value={value} />'), buildSv('<script>let v = $state(1);</script><input bind:value={v} />')],
    invalid: [{ ...buildSv('<script>let { value } = $props();</script><input bind:value={value} />'), ...buildErr() }],
  },
  'effect-needs-cleanup': {
    valid: [buildSv('<script>$effect(() => { const id = setInterval(() => {}, 1); return () => clearInterval(id); });</script>')],
    invalid: [
      { ...buildSv('<script>$effect(() => { setInterval(() => {}, 1); });</script>'), ...buildErr() },
      { ...buildSv('<script>$effect(() => { const o = new ResizeObserver(() => {}); o.observe(document.body); });</script>'), ...buildErr() },
    ],
  },
  'effect-fetch-needs-abort': {
    valid: [buildSv('<script>$effect(() => { const c = new AbortController(); fetch("/a", { signal: c.signal }); return () => c.abort(); });</script>')],
    invalid: [{ ...buildSv('<script>let d = $state(); $effect(() => { fetch("/a").then((r) => (d = r)); });</script>'), ...buildErr() }],
  },
  'no-browser-guard-in-effect': {
    valid: [buildSv('<script>$effect(() => { document.title = "x"; });</script>')],
    invalid: [
      { ...buildSv('<script>import { browser } from "$app/environment"; $effect(() => { if (browser) { document.title = "x"; } });</script>'), ...buildErr() },
      { ...buildSv('<script>if (typeof window !== "undefined") { $effect(() => {}); }</script>'), ...buildErr() },
    ],
  },
  'effect-root-dispose': {
    valid: [buildSv('<script>const dispose = $effect.root(() => {});</script>')],
    invalid: [{ ...buildSv('<script>$effect.root(() => {});</script>'), ...buildErr() }],
  },
  'snapshot-before-clone': {
    valid: [buildSv('<script>let s = $state({ a: 1 }); structuredClone($state.snapshot(s)); let r = $state.raw({}); structuredClone(r);</script>')],
    invalid: [{ ...buildSv('<script>let s = $state({ a: 1 }); structuredClone(s); worker.postMessage(s.a);</script>'), ...buildErr(2) }],
  },
  'no-imported-runes': {
    valid: [buildSv("<script>import { tick } from 'svelte';</script>")],
    invalid: [{ ...buildSv("<script>import { $state } from 'svelte';</script>"), ...buildErr() }],
  },
  'no-store-as-state': {
    valid: [buildTsf("import { readable } from 'svelte/store';", '/p/src/lib/a.ts')],
    invalid: [{ ...buildTsf("import { writable } from 'svelte/store';", '/p/src/lib/a.ts'), ...buildErr() }],
  },
  'store-usage': {
    valid: [buildTsf("import { writable } from 'svelte/store';", '/p/src/lib/a.ts')],
    invalid: [{ ...buildTsf("import { readable, get } from 'svelte/store';", '/p/src/lib/a.ts'), ...buildErr(2) }],
  },
  'ssr-shared-state': {
    valid: [buildTsf('export const s = $state({ a: 1 });', '/p/src/lib/client.svelte.ts', { settings: KIT }), buildTsf('export function f() { const s = $state(0); }', '/p/src/lib/server/x.svelte.ts', { settings: KIT })],
    invalid: [
      { ...buildTsf('export const s = $state({ a: 1 });', '/p/src/lib/server/x.svelte.ts', { settings: KIT }), ...buildErr() },
      { ...buildTsf('export const s = $state({ a: 1 });', '/p/src/lib/shared.svelte.ts', { settings: { svelteStrict: { ...KIT.svelteStrict, serverReachable: ['/p/src/lib/shared.svelte.ts'] } } }), ...buildErr() },
    ],
  },
  'ssr-module-state': {
    valid: [buildTsf('let n = 0; export const get = () => n;', '/p/src/lib/a.ts', { settings: KIT }), buildSv('<script>let n = $state(0);</script>', { settings: KIT })],
    invalid: [
      { ...buildTsf('let n = 0; export const inc = () => { n++; };', '/p/src/lib/a.ts', { settings: KIT }), ...buildErr() },
      { ...buildSv('<script module>let n = $state(0);</script>', { settings: KIT }), ...buildErr() },
    ],
  },
  'load-use-event-fetch': {
    valid: [buildTsf('export async function load({ fetch }) { return fetch("/a"); }', '/p/src/routes/+page.ts', { settings: KIT })],
    invalid: [{ ...buildTsf('export const load = async () => { const r = await fetch("/a"); return {}; };', '/p/src/routes/+page.ts', { settings: KIT }), ...buildErr() }],
  },
  'no-swallowed-redirect': {
    valid: [buildTsf("import { redirect } from '@sveltejs/kit'; export function load() { try { x(); } catch (e) { throw e; } redirect(303, '/'); }", '/p/src/routes/+page.server.ts', { settings: KIT })],
    invalid: [{ ...buildTsf("import { redirect } from '@sveltejs/kit'; export function load() { try { redirect(303, '/'); } catch (e) { console.log(e); } }", '/p/src/routes/+page.server.ts', { settings: KIT }), ...buildErr() }],
  },
  'form-post-enhance': {
    valid: [buildSv('<script>import { enhance } from "$app/forms";</script><form method="POST" use:enhance></form><form method="GET"></form>', { settings: KIT })],
    invalid: [{ ...buildSv('<form method="post"></form>', { settings: KIT }), ...buildErr() }],
  },
  'remote-needs-schema': {
    valid: [buildTsf("import { query } from '$app/server'; import * as v from 'valibot'; export const q = query(v.string(), async (id) => id); export const all = query(async () => []);", '/p/src/lib/a.remote.ts', { settings: KIT })],
    invalid: [{ ...buildTsf("import { query } from '$app/server'; export const q = query(async (id) => id);", '/p/src/lib/a.remote.ts', { settings: KIT }), ...buildErr() }],
  },
  'locals-only-in-handle': {
    valid: [buildTsf('export const handle = async ({ event, resolve }) => { event.locals.user = 1; return resolve(event); };', '/p/src/hooks.server.ts', { settings: KIT })],
    invalid: [{ ...buildTsf('export async function load({ locals }) { locals.user = 1; }', '/p/src/routes/+page.server.ts', { settings: KIT }), ...buildErr() }],
  },
  'handle-calls-resolve': {
    valid: [buildTsf('export const handle = async ({ event, resolve }) => resolve(event);', '/p/src/hooks.server.ts', { settings: KIT })],
    invalid: [{ ...buildTsf('export async function handle({ event, resolve }) { return new Response("x"); }', '/p/src/hooks.server.ts', { settings: KIT }), ...buildErr() }],
  },
  'csrf-safe': {
    valid: [buildTsf("export default { kit: { csrf: { trustedOrigins: ['https://a.com'] } } };", '/p/svelte.config.js', { settings: KIT })],
    invalid: [{ ...buildTsf("export default { kit: { csrf: { checkOrigin: false, trustedOrigins: ['*'] } } };", '/p/svelte.config.js', { settings: KIT }), ...buildErr(2) }],
  },
  'typed-props': {
    valid: [buildSv('<script lang="ts">interface Props { a: number } let { a }: Props = $props();</script>'), buildSv('<script>let { a } = $props();</script>')],
    invalid: [{ ...buildSv('<script lang="ts">let { a } = $props();</script>'), ...buildErr() }],
  },
  'kit-typed-page-props': {
    valid: [buildSv("<script lang=\"ts\">import type { PageProps } from './$types'; let { data }: PageProps = $props();</script>", { filename: '/p/src/routes/+page.svelte', settings: KIT })],
    invalid: [{ ...buildSv('<script lang="ts">let { data }: { data: any } = $props();</script>', { filename: '/p/src/routes/+page.svelte', settings: KIT }), ...buildErr() }],
  },
  'kit-typed-load': {
    valid: [buildTsf("import type { PageLoad } from './$types'; export const load: PageLoad = async () => ({});", '/p/src/routes/+page.ts', { settings: KIT })],
    invalid: [{ ...buildTsf('export async function load() { return {}; }', '/p/src/routes/+page.ts', { settings: KIT }), ...buildErr() }],
  },
  'test-no-sleep': {
    valid: [buildTsf('import { flushSync } from "svelte"; flushSync();', '/p/src/a.test.ts')],
    invalid: [{ ...buildTsf('await new Promise((r) => setTimeout(r, 50));', '/p/src/a.test.ts'), ...buildErr() }],
  },
  'shadcn-no-space-utils': {
    valid: [buildUi('<div class="flex flex-col gap-4"></div>'), buildSv('<div class="space-y-2"></div>')],
    invalid: [{ ...buildUi('<div class="md:space-y-4 space-x-2"></div>'), ...buildErr(2) }],
  },
  'shadcn-size-truncate': {
    valid: [buildUi('<div class="size-10 w-4 h-6 truncate"></div>')],
    invalid: [{ ...buildUi('<div class="w-10 h-10 overflow-hidden text-ellipsis whitespace-nowrap"></div>'), ...buildErr(2) }],
  },
  'shadcn-semantic-colors': {
    valid: [buildUi('<div class="bg-primary text-muted-foreground border-border text-sm text-[13px]"></div>')],
    invalid: [{ ...buildUi('<div class="bg-blue-500 text-[#fff] dark:bg-background hover:text-white/80"></div>'), ...buildErr(4) }],
  },
  'shadcn-no-overlay-z': {
    valid: [buildUi('<Dialog.Root><Dialog.Content class="max-w-md"><Dialog.Title>t</Dialog.Title></Dialog.Content></Dialog.Root><div class="z-10"></div>')],
    invalid: [{ ...buildUi('<Dialog.Root><Dialog.Content class="z-50"><Dialog.Title>t</Dialog.Title></Dialog.Content></Dialog.Root>'), ...buildErr() }],
  },
  'shadcn-class-cn': {
    valid: [buildUi("<div class={cn('a', active && 'b')}></div><div class={['a', active && 'b']}></div><div class=\"a {b}\"></div>")],
    invalid: [{ ...buildUi("<div class=\"a {active ? 'b' : ''}\"></div><div class={`a ${active ? 'b' : ''}`}></div>"), ...buildErr(2) }],
  },
  'shadcn-item-in-group': {
    valid: [buildUi('<Select.Root><Select.Content><Select.Group><Select.Item value="a">A</Select.Item></Select.Group></Select.Content></Select.Root>')],
    invalid: [{ ...buildUi('<Select.Root><Select.Content><Select.Item value="a">A</Select.Item></Select.Content></Select.Root>'), ...buildErr() }],
  },
  'shadcn-overlay-title': {
    valid: [buildUi('<Dialog.Content>{#if x}<Dialog.Title class="sr-only">t</Dialog.Title>{/if}</Dialog.Content>')],
    invalid: [{ ...buildUi('<Dialog.Content><p>body</p></Dialog.Content>'), ...buildErr() }],
  },
  'shadcn-tabs-trigger-in-list': {
    valid: [buildUi('<Tabs.Root><Tabs.List><Tabs.Trigger value="a">A</Tabs.Trigger></Tabs.List></Tabs.Root>')],
    invalid: [{ ...buildUi('<Tabs.Root><Tabs.Trigger value="a">A</Tabs.Trigger></Tabs.Root>'), ...buildErr() }],
  },
  'shadcn-avatar-fallback': {
    valid: [buildUi('<Avatar.Root><Avatar.Image src="/u.png" alt="u" /><Avatar.Fallback>U</Avatar.Fallback></Avatar.Root>')],
    invalid: [{ ...buildUi('<Avatar.Root><Avatar.Image src="/u.png" alt="u" /></Avatar.Root>'), ...buildErr() }],
  },
  'shadcn-button-no-loading-prop': {
    valid: [buildUi('<Button disabled={p}>Save</Button>')],
    invalid: [{ ...buildUi('<Button isLoading={p}>Save</Button>'), ...buildErr() }],
  },
  'shadcn-inputgroup-controls': {
    valid: [buildUi('<InputGroup.Root><InputGroup.Input /></InputGroup.Root><Input />')],
    invalid: [{ ...buildUi('<InputGroup.Root><Input /></InputGroup.Root>'), ...buildErr() }],
  },
  'shadcn-field-state-pair': {
    valid: [buildUi('<Field.Field data-invalid={bad}><Input aria-invalid={bad} /></Field.Field>')],
    invalid: [
      { ...buildUi('<Field.Field data-invalid><Input /></Field.Field>'), ...buildErr() },
      { ...buildUi('<Field.Field><Input aria-invalid /></Field.Field>'), ...buildErr() },
    ],
  },
  'shadcn-button-icon': {
    valid: [buildUi('<Button><SearchIcon data-icon="inline-start" />Search</Button><Button size="icon"><SearchIcon /></Button>')],
    invalid: [{ ...buildUi('<Button><SearchIcon class="size-4" />Search</Button>'), ...buildErr(2) }],
  },
  'shadcn-icon-library': {
    valid: [buildUi('')],
    invalid: [{ ...buildSv("<script>import { Search } from '@tabler/icons-svelte';</script>", { settings: SHADCN }), ...buildErr() }],
  },
  'shadcn-imports': {
    valid: [buildUi(''), buildSv("<script>import { useSidebar } from '$lib/components/ui/sidebar'; import { Button } from '$lib/components/ui/button';</script>", { settings: SHADCN })],
    invalid: [
      { ...buildSv("<script>import { Button } from '../components/ui/button';</script>", { settings: SHADCN }), ...buildErr() },
      { ...buildSv("<script>import * as Button from '$lib/components/ui/button'; import { Content } from '$lib/components/ui/dialog';</script>", { settings: SHADCN }), ...buildErr(2) },
    ],
  },
  'shadcn-toast-sonner': {
    valid: [buildSv("<script>import { toast } from 'svelte-sonner';</script>", { settings: SHADCN })],
    invalid: [{ ...buildSv("<script>import toast from 'svelte-french-toast';</script>", { settings: SHADCN }), ...buildErr() }],
  },
  'shadcn-skeleton': {
    valid: [buildUi('<Skeleton class="h-4 animate-pulse" />')],
    invalid: [{ ...buildUi('<div class="h-4 animate-pulse bg-muted"></div>'), ...buildErr() }],
  },
};

const tester = new RuleTester({
  languageOptions: { parser: svelteParser, parserOptions: { parser: tseslint.parser, extraFileExtensions: ['.svelte'] } },
});
for (const [name, { valid, invalid }] of Object.entries(cases)) tester.run(name, rules[name], { valid, invalid });

test('every rule has at least one valid and one invalid case', () => {
  const missing = Object.keys(rules).filter((n) => !cases[n]?.valid?.length || !cases[n]?.invalid?.length);
  assert.deepEqual(missing, []);
});

test('every rule declares class, area and fix', () => {
  const bad = Object.entries(rules).filter(([, r]) => !['gate', 'review'].includes(r.meta.docs.class) || !r.meta.docs.area || !r.meta.docs.fix).map(([n]) => n);
  assert.deepEqual(bad, []);
});
