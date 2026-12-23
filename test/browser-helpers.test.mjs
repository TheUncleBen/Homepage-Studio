import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = 'http://127.0.0.1:9';
const asModule = source => `data:text/javascript,${encodeURIComponent(source)}`;

function expect(actual) {
  return {
    toBe: expected => assert.equal(actual, expected),
    toEqual: expected => assert.deepEqual(actual, expected),
    toHaveText: async expected => assert.equal(actual.text, expected),
    toBeVisible: async () => assert.ok(actual.visible),
  };
}
globalThis.studioPlaywright = { defineConfig: value => value, expect, test: { extend: fixtures => fixtures } };
registerHooks({
  resolve: (specifier, context, next) => specifier === '@playwright/test'
    ? { url: asModule('export const { defineConfig, expect, test } = globalThis.studioPlaywright;'), shortCircuit: true }
    : next(specifier, context),
});
process.env.STUDIO_BROWSER_ORIGIN = ORIGIN;
const { test: fixtures, expectSaved, rowStep } = await import('../browser/helpers/dashboard.mjs');

test('browser scenarios run one at a time and only against a deployment declared disposable', async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const load = name => import(`../browser/${name}?${Math.random()}`);
  for (const name of ['STUDIO_TEST_CONTAINERS', 'STUDIO_DISPOSABLE_BROWSER_TEST']) delete process.env[name];
  await assert.rejects(load('playwright.config.mjs'), /disposable browser test deployment/);
  process.env.STUDIO_DISPOSABLE_BROWSER_TEST = '1';
  const { default: config } = await load('playwright.config.mjs');
  assert.equal(config.workers, 1);
  assert.equal(config.fullyParallel, false);
  delete process.env.STUDIO_BROWSER_ORIGIN;
  await assert.rejects(load('playwright.config.mjs'), /disposable empty Studio test deployment/);
});

test('every browser scenario starts from an emptied dashboard', async () => {
  const [prepare, options] = fixtures.emptyDashboard;
  assert.equal(options.auto, true);
  const calls = [];
  const request = { fetch: async (url, { data }) => {
    calls.push([new URL(url).pathname, data]);
    const body = { revision: 'current', board: { panels: [], stacks: [] } };
    return { status: () => 200, text: async () => '', json: async () => body };
  } };
  await prepare({ request }, async () => { calls.push(['scenario']); });
  assert.deepEqual(calls.map(([route]) => route), ['/dashboard/studio/api/state', '/dashboard/studio/api/save', '/dashboard/api/revalidate', 'scenario']);
  const { revision, ...files } = calls[1][1];
  assert.equal(revision, 'current');
  assert.deepEqual(files, {
    servicesYaml: '[]\n', widgetsYaml: '[]\n', bookmarksYaml: '[]\n', settingsYaml: '{}\n', dockerYaml: '{}\n', kubernetesYaml: '{}\n', proxmoxYaml: '{}\n', customCss: '', customJs: '',
  });
});

test('a page error is ignored only when a request was cancelled by the page that is being left', async () => {
  const cancelled = `Fetch API cannot load ${ORIGIN}/studio/api/state due to access control checks.`;
  const main = {};
  const navigation = frame => ({ isNavigationRequest: () => true, frame: () => frame });
  const run = steps => {
    const page = Object.assign(new EventEmitter(), { mainFrame: () => main });
    return fixtures.browserErrors[0]({ page }, async () => steps(page));
  };
  const failing = steps => assert.rejects(run(steps), { code: 'ERR_ASSERTION' });
  assert.equal(fixtures.browserErrors[1].auto, true);
  await run(target => { target.emit('request', navigation(main)); target.emit('pageerror', new Error(cancelled)); target.emit('framenavigated', main); });
  await failing(target => target.emit('pageerror', new Error(cancelled)));
  await failing(target => { target.emit('request', navigation({})); target.emit('pageerror', new Error(cancelled)); });
  await failing(target => { target.emit('request', navigation(main)); target.emit('framenavigated', main); target.emit('pageerror', new Error(cancelled)); });
  await failing(target => { target.emit('request', navigation(main)); target.emit('pageerror', new Error('x is not a function')); });
  await failing(target => { target.emit('request', navigation(main)); target.emit('pageerror', new Error(`${cancelled} Then more`)); });
});

test('the save note is read by its text, so a narrow editing bar that hides it still counts as saved', async () => {
  const note = { text: 'Saved', visible: false };
  const page = { locator: selector => { assert.equal(selector, '.studio-edit-bar-note'); return note; } };
  await expectSaved(page);
  note.text = 'Saving';
  await assert.rejects(expectSaved(page));
});

test('browser scenarios measure one board row as drawn instead of assuming 48 pixels', async t => {
  globalThis.getComputedStyle = element => ({ getPropertyValue: name => element.style[name] });
  t.after(() => { delete globalThis.getComputedStyle; });
  for (const drawn of [31.4, 48, 57]) {
    const page = { locator: () => ({ evaluate: async read => read({ style: { '--studio-grid-row': `${drawn}px` } }) }) };
    assert.equal(await rowStep(page), drawn);
  }
});

test('the real document visibility check starts the pinned browser itself, never through the Playwright driver', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'studio-visibility-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const browser = path.join(temp, 'browser');
  const log = path.join(temp, 'started');
  await writeFile(browser, `#!/bin/sh\nprintf '%s\\n' "$@" > "${log}"\nexit 9\n`, { mode: 0o755 });
  const board = "{ board: { stacks: [{ panelIds: ['a', 'b'] }] } }";
  const stubs = {
    '@playwright/test': `export const chromium = new Proxy({}, { get(_target, name) { if (name !== 'executablePath') throw new Error('Driver used: ' + String(name)); return () => ${JSON.stringify(browser)}; } }); export const request = { newContext: async () => ({ dispose: async () => {} }) };`,
    '../helpers/dashboard.mjs': `export const origin = ${JSON.stringify(ORIGIN)}; export const resetDashboard = async () => {}; export const studioApi = async () => ({});`,
    '../helpers/engineering.mjs': `export const seedPlayback = async () => (${board});`,
  };
  const urls = Object.fromEntries(Object.entries(stubs).map(([name, source]) => [name, asModule(source)]));
  const preload = asModule(`import { registerHooks } from 'node:module'; const urls = ${JSON.stringify(urls)}; registerHooks({ resolve: (specifier, context, next) => Object.hasOwn(urls, specifier) ? { url: urls[specifier], shortCircuit: true } : next(specifier, context) });`);
  await assert.rejects(promisify(execFile)(process.execPath, ['--import', preload, 'browser/visibility/hidden-document.mjs'], {
    cwd: root, timeout: 20000, env: { PATH: process.env.PATH, DISPLAY: ':99', TMPDIR: temp, STUDIO_DISPOSABLE_BROWSER_TEST: '1' },
  }), /Chrome exited during startup/);
  const started = (await readFile(log, 'utf8')).split('\n');
  assert.ok(started.includes('--remote-debugging-port=0'));
  assert.ok(!started.some(item => item.startsWith('--headless')));
});
