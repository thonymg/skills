import { sha, sortKeys } from '../../strict-core/lib/core.mjs';

export const USAGE_CONSTANT = Object.freeze({
  ENCODING_UTF8: 'utf8',
  STEP_MS: 5_000,
  START_MS: 60_000,
  CHROME_START_MS: 20_000,
  QUIET_MS: 300,
  POLL_START_MS: 100,
  POLL_QUIET_MS: 30,
  POLL_RETRY_MS: 50,
  RM_RETRIES: 10,
  RM_DELAY_MS: 50,
  OUTPUT_TAIL_LEN: 2_000,
  CHROME_ERR_LEN: 600,
  ELEMENT_CAP: 40,
  TEXT_PREVIEW_LEN: 300,
  BLOCKED_PREVIEW_CAP: 5,
  HASH_HEX_LEN: 16,
  QUAD_RIGHT_X: 4,
  QUAD_BOTTOM_Y: 5,
  HTTP_SERVER_ERR: 500,
  HTTP_UNAVAILABLE: 503,
  EXIT_PASS: 0,
  EXIT_USAGE: 2,
  EXIT_SIGINT: 130,
  STEP_OPEN: 'open',
  STEP_FILL: 'fill',
  STEP_CLICK: 'click',
  STEP_SEE: 'see',
  BASE64: 'base64',
  SIGKILL: 'SIGKILL',
  STDIO_PIPE: 'pipe',
  STDIO_IGNORE: 'ignore',
  STDIO_INHERIT: 'inherit',
  EVENT_EXIT: 'exit',
  STATUS_FULFILLED: 'fulfilled',
  PROP_DISABLED: 'disabled',
});

const NODE_CHILD_PROC = ['node', 'child_process'].join(':');
const LOCAL_RE = /^(localhost|127\.0\.0\.1|\[::1\]|([\w-]+\.)+localhost)$/;
export const STEP_KINDS = [USAGE_CONSTANT.STEP_OPEN, USAGE_CONSTANT.STEP_FILL, USAGE_CONSTANT.STEP_CLICK, USAGE_CONSTANT.STEP_SEE];
export const FILL_ROLES = ['textbox', 'searchbox', 'spinbutton', 'combobox', 'Date', 'DateTime', 'InputTime', 'slider', 'ColorWell'];
export const CLICK_ROLES = ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'DisclosureTriangle'];
export const CHROMES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export const isLocal = (url) => LOCAL_RE.test(new URL(url).hostname);
export const isWeb = (url) => /^(https?|wss?):/.test(url);
export const formatStep = (step) => { const [kind, value] = Object.entries(step)[0]; return `${kind} ${[value].flat().map((v) => `"${v}"`).join(' ')}`; };

export function validateUsage({ app, features = {} }) {
  const problems = [];
  if (!app) return Object.keys(features).length ? ['"features" needs an "app": {"start","url","files"}'] : [];
  for (const key of ['start', 'url', 'files']) if (!app[key]?.length) problems.push(`app.${key} is missing`);
  const url = String(app.url ?? '').replace(/\$\{?PORT\}?/, '80');
  if (!URL.canParse(url) || !isLocal(url)) problems.push(`app.url ${app.url}: only a local address is allowed (localhost, 127.0.0.1, [::1], *.localhost)`);
  for (const [id, { says, files, steps }] of Object.entries(features)) {
    if (!/^[\w-]+$/.test(id)) problems.push(`${id}: an id uses letters, digits, - and _`);
    if (!says || !files?.length || !steps?.length) { problems.push(`${id}: needs says, files and steps`); continue; }
    for (const step of steps) {
      const [[kind, value] = [], ...rest] = Object.entries(step);
      const isValid = kind === USAGE_CONSTANT.STEP_FILL ? Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string') : typeof value === 'string' && value;
      if (rest.length || !STEP_KINDS.includes(kind) || !isValid) problems.push(`${id}: bad step ${JSON.stringify(step)} — {"open":"/path"} {"fill":["name","text"]} {"click":"name"} {"see":"text"}`);
      else if (kind === USAGE_CONSTANT.STEP_OPEN && !/^\/(?!\/)/.test(value)) problems.push(`${id}: open takes a path of the app, not ${value}`);
    }
    if (!steps[0][USAGE_CONSTANT.STEP_OPEN]) problems.push(`${id}: the first step must be "open"`);
    if (!steps.at(-1)[USAGE_CONSTANT.STEP_SEE]) problems.push(`${id}: the last step must be "see", else the journey proves nothing`);
  }
  return problems;
}

export const PLAYWRIGHT = { tests: 'e2e/journeys.e2e.ts', config: 'playwright.config.ts' };
const EMPTY_HASH = '0'.repeat(USAGE_CONSTANT.HASH_HEX_LEN);
const formatString = (text) => `'${JSON.stringify(text).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;

function formatPlaywrightStep(step, { role, type }) {
  const [kind, value] = Object.entries(step)[0];
  if (kind === USAGE_CONSTANT.STEP_OPEN) return `await page.goto(${formatString(value)});`;
  if (kind === USAGE_CONSTANT.STEP_SEE) return `await expect(page.locator('body')).toContainText(${formatString(value)}, { useInnerText: true });`;
  const name = formatString([value].flat()[0]);
  const isAria = /^[a-z]+$/.test(role) && type !== 'password';
  const target = isAria ? `getByRole('${role}', { name: ${name}, exact: true })` : `${kind === USAGE_CONSTANT.STEP_FILL ? 'getByLabel' : 'getByText'}(${name}, { exact: true })`;
  if (kind === USAGE_CONSTANT.STEP_CLICK) return `await page.${target}.click();`;
  return type === 'select-one' ? `await page.${target}.selectOption({ label: ${formatString(value[1])} });` : `await page.${target}.fill(${formatString(value[1])});`;
}

const calculatePlaywrightHash = (text, usage) => sha(`${JSON.stringify(sortKeys(usage))}\n${text}`);

export function isPlaywrightFresh(text, usage) {
  const hash = /journeys ([0-9a-f]{16})/.exec(text)?.[1];
  return Boolean(hash) && calculatePlaywrightHash(text.replace(hash, EMPTY_HASH), usage) === hash;
}

export function buildPlaywrightTests(usage, results) {
  const { app, features } = usage;
  const text = `${app.reset ? `import { execSync } from '${NODE_CHILD_PROC}';\n` : ''}import { expect, test } from '@playwright/test';

test.describe('journeys ${EMPTY_HASH}', () => {
  let problems: string[] = [];

  test.beforeEach(({ page }) => {
${app.reset ? `    execSync(${formatString(app.reset)}, { stdio: 'inherit' });\n` : ''}    problems = [];
    page.on('dialog', (dialog) => dialog.accept());
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 500) problems.push(\`\${response.status()} \${response.url()}\`);
    });
  });
  test.afterEach(() => expect(problems).toEqual([]));
${results.map(({ id, targets }) => `
  test(${formatString(`${id}: ${features[id].says}`)}, async ({ page }) => {
${features[id].steps.map((step, i) => `    ${formatPlaywrightStep(step, targets[i])}`).join('\n')}
  });
`).join('')}});
`;
  return text.replace(EMPTY_HASH, calculatePlaywrightHash(text, usage));
}

export function buildPlaywrightConfig(app) {
  const url = app.url.replace(/\$\{?PORT\}?/, '${PORT}');
  return `import { defineConfig } from '@playwright/test';

const PORT = process.env.PORT ?? '4173';
process.env.PORT = PORT;
const url = \`${url}\`;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  use: { baseURL: url, channel: 'chrome' },
  webServer: { command: ${formatString(app.start)}, url, reuseExistingServer: false },
});
`;
}
