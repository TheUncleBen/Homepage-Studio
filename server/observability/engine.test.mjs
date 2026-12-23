import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createEngineHost } from './host.mjs';
import { hashToken } from './definitions.mjs';
import { openMain } from './storage.mjs';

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
