import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import { pathToFileURL } from 'node:url';
import { createEngineHost, createWorkerHost } from './host.mjs';
import { createObservability } from './controller.mjs';
import { hashToken } from './definitions.mjs';
import { openMain } from './storage.mjs';
import { checkContainer } from './docker.mjs';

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
    // Every successful check adds a response time point (UI review H1).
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
    // Many newer incidents on a dashboard someone can't see never push their
    // own out of the list (audit, 7 Nov 2026).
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
      await wait(1500); // the first tick, before any definitions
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
    // The engine ends after stop; the host starts a new one.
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
    await wait(5500); // past the first retry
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
    // The second value is longer than what a message quotes: cut inside the key.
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
    // Sent twice: a card that changed is checked at once.
    for (const name of ['Card', 'My card']) await studio.syncCards({ id: 'default' }, [{ panel: 'p1', check: 'web', url: `http://127.0.0.1:${server.address().port}/`, name }]);
    db = openMain(dir);
    const rows = () => db.get("SELECT COUNT(*) AS n FROM check_result WHERE monitor_id = 'card:default:p1'").n;
    assert.ok(await until(rows), 'the card was checked');
    list = null;
    await studio.refresh();
    studio.log({ source_type: 'studio', message: 'refused with plainvalue-0123456789 today' });
    await t.test('history', async () => { assert.ok(rows() > 0); assert.equal((await studio.panelStatus('default'))?.p1?.state, 'up'); });
    // Deleted for real once the list can be read again.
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
    // A file that is gone has no keys, so its old one is no longer a secret.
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
    // Answers as a stalled client does: every write asks to wait.
    const start = () => {
      const res = Object.assign(new EventEmitter(), { rows: 0, destroyed: false, ended: false, writableNeedDrain: false, writeHead() {}, write() { res.rows++; res.writableNeedDrain = true; return false; }, end() { res.ended = true; }, destroy() { res.destroyed = true; res.writableNeedDrain = false; res.emit('close'); } });
      res.finished = studio.handleApi({ method: 'GET', url: '/studio/api/ops/logs/export?range=1h&q=exported', headers: {} }, res, '/studio/api/ops/logs/export', { current, json: (_, status, value) => assert.fail(`${status} ${JSON.stringify(value)}`), readBody: async () => ({}), manifest: { dashboards: [] } });
      return res;
    };
    await wait(3000); // written in batches
    const slow = start();
    assert.ok(await until(() => slow.rows >= 500));
    await wait(500);
    assert.equal(slow.rows, 500, 'one page waits, not the whole download');
    slow.writableNeedDrain = false;
    slow.emit('drain');
    await slow.finished;
    assert.deepEqual([slow.rows, slow.ended, slow.listenerCount('close')], [700, true, 0]);
    // A client that leaves instead ends the export.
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

// Answers every notice; the titles and texts that arrived.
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
  // The engine with its one-minute loops every 100 ms.
  const entry = join(root, 'fast.mjs');
  writeFileSync(entry, `const real = setInterval; globalThis.setInterval = (fn, ms) => real(fn, ms === 60000 ? 100 : ms); await import(${JSON.stringify(new URL('./engine.mjs', import.meta.url).href)});`);
  const host = createWorkerHost({ entry: pathToFileURL(entry), name: 'monitoring engine', workerData: { dir, stateRoot: root } });
  const { received, close, channel } = await hook();
  try {
    host.start();
    await host.set('secrets', { list: [['latekey-0123456789', 'API header']] });
    await host.set('definitions', { definitions: { monitors: ['router', 'nas'].map(id => ({ ...pushMonitor, id, name: id, push: { tokenHash: hashToken(`push-token-${id}`) }, notify: { channels: ['c1'], resendMinutes: 60 } })), channels: [channel] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    await until(() => received.length >= 2);
    await wait(1000); // about ten more rounds
    assert.deepEqual(received.map(item => item.title).sort(), ['nas is still down', 'router is still down']);
    for (const item of received) assert.match(item.message, /^refused \[secret: API header\]\n/);
  } finally {
    await host.stop();
    close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an incident recorded after a full disk says when its notice was sent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-'));
  const dir = join(root, 'observability');
  const host = createEngineHost({ dir, stateRoot: root });
  const { received, close, channel } = await hook();
  let db;
  try {
    host.start();
    await host.set('definitions', { definitions: { monitors: [{ ...pushMonitor, notify: { channels: ['c1'] } }], channels: [channel] }, dashboards: [{ id: 'default', name: 'Home' }], docker: {} });
    db = openMain(dir);
    // Every state change fails at its commit, as on a full disk.
    db.exec('CREATE TABLE space (id INTEGER PRIMARY KEY); CREATE TABLE wanted (id INTEGER REFERENCES space (id) DEFERRABLE INITIALLY DEFERRED); CREATE TRIGGER full AFTER INSERT ON monitor_state BEGIN INSERT INTO wanted VALUES (1); END');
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
