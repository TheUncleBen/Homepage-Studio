import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyPendingRestore, createBackupStore, parseBackup } from '../backups.mjs';
import { cleanChannel, cleanMaintenance, cleanMonitor, cleanSource, createDefinitions, publicChannel, publicMonitor } from './definitions.mjs';

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'definitions-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
const view = name => ({ id: name, name, query: '', range: '1h' });

test('a backup holds the monitoring settings but not the history, and a restore brings the settings back and leaves the history alone', async t => {
  const root = await setup(t);
  const configRoot = path.join(root, 'config'), stateRoot = path.join(root, 'state');
  const history = path.join(stateRoot, 'observability', 'main.db');
  await fs.mkdir(configRoot);
  await fs.mkdir(path.dirname(history), { recursive: true });
  await fs.writeFile(path.join(configRoot, 'studio-dashboards.json'), '{"dashboards":[]}');
  await fs.writeFile(history, 'history at the backup');
  await createDefinitions({ stateRoot }).mutate(draft => { draft.views.push(view('kept')); });
  const store = createBackupStore({ configRoot, stateRoot });
  const { name } = await store.create();
  const inside = (await parseBackup(await store.read(name))).files.filter(file => file.volume === 'state').map(file => file.path);
  assert.deepEqual(inside.filter(file => file.startsWith('observability')), ['observability.json']);
  await createDefinitions({ stateRoot }).mutate(draft => { draft.views = [view('later')]; });
  await fs.writeFile(history, 'history since');
  await store.stageRestore(name);
  await applyPendingRestore({ configRoot, stateRoot, log: { log() {}, error() {} } });
  assert.deepEqual((await createDefinitions({ stateRoot }).read()).views.map(item => item.name), ['kept']);
  assert.equal(await fs.readFile(history, 'utf8'), 'history since');
});

test('the settings file is replaced whole: whoever has the old one open still reads all of it', async t => {
  const stateRoot = await setup(t);
  const definitions = createDefinitions({ stateRoot });
  await definitions.mutate(draft => { draft.views.push(view('first')); });
  const old = await fs.open(definitions.path);
  try {
    await definitions.mutate(draft => { draft.views.push(view('second')); });
    assert.deepEqual(JSON.parse(await old.readFile('utf8')).views.map(item => item.name), ['first']);
  } finally { await old.close(); }
  assert.deepEqual(JSON.parse(await fs.readFile(definitions.path, 'utf8')).views.map(item => item.name), ['first', 'second']);
  assert.deepEqual(await fs.readdir(stateRoot), ['observability.json']);
});

test('changes started together are all kept, and one that fails does not stop the next', async t => {
  const stateRoot = await setup(t);
  const definitions = createDefinitions({ stateRoot });
  const add = name => definitions.mutate(async draft => { await new Promise(resolve => setImmediate(resolve)); draft.views.push(view(name)); return draft.views.length; });
  const results = await Promise.allSettled([add('one'), definitions.mutate(() => { throw new Error('refused'); }), add('two'), add('three')]);
  assert.deepEqual(results.map(result => result.value ?? result.reason.message), [1, 'refused', 2, 3]);
  assert.deepEqual((await createDefinitions({ stateRoot }).read()).views.map(item => item.name), ['one', 'two', 'three']);
});

test('an empty header value keeps the saved one, and a published monitor says only that it is set', () => {
  const save = (value, existing) => cleanMonitor({ name: 'API', scope: 'default', type: 'http', http: { url: 'https://api.example.com/', headers: [{ name: 'Authorization', value }] } }, { existing, channels: [], monitors: [] });
  const first = save('Bearer header-value-1');
  assert.deepEqual(save('', first).http.headers, [{ name: 'Authorization', value: 'Bearer header-value-1' }]);
  assert.deepEqual(save('Bearer header-value-2', first).http.headers, [{ name: 'Authorization', value: 'Bearer header-value-2' }]);
  assert.deepEqual(publicMonitor(first).http.headers, [{ name: 'Authorization', valueSet: true }]);
});

test('empty channel secrets keep the saved ones, and a published channel says only that they are set', () => {
  for (const [type, secrets, extra] of [['webhook', { url: 'https://hook.example.com/a', secret: 'signing-1' }], ['gotify', { url: 'https://push.example.com/', token: 'token-1' }], ['telegram', { token: 'token-2' }, { chat: '42' }]]) {
    const saved = cleanChannel({ name: 'Phone', type, ...secrets, ...extra }, {});
    const again = cleanChannel({ name: 'Renamed', type, ...Object.fromEntries(Object.keys(secrets).map(field => [field, ''])), ...extra }, { existing: saved });
    assert.deepEqual(again, { ...saved, name: 'Renamed' });
    assert.deepEqual(publicChannel(saved), { id: saved.id, name: 'Phone', type, ...extra, ...Object.fromEntries(Object.keys(secrets).map(field => [`${field}Set`, true])) });
  }
  assert.deepEqual(publicChannel({ id: 'c', password: 'pass-1' }), { id: 'c', passwordSet: true });
});

test('a second syslog source with the same sender address is refused and names the first, however the address is typed', () => {
  const save = (input, sources, existing) => cleanSource({ kind: 'syslog', scope: 'default', ...input }, { existing, sources });
  const router = save({ name: 'Router', address: '192.0.2.1' }, []);
  const nas = save({ name: 'NAS', address: '2001:db8::1' }, [router]);
  const sources = [router, nas, { id: 'web', name: 'App', kind: 'https', scope: 'default' }];
  for (const [address, name] of [['192.0.2.1', 'Router'], ['::ffff:192.0.2.1', 'Router'], ['2001:DB8:0:0:0:0:0:1', 'NAS']]) {
    assert.throws(() => save({ name: 'Second', address }, sources), { message: `“${name}” already uses this sender address. Enter another address, or change that sender.` });
  }
  assert.throws(() => save({ name: 'NAS', address: '192.0.2.1' }, sources, nas), /“Router” already uses/);
  assert.equal(save({ name: 'Renamed', address: '192.0.2.1' }, sources, router).name, 'Renamed');
});

test('a daily or weekly window whose From and To are the same is refused, and every other window is kept', () => {
  const monitors = [{ id: 'm', scope: 'default' }];
  const save = item => cleanMaintenance({ name: 'Update', scope: 'default', monitors: ['m'], tags: [], ...item }, { monitors });
  for (const item of [{ kind: 'daily', from: '02:00', to: '02:00' }, { kind: 'weekly', from: '23:30', to: '23:30', days: [1] }]) assert.throws(() => save(item), /needs a To time that differs from its From time/, item.kind);
  for (const item of [{ kind: 'daily', from: '02:00', to: '03:00' }, { kind: 'daily', from: '23:00', to: '01:00' }, { kind: 'weekly', from: '02:00', to: '02:01', days: [0, 6] }, { kind: 'now', minutes: 30 }, { kind: 'once', start: Date.now(), end: Date.now() + 3600e3 }]) assert.equal(save(item).kind, item.kind);
  assert.throws(() => save({ kind: 'once', start: 5000, end: 5000 }), /start before its end/);
});

test('a Now or one-off window is gone a day after it ends, and no longer counts towards the limit', async t => {
  const stateRoot = await setup(t);
  let clock = Date.parse('2026-12-01T10:00:00Z');
  t.mock.method(Date, 'now', () => clock);
  const definitions = createDefinitions({ stateRoot });
  const window = (id, more) => ({ id, name: id, scope: 'default', monitors: [], tags: ['all'], ...more });
  await definitions.mutate(draft => {
    draft.maintenance.push(window('now', { kind: 'now', start: clock, end: clock + 3600e3 }));
    draft.maintenance.push(window('once', { kind: 'once', start: clock, end: clock + 3600e3 }));
    draft.maintenance.push(window('daily', { kind: 'daily', from: '02:00', to: '03:00' }));
    draft.maintenance.push(window('weekly', { kind: 'weekly', from: '02:00', to: '03:00', days: [1] }));
    draft.maintenance.push(window('running', { kind: 'now', start: clock, end: clock + 7 * 86400e3 }));
    for (let i = 5; i < 200; i++) draft.maintenance.push(window(`f${i}`, { kind: 'daily', from: '04:00', to: '05:00' }));
  });
  const ids = async () => (await definitions.read()).maintenance.map(item => item.id).filter(id => !id.startsWith('f'));
  clock += 3600e3 + 23 * 3600e3;
  assert.deepEqual(await ids(), ['now', 'once', 'daily', 'weekly', 'running']);
  await assert.rejects(definitions.mutate(draft => { draft.maintenance.push(window('new', { kind: 'daily', from: '06:00', to: '07:00' })); }), /At most 200 maintenance/);
  clock += 2 * 3600e3;
  assert.deepEqual(await ids(), ['daily', 'weekly', 'running']);
  await definitions.mutate(draft => { draft.maintenance.push(window('new', { kind: 'daily', from: '06:00', to: '07:00' }), window('new2', { kind: 'daily', from: '07:00', to: '08:00' })); });
  const stored = JSON.parse(await fs.readFile(path.join(stateRoot, 'observability.json'), 'utf8')).maintenance.map(item => item.id);
  assert.equal(stored.includes('now'), false);
  assert.equal(stored.includes('once'), false);
  assert.equal(stored.length, 200);
});
