import fs from 'node:fs';
import path from 'node:path';
import { die } from '../../strict-core/lib/core.mjs';
import { findComments, formatComment } from '../../strict-core/lib/comments.mjs';
import { buildMatcher, findViolations, formatViolation, listFolderImports } from './architecture.mjs';
import { PLAYWRIGHT, buildPlaywrightConfig, buildPlaywrightTests, listPageElements, openLive } from './usage.mjs';
import { GATE_CONSTANT, listTrackedFiles, loadArchitecture, loadConfig, loadUsage } from './gate-config-adapter.mjs';
import { executeFeatures, formatFeatureResult } from './gate-checks-adapter.mjs';

function renderResults(ctx, usage, results) {
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${formatFeatureResult(ctx, r, usage.features[r.id].says).join('\n    ')}`);
  return results.every((r) => r.ok) ? GATE_CONSTANT.EXIT_PASS : GATE_CONSTANT.EXIT_FAIL;
}

async function generatePlaywright(ctx, usage) {
  const ids = Object.keys(usage.features);
  if (!ids.length) die(GATE_CONSTANT.EXIT_USAGE, 'gate use: no feature declared');
  const results = await executeFeatures(ctx, usage, ids);
  if (renderResults(ctx, usage, results)) return GATE_CONSTANT.EXIT_FAIL;
  fs.mkdirSync(path.dirname(ctx.getPath(PLAYWRIGHT.tests)), { recursive: true });
  fs.writeFileSync(ctx.getPath(PLAYWRIGHT.tests), buildPlaywrightTests(usage, results));
  const hasConfig = fs.readdirSync(ctx.ROOT).some((f) => /^playwright\.config\./.test(f));
  if (!hasConfig) fs.writeFileSync(ctx.getPath(PLAYWRIGHT.config), buildPlaywrightConfig(usage.app));
  console.log(`gate use: ${ids.length} tests written to ${PLAYWRIGHT.tests}; ${hasConfig ? 'your Playwright config is unchanged, it must match *.e2e.ts and set baseURL and webServer' : `${PLAYWRIGHT.config} created`}`);
  console.log('run them: npx playwright test (once: npm install -D @playwright/test)');
  return GATE_CONSTANT.EXIT_PASS;
}

export async function executeUse(ctx, args) {
  const usage = loadUsage(ctx);
  if (!usage.app) die(GATE_CONSTANT.EXIT_USAGE, `gate use: declare "app" and "features" in ${GATE_CONSTANT.PERMANENT_FILE} first.`);
  const at = args.indexOf('--page');
  if (at >= 0) {
    for (const line of await listPageElements(usage.app, args[at + 1] ?? '/', ctx.ROOT)) console.log(line);
    return GATE_CONSTANT.EXIT_PASS;
  }
  if (args[0] === '--live') return openLive(usage.app, args[1] ?? '/', { root: ctx.ROOT, draftFile: path.join(ctx.STATE_DIR, 'live.json') });
  if (args[0] === '--playwright') return generatePlaywright(ctx, usage);
  const unknown = args.filter((id) => !Object.hasOwn(usage.features, id));
  const ids = args.length ? args : Object.keys(usage.features);
  if (unknown.length || !ids.length) die(GATE_CONSTANT.EXIT_USAGE, `gate use: ${unknown.length ? `unknown feature ${unknown.join(', ')}` : 'no feature declared'}`);
  return renderResults(ctx, usage, await executeFeatures(ctx, usage, ids));
}

export function listHotspots(ctx) {
  const log = ctx.core.git(['log', '--since=90.days', '--format=', '--name-only']) ?? '';
  const counts = new Map();
  for (const f of log.split('\n')) if (f && fs.existsSync(ctx.getPath(f))) counts.set(f, (counts.get(f) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, GATE_CONSTANT.STATUS_FILE_CAP);
  console.log('changes  lines  file');
  for (const [f, n] of top) console.log(`${String(n).padStart(7)}  ${String(fs.readFileSync(ctx.getPath(f), GATE_CONSTANT.ENCODING_UTF8).split('\n').length).padStart(5)}  ${f}`);
  return GATE_CONSTANT.EXIT_PASS;
}

export function listViolations(ctx, args) {
  const arch = loadArchitecture(ctx);
  if (!arch) die(GATE_CONSTANT.EXIT_USAGE, `gate arch: no "architecture" in ${GATE_CONSTANT.PERMANENT_FILE} — draft it from \`gate map\`.`);
  const violations = findViolations(ctx.ROOT, arch);
  for (const v of violations.slice(0, args.includes('--all') ? undefined : GATE_CONSTANT.FINDING_PREVIEW_CAP)) console.log(formatViolation(v));
  console.log(`gate arch: ${violations.length} violations in ${new Set(violations.map((v) => v.file)).size} files${violations.length > GATE_CONSTANT.FINDING_PREVIEW_CAP && !args.includes('--all') ? ' (first 20; --all)' : ''}`);
  return violations.length ? GATE_CONSTANT.EXIT_FAIL : GATE_CONSTANT.EXIT_PASS;
}

export function listComments(ctx, args) {
  const isMatch = buildMatcher(args.length ? args : ['**']);
  const files = listTrackedFiles(ctx).filter((f) => isMatch(f) && fs.existsSync(ctx.getPath(f)) && fs.statSync(ctx.getPath(f)).isFile());
  const comments = files.flatMap((f) => findComments(f, fs.readFileSync(ctx.getPath(f), GATE_CONSTANT.ENCODING_UTF8)));
  for (const comment of comments.slice(0, GATE_CONSTANT.COMMENT_PREVIEW_CAP)) console.log(formatComment(comment));
  console.log(`gate comments: ${comments.length} in ${new Set(comments.map((c) => c.file)).size} files${comments.length > GATE_CONSTANT.COMMENT_PREVIEW_CAP ? ' (first 40)' : ''}`);
  return comments.length ? GATE_CONSTANT.EXIT_FAIL : GATE_CONSTANT.EXIT_PASS;
}

export function listMap(ctx, args) {
  const links = listFolderImports(ctx.ROOT, args.length ? args : loadConfig(ctx).architecture?.source);
  for (const [link, n] of links.slice(0, GATE_CONSTANT.MAP_PREVIEW_CAP)) console.log(`${link} ${n}`);
  if (links.length > GATE_CONSTANT.MAP_PREVIEW_CAP) console.log(`… ${links.length - GATE_CONSTANT.MAP_PREVIEW_CAP} more: narrow with globs, e.g. \`gate map "src/**"\``);
  return GATE_CONSTANT.EXIT_PASS;
}
