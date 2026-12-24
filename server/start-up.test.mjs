import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackupStore } from './backups.mjs';
import { CONFIRM_AFTER_MS, DATA_MARKER, DATA_VERSION } from './upgrade.mjs';

const ENTRY = fileURLToPath(new URL('./index.mjs', import.meta.url));
const TIMERS = `const wait = globalThis.setTimeout; globalThis.setTimeout = (run, ms, ...rest) => { if (ms < ${CONFIRM_AFTER_MS / 2}) return wait(run, ms, ...rest); console.log('waiting ' + ms); process.on('SIGUSR2', run); return { unref() {}, ref() {} }; };`;

async function volumes(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-start-'));
  const roots = { configRoot: path.join(root, 'config'), stateRoot: path.join(root, 'state'), stop: async () => {} };
  t.after(async () => { await roots.stop(); await fs.rm(root, { recursive: true, force: true }); });
  await fs.mkdir(roots.configRoot); await fs.mkdir(roots.stateRoot);
  await fs.writeFile(path.join(roots.configRoot, 'studio-dashboards.json'), JSON.stringify({ version: 1, revision: '00000000-0000-4000-8000-000000000001', dashboards: [{ id: 'default', slug: 'home', name: 'Main dashboard', archived: false }] }));
  await fs.writeFile(path.join(roots.configRoot, 'settings.yaml'), '{ title: Restored }\n');
  await fs.writeFile(path.join(roots.stateRoot, DATA_MARKER), JSON.stringify({ version: 1 }));
  return roots;
}
function start(roots, env = {}) {
  const { configRoot, stateRoot } = roots;
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(TIMERS), ENTRY], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOMEPAGE_CONFIG_DIR: configRoot, STUDIO_STATE_DIR: stateRoot, STUDIO_AUTH: 'off', HOMEPAGE_ALLOWED_HOSTS: 'localhost:3000', PORT: '0', ...env } });
  const exited = once(child, 'exit');
  let ended = false;
  child.once('close', () => { ended = true; });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  roots.stop = async () => { child.kill('SIGKILL'); await exited; };
  const says = async text => {
    const deadline = Date.now() + 20000;
    while (!output.includes(text)) {
      if (Date.now() > deadline || (child.exitCode !== null && ended)) assert.fail(`Studio never said "${text}":\n${output}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  return { child, exited, says, get output() { return output; } };
}
const marker = async ({ stateRoot }) => JSON.parse(await fs.readFile(path.join(stateRoot, DATA_MARKER), 'utf8'));

test('a start applies a staged restore, then upgrades the restored data, and only then serves', async t => {
  const roots = await volumes(t);
  const store = createBackupStore(roots);
  const { name } = await store.create();
  await fs.writeFile(path.join(roots.configRoot, 'settings.yaml'), 'title: Replaced\n');
  await fs.writeFile(path.join(roots.stateRoot, DATA_MARKER), JSON.stringify({ version: DATA_VERSION }));
  await store.stageRestore(name);
  const studio = start(roots);
  await studio.says('listening on port');
  const order = [`Studio restore: restored ${name}`, `Studio upgrade: data version 1 → ${DATA_VERSION}`, 'listening on port'].map(text => studio.output.indexOf(text));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], studio.output);
  assert.equal(await fs.readFile(path.join(roots.configRoot, 'settings.yaml'), 'utf8'), 'title: Restored\n');
  assert.equal((await marker(roots)).version, DATA_VERSION);
});

test('a start that cannot finish a restore or an upgrade stops with an error before it serves', async t => {
  for (const file of [path.join('studio-backups', 'replacing.json'), DATA_MARKER]) {
    const roots = await volumes(t);
    await fs.mkdir(path.join(roots.stateRoot, 'studio-backups'), { recursive: true });
    await fs.writeFile(path.join(roots.stateRoot, file), 'damaged');
    const studio = start(roots);
    await studio.says('Studio did not start:');
    await Promise.race([studio.exited, studio.says('listening on port').catch(() => {})]);
    assert.doesNotMatch(studio.output, /listening on port/);
    assert.equal(studio.child.exitCode, 1, studio.output);
  }
});

test('a wrong setting stops the start with one "Studio did not start:" line and no stack trace', async t => {
  for (const env of [{ STUDIO_AUTH: 'maybe' }, { STUDIO_AUTH: 'on', STUDIO_PUBLIC_ORIGIN: 'http://localhost:3000', STUDIO_ADMIN_USERNAME: 'owner', STUDIO_ADMIN_PASSWORD: 'short' }]) {
    const roots = await volumes(t);
    await fs.writeFile(path.join(roots.stateRoot, DATA_MARKER), JSON.stringify({ version: DATA_VERSION }));
    const studio = start(roots, env);
    await studio.exited;
    assert.equal(studio.child.exitCode, 1, studio.output);
    const lines = studio.output.trim().split('\n');
    assert.equal(lines.length, 1, studio.output);
    assert.match(lines[0], /^Studio did not start: /);
    assert.doesNotMatch(studio.output, /^\s+at /m);
  }
});

test('an upgrade is confirmed once the new version has kept running long enough, not before', async t => {
  const roots = await volumes(t);
  const studio = start(roots);
  await studio.says('listening on port');
  await studio.says('waiting ' + CONFIRM_AFTER_MS);
  assert.equal((await marker(roots)).confirmed, false);
  studio.child.kill('SIGUSR2');
  await studio.says('Studio upgrade: confirmed');
  assert.notEqual((await marker(roots)).confirmed, false);
});
