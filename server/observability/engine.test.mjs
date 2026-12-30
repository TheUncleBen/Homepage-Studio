import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createEngineHost, createWorkerHost } from './host.mjs';
import { createObservability } from './controller.mjs';
import { hashToken } from './definitions.mjs';
import { createStorage, openMain } from './storage.mjs';
import { normalizeEvent } from './model.mjs';
import { checkContainer, createDockerClient } from './docker.mjs';
import { openDatabase } from './sqlite.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('the engine runs monitors, keeps logs per dashboard and answers through the host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const server = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root, signIn: true });
  try {
    host.start();
    const health = await host.call('health');
    assert.equal(health.storage, 'ok');
    const pushHash = hashToken('push-token-123456');
    const monitor = (id, scope, extra) => ({ id, name: id, scope, interval: 20, timeout: 5, failures: 1, retryInterval: 20, successes: 1, notify: { channels: [] }, ...extra });
    await host.set('definitions', { definitions: { monitors: [
      monitor('a', 'default', { type: 'http', http: { url, method: 'GET', accept: ['200-299'] } }),
      monitor('b', '11111111-1111-4111-8111-111111111111', { type: 'push', push: { tokenHash: pushHash, graceSeconds: 60 } }),
    ], channels: [], sources: [], alerts: [], maintenance: [], views: [] }, dashboards: [{ id: 'default', name: 'Home' }, { id: '11111111-1111-4111-8111-111111111111', name: 'Lab' }], docker: {} });
    await host.call('secrets', { list: [['supersecretvalue', 'a password']] });
    host.cast('log', [{ source_type: 'studio', scope: 'default', message: 'hello from home with supersecretvalue', severity: 6 }, { source_type: 'studio', scope: '11111111-1111-4111-8111-111111111111', message: 'hello from lab', severity: 3 }]);
    assert.ok(await host.call('push', { tokenHash: pushHash, signal: 'up' }));
    assert.equal(await host.call('push', { tokenHash: hashToken('wrong-token-123456'), signal: 'up' }), null);
    await host.call('checkNow', { id: 'a', scopes: null });
    let overview;
    for (let i = 0; i < 40; i++) { overview = await host.call('overview', { scopes: ['default'], admin: false }); if (overview.counts.up === 1) break; await wait(100); }
    assert.equal(overview.total, 1, 'one dashboard sees only its own monitor');
    assert.equal(overview.counts.up, 1);
    let series = [];
    for (let i = 0; i < 40 && !series.length; i++) { series = (await host.call('metricList', { scopes: ['default'] })).series.filter(item => item.resource === 'monitor:a' && item.name === 'response_ms'); if (!series.length) await wait(100); }
    assert.equal(series.length, 1, 'the response time series exists after one check');
    assert.equal(overview.health, undefined, 'non-admins do not get Studio health');
    const lab = await host.call('monitors', { scopes: ['11111111-1111-4111-8111-111111111111'] });
    assert.deepEqual(lab.monitors.map(item => item.id), ['b']);
    assert.equal(await host.call('monitor', { id: 'a', scopes: ['11111111-1111-4111-8111-111111111111'] }), null);
    await assert.rejects(host.call('nothing'), /Unknown call/);
    const stored = await host.call('storage');
    assert.equal(stored.health.storage, 'ok');
    const side = openMain(join(root, 'observability'));
    try {
      side.run("INSERT INTO incident (id, monitor_id, scope, name, opened) VALUES ('old-home', 'a', 'default', 'a', 1)");
      for (let i = 0; i < 400; i++) side.run('INSERT INTO incident (id, monitor_id, scope, name, opened) VALUES (?, ?, ?, ?, ?)', `lab-${i}`, 'b', '11111111-1111-4111-8111-111111111111', 'b', 1000 + i);
    } finally { side.close(); }
    assert.deepEqual((await host.call('incidents', { scopes: ['default'], limit: 100 })).incidents.map(item => item.id), ['old-home']);
    assert.equal((await host.call('incidents', { scopes: [], limit: 100 })).incidents.length, 0);
    assert.equal((await host.call('incidents', { scopes: null, limit: 100 })).incidents.length, 100);
  } finally {
    await host.stop();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('history is kept while the engine waits for its definitions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  const host = createEngineHost({ dir, stateRoot: root });
  try {
    host.start();
    await host.call('health');
    await host.stop();
    const db = openMain(dir);
    const again = createEngineHost({ dir, stateRoot: root });
    try {
      db.run("INSERT INTO monitor_state (monitor_id, scope, state, since) VALUES ('a', 'default', 'up', 1)");
      again.start();
      await again.call('health');
      await wait(1500);
      assert.equal(db.get('SELECT COUNT(*) AS n FROM monitor_state').n, 1);
    } finally { await again.stop(); db.close(); }
  } finally {
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the host restarts an engine that exits and replays its definitions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
  try {
    host.start();
    await host.set('definitions', { definitions: { monitors: [{ id: 'p', name: 'p', scope: 'default', type: 'push', push: { tokenHash: hashToken('push-token-abcdef') }, interval: 60, timeout: 10, failures: 1, retryInterval: 20, successes: 1, notify: { channels: [] } }] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    await host.call('stop');
    await wait(150);
    await assert.rejects(host.call('health', null, 500), /restarting/);
    let monitors = null;
    for (let i = 0; i < 50 && !monitors; i++) { await wait(200); try { monitors = await host.call('monitors', { scopes: null }); } catch {} }
    assert.ok(monitors, 'engine came back');
    assert.deepEqual(monitors.monitors.map(item => item.id), ['p'], 'definitions were replayed');
  } finally {
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an older monitoring database is kept and brought up to date; a newer one is set aside', () => {
  const dir = mkdtempSync(join(tmpdir(), 'schema-'));
  try {
    let db = openMain(dir);
    db.run("INSERT INTO alert_state (rule_id, last_fired) VALUES ('kept', 1)");
    db.run("UPDATE meta SET value = '1' WHERE key = 'schema'");
    db.close();
    db = openMain(dir);
    assert.equal(db.get("SELECT value FROM meta WHERE key = 'schema'").value, '2');
    assert.equal(db.get("SELECT last_fired FROM alert_state WHERE rule_id = 'kept'").last_fired, 1);
    db.run("UPDATE meta SET value = '99' WHERE key = 'schema'");
    db.close();
    db = openMain(dir);
    assert.equal(db.get("SELECT COUNT(*) AS n FROM alert_state").n, 0);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const until = async fn => { for (let i = 0; i < 60; i++) { const value = await fn(); if (value) return value; await wait(100); } return null; };
const pushMonitor = { id: 'router', name: 'Router', scope: 'default', type: 'push', push: { tokenHash: hashToken('push-token-123456'), graceSeconds: 60 }, interval: 60, timeout: 10, failures: 1, retryInterval: 20, successes: 1 };

test('a recovery notice counts one minute as "1 minute", and a "down" that failed is not sent after it', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => { received.push(JSON.parse(Buffer.concat(chunks))); res.writeHead(received.length === 1 ? 502 : 204); res.end(); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
  try {
    host.start();
    await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: ['c1'] } }], channels: [{ id: 'c1', name: 'Hook', type: 'webhook', url: `http://127.0.0.1:${server.address().port}/` }] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    await host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'down' });
    assert.ok(await until(() => received.length === 1), 'the first try, refused');
    await host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'up' });
    assert.ok(await until(() => received.length === 2));
    await wait(5500);
    await t.test('one minute', () => assert.match(received[1].message, /^Down for 1 minute\n/));
    await t.test('nothing after the recovery', () => assert.deepEqual(received.map(item => item.title), ['Router is down', 'Router is up again']));
  } finally {
    await host.stop();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a saved key that a service repeats is masked in the notice and in the files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  const key = 'headerkey-0123456789';
  const received = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') return res.end(JSON.stringify({ status: `rejected key ${key}`, long: `${'x'.repeat(45)} ${key}` }));
    let body = ''; for await (const chunk of req) body += chunk;
    received.push(JSON.parse(body).message);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const host = createEngineHost({ dir, stateRoot: root });
  try {
    host.start();
    await host.set('secrets', { list: [[key, 'API header']] });
    const monitor = jsonPath => ({ id: jsonPath, name: jsonPath, scope: 'default', type: 'http', interval: 60, timeout: 5, failures: 1, retryInterval: 20, successes: 1, notify: { channels: ['c1'] }, http: { url, method: 'GET', accept: '200-399', jsonPath, jsonExpect: 'ok' } });
    await host.set('definitions', { definitions: { monitors: [monitor('status'), monitor('long')], channels: [{ id: 'c1', name: 'Hook', type: 'webhook', url }] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    for (const id of ['status', 'long']) await host.call('checkNow', { id, scopes: null });
    assert.ok(await until(() => received.length === 2));
    await host.stop();
    assert.ok(received.some(text => text.startsWith('status is "rejected key [secret: API header]", expected ok')), received.join('\n'));
    const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('');
    assert.ok(stored.includes('rejected key'));
    assert.equal(received.join('').includes('headerkey'), false, 'in a notice');
    assert.equal(stored.includes('headerkey'), false, 'in a file');
  } finally {
    await host.stop();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a certificate with one day left is worded in the singular', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  mkdirSync(dir);
  const db = openMain(dir);
  db.run("INSERT INTO monitor_state (monitor_id, scope, state, since, cert_expires) VALUES ('router', 'default', 'up', 1, ?)", Date.now() + 1.5 * 86400e3);
  db.close();
  const host = createEngineHost({ dir, stateRoot: root });
  try {
    host.start();
    await host.set('definitions', { definitions: { monitors: [pushMonitor] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    assert.equal((await host.call('overview', { scopes: null })).attention[0].text, 'Certificate expires in 1 day');
  } finally {
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a syslog sender is recognised however its address was typed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root, signIn: true });
  const client = dgram.createSocket('udp4');
  try {
    host.start();
    await host.set('definitions', { definitions: { settings: { batchSeconds: 1, logDays: 14, auditDays: 90, budgetMB: 1024, metricDays: 30, syslog: { enabled: true, port, udp: true, tcp: false } }, monitors: [], sources: [{ id: 's1', name: 'Router', kind: 'syslog', scope: 'default', address: '::FFFF:7F00:1' }] }, dashboards: [], docker: {} });
    await wait(200);
    const written = (await host.call('storage')).ingest.written;
    await new Promise(resolve => client.send('<11>1 - host app - - - over udp', port, '127.0.0.1', resolve));
    assert.ok(await until(async () => (await host.call('storage')).ingest.written > written), 'the message is kept');
    assert.equal((await host.call('storage')).unknownSyslogSenders, 0);
  } finally {
    client.close();
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a dashboard list that can\'t be read deletes nothing: card history and masked keys stay', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  mkdirSync(join(root, 'config'));
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let list = [{ id: 'default', name: 'Home', slug: 'home' }];
  const errors = t.mock.method(console, 'error', () => {});
  const studio = createObservability({ stateRoot: root, configRoot: join(root, 'config'), signIn: true, listDashboards: async () => { if (!list) throw new Error('unreadable'); return list; }, connectionsOf: async () => [{ name: 'Sonarr', secrets: { key: 'plainvalue-0123456789' } }] });
  let db;
  try {
    await studio.start();
    for (const name of ['Card', 'My card']) await studio.syncCards({ id: 'default' }, [{ panel: 'p1', check: 'web', url: `http://127.0.0.1:${server.address().port}/`, name }]);
    db = openMain(dir);
    const rows = () => db.get("SELECT COUNT(*) AS n FROM check_result WHERE monitor_id = 'card:default:p1'").n;
    assert.ok(await until(rows), 'the card was checked');
    list = null;
    await studio.refresh();
    studio.log({ source_type: 'studio', message: 'refused with plainvalue-0123456789 today' });
    await t.test('history', async () => { assert.ok(rows() > 0); assert.equal((await studio.panelStatus('default'))?.p1?.state, 'up'); });
    list = [];
    await studio.refresh();
    await t.test('a deleted dashboard still goes', () => assert.equal(rows(), 0));
    await studio.stop();
    const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('');
    await t.test('keys', () => { assert.match(stored, /refused with/); assert.doesNotMatch(stored, /plainvalue/); });
    assert.equal(errors.mock.callCount(), 0);
  } finally {
    db?.close();
    await studio.stop();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('one failed read of saved connections, a widget file, personal connections or a secret file keeps the known keys masked', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  const widgets = join(root, 'config', 'services.yaml');
  mkdirSync(join(root, 'config'));
  const good = '- Media:\n    - Plex:\n        widget:\n          type: plex\n          key: widgetkey-0123456789\n';
  writeFileSync(widgets, good);
  t.mock.method(console, 'error', () => {});
  const secretFile = join(root, 'plex_key');
  writeFileSync(secretFile, 'filekey-0123456789\n');
  process.env.HOMEPAGE_FILE_PLEX_KEY = secretFile;
  t.after(() => { delete process.env.HOMEPAGE_FILE_PLEX_KEY; });
  let failing = null;
  const list = (name, key) => async () => { if (failing === name) throw new Error('unreadable'); return [{ name, secrets: { key } }]; };
  const studio = createObservability({ stateRoot: root, configRoot: join(root, 'config'), signIn: true, listDashboards: async () => [{ id: 'default', name: 'Home', slug: 'home' }], connectionsOf: list('shared', 'connkey-0123456789'), personalConnections: list('personal', 'personalkey-0123456789') });
  try {
    await studio.start();
    await studio.refresh();
    const steps = {
      shared: () => { failing = 'shared'; },
      personal: () => { failing = 'personal'; },
      'broken yaml': () => writeFileSync(widgets, '- Media: [\n'),
      'unreadable file': () => { rmSync(widgets); mkdirSync(widgets); },
      'secret file': () => { rmSync(secretFile); mkdirSync(secretFile); },
    };
    for (const [name, step] of Object.entries(steps)) {
      step();
      await studio.refresh();
      studio.log({ source_type: 'studio', message: `after ${name}: connkey-0123456789 widgetkey-0123456789 personalkey-0123456789 filekey-0123456789` });
      failing = null;
      rmSync(widgets, { recursive: true });
      writeFileSync(widgets, good);
      rmSync(secretFile, { recursive: true });
      writeFileSync(secretFile, 'filekey-0123456789\n');
      await studio.refresh();
    }
    rmSync(widgets);
    await studio.refresh();
    studio.log({ source_type: 'studio', message: 'after removal: widgetkey-0123456789' });
    await studio.stop();
    const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('');
    for (const name of Object.keys(steps)) assert.ok(stored.includes(`after ${name}: [secret: shared key] [secret: widget key] [secret: personal key] [secret: HOMEPAGE_FILE_PLEX_KEY]`), name);
    assert.ok(stored.includes('after removal: widgetkey-0123456789'));
  } finally {
    await studio.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a log export waits for a slow download before it reads the next page', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  mkdirSync(join(root, 'config'));
  t.mock.method(console, 'error', () => {});
  const studio = createObservability({ stateRoot: root, configRoot: join(root, 'config'), signIn: true, listDashboards: async () => [] });
  try {
    await studio.start();
    for (let i = 0; i < 700; i++) studio.log({ source_type: 'studio', message: `exported ${i}` });
    const current = { user: { role: 'admin', username: 'a', id: 'u' }, fresh: () => true };
    const start = () => {
      const res = Object.assign(new EventEmitter(), { rows: 0, destroyed: false, ended: false, writableNeedDrain: false, writeHead() {}, write() { res.rows++; res.writableNeedDrain = true; return false; }, end() { res.ended = true; }, destroy() { res.destroyed = true; res.writableNeedDrain = false; res.emit('close'); } });
      res.finished = studio.handleApi({ method: 'GET', url: '/studio/api/ops/logs/export?range=1h&q=exported', headers: {} }, res, '/studio/api/ops/logs/export', { current, json: (_, status, value) => assert.fail(`${status} ${JSON.stringify(value)}`), readBody: async () => ({}), manifest: { dashboards: [] } });
      return res;
    };
    await wait(3000);
    const slow = start();
    assert.ok(await until(() => slow.rows >= 500));
    await wait(500);
    assert.equal(slow.rows, 500, 'one page waits, not the whole download');
    slow.writableNeedDrain = false;
    slow.emit('drain');
    await slow.finished;
    assert.deepEqual([slow.rows, slow.ended, slow.listenerCount('close')], [700, true, 0]);
    const gone = start();
    assert.ok(await until(() => gone.rows >= 500));
    gone.destroy();
    await gone.finished;
    assert.equal(gone.rows, 500);
  } finally {
    await studio.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

async function hook() {
  const received = [];
  const server = http.createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; received.push(JSON.parse(body)); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { received, close: () => server.close(), channel: { id: 'c1', name: 'Hook', type: 'webhook', url: `http://127.0.0.1:${server.address().port}/` } };
}

test('reminders keep their interval when their time can\'t be saved, and mask a key saved since the check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  mkdirSync(dir);
  const db = openMain(dir);
  const opened = Date.now() - 2 * 3600e3;
  for (const id of ['router', 'nas']) {
    db.run("INSERT INTO incident (id, monitor_id, scope, name, opened) VALUES (?, ?, 'default', ?, ?)", `i-${id}`, id, id, opened);
    db.run("INSERT INTO monitor_state (monitor_id, scope, state, since, last_message, incident_id) VALUES (?, 'default', 'down', ?, 'refused latekey-0123456789', ?)", id, opened, `i-${id}`);
  }
  db.exec("CREATE TRIGGER full BEFORE UPDATE OF notified ON incident BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  db.close();
  const entry = join(root, 'fast.mjs');
  writeFileSync(entry, `const real = setInterval; globalThis.setInterval = (fn, ms) => real(fn, ms === 60000 ? 100 : ms); await import(${JSON.stringify(new URL('./engine.mjs', import.meta.url).href)});`);
  const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir, stateRoot: root } });
  const { received, close, channel } = await hook();
  try {
    host.start();
    await host.set('secrets', { list: [['latekey-0123456789', 'API header']] });
    await host.set('definitions', { definitions: { monitors: ['router', 'nas'].map(id => ({ ...pushMonitor, id, name: id, push: { tokenHash: hashToken(`push-token-${id}`) }, notify: { channels: ['c1'], resendMinutes: 60 } })), channels: [channel] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    await until(() => received.length >= 2);
    await wait(1000);
    assert.deepEqual(received.map(item => item.title).sort(), ['nas is still down', 'router is still down']);
    for (const item of received) assert.match(item.message, /^refused \[secret: API header\]\n/);
  } finally {
    await host.stop();
    close();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [at, trigger] of [['statement', "BEFORE INSERT ON incident BEGIN SELECT RAISE(ABORT, 'database or disk is full')"], ['commit', 'AFTER INSERT ON monitor_state BEGIN INSERT INTO wanted VALUES (1)']]) test(`an incident recorded after a full disk (reported at the ${at}) says when its notice was sent`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  const host = createEngineHost({ dir, stateRoot: root });
  const { received, close, channel } = await hook();
  let db;
  try {
    host.start();
    await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: ['c1'] } }], channels: [channel] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    db = openMain(dir);
    db.exec(`CREATE TABLE space (id INTEGER PRIMARY KEY); CREATE TABLE wanted (id INTEGER REFERENCES space (id) DEFERRABLE INITIALLY DEFERRED); CREATE TRIGGER full ${trigger}; END`);
    await assert.rejects(host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'down' }));
    const sent = Date.now();
    assert.ok(await until(() => received.length === 1));
    assert.equal(db.get('SELECT COUNT(*) AS n FROM incident').n, 0);
    await wait(100);
    db.exec('DROP TRIGGER full');
    assert.ok(await until(() => db.get('SELECT COUNT(*) AS n FROM incident').n));
    assert.deepEqual(db.all('SELECT text FROM incident_event ORDER BY ts, seq').map(row => row.text), ['Down · The job reported a failure', 'Down notice sent to Hook']);
    assert.ok(db.get('SELECT notified FROM incident').notified <= sent, 'the time it was sent, not the time it was saved');
    assert.equal(received.length, 1);
  } finally {
    db?.close();
    await host.stop();
    close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a key that a channel repeats in its error is masked in the files and in the answer to a test', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  const server = http.createServer((req, res) => { res.writeHead(401); res.end(`no application with token ${req.headers['x-gotify-key']}`); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = createEngineHost({ dir, stateRoot: root });
  try {
    host.start();
    await host.set('secrets', { list: [['channelkey-0123456789', 'Phone token']] });
    const answer = await host.call('testChannel', { channel: { id: 'c1', name: 'Phone', type: 'gotify', url: `http://127.0.0.1:${server.address().port}`, token: 'channelkey-0123456789' } });
    assert.equal(answer.error, 'HTTP 401 · no application with token [secret: Phone token]');
    await host.stop();
    const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('');
    assert.ok(stored.includes('no application with token'));
    assert.equal(stored.includes('channelkey'), false);
  } finally {
    await host.stop();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a group of one and a service with one task are worded in the singular', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
  try {
    host.start();
    const group = (id, members) => ({ ...pushMonitor, id, name: id, type: 'group', group: { members, mode: 'any' } });
    await host.set('definitions', { definitions: { monitors: [pushMonitor, group('one', ['router']), group('two', ['router', 'one'])] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    const target = async id => (await host.call('monitor', { id, scopes: null })).monitor.target;
    assert.deepEqual([await target('one'), await target('two')], ['1 monitor', '2 monitors']);
  } finally {
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  }
  const service = Replicas => ({ containers: async () => [], services: async () => [{ Spec: { Name: 'web', Mode: { Replicated: { Replicas } } } }], tasks: async () => [] });
  const text = async count => (await checkContainer(service(count), { container: 'web' })).message;
  assert.deepEqual([await text(1), await text(2)], ['0 of 1 task running', '0 of 2 tasks running']);
});

test('the settings name UTC when the server\'s time zone has no name', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  mkdirSync(join(root, 'config'));
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; rmSync(root, { recursive: true, force: true }); });
  const studio = createObservability({ stateRoot: root, configRoot: join(root, 'config'), signIn: true, listDashboards: async () => [] });
  const zone = async () => { let answer; await studio.handleApi({ method: 'GET', url: '/studio/api/ops/config', headers: {} }, {}, '/studio/api/ops/config', { current: { user: { role: 'admin', username: 'a', id: 'u' } }, json: (_, status, value) => { answer = value; }, readBody: async () => ({}), manifest: { dashboards: [] } }); return answer.timeZone; };
  process.env.TZ = '';
  assert.equal(await zone(), 'UTC');
  process.env.TZ = 'Pacific/Kiritimati';
  assert.equal(await zone(), 'Pacific/Kiritimati');
});

const filesText = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath, item.name), 'latin1')).join('');

test('lines logged while the engine starts or restarts are stored with the saved keys masked', async t => {
  const key = 'startkey-0123456789';
  await t.test('a first start', async () => {
    const root = mkdtempSync(join(tmpdir(), 'engine-'));
    mkdirSync(join(root, 'config'));
    const studio = createObservability({ stateRoot: root, configRoot: join(root, 'config'), signIn: true, listDashboards: async () => { await wait(150); return [{ id: 'default', name: 'Home', slug: 'home' }]; }, connectionsOf: async () => [{ name: 'Plex', secrets: { key } }] });
    try {
      let starting = true;
      const started = studio.start().then(() => { starting = false; });
      let lines = 0;
      while (starting) { studio.log({ source_type: 'studio', message: `line ${lines++} refused ${key}` }); await wait(5); }
      await started;
      await studio.stop();
      const stored = filesText(join(root, 'observability'));
      assert.ok(stored.includes('line 0 refused [secret: Plex key]'));
      assert.ok(stored.includes(`line ${lines - 1} refused [secret: Plex key]`));
      assert.equal(stored.includes(key), false);
    } finally {
      await studio.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
  await t.test('a restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'engine-'));
    const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
    try {
      host.start();
      await host.set('definitions', { definitions: {}, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
      await host.set('secrets', { list: [[key, 'Plex key']] });
      await host.call('stop');
      let lines = 0;
      for (const end = Date.now() + 3000; Date.now() < end; await wait(5)) host.cast('log', { source_type: 'renderer', message: `line ${lines++} refused ${key}` });
      await host.stop();
      const stored = filesText(join(root, 'observability'));
      assert.ok(stored.includes(`line ${lines - 1} refused [secret: Plex key]`));
      assert.equal(stored.includes(key), false);
    } finally {
      await host.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
  await t.test('a new engine has the keys before the monitors and syslog that use them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'engine-'));
    const entry = join(root, 'order.mjs');
    writeFileSync(entry, "import { parentPort } from 'node:worker_threads'; const calls = []; parentPort.on('message', ({ id, call, params }) => { calls.push(call); parentPort.postMessage({ reply: id, result: calls }); });");
    const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'test engine' });
    try {
      await host.set('secrets', { list: [] });
      await host.set('definitions', {});
      await host.set('secrets', { list: [[key, 'Plex key']] });
      host.start();
      assert.deepEqual(await host.call('health'), ['secrets', 'definitions', 'health']);
    } finally {
      host.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test('log alerts and certificate warnings are sent once when nothing about them can be saved', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const file = name => join(root, name);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '5', '-keyout', file('key.pem'), '-out', file('cert.pem'), '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  const cert = readFileSync(file('cert.pem'), 'utf8');
  const secure = https.createServer({ key: readFileSync(file('key.pem')), cert }, (req, res) => res.end('ok'));
  await new Promise(resolve => secure.listen(0, '127.0.0.1', resolve));
  const entry = file('fast.mjs');
  writeFileSync(entry, `const real = setInterval; globalThis.setInterval = (fn, ms) => real(fn, ms === 60000 ? 100 : ms); await import(${JSON.stringify(new URL('./engine.mjs', import.meta.url).href)});`);
  const full = (table, name = table) => `CREATE TRIGGER full_${name} BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;`;
  try {
    for (const [name, tables] of [['the time', ['alert_state']], ['the response time', ['metric_point']], ['the check', ['alert_state', 'metric_point', 'check_result']]]) {
      await t.test(name, async () => {
        const dir = mkdtempSync(join(root, 'history-'));
        const db = openMain(dir);
        db.exec(tables.map(table => full(table)).join('\n'));
        const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir, stateRoot: root } });
        const { received, close, channel } = await hook();
        try {
          host.start();
          await host.set('ca', { pem: [cert] });
          const alert = id => ({ id, name: id, query: 'refused', threshold: 1, minutes: 5, quietMinutes: 30, channels: ['c1'] });
          await host.set('definitions', { definitions: { alerts: [alert('First'), alert('Second')], channels: [channel], monitors: [{ ...pushMonitor, id: 'vault', name: 'Vault', type: 'tls', push: undefined, timeout: 5, notify: { channels: ['c1'] }, tls: { host: '127.0.0.1', port: secure.address().port, warnDays: 14 } }] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
          host.cast('log', { source_type: 'renderer', severity: 3, message: 'Plex: connection refused' });
          await host.call('checkNow', { id: 'vault', scopes: null });
          await until(() => received.length >= 3);
          await host.call('checkNow', { id: 'vault', scopes: null });
          await wait(1500);
          assert.deepEqual(received.map(item => item.title).sort(), ['Log alert: First', 'Log alert: Second', 'Vault: certificate expires soon']);
        } finally {
          db.close();
          await host.stop();
          close();
        }
      });
    }
  } finally {
    secure.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a saved key that lies across the cut of a push message, an intake event or a syslog line leaves no part behind', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  mkdirSync(join(root, 'config'));
  const key = 'savedkey-0123456789-abcdefghij';
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  writeFileSync(join(root, 'observability.json'), JSON.stringify({ version: 1, settings: { syslog: { enabled: true, port, udp: true, tcp: false } },
    monitors: [{ ...pushMonitor, push: { tokenHash: hashToken('push-token-0123456789'), period: 3600, grace: 300 }, notify: { channels: [] } }],
    sources: [{ id: 's1', name: 'Router', kind: 'syslog', scope: 'default', resource: '', address: '127.0.0.1' }, { id: 's2', name: 'App', kind: 'https', scope: 'default', resource: '', tokenHash: hashToken('intake-token-0123456789') }] }));
  const studio = createObservability({ stateRoot: root, configRoot: join(root, 'config'), signIn: true, listDashboards: async () => [{ id: 'default', name: 'Home', slug: 'home' }], connectionsOf: async () => [{ name: 'Plex', secrets: { key } }] });
  const udp = dgram.createSocket('udp4');
  try {
    await studio.start();
    await wait(300);
    const post = async (path, body, headers = {}) => { let answer; await studio.handlePublic({ method: 'POST', url: path, headers }, {}, path, { json: (_, status) => { answer = status; }, readBody: async () => body, clientIp: () => '192.0.2.9' }); return answer; };
    const line = (start, cut) => `${start} ${'x'.repeat(cut - start.length - 27)} ${key} tail`;
    const long = (start, cut) => line(`${start} password=${'p'.repeat(9000)}`, cut);
    const events = [{ message: line('INTAKE', 8192) }, { message: long('SHORTENED', 16384) }, { message: 'RESOURCE', resource: line('r', 120) }, { message: 'NAMES', event_type: key, fields: { [key]: 1, [`x-${key}`]: 2, code: 3 } }];
    assert.equal(await post('/studio/ingest/logs', { events }, { authorization: 'Bearer intake-token-0123456789' }), 202);
    assert.equal(await post('/studio/push/push-token-0123456789', { msg: line('PUSHED', 1000) }), 200);
    await studio.handlePublic({ method: 'GET', url: `/studio/push/push-token-0123456789?msg=${encodeURIComponent(line('ASKED', 1000))}`, headers: {} }, {}, '/studio/push/push-token-0123456789', { json: (_, status) => assert.equal(status, 200) });
    await new Promise(resolve => udp.send(`<34>1 - h a - - - ${line('SYSLOG', 8192 - 18)}`, port, '127.0.0.1', resolve));
    await wait(300);
    await studio.stop();
    const logs = join(root, 'observability', 'logs');
    const db = openDatabase(join(logs, readdirSync(logs).find(name => name.endsWith('.db'))), { readOnly: true });
    try {
      const rows = db.all('SELECT message, resource, event_type, fields FROM event');
      const of = start => rows.find(row => row.message.startsWith(start));
      for (const [start, most] of [['INTAKE', 8192], ['SHORTENED', 8192], ['PUSHED', 1000], ['ASKED', 1000], ['SYSLOG', 8192]]) assert.ok(of(start).message.length <= most, start);
      assert.match(of('RESOURCE').resource, /^r x+ \[secret: Plex key\]/);
      assert.ok(of('RESOURCE').resource.length <= 120);
      assert.deepEqual([of('NAMES').event_type, JSON.parse(of('NAMES').fields)], ['log', { code: 3, sender: '192.0.2.9' }]);
      for (const row of rows) assert.doesNotMatch(JSON.stringify(row), /savedkey/, row.message.slice(0, 10));
    } finally { db.close(); }
  } finally {
    udp.close();
    await studio.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a long container line is handed over whole, to be masked before it is cut', async () => {
  const line = `${'x'.repeat(16380)} savedkey-0123456789`;
  const server = http.createServer((req, res) => {
    const text = Buffer.from(`2026-11-06T10:00:00.000Z ${line}\n`);
    const head = Buffer.alloc(8);
    head[0] = 1; head.writeUInt32BE(text.length, 4);
    res.end(Buffer.concat([head, text]));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const got = await new Promise((resolve, reject) => { createDockerClient({ host: '127.0.0.1', port: server.address().port }).logs('c', resolve).catch(reject); });
    assert.equal(got.line, line);
  } finally { server.close(); }
});

test('the answer to a test of a DNS monitor is masked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
  const text = 'txtkey-0123456789';
  const dns = dgram.createSocket('udp4');
  dns.on('message', (query, from) => {
    const end = query.indexOf(0, 12) + 5;
    const head = Buffer.from(query.subarray(0, 12));
    head.writeUInt16BE(0x8180, 2); head.writeUInt16BE(1, 6); head.writeUInt16BE(0, 8); head.writeUInt16BE(0, 10);
    const record = Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60, 0, text.length + 1, text.length]);
    dns.send(Buffer.concat([head, query.subarray(12, end), record, Buffer.from(text)]), from.port, from.address);
  });
  await new Promise(resolve => dns.bind(0, '127.0.0.1', resolve));
  try {
    host.start();
    await host.set('secrets', { list: [[text, 'DNS key']] });
    const result = await host.call('test', { monitor: { id: 'd', name: 'd', scope: 'default', type: 'dns', timeout: 5, dns: { name: 'example.com', recordType: 'TXT', resolver: `127.0.0.1:${dns.address().port}`, expect: 'other' } } });
    assert.equal(result.message, 'Answer was [secret: DNS key]');
    assert.deepEqual(result.answer, ['[secret: DNS key]']);
  } finally {
    dns.close();
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('removing a person also clears the details of a sign-in that was not written yet', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root, signIn: true });
  try {
    host.start();
    await host.call('health');
    const signedIn = (user_id, username) => ({ source_type: 'audit', source_id: 'sign-in', category: 'security', severity: 5, event_type: 'auth.signed-in', actor: username, message: `${username}: signed in`, fields: { ip: '192.0.2.4', user_id, username } });
    host.cast('log', [signedIn('u1', 'carol'), signedIn('u2', 'robin')]);
    await host.call('forgetUser', { userId: 'u1', names: ['carol'] });
    host.cast('log', [signedIn('u3', 'sam')]);
    await host.call('forgetUser', { userId: 'u3' });
    await host.stop();
    const db = openDatabase(join(root, 'observability', 'main.db'), { readOnly: true });
    try {
      assert.deepEqual(db.all('SELECT user_id, ip, username FROM personal ORDER BY user_id').map(row => ({ ...row })), [{ user_id: 'u1', ip: null, username: null }, { user_id: 'u2', ip: '192.0.2.4', username: 'robin' }, { user_id: 'u3', ip: null, username: null }]);
    } finally { db.close(); }
  } finally { await host.stop(); rmSync(root, { recursive: true, force: true }); }
});

const engineWith = (root, before) => {
  const entry = join(root, 'changed.mjs');
  writeFileSync(entry, `${before}\nawait import(${JSON.stringify(new URL('./engine.mjs', import.meta.url).href)});`);
  return createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir: join(root, 'observability'), stateRoot: root, signIn: true } });
};

for (const [name, prepare, reason] of [
  ['a history folder that can\'t be used', root => { writeFileSync(join(root, 'observability'), 'a file'); return createEngineHost({ dir: join(root, 'observability'), stateRoot: root }); }, /can't be used \(EEXIST\)/],
  ['a runtime without full-text search', root => engineWith(root, "import { createRequire } from 'node:module'; const sqlite = createRequire(import.meta.url)('node:sqlite'); const { prototype } = sqlite.Database ?? sqlite.DatabaseSync; const { exec } = prototype; prototype.exec = function (sql) { if (/fts5/.test(sql)) throw new Error('no such module: fts5'); return exec.call(this, sql); };"), /can't be used \(OBSERVABILITY_FTS5_MISSING\)/],
]) test(`${name} pauses history with a reason, and monitoring goes on`, async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = prepare(root);
  t.after(async () => { await host.stop(); server.close(); rmSync(root, { recursive: true, force: true }); });
  host.start();
  const health = await host.call('health');
  assert.deepEqual([health.status, health.storage], ['degraded', 'unavailable']);
  assert.match(health.reason, reason);
  await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: [] } }, { ...pushMonitor, id: 'web', type: 'http', push: undefined, timeout: 5, notify: { channels: [] }, http: { url: `http://127.0.0.1:${server.address().port}/` } }] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
  await host.call('checkNow', { id: 'web', scopes: null });
  await host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'down' });
  const state = async id => (await host.call('monitor', { id, scopes: null })).monitor.state;
  assert.ok(await until(async () => (await state('web')) === 'up'));
  assert.equal(await state('router'), 'down');
});

test('a chatty container\'s place in its log is saved now and then and once at the end, not for every line', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  mkdirSync(dir);
  const db = openMain(dir);
  db.exec('CREATE TABLE saved (since INTEGER); CREATE TRIGGER saves AFTER INSERT ON docker_cursor BEGIN INSERT INTO saved VALUES (new.since); END');
  const first = Date.parse('2026-11-06T10:00:00.000Z');
  let stream;
  const server = http.createServer((req, res) => {
    if (req.url.includes('/containers/json')) return res.end(JSON.stringify([{ Id: 'c1', Names: ['/plex'], Labels: { tty: '1' } }]));
    if (req.url.includes('/logs')) { stream = res; res.write(Array.from({ length: 300 }, (_, i) => `${new Date(first + i).toISOString()} line ${i}\n`).join('')); return; }
    if (req.url.includes('/events')) return res.write('\n');
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = createEngineHost({ dir, stateRoot: root });
  t.after(async () => { db.close(); server.closeAllConnections(); server.close(); await host.stop(); rmSync(root, { recursive: true, force: true }); });
  host.start();
  await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, id: 'plex', type: 'docker', push: undefined, notify: { channels: [] }, docker: { server: 'local', container: 'plex', collectLogs: true } }] }, dashboards: [{ id: 'default', name: 'Home' }], docker: { plex: { host: '127.0.0.1', port: server.address().port } } });
  assert.ok(await until(async () => { const { queued, written } = (await host.call('storage')).ingest; return queued + written > 300; }));
  const saved = () => db.all('SELECT since FROM saved ORDER BY rowid').map(row => row.since - first);
  assert.deepEqual(saved(), [0]);
  stream.end();
  assert.ok(await until(() => saved().length > 1));
  assert.deepEqual(saved(), [0, 299]);
});

test('a syslog sender added while the listener runs is heard at once', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root, signIn: true });
  const client = dgram.createSocket('udp4');
  t.after(async () => { client.close(); await host.stop(); rmSync(root, { recursive: true, force: true }); });
  host.start();
  const source = (id, address) => ({ id, name: id, kind: 'syslog', scope: 'default', address });
  const define = sources => host.set('definitions', { definitions: { settings: { batchSeconds: 1, logDays: 14, auditDays: 90, budgetMB: 1024, metricDays: 30, syslog: { enabled: true, port, udp: true, tcp: false } }, monitors: [], sources }, dashboards: [], docker: {} });
  const send = () => new Promise(resolve => client.send('<11>1 - host app - - - hello', port, '127.0.0.1', resolve));
  await define([source('other', '192.0.2.1')]);
  assert.ok(await until(async () => { await send(); return (await host.call('storage')).unknownSyslogSenders; }));
  const count = async () => { const { queued, written } = (await host.call('storage')).ingest; return queued + written; };
  const before = await count();
  await define([source('other', '192.0.2.1'), source('router', '127.0.0.1')]);
  await send();
  assert.ok(await until(async () => (await count()) > before));
});

test('a syslog message too large to keep is counted under Not kept', async t => {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const root = temporary(t);
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root, signIn: true });
  const client = dgram.createSocket('udp4');
  t.after(async () => { client.close(); await host.stop(); });
  host.start();
  await host.set('definitions', { definitions: { settings: { batchSeconds: 1, logDays: 14, auditDays: 90, budgetMB: 1024, metricDays: 30, syslog: { enabled: true, port, udp: true, tcp: false } }, monitors: [], sources: [{ id: 's1', name: 'Router', kind: 'syslog', scope: 'default', address: '127.0.0.1' }] }, dashboards: home, docker: {} });
  const send = text => new Promise(resolve => client.send(text, port, '127.0.0.1', resolve));
  const count = async () => { const { queued, written } = (await host.call('storage')).ingest; return queued + written; };
  assert.ok(await until(async () => { await send('<11>1 - host app - - - hello'); return (await count()) > 0; }));
  await send(`<11>1 - host app - - - ${'x'.repeat(20000)}`);
  assert.ok(await until(async () => (await host.call('health')).dropped === 1));
});

test('"Syslog can\'t listen" leaves Overview once syslog is switched off or has no sender left', async t => {
  const busy = dgram.createSocket('udp4');
  await new Promise(resolve => busy.bind(0, '0.0.0.0', resolve));
  const { port } = busy.address();
  t.after(() => busy.close());
  for (const [name, off] of [['switched off', { enabled: false, sources: true }], ['no sender left', { enabled: true, sources: false }]]) await t.test(name, async t => {
    const root = temporary(t);
    const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root, signIn: true });
    t.after(() => host.stop());
    host.start();
    const define = ({ enabled, sources }) => host.set('definitions', { definitions: { settings: { batchSeconds: 1, logDays: 14, auditDays: 90, budgetMB: 1024, metricDays: 30, syslog: { enabled, port, udp: true, tcp: false } }, monitors: [], sources: sources ? [{ id: 's1', name: 'Router', kind: 'syslog', scope: 'default', address: '127.0.0.1' }] : [] }, dashboards: home, docker: {} });
    const syslogNotes = async () => (await host.call('overview', { scopes: null, admin: true })).attention.filter(item => item.kind === 'syslog');
    await define({ enabled: true, sources: true });
    assert.ok(await until(async () => (await syslogNotes()).length));
    await define(off);
    assert.deepEqual(await syslogNotes(), []);
    assert.equal((await host.call('health')).status, 'ok');
  });
});

test('the address and name of a sign-in are deleted after 30 days', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  mkdirSync(join(root, 'observability'));
  const db = openMain(join(root, 'observability'));
  const day = 86400e3;
  for (const [id, age] of [['old', 31], ['recent', 29]]) db.run('INSERT INTO personal (id, ts, user_id, ip, username) VALUES (?, ?, ?, ?, ?)', id, Date.now() - age * day, 'u1', '192.0.2.4', 'robin');
  const host = engineWith(root, 'const real = setTimeout; globalThis.setTimeout = (fn, ms, ...args) => real(fn, ms === 60000 ? 50 : ms, ...args);');
  t.after(async () => { db.close(); await host.stop(); rmSync(root, { recursive: true, force: true }); });
  host.start();
  await host.call('health');
  await until(() => db.get('SELECT COUNT(*) AS n FROM personal').n < 2);
  assert.deepEqual(db.all('SELECT id FROM personal').map(row => row.id), ['recent']);
});

test('a card whose check is paused, or given a channel, follows that without its dashboard being read again', async t => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  let answer = 500;
  const server = http.createServer((req, res) => { res.writeHead(answer); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
  const { received, close, channel } = await hook();
  t.after(async () => { await host.stop(); server.close(); close(); rmSync(root, { recursive: true, force: true }); });
  host.start();
  const id = 'card:default:p1';
  const define = overrides => host.set('definitions', { definitions: { overrides, channels: [channel] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
  const state = async () => (await host.call('monitor', { id, scopes: null })).monitor.state;
  await define({});
  await host.set('bound', { dashboardId: 'default', monitors: [{ ...pushMonitor, id, card: true, panel: 'p1', type: 'http', push: undefined, timeout: 5, paused: false, notify: { channels: [] }, http: { url: `http://127.0.0.1:${server.address().port}/`, card: true } }] }, 'bound:default');
  await host.call('checkNow', { id, scopes: null });
  assert.ok(await until(async () => (await state()) === 'down'));
  await define({ [id]: { paused: true, notify: { channels: [] } } });
  assert.ok(await until(async () => (await state()) === 'paused'));
  await define({});
  assert.ok(await until(async () => (await state()) === 'down'));
  const checked = async wanted => { answer = wanted === 'up' ? 200 : 500; await host.call('checkNow', { id, scopes: null }); return until(async () => (await state()) === wanted); };
  assert.ok(await checked('up'));
  assert.ok(await checked('down'));
  await wait(200);
  assert.deepEqual(received, [], 'nothing is sent before the card has a channel');
  await define({ [id]: { paused: false, notify: { channels: ['c1'] } } });
  assert.ok(await checked('up'));
  assert.ok(await checked('down'));
  assert.ok(await until(() => received.some(item => item.title === 'Router is down')));
});

test('events are written as often as "Write every" says, also when it changes while Studio runs', async t => {
  const root = temporary(t);
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
  t.after(() => host.stop());
  host.start();
  const define = batchSeconds => host.set('definitions', { definitions: { settings: { batchSeconds, logDays: 14, auditDays: 90, budgetMB: 1024, metricDays: 30 } }, dashboards: home, docker: {} });
  const written = async () => (await host.call('storage')).ingest.written;
  await define(30);
  const before = await written();
  host.cast('log', { message: 'waits its turn' });
  await wait(3000);
  assert.equal(await written(), before, 'not written after three seconds');
  await define(1);
  assert.ok(await until(async () => (await written()) > before));
  for (const stored of [0, -5, 'fast', 2.5, 31, 3000000]) {
    await define(30);
    host.cast('log', { message: `waits with ${stored}` });
    const held = await written();
    await define(stored);
    await wait(600);
    assert.equal(await written(), held, `${stored}: not written at once`);
    assert.ok(await until(async () => (await written()) > held), `${stored}: written after two seconds`);
  }
});

const enginePath = JSON.stringify(new URL('./engine.mjs', import.meta.url).href);
const scripted = (root, run, before = '') => {
  const entry = join(root, 'scripted.mjs');
  writeFileSync(entry, `import { parentPort } from 'node:worker_threads';
    import fs from 'node:fs';
    const minutely = [], real = setInterval;
    let clock = Date.now();
    Date.now = () => clock;
    globalThis.setInterval = (fn, ms) => (ms === 60000 ? minutely.push(fn) : real(fn, ms));
    const pass = ms => { clock += ms; };
    const minute = () => minutely.forEach(fn => fn());
    const say = (cast, params) => parentPort.emit('message', { cast, params });
    const line = (message = 'Plex: connection refused') => say('log', { source_type: 'renderer', severity: 3, message });
    const rest = ms => new Promise(resolve => setTimeout(resolve, ms));
    ${before}
    await import(${enginePath});
    parentPort.on('message', async message => { if (message.call === 'definitions') { await rest(50); await (${run})({ pass, minute, say, line, rest }); fs.writeFileSync(${JSON.stringify(join(root, 'done'))}, ''); } });`);
  const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir: join(root, 'observability'), stateRoot: root } });
  return { host, done: () => until(() => existsSync(join(root, 'done'))) };
};
const temporary = t => { const root = mkdtempSync(join(tmpdir(), 'engine-')); t.after(() => rmSync(root, { recursive: true, force: true })); return root; };
const home = [{ id: 'default', name: 'Home' }];
const logAlert = (minutes, threshold) => ({ id: `a${minutes}`, name: `${minutes} min`, query: 'refused', threshold, minutes, quietMinutes: 60, channels: ['c1'] });

for (const [name, alerts, run, real] of [
  ['a line that repeats steadily fires a 1-minute and a 4-minute alert', [logAlert(1, 5), logAlert(4, 20)], ({ pass, minute, line }) => { for (let i = 1; i <= 90; i++) { line(); pass(10000); if (i % 6 === 1) minute(); } }, { '1 min': 7, '4 min': 25 }],
  ['a short burst split over two checks fires, once', [logAlert(1, 5)], ({ pass, minute, line }) => { minute(); pass(50000); for (let i = 0; i < 3; i++) line(); pass(10000); minute(); pass(5000); line(); line(); pass(55000); minute(); pass(60000); minute(); }, { '1 min': 5 }],
  ['lines too far apart for the window do not fire', [logAlert(1, 5)], ({ pass, minute, line }) => { minute(); for (let i = 0; i < 40; i++) { line(); pass(20000); if (i % 3 === 0) minute(); } }, {}],
]) test(name, async t => {
  const root = temporary(t);
  const { host, done } = scripted(root, run);
  const { received, close, channel } = await hook();
  t.after(async () => { await host.stop(); close(); });
  host.start();
  await host.set('definitions', { definitions: { alerts, channels: [channel] }, dashboards: home, docker: {} });
  assert.ok(await done());
  await wait(200);
  assert.deepEqual(received.map(item => item.title).sort(), Object.keys(real).map(alert => `Log alert: ${alert}`));
  for (const { title, message, count } of received) {
    const window = title.slice('Log alert: '.length);
    assert.ok(count <= real[window], `${count} counted of ${real[window]}`);
    assert.match(message, new RegExp(`^${count} events matched “refused” within ${parseInt(window)} minutes?\\.$`));
  }
});

test('a log alert finds a dashboard by its name as well as by its id', async t => {
  const root = temporary(t);
  const host = engineWith(root, 'const real = setInterval; globalThis.setInterval = (fn, ms) => real(fn, ms === 60000 ? 100 : ms);');
  const { received, close, channel } = await hook();
  t.after(async () => { await host.stop(); close(); });
  host.start();
  const lab = '11111111-1111-4111-8111-111111111111';
  const twin = '22222222-2222-4222-8222-222222222222';
  const alert = (id, query, threshold = 1) => ({ id, name: id, query, threshold, minutes: 5, quietMinutes: 30, channels: ['c1'] });
  await host.set('definitions', { definitions: { alerts: [alert('By name', 'refused dashboard:lab'), alert('Quoted', 'refused dashboard:"Lab"'), alert('By id', `refused dashboard:${lab}`), alert('Other', 'refused dashboard:Home'), alert('Both', 'refused dashboard:Lab', 2), alert('One', `refused dashboard:${lab}`, 2)], channels: [channel] }, dashboards: [...home, { id: lab, name: 'Lab' }, { id: twin, name: 'Lab' }], docker: {} });
  host.cast('log', { source_type: 'renderer', scope: lab, severity: 3, message: 'Plex: connection refused' });
  host.cast('log', { source_type: 'renderer', scope: twin, severity: 3, message: 'Sonarr: connection refused' });
  await until(() => received.length >= 4);
  await wait(500);
  assert.deepEqual(received.map(item => item.title).sort(), ['Log alert: Both', 'Log alert: By id', 'Log alert: By name', 'Log alert: Quoted']);
});

test('an alert whose dashboard was renamed is listed under Needs attention', async t => {
  const root = temporary(t);
  const host = engineWith(root, '');
  t.after(() => host.stop());
  host.start();
  const lab = '11111111-1111-4111-8111-111111111111';
  const alert = (id, query) => ({ id, name: id, query, threshold: 1, minutes: 5, quietMinutes: 30, channels: ['c1'] });
  const channel = { id: 'c1', name: 'Hook', type: 'webhook', url: 'https://hooks.example.test/x' };
  const named = async (alerts, dashboards) => {
    await host.set('definitions', { definitions: { alerts, channels: [channel] }, dashboards, docker: {} });
    const { attention } = await host.call('overview', { scopes: null, admin: true });
    return attention.filter(item => item.kind === 'alert').map(item => [item.name, item.text]);
  };
  const alerts = [alert('By name', 'refused dashboard:Lab'), alert('By id', `refused dashboard:${lab}`), alert('Studio', 'refused dashboard:studio'), alert('Plain', 'refused')];
  assert.deepEqual(await named(alerts, [...home, { id: lab, name: 'Lab' }]), []);
  assert.deepEqual(await named(alerts, [...home, { id: lab, name: 'Workshop' }]), [['By name', 'Its search names a dashboard that no longer exists']]);
  assert.deepEqual((await host.call('overview', { scopes: null, admin: false })).attention.filter(item => item.kind === 'alert'), [], 'only administrators see it');
  assert.deepEqual(await named([alert('By name', 'refused dashboard:Workshop'), ...alerts.slice(1)], [...home, { id: lab, name: 'Workshop' }]), [], 'gone once the search is corrected');
  assert.deepEqual(await named(alerts, home), [['By name', 'Its search names a dashboard that no longer exists'], ['By id', 'Its search names a dashboard that no longer exists']], 'and when the dashboard is deleted');
});

test('the incident timeline names a channel the notice could not be sent to, once its tries are over', async t => {
  const root = temporary(t);
  const host = engineWith(root, 'const real = setTimeout; globalThis.setTimeout = (fn, ms, ...args) => real(fn, [5000, 30000, 120000].includes(ms) ? 20 : ms, ...args);');
  const { received, close, channel } = await hook();
  const closed = net.createServer();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const dead = { id: 'c2', name: 'Dead hook', type: 'webhook', url: `http://127.0.0.1:${closed.address().port}/` };
  await new Promise(resolve => closed.close(resolve));
  t.after(async () => { await host.stop(); close(); });
  host.start();
  await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: ['c1', 'c2'] } }], channels: [channel, dead] }, dashboards: home, docker: {} });
  await host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'down' });
  const timeline = async () => {
    const { incidents } = await host.call('incidents', { scopes: null });
    return incidents.length ? (await host.call('incident', { id: incidents[0].id, scopes: null })).timeline.map(item => item.text) : [];
  };
  assert.ok(await until(async () => (await timeline()).length >= 3), String(await timeline()));
  await wait(300);
  assert.equal(received.length, 1);
  assert.deepEqual((await timeline()).filter(text => /notice/.test(text)).sort(), ['Down notice could not be sent to Dead hook', 'Down notice sent to Hook']);
});

const refuseIncidents = db => db.exec("CREATE TRIGGER full BEFORE INSERT ON incident BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");

test('an outage that can\'t be saved is reminded about, and its recovery reaches the timeline once it is saved', async t => {
  const root = temporary(t), dir = join(root, 'observability');
  mkdirSync(dir);
  const db = openMain(dir);
  db.run("INSERT INTO incident (id, monitor_id, scope, name, opened, closed) VALUES ('earlier', 'router', 'default', 'Router', 1, 2)");
  refuseIncidents(db);
  const signal = value => `say('push', { tokenHash: '${pushMonitor.push.tokenHash}', signal: '${value}' });`;
  const { host, done } = scripted(root, `async ({ pass, minute, say, rest }) => { ${signal('down')} for (let i = 0; i < 25; i++) { pass(60000); minute(); } ${signal('up')} minute(); }`);
  const { received, close, channel } = await hook();
  t.after(async () => { db.close(); await host.stop(); close(); });
  host.start();
  await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: ['c1'], resendMinutes: 10 } }], channels: [channel] }, dashboards: home, docker: {} });
  assert.ok(await done());
  assert.ok(await until(() => received.length >= 4));
  await wait(200);
  assert.deepEqual(received.map(item => item.title).sort(), ['Router is down', 'Router is still down', 'Router is still down', 'Router is up again']);
  assert.match(received.find(item => item.title === 'Router is up again').message, /^Down for 25 minutes\n/);
  db.exec('DROP TRIGGER full');
  const events = () => db.all("SELECT text FROM incident_event WHERE incident_id != 'earlier' ORDER BY ts, seq").map(row => row.text);
  assert.ok(await until(() => events().length >= 4));
  assert.deepEqual(events(), ['Down · The job reported a failure', 'Down notice sent to Hook', 'Up again', 'Recovery notice sent to Hook']);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM incident_event WHERE incident_id = 'earlier'").n, 0);
});

test('a monitor reported down that recovers in a maintenance window is reported up when the window ends, also after a restart', async t => {
  const window = (start, end) => ({ id: 'w', name: 'Update', kind: 'once', scope: 'default', monitors: ['web'], tags: [], start, end });
  let answer = 500;
  const web = http.createServer((req, res) => { res.writeHead(answer); res.end(); });
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
  t.after(() => web.close());
  for (const { name, during, titles } of [
    { name: 'up at the end', during: 200, titles: ['Web is down', 'Web is up again'] },
    { name: 'still down at the end', during: 500, titles: ['Web is down', 'Web is down'] },
    { name: 'never reported', during: 200, titles: [] },
  ]) await t.test(name, async t => {
    const root = temporary(t), dir = join(root, 'observability');
    const { received, close, channel } = await hook();
    let host = createEngineHost({ dir, stateRoot: root });
    t.after(async () => { await host.stop(); close(); });
    const monitor = { ...pushMonitor, id: 'web', name: 'Web', type: 'http', push: undefined, timeout: 5, notify: { channels: ['c1'], down: name !== 'never reported' }, http: { url: `http://127.0.0.1:${web.address().port}/` } };
    const set = maintenance => host.set('definitions', { definitions: { monitors: [monitor], channels: [channel], maintenance }, dashboards: home, docker: {} });
    const state = wanted => until(async () => { await host.call('checkNow', { id: 'web', scopes: null }); return (await host.call('monitor', { id: 'web', scopes: null })).monitor.state === wanted; });
    answer = 500;
    host.start();
    await set([]);
    assert.ok(await state('down'));
    await wait(200);
    await set([window(Date.now() - 1000, Date.now() + 3600e3)]);
    assert.ok(await state('maintenance'));
    answer = during;
    await host.stop();
    host = createEngineHost({ dir, stateRoot: root });
    host.start();
    await set([window(Date.now() - 1000, Date.now() + 3600e3)]);
    assert.ok(await state('maintenance'));
    await wait(300);
    assert.equal(received.length, titles.length ? 1 : 0, 'nothing is sent during the window');
    await set([]);
    assert.ok(await state(during === 200 ? 'up' : 'down'));
    await wait(300);
    assert.deepEqual(received.map(item => item.title), titles);
    if (titles[1] !== 'Web is up again') return;
    assert.doesNotMatch(received[1].message, /Down for/);
    const { incidents } = await host.call('incidents', { scopes: null });
    const { timeline } = await host.call('incident', { id: incidents[0].id, scopes: null });
    assert.equal(timeline.at(-1).text, 'Recovery notice sent to Hook');
    await set([window(Date.now() - 1000, Date.now() + 3600e3)]);
    assert.ok(await state('maintenance'));
    await set([]);
    assert.ok(await state('up'));
    await wait(300);
    assert.equal(received.length, 2, 'a later window sends nothing about it');
  });
});

test('monitoring emails carry the name and accent the definitions bring, not the name the engine started with', async t => {
  const root = temporary(t), dir = join(root, 'observability');
  const sent = join(root, 'sent.jsonl');
  const entry = join(root, 'mail.mjs');
  writeFileSync(entry, `import { appendFileSync } from 'node:fs'; import nodemailer from ${JSON.stringify(import.meta.resolve('nodemailer'))}; nodemailer.createTransport = () => ({ sendMail: async mail => { appendFileSync(${JSON.stringify(sent)}, JSON.stringify(mail) + '\\n'); } }); await import(${enginePath});`);
  const smtp = { host: '127.0.0.1', port: 1, secure: true, from: { name: null, address: 'studio@example.test' } };
  const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir, stateRoot: root, smtp, siteName: 'Family Hub', publicOrigin: 'https://studio.example.test' } });
  t.after(() => host.stop());
  host.start();
  const channel = { id: 'm', name: 'Mail', type: 'email', to: 'ops@example.test' };
  const monitor = { ...pushMonitor, notify: { channels: ['m'] } };
  const mails = () => (existsSync(sent) ? readFileSync(sent, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []);
  const seen = [];
  for (const [siteName, accent, signal] of [['The Smiths', undefined, 'down'], ['Garden Hub', '#2a6f4e', 'up']]) {
    await host.set('definitions', { definitions: { monitors: [monitor], channels: [channel] }, dashboards: home, docker: {}, siteName, accent });
    await host.call('push', { tokenHash: monitor.push.tokenHash, signal });
    assert.ok(await until(() => mails().length > seen.length));
    const mail = mails().at(-1);
    seen.push([mail.from.name, mail.subject, mail.html.match(/border-radius:10px;background:(#[0-9a-f]{6})/)?.[1]]);
  }
  assert.deepEqual(seen, [['The Smiths', 'Router Is Down', '#b299be'], ['Garden Hub', 'Router Is Up Again', '#2a6f4e']]);
});

test('Overview names what was set aside: the history database, a log file, or both in one folder, each once', async t => {
  const event = message => ({ ...normalizeEvent({ message }, { redact: text => text }), sensitivity: 'normal' });
  const session = dir => { const storage = createStorage({ dir }); storage.streams.logs.write([event('line')]); storage.close(); };
  const history = 'The history database was damaged. Studio kept it in observability/FOLDER and started a new one. Delete that folder to clear this notice.';
  const logFile = 'A damaged log file was moved to observability/FOLDER, and a new one was started. To clear this notice, delete that folder.';
  for (const [name, damage, wanted] of [
    ['history database', ['main.db'], [history]],
    ['log file', ['logs/000001.db'], [logFile]],
    ['both', ['main.db', 'logs/000001.db'], [history, logFile]],
  ]) await t.test(name, async t => {
    const root = temporary(t), dir = join(root, 'observability');
    mkdirSync(dir);
    session(dir);
    for (const file of damage) { writeFileSync(join(dir, file), 'damaged '.repeat(1000)); session(dir); }
    const folders = readdirSync(dir).filter(item => item.startsWith('set-aside-'));
    assert.equal(folders.length, 1);
    const host = createEngineHost({ dir, stateRoot: root });
    t.after(() => host.stop());
    host.start();
    const { attention } = await host.call('overview', { scopes: null, admin: true });
    assert.deepEqual(attention.filter(item => item.kind === 'storage').map(item => item.text), wanted.map(text => text.replace('FOLDER', folders[0])));
  });
});

test('Overview says that the disk is full while nothing can be saved, and stops once it can', async t => {
  const root = temporary(t), dir = join(root, 'observability');
  mkdirSync(dir);
  const db = openMain(dir);
  db.exec("CREATE TRIGGER full BEFORE INSERT ON metric_point BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  const entry = join(root, 'fast.mjs');
  writeFileSync(entry, `const real = setInterval; globalThis.setInterval = (fn, ms) => real(fn, ms === 15000 ? 100 : ms); await import(${enginePath});`);
  const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir, stateRoot: root } });
  t.after(async () => { db.close(); await host.stop(); });
  host.start();
  const view = () => host.call('overview', { scopes: null, admin: true });
  const shown = { kind: 'storage', name: 'Studio', text: 'History and logs are paused: the disk is full. Monitoring keeps running.' };
  await until(async () => (await view()).attention.length);
  const full = await view();
  assert.deepEqual(full.attention, [shown]);
  assert.deepEqual([full.health.status, full.health.storage, full.health.reason], ['degraded', 'full', shown.text]);
  assert.equal((await host.call('overview', { scopes: null, admin: false })).attention.length, 0);
  db.exec('DROP TRIGGER full');
  assert.ok(await until(async () => (await view()).health.status === 'ok'));
  assert.deepEqual((await view()).attention, []);
});

test('lines beyond the 1,000 held while the engine starts are counted as not kept', async t => {
  const root = temporary(t);
  const host = createEngineHost({ dir: join(root, 'observability'), stateRoot: root });
  t.after(() => host.stop());
  for (let i = 0; i < 1200; i++) host.cast('log', { source_type: 'renderer', source_id: `r${i % 10}`, message: `held ${i}` });
  host.cast('log', [{ message: 'one' }, { message: 'two' }]);
  host.start();
  const dropped = async () => (await host.call('overview', { scopes: null, admin: true })).health.dropped;
  assert.ok(await until(dropped), 'something is counted');
  assert.equal(await dropped(), 202);
  await wait(2500);
  assert.equal(await dropped(), 202, 'the number stays');
});

test('a damaged history database is set aside whole, history starts fresh, and administrators see it until that copy is deleted', async t => {
  for (const [name, damage] of [
    ['not a database', file => writeFileSync(file, 'not a database at all '.repeat(500))],
    ['damaged pages', file => { const bytes = readFileSync(file); bytes.fill(0xa5, 4096 * 4, 4096 * 20); writeFileSync(file, bytes); }],
  ]) await t.test(name, async t => {
    const root = temporary(t), dir = join(root, 'observability');
    const start = async () => { const host = createEngineHost({ dir, stateRoot: root }); host.start(); await host.call('health'); return host; };
    let host = await start();
    t.after(() => host.stop());
    host.cast('log', { message: 'from before' });
    await host.stop();
    const file = join(dir, 'main.db');
    damage(file);
    writeFileSync(`${file}-wal`, 'kept too');
    const bytes = readFileSync(file);
    host = await start();
    const view = () => host.call('overview', { scopes: null, admin: true });
    const aside = readdirSync(dir).filter(item => item.startsWith('set-aside-'));
    assert.equal(aside.length, 1);
    assert.equal((await view()).health.storage, 'ok');
    if (name === 'not a database') assert.ok(readFileSync(join(dir, aside[0], 'main.db')).equals(bytes));
    assert.ok(existsSync(join(dir, aside[0], 'main.db-wal')));
    assert.ok(existsSync(join(dir, aside[0], 'logs', '000001.db')));
    const shown = [{ kind: 'storage', name: 'Studio', text: `The history database was damaged. Studio kept it in observability/${aside[0]} and started a new one. Delete that folder to clear this notice.` }];
    assert.deepEqual((await view()).attention, shown);
    await host.stop();
    host = await start();
    assert.deepEqual((await view()).attention, shown, 'also after another start');
    rmSync(join(dir, aside[0]), { recursive: true });
    assert.deepEqual((await view()).attention, []);
  });
});

test('a damaged log file of today or this month is set aside at the next event, and administrators see it until that copy is deleted', async t => {
  const root = temporary(t), dir = join(root, 'observability');
  const start = async () => { const host = createEngineHost({ dir, stateRoot: root }); host.start(); await host.call('health'); return host; };
  const signIn = { message: 'signed in', event_type: 'auth.signed-in', category: 'security', source_type: 'audit' };
  let host = await start();
  t.after(() => host.stop());
  host.cast('log', signIn);
  await host.stop();
  for (const stream of ['logs', 'audit']) writeFileSync(join(dir, stream, '000001.db'), 'not a database at all '.repeat(500));
  host = await start();
  host.cast('log', signIn);
  const view = () => host.call('overview', { scopes: null, admin: true });
  assert.ok(await until(async () => (await host.call('storage')).ingest.written >= 2));
  const aside = readdirSync(dir).filter(item => item.startsWith('set-aside-'));
  assert.equal(aside.length, 1);
  for (const stream of ['logs', 'audit']) assert.match(readFileSync(join(dir, aside[0], stream, '000001.db'), 'latin1'), /^not a database at all/);
  assert.deepEqual((await view()).attention, [{ kind: 'storage', name: 'Studio', text: `A damaged log file was moved to observability/${aside[0]}, and a new one was started. To clear this notice, delete that folder.` }]);
  rmSync(join(dir, aside[0]), { recursive: true });
  assert.deepEqual((await view()).attention, []);
});

test('every set-aside folder has its notice, also when the history database is damaged after a log file; one from a newer version has none', async t => {
  const root = temporary(t), dir = join(root, 'observability');
  const start = async () => { const host = createEngineHost({ dir, stateRoot: root }); host.start(); await host.call('health'); return host; };
  const folders = () => readdirSync(dir).filter(item => item.startsWith('set-aside-')).sort();
  const notices = names => names.map(name => ({ kind: 'storage', name: 'Studio', text: existsSync(join(dir, name, 'main.db')) ? `The history database was damaged. Studio kept it in observability/${name} and started a new one. Delete that folder to clear this notice.` : `A damaged log file was moved to observability/${name}, and a new one was started. To clear this notice, delete that folder.` }));
  const shown = async () => (await host.call('overview', { scopes: null, admin: true })).attention;
  let host = await start();
  t.after(() => host.stop());
  await host.stop();
  const newer = openDatabase(join(dir, 'main.db'));
  newer.run("UPDATE meta SET value = '99' WHERE key = 'schema'");
  newer.close();
  host = await start();
  await host.call('forgetUser', { userId: 'u1', names: [] });
  await host.stop();
  const [untouched] = folders();
  writeFileSync(join(dir, 'logs', '000001.db'), 'not a database at all '.repeat(500));
  host = await start();
  await host.call('forgetUser', { userId: 'u1', names: [] });
  const first = folders().filter(name => name !== untouched);
  assert.deepEqual(await shown(), notices(first));
  await host.stop();
  writeFileSync(join(dir, 'main.db'), 'not a database at all '.repeat(500));
  host = await start();
  const both = folders().filter(name => name !== untouched);
  assert.equal(both.length, 2);
  assert.deepEqual(both.map(name => existsSync(join(dir, name, 'main.db'))), [false, true]);
  assert.deepEqual(await shown(), notices(both));
  rmSync(join(dir, first[0]), { recursive: true });
  assert.deepEqual(await shown(), notices(both.filter(name => name !== first[0])));
});

test('removing a person clears the name from every healthy log file and the sign-in log when an older file is damaged', async t => {
  const root = temporary(t), dir = join(root, 'observability');
  mkdirSync(dir);
  const storage = createStorage({ dir });
  const event = (message, ts, sensitivity = 'normal') => ({ ...normalizeEvent({ message, actor: 'ann', ts }, { redact: text => text, now: ts }), sensitivity });
  storage.streams.logs.write([event('ann did an old thing', Date.now() - 3 * 86400e3)]);
  storage.streams.logs.write([event('ann did a thing', Date.now())]);
  storage.streams.audit.write([event('ann signed in', Date.now(), 'restricted')]);
  storage.close();
  const file = join(dir, 'logs', '000001.db');
  writeFileSync(file, readFileSync(file).fill(0x5a, 4096));
  const host = createEngineHost({ dir, stateRoot: root });
  t.after(() => host.stop());
  host.start();
  let removed;
  await assert.doesNotReject(async () => { removed = await host.call('forgetUser', { userId: 'u1', names: ['ann'] }); });
  assert.equal(removed.changed, 2);
  const view = await host.call('overview', { scopes: null, admin: true });
  const [aside] = readdirSync(dir).filter(item => item.startsWith('set-aside-'));
  assert.ok(existsSync(join(dir, aside, 'logs', '000001.db')));
  assert.deepEqual(view.attention.map(item => item.text), [`A damaged log file was moved to observability/${aside}, and a new one was started. To clear this notice, delete that folder.`]);
  for (const [healthy, message] of [['logs/000002.db', 'removed person did a thing'], ['audit/000001.db', 'removed person signed in']]) {
    const db = openDatabase(join(dir, healthy), { readOnly: true });
    try { assert.deepEqual(db.all('SELECT actor, message FROM event WHERE actor IS NOT NULL').map(row => ({ ...row })), [{ actor: 'removed person', message }]); } finally { db.close(); }
  }
});

test('started on a full disk, history and logs begin by themselves once there is space, with the outage that began meanwhile', async t => {
  const root = temporary(t), dir = join(root, 'observability'), full = join(root, 'full');
  mkdirSync(dir);
  const db = openMain(dir);
  const hour = Math.floor(Date.now() / 3600e3) * 3600e3;
  db.run("INSERT INTO check_hour (monitor_id, start, up) VALUES ('router', ?, 1200), ('router', ?, 1200)", hour, hour - 3600e3);
  db.run("INSERT INTO monitor_state (monitor_id, scope, state, since) VALUES ('other', 'default', 'up', 1)");
  db.close();
  writeFileSync(full, '');
  writeFileSync(join(dir, '.probe-left-behind'), '');
  const entry = join(root, 'fast.mjs');
  writeFileSync(entry, `import fs from 'node:fs'; const { writeSync } = fs; fs.writeSync = (...args) => { if (fs.existsSync(${JSON.stringify(full)})) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); return writeSync(...args); };
    const real = setInterval; globalThis.setInterval = (fn, ms) => real(fn, ms === 300000 ? 300 : ms); await import(${enginePath});`);
  const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir, stateRoot: root } });
  const { received, close, channel } = await hook();
  t.after(async () => { await host.stop(); close(); });
  host.start();
  await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: ['c1'] } }, { ...pushMonitor, id: 'other', push: { tokenHash: hashToken('push-token-other') }, notify: { channels: [] } }], channels: [channel] }, dashboards: home, docker: {} });
  assert.equal((await host.call('health')).reason, 'History and logs are paused: the disk is full. Monitoring keeps running.');
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.probe-')), []);
  await host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'down' });
  await wait(700);
  assert.equal((await host.call('health')).storage, 'unavailable');
  rmSync(full);
  assert.ok(await until(async () => (await host.call('health')).status === 'ok'));
  assert.equal((await host.call('health')).reason, null);
  host.cast('log', { source_type: 'studio', message: 'stored again' });
  await host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'up' });
  await wait(200);
  await host.stop();
  assert.deepEqual(received.map(item => item.title), ['Router is down', 'Router is up again']);
  const after = openDatabase(join(dir, 'main.db'), { readOnly: true });
  try {
    assert.deepEqual(after.all('SELECT text FROM incident_event ORDER BY ts, seq').map(row => row.text), ['Down · The job reported a failure', 'Down notice sent to Hook', 'Up again', 'Recovery notice sent to Hook']);
    assert.ok(after.get('SELECT closed FROM incident').closed);
    const { up, down } = after.get("SELECT SUM(up) AS up, SUM(down) AS down FROM check_hour WHERE monitor_id = 'router'");
    assert.ok(up >= 2400 && down > 0, 'what was known before the start is kept');
    assert.equal(after.get("SELECT state FROM monitor_state WHERE monitor_id = 'other'").state, 'up');
  } finally { after.close(); }
  assert.ok(filesText(dir).includes('stored again'));
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.probe-')), []);
});

test('a notice gives its time with the server\'s time zone', async t => {
  const root = temporary(t);
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  for (const [zone, shown] of [['Pacific/Kiritimati', 'Pacific/Kiritimati'], ['', 'UTC']]) {
    process.env.TZ = zone;
    const host = createEngineHost({ dir: join(root, `observability-${shown.length}`), stateRoot: root });
    const { received, close, channel } = await hook();
    try {
      host.start();
      await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: ['c1'] } }], channels: [channel] }, dashboards: home, docker: {} });
      await host.call('push', { tokenHash: pushMonitor.push.tokenHash, signal: 'down' });
      assert.ok(await until(() => received.length));
      const lines = received[0].message.split('\n');
      assert.match(lines.at(-1), /^At \d{1,2} \w+,? (?:at )?\d\d:\d\d \(.+\)$/);
      assert.ok(lines.at(-1).endsWith(` (${shown})`), lines.at(-1));
    } finally { await host.stop(); close(); }
  }
});
