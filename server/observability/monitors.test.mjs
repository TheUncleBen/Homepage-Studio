import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { openMain } from './storage.mjs';
import { availability, createMonitoring, windowActive } from './monitors.mjs';
import { acceptsStatus, jsonValue, parsePing, runHttp, runTcp } from './checks.mjs';

const DASH = '11111111-1111-4111-8111-111111111111';
const monitor = (extra = {}) => ({ id: 'm1', name: 'Nextcloud', scope: DASH, type: 'http', interval: 60, timeout: 10, failures: 2, retryInterval: 20, successes: 1, paused: false, tags: ['apps'], parent: null, notify: { channels: [] }, http: { url: 'http://x.example.org/' }, ...extra });

async function setup(t, defs) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-mon-'));
  const db = openMain(dir);
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  let clock = Date.parse('2026-11-02T10:00:00');
  const events = [], transitions = [], results = [];
  const definitions = { monitors: [], maintenance: [], ...defs };
  const engine = createMonitoring({ db, definitions: () => definitions, runCheck: async () => ({ ok: true, ms: 5 }), onEvent: event => events.push(event), onTransition: change => transitions.push(change), onResult: (monitor, result) => results.push([monitor.id, result]), now: () => clock });
  return { db, engine, events, transitions, results, definitions, tick: ms => { clock += ms; }, get now() { return clock; } };
}

test('a monitor goes down only after its failure threshold, opens one incident and recovers with one success', async t => {
  const m = monitor();
  const env = await setup(t, { monitors: [m] });
  env.engine.apply(m, { ok: true, ms: 12 });
  assert.equal(env.engine.state('m1').state, 'up');
  env.tick(60e3);
  env.engine.apply(m, { ok: false, cls: 'refused', message: 'Connection refused' });
  assert.equal(env.engine.state('m1').state, 'pending', 'one failure is not an outage');
  env.tick(20e3);
  env.engine.apply(m, { ok: false, cls: 'refused', message: 'Connection refused' });
  assert.equal(env.engine.state('m1').state, 'down');
  const incident = env.db.get('SELECT * FROM incident WHERE monitor_id = ?', 'm1');
  assert.equal(incident.closed, null);
  assert.equal(incident.error_class, 'refused');
  env.tick(60e3);
  env.engine.apply(m, { ok: false, cls: 'refused' });
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM incident').n, 1, 'staying down does not open another');
  env.tick(60e3);
  env.engine.apply(m, { ok: true, ms: 9 });
  assert.equal(env.engine.state('m1').state, 'up');
  assert.ok(env.db.get('SELECT closed FROM incident WHERE id = ?', incident.id).closed);
  assert.deepEqual(env.transitions.map(change => change.state), ['up', 'pending', 'down', 'up']);
  assert.equal(env.results.length, 5);
  env.tick(60e3);
  env.engine.apply(m, { ok: true, ms: 7, warning: { cls: 'tls-expired', message: 'The certificate expires in 5 days' } });
  assert.equal(env.results.at(-1)[1].warning.cls, 'tls-expired', 'a warning on an up monitor still reaches onResult');
  assert.ok(env.events.some(event => event.event_type === 'monitor.down' && event.scope === DASH && event.error_class === 'refused'));
});

test('maintenance pauses alerts and is left out of availability; a child of a down parent is unreachable', async t => {
  const parent = monitor({ id: 'p', name: 'Router' });
  const child = monitor({ id: 'c', name: 'NAS', parent: 'p', failures: 1 });
  const env = await setup(t, { monitors: [parent, child], maintenance: [] });
  env.engine.apply(parent, { ok: false, cls: 'timeout' }); env.engine.apply(parent, { ok: false, cls: 'timeout' });
  env.engine.apply(child, { ok: false, cls: 'timeout' });
  assert.equal(env.engine.state('p').state, 'down');
  assert.equal(env.engine.state('c').state, 'unreachable');
  assert.equal(env.db.get("SELECT COUNT(*) AS n FROM incident WHERE monitor_id = 'c'").n, 0, 'no incident for a child behind a down parent');
  env.definitions.maintenance.push({ id: 'w', name: 'Patch', scope: DASH, kind: 'now', start: env.now - 1, end: env.now + 3600e3, monitors: ['p'], tags: [] });
  env.tick(60e3);
  env.engine.apply(parent, { ok: false, cls: 'timeout' });
  assert.equal(env.engine.state('p').state, 'maintenance');
  const hour = env.db.all("SELECT up, down, maint FROM check_hour WHERE monitor_id = 'p'");
  assert.ok(hour[0].maint > 0);
  assert.equal(availability([{ up: 90, down: 10 }, { up: 0, down: 0 }]), 0.9);
});

test('weekly and overnight maintenance windows', () => {
  const window = { kind: 'weekly', from: '23:00', to: '01:00', days: [0] };
  assert.equal(windowActive(window, new Date(2026, 10, 1, 23, 30).getTime()), true, 'Sunday 23:30');
  assert.equal(windowActive(window, new Date(2026, 10, 2, 0, 30).getTime()), true, 'past midnight still Sunday\'s window');
  assert.equal(windowActive(window, new Date(2026, 10, 2, 23, 30).getTime()), false, 'Monday');
  assert.equal(windowActive({ kind: 'daily', from: '02:00', to: '03:00' }, new Date(2026, 10, 3, 2, 15).getTime()), true);
});

test('restart keeps state and open incidents', async t => {
  const m = monitor({ failures: 1 });
  const env = await setup(t, { monitors: [m] });
  env.engine.apply(m, { ok: false, cls: 'timeout' });
  const again = createMonitoring({ db: env.db, definitions: () => ({ monitors: [m], maintenance: [] }), runCheck: async () => ({ ok: false }), now: () => env.now });
  assert.equal(again.state('m1').state, 'down');
  assert.ok(again.state('m1').incident_id);
});

test('the HTTP check: accepted codes, keyword, JSON value, card rule, timeout', async t => {
  const server = http.createServer((req, res) => {
    if (req.url === '/json') { res.setHeader('content-type', 'application/json'); return res.end('{"status":{"healthy":true}}'); }
    if (req.url === '/forbidden') { res.statusCode = 403; return res.end('no'); }
    if (req.url === '/head-refused') { res.statusCode = req.method === 'HEAD' ? 405 : 200; return res.end(); }
    if (req.url === '/slow') return setTimeout(() => res.end('late'), 3000);
    res.end('hello world');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await runHttp({ url: base + '/' }, { timeoutMs: 2000 })).ok, true);
  assert.equal((await runHttp({ url: base + '/', keyword: 'world' }, { timeoutMs: 2000 })).ok, true);
  assert.equal((await runHttp({ url: base + '/', keyword: 'nope' }, { timeoutMs: 2000 })).cls, 'assertion');
  assert.equal((await runHttp({ url: base + '/json', jsonPath: 'status.healthy', jsonExpect: 'true' }, { timeoutMs: 2000 })).ok, true);
  const forbidden = await runHttp({ url: base + '/forbidden' }, { timeoutMs: 2000 });
  assert.equal(forbidden.cls, 'permission');
  assert.equal((await runHttp({ url: base + '/forbidden', card: true }, { timeoutMs: 2000 })).ok, true, 'a card counts 403 as up');
  assert.equal((await runHttp({ url: base + '/head-refused', card: true }, { timeoutMs: 2000 })).ok, true, 'cards retry with GET');
  assert.equal((await runHttp({ url: base + '/slow' }, { timeoutMs: 300 })).cls, 'timeout');
  assert.equal((await runHttp({ url: 'http://127.0.0.1:1/' }, { timeoutMs: 2000 })).cls, 'refused');
});

test('custom headers go only to the address\'s own origin, never to a redirect elsewhere', async t => {
  const seen = [];
  const other = http.createServer((req, res) => { seen.push({ at: 'other', auth: req.headers.authorization ?? null }); res.end('ok'); });
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
  const otherBase = `http://127.0.0.1:${other.address().port}`;
  const home = http.createServer((req, res) => {
    seen.push({ at: 'home' + req.url, auth: req.headers.authorization ?? null });
    if (req.url === '/same') { res.writeHead(302, { location: '/final' }); return res.end(); }
    if (req.url === '/away') { res.writeHead(302, { location: otherBase + '/landing' }); return res.end(); }
    res.end('ok');
  });
  await new Promise(resolve => home.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const server of [home, other]) { server.closeAllConnections(); server.close(); } });
  const base = `http://127.0.0.1:${home.address().port}`;
  const headers = [{ name: 'Authorization', value: 'Bearer secret-token' }];
  assert.equal((await runHttp({ url: base + '/same', headers }, { timeoutMs: 2000 })).ok, true);
  assert.deepEqual(seen.splice(0), [{ at: 'home/same', auth: 'Bearer secret-token' }, { at: 'home/final', auth: 'Bearer secret-token' }]);
  assert.equal((await runHttp({ url: base + '/away', headers }, { timeoutMs: 2000 })).ok, true);
  assert.deepEqual(seen.splice(0), [{ at: 'home/away', auth: 'Bearer secret-token' }, { at: 'other', auth: null }]);
});

test('TCP, ping parsing and helpers', async t => {
  const server = net.createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  assert.equal((await runTcp({ host: '127.0.0.1', port: server.address().port }, { timeoutMs: 2000 })).ok, true);
  assert.equal((await runTcp({ host: '127.0.0.1', port: 1 }, { timeoutMs: 2000 })).cls, 'refused');
  assert.deepEqual(parsePing('1 packets transmitted, 1 received, 0% packet loss, time 0ms\nrtt min/avg/max/mdev = 0.041/0.041/0.041/0.000 ms'), { loss: 0, ms: 0.041 });
  assert.deepEqual(parsePing('garbage'), { loss: null, ms: null });
  assert.equal(acceptsStatus('200-299,404')(404), true);
  assert.equal(acceptsStatus('200-299')(301), false);
  assert.equal(jsonValue({ a: [{ b: 2 }] }, 'a.0.b'), 2);
});

test('history says when checks began, to the minute for a new monitor', async t => {
  const m = monitor();
  const env = await setup(t, { monitors: [m] });
  const began = env.now + 25 * 60e3;
  env.tick(25 * 60e3);
  env.engine.apply(m, { ok: true, ms: 4 });
  env.tick(60e3);
  env.engine.apply(m, { ok: true, ms: 4 });
  assert.equal(env.engine.history('m1').first, began);
});

test('history names the time zone its days start in', async t => {
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  for (const zone of ['Pacific/Pago_Pago', 'Etc/GMT+12', 'Pacific/Kiritimati']) {
    process.env.TZ = zone;
    const m = monitor();
    const env = await setup(t, { monitors: [m] });
    env.engine.apply(m, { ok: true, ms: 4 });
    const { timeZone, daily } = env.engine.history('m1');
    assert.equal(timeZone, zone);
    assert.equal(new Date(daily[0].start).toLocaleTimeString('en-GB', { timeZone }), '00:00:00');
  }
  process.env.TZ = '';
  assert.equal((await setup(t, {})).engine.history('m1').timeZone, 'UTC');
});

test('a card monitor checks the certificate unless its service opts out (owner decision D1)', async t => {
  const fixture = name => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
  const cert = fixture('self-signed-localhost.pem');
  const server = https.createServer({ key: fixture('self-signed-localhost.key'), cert }, (req, res) => res.end('ok'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `https://127.0.0.1:${server.address().port}/`;
  const checked = await runHttp({ url, card: true }, { timeoutMs: 2000 });
  assert.equal(checked.ok, false, 'an untrusted certificate is down');
  const skipped = await runHttp({ url, card: true, verifyTls: false }, { timeoutMs: 2000 });
  assert.equal(skipped.ok, true, 'the exception accepts it');
  assert.equal(skipped.warning, undefined, 'and does not keep warning about the choice');
  assert.equal((await runHttp({ url, verifyTls: false }, { timeoutMs: 2000 })).warning?.cls, 'tls-untrusted', 'a monitor with checking off still warns');
  assert.equal((await runHttp({ url, card: true }, { timeoutMs: 2000, ca: [cert] })).ok, true, 'a trusted certificate passes');
});

test('a card whose check changed is checked again at once (audit, 7 Nov 2026)', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-mon-'));
  const db = openMain(dir);
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  let clock = Date.parse('2026-11-02T10:00:00');
  const checked = [];
  const engine = createMonitoring({ db, definitions: () => ({ monitors: [], maintenance: [] }), runCheck: async monitor => { checked.push(monitor.http.url); return { ok: true, ms: 5 }; }, now: () => clock });
  const card = url => ({ ...monitor({ id: `card:${DASH}:p1`, card: true, panel: 'p1', interval: 30, retryInterval: 30, failures: 1 }), http: { url, card: true } });
  const settle = async () => { engine.tick(); for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  engine.setBound(DASH, [card('https://a.example.org/')]);
  await settle();
  engine.checkNow(`card:${DASH}:p1`);
  await settle();
  assert.deepEqual(checked, ['https://a.example.org/']);
  clock += 1000;
  engine.setBound(DASH, [card('https://a.example.org/')]);
  await settle();
  assert.equal(checked.length, 1, 'the same check waits for its time');
  engine.setBound(DASH, [{ ...card('https://a.example.org/'), http: { url: 'https://a.example.org/', card: true, verifyTls: false } }]);
  await settle();
  assert.equal(checked.length, 2, 'a changed check runs now');
});

test('a restart keeps card monitors\' history until their dashboard is read again (audit, 11 Nov 2026)', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-mon-'));
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });
  let clock = Date.parse('2026-11-02T10:00:00');
  const id = `card:${DASH}:p1`;
  const card = { ...monitor({ id, card: true, panel: 'p1', failures: 1 }), http: { url: 'https://a.example.org/', card: true } };
  const open = () => createMonitoring({ db, definitions: () => ({ monitors: [], maintenance: [] }), runCheck: async () => ({ ok: false, cls: 'dns' }), now: () => clock });
  let db = openMain(dir);
  let engine = open();
  engine.setBound(DASH, [card]);
  engine.apply(card, { ok: false, cls: 'dns', message: 'Name not found' });
  const since = engine.state(id).since;
  db.close();
  clock += 60e3;
  db = openMain(dir);
  t.after(() => db.close());
  engine = open();
  engine.tick();
  assert.equal(engine.state(id)?.since, since, 'still down since the first failure');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM check_result WHERE monitor_id = ?', id).n, 1);
  engine.dropDashboard(DASH);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM check_result WHERE monitor_id = ?', id).n, 0);
  engine.setBound(DASH, [card]);
  engine.apply(card, { ok: false, cls: 'dns' });
  engine.setBound(DASH, [card]);
  engine.setBound(DASH, []);
  assert.equal(engine.state(id), null);
  engine.setBound(DASH, [card]);
  engine.apply(card, { ok: false, cls: 'dns' });
  const later = open();
  clock += 8 * 86400e3 + 2 * 3600e3;
  later.tick();
  assert.equal(later.state(id), null);
});

test('a maintenance window can cover a card\'s monitor on its own dashboard (audit, 11 Nov 2026)', async () => {
  const { cleanMaintenance } = await import('./definitions.mjs');
  const OTHER = '22222222-2222-4222-8222-222222222222';
  const card = { id: `card:${DASH}:p1`, scope: DASH };
  const window = cleanMaintenance({ name: 'Router', scope: DASH, kind: 'now', minutes: 30, monitors: [card.id] }, { monitors: [], cards: [card] });
  assert.deepEqual(window.monitors, [card.id]);
  assert.throws(() => cleanMaintenance({ name: 'Router', scope: OTHER, kind: 'now', monitors: [card.id] }, { monitors: [], cards: [card] }), /same dashboard/);
  assert.throws(() => cleanMaintenance({ name: 'Router', scope: DASH, kind: 'now', monitors: [`card:${DASH}:made-up`] }, { monitors: [], cards: [card] }), /same dashboard/);
  const kept = cleanMaintenance({ name: 'Router', kind: 'now', monitors: [card.id] }, { existing: window, monitors: [], cards: [] });
  assert.deepEqual(kept.monitors, [card.id]);
});

test('history waits for the definitions after a start; a monitor deleted from them is still removed', async t => {
  const m = monitor({ failures: 1 });
  const env = await setup(t, { monitors: [m] });
  env.engine.apply(m, { ok: false, cls: 'timeout' });
  let loaded = false, monitors = [];
  const again = createMonitoring({ db: env.db, definitions: () => ({ monitors, maintenance: [] }), loaded: () => loaded, runCheck: async () => ({ ok: false }), now: () => env.now });
  const rows = () => ['monitor_state', 'check_result', 'check_hour', 'check_day'].map(table => env.db.get(`SELECT COUNT(*) AS n FROM ${table}`).n);
  const open = () => env.db.get('SELECT COUNT(*) AS n FROM incident WHERE closed IS NULL').n;
  again.tick();
  assert.deepEqual(rows(), [1, 1, 1, 1], 'kept while the definitions are on their way');
  assert.equal(open(), 1);
  loaded = true; monitors = [m];
  env.tick(3601e3);
  again.tick();
  assert.deepEqual(rows(), [1, 1, 1, 1], 'kept while it is defined');
  monitors = [];
  env.tick(3601e3);
  again.tick();
  assert.deepEqual(rows(), [0, 0, 0, 0], 'a deleted monitor\'s history goes');
  assert.equal(open(), 0);
});

test('a push monitor whose job stopped during maintenance goes down one period and grace after the window is over', async t => {
  const m = monitor({ type: 'push', push: { period: 600, grace: 60 } });
  const env = await setup(t, { monitors: [m] });
  env.engine.push(m, 'up');
  env.definitions.maintenance.push({ id: 'w', name: 'Patch', scope: DASH, kind: 'now', start: env.now, end: env.now + 3600e3, monitors: ['m1'], tags: [] });
  env.tick(1800e3);
  env.engine.tick();
  env.tick(60e3);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'maintenance', 'late inside the window is not an outage');
  env.tick(1800e3);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'up');
  env.tick(660e3);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'up', 'not before one period and grace after the window');
  env.tick(1000);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'down');
  assert.match(env.engine.state('m1').last_message, /No ping for 72 minutes/);
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM incident WHERE closed IS NULL').n, 1);
});

test('a push monitor that never checked in leaves Paused on Resume as No data', async t => {
  const m = monitor({ type: 'push', push: { period: 86400, grace: 600 }, created: Date.parse('2026-11-02T10:00:00') });
  const env = await setup(t, { monitors: [m] });
  m.paused = true;
  env.tick(1000);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'paused');
  m.paused = false;
  env.tick(60e3);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'unknown');
  env.definitions.maintenance.push({ id: 'w', name: 'Patch', scope: DASH, kind: 'now', start: env.now, end: env.now + 3600e3, monitors: ['m1'], tags: [] });
  env.tick(1000);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'maintenance');
  env.tick(3600e3);
  env.engine.tick();
  assert.equal(env.engine.state('m1').state, 'unknown', 'and leaves a window as No data too');
  assert.equal(env.engine.state('m1').last_check ?? null, null);
  assert.deepEqual(env.transitions.map(change => change.state), ['paused', 'unknown', 'maintenance', 'unknown']);
});

test('a push monitor silent through a window or pause is judged one period and grace after it ends', async t => {
  for (const pauseBy of ['pause', 'window']) await t.test(pauseBy, async t => {
    const m = monitor({ type: 'push', push: { period: 3600, grace: 300 } });
    const env = await setup(t, { monitors: [m] });
    env.engine.push(m, 'up');
    if (pauseBy === 'pause') m.paused = true;
    else env.definitions.maintenance.push({ id: 'w', name: 'Patch', scope: DASH, kind: 'now', start: env.now, end: env.now + 7200e3, monitors: ['m1'], tags: [] });
    env.tick(1000);
    env.engine.tick();
    env.tick(7200e3);
    m.paused = false;
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, 'up', 'silent longer than period and grace, but only while it was not counted');
    for (let i = 0; i < 39; i++) { env.tick(100e3); env.engine.tick(); }
    assert.equal(env.engine.state('m1').state, 'up', 'counting starts when the window or pause ends');
    env.tick(1000);
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, 'down');
    env.tick(60e3);
    env.engine.tick();
    assert.equal(env.db.get('SELECT COUNT(*) AS n FROM incident').n, 1);
    assert.deepEqual(env.transitions.map(change => change.state), ['up', pauseBy === 'pause' ? 'paused' : 'maintenance', 'up', 'down']);
  });
});

test('a push monitor behind a down parent stays Unreachable when its window or pause ends', async t => {
  for (const pauseBy of ['pause', 'window']) await t.test(pauseBy, async t => {
    const parent = monitor({ id: 'p', name: 'Router', type: 'push', push: { period: 600, grace: 60 } });
    const m = monitor({ type: 'push', parent: 'p', push: { period: 600, grace: 60 } });
    const env = await setup(t, { monitors: [parent, m] });
    env.engine.push(parent, 'up');
    env.engine.push(m, 'up');
    env.tick(700e3);
    env.engine.tick();
    assert.equal(env.engine.state('p').state, 'down');
    assert.equal(env.engine.state('m1').state, 'unreachable');
    if (pauseBy === 'pause') m.paused = true;
    else env.definitions.maintenance.push({ id: 'w', name: 'Patch', scope: DASH, kind: 'now', start: env.now, end: env.now + 3600e3, monitors: ['m1'], tags: [] });
    env.tick(1000);
    env.engine.tick();
    env.tick(3600e3);
    m.paused = false;
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, 'unreachable');
    assert.equal(env.db.get("SELECT COUNT(*) AS n FROM incident WHERE monitor_id = 'm1'").n, 0);
  });
});

test('a push monitor down for silence says how long it has been silent when its window or pause ends', async t => {
  for (const pauseBy of ['pause', 'window']) await t.test(pauseBy, async t => {
    const m = monitor({ type: 'push', push: { period: 600, grace: 60 } });
    const env = await setup(t, { monitors: [m] });
    env.engine.push(m, 'up');
    env.tick(720e3);
    env.engine.tick();
    assert.equal(env.engine.state('m1').last_message, 'No ping for 12 minutes');
    if (pauseBy === 'pause') m.paused = true;
    else env.definitions.maintenance.push({ id: 'w', name: 'Patch', scope: DASH, kind: 'now', start: env.now, end: env.now + 3600e3, monitors: ['m1'], tags: [] });
    env.tick(1000);
    env.engine.tick();
    env.tick(3600e3);
    m.paused = false;
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, 'down');
    assert.equal(env.db.get("SELECT cause FROM incident WHERE monitor_id = 'm1' AND closed IS NULL").cause, 'No ping for 60 minutes');
  });
});

test('a push monitor leaves maintenance when its window ends, from its last check-in, without waiting for the next one', async t => {
  for (const [signal, wanted] of [['up', 'up'], ['down', 'down']]) await t.test(signal, async t => {
    const m = monitor({ type: 'push', push: { period: 86400, grace: 600 } });
    const env = await setup(t, { monitors: [m] });
    env.engine.push(m, 'down');
    assert.equal(env.engine.state('m1').state, 'down');
    env.definitions.maintenance.push({ id: 'w', name: 'Patch', scope: DASH, kind: 'now', start: env.now, end: env.now + 3600e3, monitors: ['m1'], tags: [] });
    env.tick(1000);
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, 'maintenance');
    env.tick(600e3);
    env.engine.push(m, signal);
    const checked = env.engine.state('m1').last_check;
    env.tick(3600e3);
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, wanted);
    assert.equal(env.engine.state('m1').last_check, checked);
    assert.deepEqual(env.transitions.slice(-1).map(change => [change.previous, change.state]), [['maintenance', wanted]]);
    env.tick(60e3);
    env.engine.tick();
    assert.equal(env.transitions.length, 3);
  });
});

test('a push monitor leaves "paused" on Resume, from its last check-in, without waiting for the next one', async t => {
  for (const signal of ['up', 'down']) await t.test(signal, async t => {
    const m = monitor({ type: 'push', push: { period: 86400, grace: 600 } });
    const env = await setup(t, { monitors: [m] });
    env.engine.push(m, signal);
    const checked = env.engine.state('m1').last_check;
    m.paused = true;
    env.tick(60e3);
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, 'paused');
    m.paused = false;
    env.tick(60e3);
    env.engine.tick();
    assert.equal(env.engine.state('m1').state, signal);
    assert.equal(env.engine.state('m1').last_check, checked);
    assert.equal(env.db.get('SELECT COUNT(*) AS n FROM incident WHERE closed IS NULL').n, signal === 'down' ? 1 : 0);
    env.tick(60e3);
    env.engine.tick();
    assert.deepEqual(env.transitions.map(change => [change.previous, change.state]), [['unknown', signal], [signal, 'paused'], ['paused', signal]]);
  });
});

test('the guide says what Can\'t check means: a failed DNS lookup is Down, and only a down parent gives Can\'t check', async t => {
  const parent = monitor({ id: 'p', name: 'Router', failures: 1 });
  const child = monitor({ id: 'c', name: 'NAS', parent: 'p', failures: 1 });
  const env = await setup(t, { monitors: [parent, child] });
  env.engine.apply(parent, { ok: false, cls: 'dns', message: 'DNS lookup failed' });
  assert.equal(env.engine.state('p').state, 'down');
  env.engine.apply(child, { ok: false, cls: 'dns', message: 'DNS lookup failed' });
  assert.equal(env.engine.state('c').state, 'unreachable');
  const guide = readFileSync(new URL('../../docs/MONITORING.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const meaning = guide.slice(guide.indexOf('**Can’t check** means')).split('.')[0];
  assert.match(meaning, /parent\) is down/);
  assert.doesNotMatch(meaning, /DNS|could not run/);
  assert.match(guide, /A failed DNS lookup is a failed check/);
});

test('down, unreachable and down again is one incident, closed by the recovery', async t => {
  const parent = monitor({ id: 'p', name: 'Router', failures: 1 });
  const child = monitor({ id: 'c', name: 'NAS', parent: 'p', failures: 1 });
  const env = await setup(t, { monitors: [parent, child] });
  const states = [];
  const step = (m, ok) => { env.tick(60e3); env.engine.apply(m, ok ? { ok: true } : { ok: false, cls: 'timeout' }); states.push(env.engine.state('c')?.state); };
  step(child, false); step(parent, false); step(child, false); step(parent, true); step(child, false);
  assert.deepEqual(states, ['down', 'down', 'unreachable', 'unreachable', 'down']);
  const incidents = () => env.db.all("SELECT id, closed FROM incident WHERE monitor_id = 'c'");
  assert.equal(incidents().length, 1);
  assert.equal(env.db.get("SELECT COUNT(*) AS n FROM incident_event WHERE incident_id = ? AND kind = 'down'", incidents()[0].id).n, 2);
  step(child, true);
  assert.ok(incidents()[0].closed);
});

for (const at of ['statement', 'commit']) test(`a full disk (reported at the ${at}) is logged once, loses no incident and never ends monitoring`, async t => {
  const web = monitor({ failures: 1 });
  const backup = monitor({ id: 'b', name: 'Backup', type: 'push', push: { period: 600, grace: 60 } });
  const held = monitor({ id: 'h', name: 'Held', failures: 1 });
  const env = await setup(t, { monitors: [held, web, backup] });
  let full = false, checks = 0, clock = env.now;
  const events = [], changes = [], escaped = [];
  const failWhenFull = where => { if (full && where === at) throw Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR' }); };
  const db = { ...env.db, run: (...args) => { failWhenFull('statement'); return env.db.run(...args); }, transaction: fn => env.db.transaction(() => { const result = fn(); failWhenFull('commit'); return result; }) };
  const engine = createMonitoring({ db, definitions: () => env.definitions, runCheck: async () => { checks++; return { ok: false, cls: 'refused' }; }, onEvent: event => events.push(event), onTransition: change => changes.push(`${change.monitor.id} ${change.state}`), now: () => clock });
  const onRejection = error => escaped.push(error);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));
  const settle = async () => { engine.tick(); await new Promise(resolve => setTimeout(resolve, 20)); };
  engine.push(backup, 'up');
  engine.apply(held, { ok: false, cls: 'refused' });
  await settle();
  full = true;
  changes.length = 0;
  held.paused = true;
  clock += 700e3;
  await settle();
  clock += 61e3;
  await settle();
  assert.deepEqual(escaped, []);
  assert.equal(checks, 2, 'the other checks keep running');
  assert.equal(events.filter(event => event.event_type === 'monitoring.write-failed').length, 1);
  assert.deepEqual(changes.toSorted(), ['b down', 'h paused', 'm1 down'], 'announced while the disk is full');
  full = false;
  clock += 61e3;
  await settle();
  assert.deepEqual(changes.sort(), ['b down', 'h paused', 'm1 down']);
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM incident WHERE closed IS NULL').n, 2);
  assert.deepEqual(env.db.all('SELECT state FROM monitor_state ORDER BY monitor_id').map(row => row.state), ['down', 'paused', 'down']);
  engine.apply(web, { ok: true });
  assert.equal(env.db.get("SELECT COUNT(*) AS n FROM incident WHERE monitor_id = 'm1' AND closed IS NOT NULL").n, 1);
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM incident_event WHERE incident_id NOT IN (SELECT id FROM incident)').n, 0);
});

for (const at of ['statement', 'commit']) test(`an outage that began and ended on a full disk (reported at the ${at}) is announced at once and recorded with its own times`, async t => {
  const m = monitor({ failures: 1 });
  const env = await setup(t, { monitors: [m] });
  let full = false;
  const changes = [];
  const failWhenFull = where => { if (full && where === at) throw new Error('database or disk is full'); };
  const db = { ...env.db, run: (...args) => { failWhenFull('statement'); return env.db.run(...args); }, transaction: fn => env.db.transaction(() => { const result = fn(); failWhenFull('commit'); return result; }) };
  const engine = createMonitoring({ db, definitions: () => env.definitions, runCheck: async () => ({ ok: true }), onEvent: () => {}, onTransition: ({ state, keep }) => { const ts = env.now; changes.push(state); keep?.(() => db.run('INSERT INTO alert_state (rule_id, last_fired) VALUES (?, ?)', `${state} ${ts}`, ts)); }, now: () => env.now });
  engine.apply(m, { ok: true });
  full = true;
  env.tick(60e3);
  const opened = env.now;
  assert.throws(() => engine.apply(m, { ok: false, cls: 'refused', message: 'Connection refused' }), /full/);
  assert.equal(engine.state('m1').state, 'down');
  env.tick(60e3);
  const closed = env.now;
  assert.throws(() => engine.apply(m, { ok: true }), /full/);
  assert.equal(engine.state('m1').state, 'up');
  assert.deepEqual(changes, ['up', 'down', 'up']);
  full = false;
  env.tick(60e3);
  engine.apply(m, { ok: true });
  assert.deepEqual(env.db.all('SELECT opened, closed, cause FROM incident').map(row => ({ ...row })), [{ opened, closed, cause: 'Connection refused' }]);
  assert.deepEqual(env.db.all('SELECT ts, kind FROM incident_event ORDER BY ts').map(row => [row.ts, row.kind]), [[opened, 'down'], [closed, 'up']]);
  assert.deepEqual(env.db.all('SELECT rule_id FROM alert_state WHERE last_fired >= ? ORDER BY last_fired', opened).map(row => row.rule_id), [`down ${opened}`, `up ${closed}`]);
});

test('one minute without a ping and one late check are worded in the singular', async t => {
  const backup = monitor({ id: 'b', name: 'Backup', type: 'push', push: { period: 30, grace: 10 } });
  const env = await setup(t, { monitors: [backup, monitor()] });
  env.engine.push(backup, 'up');
  env.engine.tick();
  env.tick(95e3);
  env.engine.tick();
  assert.match(env.engine.state('b').last_message, /^No ping for 2 minutes$/);
  env.engine.push(backup, 'up');
  env.tick(61e3);
  env.engine.tick();
  assert.equal(env.engine.state('b').last_message, 'No ping for 1 minute');
  assert.match(env.events.find(event => event.event_type === 'monitoring.overloaded').message, /: 1 check is late\./);
});

test('a paused group stays paused while a member fails', async t => {
  const m = monitor({ failures: 1 });
  const group = monitor({ id: 'g', name: 'All apps', type: 'group', paused: true, group: { mode: 'any', members: ['m1'] } });
  const env = await setup(t, { monitors: [m, group] });
  env.engine.tick();
  env.engine.apply(m, { ok: false, cls: 'timeout' });
  env.tick(60e3);
  env.engine.tick();
  assert.equal(env.engine.state('g').state, 'paused');
  assert.equal(env.db.get("SELECT COUNT(*) AS n FROM incident WHERE monitor_id = 'g'").n, 0);
  group.paused = false;
  env.engine.tick();
  assert.equal(env.engine.state('g').state, 'down');
});

test('while a failure is being confirmed the next check comes after the retry interval, and after the usual interval otherwise', async t => {
  const m = monitor({ interval: 60, retryInterval: 20, failures: 3 });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-mon-'));
  const db = openMain(dir);
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  let clock = Date.parse('2026-11-02T10:00:00'), checks = 0;
  const engine = createMonitoring({ db, definitions: () => ({ monitors: [m], maintenance: [] }), runCheck: async () => { checks++; return { ok: true, ms: 5 }; }, now: () => clock });
  const wait = async () => {
    const start = clock, before = checks;
    while (checks === before && clock - start < 120e3) { clock += 1000; engine.tick(); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); }
    return (clock - start) / 1000;
  };
  const fail = () => engine.apply(m, { ok: false, cls: 'refused' });
  engine.apply(m, { ok: true, ms: 5 });
  assert.equal(await wait(), 60, 'up');
  fail();
  assert.equal(engine.state('m1').state, 'pending');
  assert.equal(await wait(), 20, 'pending');
  for (let i = 0; i < 3; i++) fail();
  assert.equal(engine.state('m1').state, 'down');
  assert.equal(await wait(), 60, 'down');
});

test('a disk that is still full is tried once a second, not once for every monitor that waits to be saved', async t => {
  const monitors = ['a', 'b', 'c'].map(id => monitor({ id, name: id, failures: 1 }));
  const env = await setup(t, { monitors });
  let full = false, attempts = 0;
  const db = { ...env.db, transaction: fn => { attempts++; return env.db.transaction(() => { const result = fn(); if (full) throw new Error('database or disk is full'); return result; }); } };
  const engine = createMonitoring({ db, definitions: () => env.definitions, runCheck: () => new Promise(() => {}), now: () => env.now });
  engine.tick();
  full = true;
  for (const m of monitors) assert.throws(() => engine.apply(m, { ok: false, cls: 'refused' }), /full/);
  const tick = () => { attempts = 0; env.tick(1000); engine.tick(); return attempts; };
  assert.deepEqual([tick(), tick()], [1, 1]);
  full = false;
  assert.equal(tick(), 3);
  assert.deepEqual(env.db.all('SELECT monitor_id, state FROM monitor_state ORDER BY monitor_id').map(row => [row.monitor_id, row.state]), [['a', 'down'], ['b', 'down'], ['c', 'down']]);
  assert.equal(tick(), 0);
});

test('a start closes open incidents that no monitor points to, once, and leaves the others open', async t => {
  const env = await setup(t, { monitors: [monitor()] });
  env.engine.apply(monitor({ failures: 1 }), { ok: false, message: 'refused' });
  const { incident_id: current } = env.engine.state('m1');
  env.db.run("INSERT INTO incident (id, monitor_id, scope, name, opened) VALUES ('old', 'm1', ?, 'Nextcloud', 1)", DASH);
  env.db.run("INSERT INTO incident (id, monitor_id, scope, name, opened, closed) VALUES ('ended', 'm1', ?, 'Nextcloud', 1, 2)", DASH);
  env.engine.start(1e6);
  env.engine.stop();
  const closed = id => env.db.get('SELECT closed FROM incident WHERE id = ?', id).closed;
  assert.deepEqual([closed('old'), closed('ended'), closed(current)], [env.now, 2, null]);
  assert.deepEqual(env.db.all("SELECT kind, text FROM incident_event WHERE incident_id = 'old'").map(row => ({ ...row })), [{ kind: 'closed', text: 'Closed by Studio: no monitor is down for it' }]);
});
