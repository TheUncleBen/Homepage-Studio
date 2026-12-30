import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { createObservability, dockerServer } from './controller.mjs';
import { hashToken } from './definitions.mjs';
import { openDatabase } from './sqlite.mjs';
import { createStorage, openMain } from './storage.mjs';

const LAB = '11111111-1111-4111-8111-111111111111';
const DASHBOARDS = [{ id: 'default', name: 'Home', slug: 'home' }, { id: LAB, name: 'Lab', slug: 'lab' }];
const ADMIN = { user: { role: 'admin', username: 'robin', id: 'u1' }, fresh: () => true };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async fn => { for (let i = 0; i < 60; i++) { const value = await fn(); if (value) return value; await wait(100); } return null; };

function setup(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'controller-'));
  const configRoot = join(root, 'config');
  mkdirSync(configRoot);
  t.mock.method(console, 'error', () => {});
  const studio = createObservability({ stateRoot: root, configRoot, signIn: true, listDashboards: async () => DASHBOARDS, ...options });
  t.after(async () => { await studio.stop(); rmSync(root, { recursive: true, force: true }); });
  const api = async (target, { body, current = ADMIN, res = {}, dashboards = DASHBOARDS } = {}) => {
    const url = `/studio/api/ops/${target}`;
    let answer;
    await studio.handleApi({ method: body ? 'POST' : 'GET', url, headers: {} }, res, url.split('?')[0], { current, json: (_, status, value) => { answer = { status, value }; }, readBody: async () => body, manifest: { dashboards } });
    return answer;
  };
  const search = async q => (await api(`logs/search?range=1h&q=${encodeURIComponent(q)}`)).value.events;
  return { root, dir: join(root, 'observability'), configRoot, studio, api, search };
}

function callsTo(t, method) {
  const calls = [];
  const post = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) { if (message?.call === method) calls.push(message.params); return post.call(this, message, ...rest); });
  return calls;
}

test('a secret file that is a pipe, a folder or too large is refused at once, and the key known before stays masked', async t => {
  const root = mkdtempSync(join(tmpdir(), 'controller-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = path => JSON.stringify(new URL(path, import.meta.url).href);
  const entry = join(root, 'refused.mjs');
  writeFileSync(entry, `
    import { execFileSync } from 'node:child_process';
    import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
    import { createObservability } from ${url('./controller.mjs')};
    const root = process.argv.at(-1);
    const file = root + '/key';
    process.env.HOMEPAGE_FILE_TEST = file;
    mkdirSync(root + '/config');
    const good = () => writeFileSync(file, 'filekey-0123456789\\n');
    good();
    console.error = () => {};
    const studio = createObservability({ stateRoot: root, configRoot: root + '/config', signIn: true, listDashboards: async () => [] });
    await studio.start();
    const bad = { pipe: () => execFileSync('mkfifo', [file]), folder: () => mkdirSync(file), large: () => writeFileSync(file, 'x'.repeat(1024 * 1024 + 1)) };
    for (const [name, make] of Object.entries(bad)) {
      rmSync(file, { recursive: true });
      make();
      await studio.refresh();
      studio.log({ source_type: 'studio', message: name + ' filekey-0123456789' });
      rmSync(file, { recursive: true });
      good();
      await studio.refresh();
    }
    await studio.stop();
  `);
  await promisify(execFile)(process.execPath, [entry, root], { timeout: 20000, killSignal: 'SIGKILL' });
  const main = openMain(join(root, 'observability'));
  const { file } = main.get("SELECT file FROM segment WHERE stream = 'logs'");
  main.close();
  const db = openDatabase(join(root, 'observability', 'logs', file), { readOnly: true });
  try {
    for (const name of ['pipe', 'folder', 'large']) assert.equal(db.get('SELECT message FROM event WHERE message LIKE ?', `${name} %`)?.message, `${name} [secret: HOMEPAGE_FILE_TEST]`);
  } finally { db.close(); }
});

test('a Docker server is read from docker.yaml with its variables, secret files and certificates filled in', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'controller-'));
  const before = { ...process.env };
  t.after(() => { for (const name of ['HOMEPAGE_VAR_DOCKER_HOST', 'HOMEPAGE_FILE_DOCKER_TOKEN']) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; rmSync(dir, { recursive: true, force: true }); });
  assert.equal(await dockerServer(dir, 'local'), null);
  process.env.HOMEPAGE_VAR_DOCKER_HOST = 'proxy.example.com';
  process.env.HOMEPAGE_FILE_DOCKER_TOKEN = join(dir, 'token');
  for (const name of ['token', 'ca', 'cert', 'key']) writeFileSync(join(dir, name), `${name}-text`);
  const file = join(dir, 'docker.yaml');
  writeFileSync(file, `local:
  socket: /var/run/docker.sock
proxy:
  host: "{{HOMEPAGE_VAR_DOCKER_HOST}}"
  port: 2375
  protocol: https
  headers:
    X-Token: "{{HOMEPAGE_FILE_DOCKER_TOKEN}}"
secure:
  host: 192.0.2.5
  port: 2376
  tls:
    caFile: ca
    certFile: cert
    keyFile: key
broken:
  host: 192.0.2.6
  tls:
    caFile: missing
text: nothing
empty: {}
`);
  assert.deepEqual(await dockerServer(dir, 'local'), { socket: '/var/run/docker.sock' });
  assert.deepEqual(await dockerServer(dir, 'proxy'), { host: 'proxy.example.com', port: 2375, protocol: 'https', headers: { 'X-Token': 'token-text' } });
  assert.deepEqual(await dockerServer(dir, 'secure'), { host: '192.0.2.5', port: 2376, protocol: 'https', ca: 'ca-text', cert: 'cert-text', key: 'key-text' });
  for (const name of ['broken', 'text', 'empty', 'unknown']) assert.equal(await dockerServer(dir, name), null, name);
  writeFileSync(file, 'local: [\n');
  assert.equal(await dockerServer(dir, 'local'), null);
});

test('a card\'s status says what kind of failure it is, never the address or the raw error', async t => {
  const { dir, studio } = setup(t);
  mkdirSync(dir);
  const db = openMain(dir);
  db.run("INSERT INTO monitor_state (monitor_id, scope, state, since, last_check, last_ms, last_code, last_class, last_message, details) VALUES ('card:default:p1', 'default', 'down', 1, 2, 3, 502, 'refused', 'connect ECONNREFUSED private.example.com:1', ?)", JSON.stringify({ warning: { cls: 'tls-expired', message: 'private.example.com expired' } }));
  db.close();
  await studio.start();
  await studio.syncCards({ id: 'default' }, [{ panel: 'p1', check: 'web', url: 'http://127.0.0.1:1/private', name: 'Card' }]);
  const { p1 } = await studio.panelStatus('default');
  const { text, ...rest } = p1;
  assert.deepEqual(rest, { state: 'down', ms: 3, code: 502, since: 1, checked: 2, warning: 'Warning' });
  assert.ok(text);
  assert.doesNotMatch(JSON.stringify(p1), /private|ECONN|127\.0\.0\.1/);
});

test('what is logged before the start is kept until the engine knows every saved key, and is masked', async t => {
  for (const damaged of [false, true]) await t.test(damaged ? 'the monitoring settings are damaged' : 'the monitoring settings are read', async t => {
    const order = [];
    const post = Worker.prototype.postMessage;
    t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) { order.push(message?.call ?? message?.cast); return post.call(this, message, ...rest); });
    const { root, studio, search } = setup(t, { connectionsOf: async () => { await wait(300); return [{ name: 'Plex', secrets: { key: 'EARLYKEY-0123456' } }]; }, authConfig: { oidc: { clientSecret: 'EARLYCLIENT-0123456' } } });
    if (damaged) writeFileSync(join(root, 'observability.json'), '{{');
    studio.log({ source_type: 'studio', source_id: 'controller', category: 'application', severity: 3, event_type: 'studio.log', message: 'earlyline EARLYKEY-0123456 EARLYCLIENT-0123456' });
    const starting = studio.start();
    studio.log({ source_type: 'studio', source_id: 'controller', category: 'application', severity: 3, event_type: 'studio.log', message: 'earlyline again EARLYKEY-0123456 EARLYCLIENT-0123456' });
    await starting;
    const events = await until(async () => { const found = await search('earlyline'); return found.length === 2 ? found : null; });
    assert.ok(events);
    assert.doesNotMatch(JSON.stringify(events), /EARLYKEY|EARLYCLIENT/);
    assert.ok(order.indexOf('secrets') >= 0 && order.indexOf('secrets') < order.indexOf('log'), order.join(', '));
  });
});

test('the list of saved keys goes to the engine again only when it changed', async t => {
  const sent = callsTo(t, 'secrets');
  let key = 'first-0123456789';
  const { studio } = setup(t, { connectionsOf: async () => [{ name: 'Plex', secrets: { key } }] });
  await studio.start();
  await studio.refresh();
  await studio.refresh();
  assert.equal(sent.length, 1);
  key = 'second-0123456789';
  await studio.refresh();
  await studio.refresh();
  assert.equal(sent.length, 2);
  assert.ok(sent[1].list.some(([value]) => value === key));
});

test('pausing a card\'s check is recorded with the administrator who did it', async t => {
  const { studio, api, search } = setup(t);
  await studio.start();
  await studio.syncCards({ id: 'default' }, [{ panel: 'p1', check: 'web', url: 'http://127.0.0.1:1/', name: 'Router card' }]);
  assert.equal((await api('config', { body: { kind: 'override', id: 'card:default:p1', loaded: null, paused: true } })).status, 200);
  const [event] = await until(async () => { const events = await search('type:ops.card-monitor.changed'); return events.length ? events : null; }) ?? [];
  assert.equal(event?.actor, 'robin');
  assert.match(event.message, /Router card/);
});

test('an export that fails part-way is cut off, so it never looks like a complete file', async t => {
  let searches = 0;
  const post = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) { return post.call(this, message?.call === 'search' && message.params.budgetMs === 20000 && ++searches > 1 ? { ...message, call: 'broken' } : message, ...rest); });
  const { studio, api } = setup(t);
  await studio.start();
  for (let i = 0; i < 700; i++) studio.log({ source_type: 'studio', message: `exported ${i}` });
  assert.ok(await until(async () => (await api('logs/facets?range=1h&q=exported')).value.total === 700));
  const res = Object.assign(new EventEmitter(), { rows: 0, destroyed: false, ended: false, writeHead() {}, write() { res.rows++; return true; }, end() { res.ended = true; }, destroy() { res.destroyed = true; } });
  await api('logs/export?range=1h&q=exported', { res });
  assert.deepEqual([res.rows, res.destroyed, res.ended], [500, true, false]);
});

test('a log search finds a dashboard by its name as well as by its id, and only among the dashboards a person may read', async t => {
  const { studio, api, search } = setup(t);
  await studio.start();
  studio.log({ source_type: 'studio', scope: 'default', message: 'named home line' });
  studio.log({ source_type: 'studio', scope: LAB, message: 'named lab line' });
  assert.ok(await until(async () => (await search('named')).length === 2));
  const found = async (q, current) => (await api(`logs/search?range=1h&q=${encodeURIComponent(q)}`, { current })).value.events.map(event => event.message).sort();
  for (const [q, wanted] of [['named dashboard:Lab', ['named lab line']], ['named dashboard:"lab"', ['named lab line']], [`named scope:${LAB}`, ['named lab line']], ['named -dashboard:Home', ['named lab line']], ['named dashboard:Nowhere', []]]) assert.deepEqual(await found(q), wanted, q);
  const member = { user: { role: 'user', username: 'sam', id: 'u2' }, fresh: () => true, operations: id => ({ monitoring: false, logs: id === 'default' }) };
  assert.deepEqual(await found('named dashboard:Lab', member), []);
  assert.deepEqual(await found('named dashboard:Home', member), ['named home line']);
});

test('a dashboard name in a log search leaves quoted words and the end of a long query alone, and finds every readable dashboard with that name', async t => {
  const TWIN = '22222222-2222-4222-8222-222222222222';
  const dashboards = [...DASHBOARDS, { id: TWIN, name: 'lab', slug: 'lab-2' }];
  const { studio, api, search } = setup(t, { listDashboards: async () => dashboards });
  await studio.start();
  studio.log({ source_type: 'studio', scope: 'default', message: 'twin moved to dashboard:Lab today' });
  studio.log({ source_type: 'studio', scope: LAB, message: 'twin lab line tail' });
  studio.log({ source_type: 'studio', scope: TWIN, message: 'twin second lab line' });
  assert.ok(await until(async () => (await search('twin')).length === 3));
  const found = async (q, current) => (await api(`logs/search?range=1h&q=${encodeURIComponent(q)}`, { current, dashboards })).value.events.map(event => event.message).sort();
  assert.deepEqual(await found('"moved to dashboard:Lab today"'), ['twin moved to dashboard:Lab today']);
  const long = 'twin dashboard:Lab tail';
  assert.deepEqual(await found(' '.repeat(1000 - long.length) + long), ['twin lab line tail']);
  assert.deepEqual(await found('twin dashboard:Lab'), ['twin lab line tail', 'twin second lab line']);
  assert.deepEqual(await found('twin -dashboard:LAB'), ['twin moved to dashboard:Lab today']);
  const member = { user: { role: 'user', username: 'sam', id: 'u2' }, fresh: () => true, operations: id => ({ monitoring: false, logs: id !== LAB }) };
  assert.deepEqual(await found('twin dashboard:Lab', member), ['twin second lab line']);
});

function damageLogFile(dir) {
  const file = join(dir, 'logs', '000001.db');
  const db = openDatabase(file);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.exec('VACUUM');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  writeFileSync(file, readFileSync(file).fill(0x5a, 4096), { flag: 'r+' });
}

test('of the Logs page\'s requests, the first to meet a damaged log file says so, whichever kind it is, and so do the ones after it', async t => {
  for (const order of [['histogram', 'search', 'facets'], ['histogram', 'groups', 'facets'], ['facets', 'search', 'histogram'], ['groups', 'histogram', 'facets']]) await t.test(order.join(', '), async t => {
    const { dir, studio, api, search } = setup(t);
    await studio.start();
    for (let i = 0; i < 50; i++) studio.log({ source_type: 'renderer', message: `early line ${i}` });
    assert.ok(await until(async () => (await search('early')).length === 50));
    damageLogFile(dir);
    const answer = async kind => (await api(`logs/${kind}?range=1h&q=early`)).value;
    const answers = [await answer(order[0])];
    assert.ok(await until(async () => (await api('overview')).value.attention.length === 1));
    for (const kind of order.slice(1)) answers.push(await answer(kind));
    assert.deepEqual(answers.map(answer => [answer.damaged, answer.partial]), [[true, true], [true, true], [true, true]]);
  });
});

test('a log file damaged while Studio runs is set aside by the first search or export that meets it, with a notice, and logging goes on', async t => {
  for (const first of ['search', 'export']) await t.test(first, async t => {
    const { dir, studio, api, search } = setup(t);
    await studio.start();
    for (let i = 0; i < 50; i++) studio.log({ source_type: 'renderer', message: `early line ${i}` });
    assert.ok(await until(async () => (await search('early')).length === 50));
    damageLogFile(dir);
    const attention = async () => (await api('overview')).value.attention.map(item => item.text);
    const download = async () => {
      const seen = { destroyed: false, ended: false };
      await api('logs/export?range=1h&format=ndjson', { res: { writeHead() {}, write() { return true; }, end() { seen.ended = true; }, destroy() { seen.destroyed = true; }, on() {}, off() {} } });
      return seen;
    };
    if (first === 'search') {
      const answer = await api('logs/search?range=1h&q=early');
      assert.deepEqual([answer.status, answer.value.damaged], [200, true]);
    } else assert.deepEqual(await download(), { destroyed: true, ended: false });
    const notice = await until(async () => (await attention())[0]);
    assert.match(notice, /^A damaged log file was moved to observability\/set-aside-\d+, and a new one was started\. To clear this notice, delete that folder\.$/);
    assert.equal((await attention()).length, 1);
    studio.log({ source_type: 'renderer', message: 'later line' });
    assert.ok(await until(async () => (await search('later')).length === 1));
    assert.deepEqual(await download(), { destroyed: false, ended: true });
  });
});

test('deleting a dashboard pauses its monitors and stops its log sources; other dashboards and Studio go on', async t => {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  for (const readable of [true, false]) await t.test(readable ? 'the dashboard list is read' : 'the dashboard list can\'t be read', async t => {
    let list = readable ? DASHBOARDS : null;
    let healthy = true;
    const site = http.createServer((req, res) => { res.statusCode = healthy ? 200 : 500; res.end(); });
    const received = [];
    const hook = http.createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; received.push(JSON.parse(body).title); res.end(); });
    for (const server of [site, hook]) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { site.close(); hook.close(); });
    const { root, studio, api, search } = setup(t, { listDashboards: async () => { if (!list) throw new Error('unreadable'); return list; } });
    const monitor = (id, scope, more) => ({ id, name: id, scope, interval: 60, timeout: 5, failures: 1, retryInterval: 20, successes: 1, paused: false, tags: [], parent: null, notify: { channels: ['c1'] }, ...more });
    const web = { type: 'http', http: { url: `http://127.0.0.1:${site.address().port}/`, method: 'GET', accept: ['200-299'] } };
    const source = (id, scope, more) => ({ id, name: id, scope, resource: '', ...more });
    writeFileSync(join(root, 'observability.json'), JSON.stringify({ version: 1, settings: { syslog: { enabled: true, port, udp: true, tcp: false } }, channels: [{ id: 'c1', name: 'Hook', type: 'webhook', url: `http://127.0.0.1:${hook.address().port}/` }],
      monitors: [monitor('lab-web', LAB, web), monitor('lab-push', LAB, { type: 'push', push: { tokenHash: hashToken('lab-push-token-0123'), period: 3600, grace: 60 } }), monitor('home-web', 'default', web), monitor('studio-web', 'studio', web)],
      sources: [source('lab-app', LAB, { kind: 'https', tokenHash: hashToken('lab-intake-token-0123456789') }), source('lab-router', LAB, { kind: 'syslog', address: '127.0.0.1' }), source('home-app', 'default', { kind: 'https', tokenHash: hashToken('home-intake-token-0123456789') }), source('studio-app', 'studio', { kind: 'https', tokenHash: hashToken('studio-intake-token-0123456789') })] }));
    await studio.start();
    const intake = async token => {
      let answer;
      await studio.handlePublic({ method: 'POST', url: '/studio/ingest/logs', headers: { authorization: `Bearer ${token}` } }, { setHeader() {} }, '/studio/ingest/logs', { json: (_, status) => { answer = status; }, readBody: async () => ({ message: 'hello' }), clientIp: () => '192.0.2.9' });
      return answer;
    };
    const client = dgram.createSocket('udp4');
    t.after(() => client.close());
    const unknown = async () => (await api('config')).value.storage.unknownSyslogSenders ?? 0;
    let sent = 0;
    const syslog = async () => {
      const before = await unknown();
      const word = `syslogprobe${++sent}`;
      await new Promise(resolve => client.send(`<11>1 - host app - - - ${word}`, port, '127.0.0.1', resolve));
      return until(async () => ((await unknown()) > before ? 'refused' : (await search(word)).length ? 'kept' : null));
    };
    const checkIn = async () => {
      let answer;
      await studio.handlePublic({ method: 'GET', url: '/studio/push/lab-push-token-0123?status=down', headers: {} }, { setHeader() {} }, '/studio/push/lab-push-token-0123', { json: (_, status, value) => { answer = [status, value]; }, readBody: async () => null, clientIp: () => '192.0.2.9' });
      return answer;
    };
    assert.equal(await intake('lab-intake-token-0123456789'), 202);
    assert.equal(await syslog(), 'kept');
    list = readable ? DASHBOARDS.filter(entry => entry.id !== LAB) : null;
    await studio.forgetDashboard(LAB);
    const stored = JSON.parse(readFileSync(join(root, 'observability.json'), 'utf8')).monitors.map(item => [item.id, item.paused]);
    assert.deepEqual(stored, [['lab-web', true], ['lab-push', true], ['home-web', false], ['studio-web', false]]);
    const state = async id => (await api(`monitors/${id}`)).value?.monitor?.state;
    assert.ok(await until(async () => (await state('lab-web')) === 'paused'));
    assert.ok(await until(async () => (await state('lab-push')) === 'paused'));
    assert.notEqual(await state('home-web'), 'paused');
    healthy = false;
    for (const id of ['lab-web', 'home-web']) await api(`monitors/${id}/check`, { body: {} });
    assert.deepEqual(await checkIn(), [200, { ok: true }]);
    assert.ok(await until(() => received.length > 0));
    assert.ok(await until(async () => (await state('home-web')) === 'down'));
    assert.deepEqual([await state('lab-web'), await state('lab-push')], ['paused', 'paused']);
    assert.ok(received.every(title => !title.includes('lab-')), received.join(', '));
    assert.equal(await intake('lab-intake-token-0123456789'), readable ? 401 : 202);
    assert.equal(await syslog(), readable ? 'refused' : 'kept');
    assert.equal(await intake('home-intake-token-0123456789'), 202);
    assert.equal(await intake('studio-intake-token-0123456789'), 202);
  });
});

test('log intake takes 60 requests a minute from one address, and other addresses are not held up', async t => {
  let clock = Date.now();
  const { root, studio } = setup(t, { now: () => clock });
  writeFileSync(join(root, 'observability.json'), JSON.stringify({ version: 1, sources: [{ id: 's1', name: 'App', kind: 'https', scope: 'default', resource: '', tokenHash: hashToken('intake-token-0123456789') }] }));
  await studio.start();
  const send = async address => {
    const headers = {};
    let answer;
    await studio.handlePublic({ method: 'POST', url: '/studio/ingest/logs', headers: { authorization: 'Bearer intake-token-0123456789' } }, { setHeader: (name, value) => { headers[name] = value; } }, '/studio/ingest/logs', { json: (_, status, value) => { answer = { status, code: value.code, headers }; }, readBody: async () => ({ message: 'hello' }), clientIp: () => address });
    return answer;
  };
  for (let i = 0; i < 60; i++) assert.equal((await send('192.0.2.1')).status, 202, `request ${i + 1}`);
  const refused = await send('192.0.2.1');
  assert.deepEqual([refused.status, refused.code], [429, 'RATE_LIMITED']);
  assert.ok(Number(refused.headers['retry-after']) > 0);
  assert.equal((await send('192.0.2.2')).status, 202);
  clock += 60001;
  assert.equal((await send('192.0.2.1')).status, 202);
});

test('a card\'s certificate is checked unless its service turned that off (owner decision D1)', async t => {
  const fixture = name => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
  const server = https.createServer({ key: fixture('self-signed-localhost.key'), cert: fixture('self-signed-localhost.pem') }, (req, res) => res.end('ok'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { studio } = setup(t);
  await studio.start();
  const url = `https://127.0.0.1:${server.address().port}/`;
  const cards = [['unset', undefined], ['on', true], ['off', false]];
  for (const name of ['Card', 'Same card']) await studio.syncCards({ id: 'default' }, cards.map(([panel, checkCertificate]) => ({ panel, check: 'web', url, name, checkCertificate })));
  const states = await until(async () => { const panels = await studio.panelStatus('default'); return cards.every(([panel]) => panels?.[panel]) ? Object.fromEntries(cards.map(([panel]) => [panel, panels[panel].state])) : null; });
  assert.deepEqual(states, { unset: 'down', on: 'down', off: 'up' });
});

test('a sign-in line on the console is not stored as an ordinary log line', async t => {
  t.mock.method(console, 'log', () => {});
  const { studio, search } = setup(t);
  await studio.start();
  studio.captureConsole();
  console.log('studio-auth', '{"type":"sign-in-failed","ip":"192.0.2.4"}');
  console.log('an ordinary line');
  studio.auditEvent({ type: 'sign-in-failed', ip: '192.0.2.4' }, null);
  assert.ok(await until(async () => (await search('type:auth.sign-in-failed')).length === 1 && (await search('type:studio.log ordinary')).length === 1));
  assert.deepEqual((await search('type:studio.log')).filter(event => /studio-auth|192\.0\.2\.4/.test(event.message)), []);
});

test('an alert or saved search that names no dashboard is kept when the dashboard list can\'t be read', async t => {
  let readable = true;
  const { api, studio } = setup(t, { listDashboards: async () => { if (!readable) throw new Error('unreadable'); return DASHBOARDS; } });
  await studio.start();
  const hook = (await api('config', { body: { kind: 'channel', action: 'save', item: { name: 'Hook', type: 'webhook', url: 'https://hook.example.com/x' } } })).value.item;
  const save = async kind => (await api('config', { body: { kind, action: 'save', item: { name: `${kind} ${readable}`, query: 'refused dashboard:Nowhere', range: '1h', channels: [hook.id] } } })).status;
  assert.deepEqual([await save('alert'), await save('view')], [400, 400]);
  readable = false;
  assert.deepEqual([await save('alert'), await save('view')], [200, 200]);
});

test('no answer about the settings repeats a header value or a channel secret', async t => {
  const { api, studio } = setup(t);
  await studio.start();
  const answers = [];
  const save = async (kind, item, id, loaded) => { const answer = await api('config', { body: { kind, action: 'save', id, loaded, item } }); assert.equal(answer.status, 200, JSON.stringify(answer.value)); answers.push(answer.value); return answer.value.item; };
  const monitor = await save('monitor', { name: 'API', scope: 'default', type: 'http', interval: 600, http: { url: 'http://127.0.0.1:1/', headers: [{ name: 'Authorization', value: 'hidden-header' }] } });
  const hook = await save('channel', { name: 'Hook', type: 'webhook', url: 'https://hook.example.com/hidden-path', secret: 'hidden-secret' });
  await save('channel', { name: 'Phone', type: 'gotify', url: 'https://push.example.com/hidden-path', token: 'hidden-token' });
  await save('channel', { name: 'Renamed', type: 'webhook', url: '', secret: '' }, hook.id, hook);
  const config = (await api('config')).value;
  answers.push(config, (await api(`monitors/${monitor.id}`)).value);
  assert.deepEqual(config.monitors[0].http.headers, [{ name: 'Authorization', valueSet: true }]);
  assert.deepEqual(config.channels.map(({ name, urlSet, secretSet, tokenSet }) => [name, urlSet, secretSet, tokenSet]), [['Renamed', true, true, undefined], ['Phone', true, undefined, true]]);
  assert.deepEqual(answers.at(-1).definition.http.headers, [{ name: 'Authorization', valueSet: true }]);
  assert.doesNotMatch(JSON.stringify(answers), /hidden/);
});

test('a person reads the metrics of their own dashboards only, never another dashboard\'s or Studio\'s', async t => {
  const { dir, studio, api } = setup(t);
  mkdirSync(dir);
  const db = openMain(dir);
  for (const scope of ['default', LAB, 'studio']) db.run("INSERT INTO metric_series (scope, resource, name, created, last_seen) VALUES (?, 'host', 'cpu', ?, ?)", scope, Date.now(), Date.now());
  db.close();
  await studio.start();
  const member = { user: { role: 'user', username: 'sam', id: 'u2' }, fresh: () => true, operations: id => ({ monitoring: id === 'default', logs: true }) };
  const list = async current => [...new Set((await api('metrics/list', { current })).value.series.map(series => series.scope))].sort();
  assert.deepEqual(await list(member), ['default']);
  assert.deepEqual(await list(ADMIN), [LAB, 'default', 'studio'].sort());
  const status = async (scope, current) => (await api(`metrics?scope=${scope}&resource=host&name=cpu`, { current })).status;
  assert.deepEqual([await status('default', member), await status(LAB, member), await status('studio', member)], [200, 404, 404]);
  assert.deepEqual([await status(LAB, ADMIN), await status('studio', ADMIN)], [200, 200]);
});

test('a log search that takes long does not hold up the monitoring engine or the server', async t => {
  const { dir, studio, search } = setup(t);
  mkdirSync(dir);
  const storage = createStorage({ dir, journal: 'DELETE' });
  storage.streams.logs.write([{ id: 'e1', ts: Date.now(), received: Date.now(), severity: 6, category: 'application', source_type: 'studio', source_id: 's', scope: 'default', event_type: 'log', message: 'slow search target', fields: {}, fingerprint: 'f', resource: null, panel: null, error_class: null, actor: null, correlation: null }]);
  storage.main.run("UPDATE segment SET closed = 1, day = '20000101'");
  storage.close();
  await studio.start();
  const lock = openDatabase(join(dir, 'logs', '000001.db'), { journal: 'DELETE' });
  let found = null;
  try {
    lock.exec('BEGIN EXCLUSIVE');
    const searching = search('target').then(events => { found = events; });
    await wait(200);
    const start = Date.now();
    assert.equal((await studio.health()).storage, 'ok');
    assert.ok(Date.now() - start < 1000, `${Date.now() - start} ms`);
    assert.equal(found, null);
    lock.exec('ROLLBACK');
    await searching;
    assert.deepEqual(found.map(event => event.message), ['slow search target']);
  } finally { lock.close(); }
});

test('two administrators with the same Storage or Syslog setting: the first save stays, the rest of the second is saved', async t => {
  const { api, studio, search } = setup(t);
  await studio.start();
  const loaded = (await api('config')).value.settings;
  const save = async (settings, seen = loaded) => (await api('config', { body: { kind: 'settings', settings, loaded: seen } }));
  assert.equal((await save({ logDays: '14', syslog: { port: '5515' } })).status, 200);
  const mixed = await save({ logDays: '60', metricDays: '20', syslog: { port: '5516', udp: false } });
  assert.deepEqual(mixed.value.changedElsewhere, ['logDays', 'port']);
  const { settings } = (await api('config')).value;
  assert.deepEqual(settings, { ...loaded, logDays: 14, metricDays: 20, syslog: { ...loaded.syslog, port: 5515, udp: false } });
  assert.deepEqual(mixed.value.settings, settings);
  assert.deepEqual((await save({ logDays: '60' })).value.changedElsewhere, ['logDays']);
  const missing = await save({ logDays: '60' }, null);
  assert.equal(missing.status, 409);
  assert.equal(missing.value.error, 'This page is out of date. Reload it and try again.');
  assert.equal((await api('config')).value.settings.logDays, 14);
  assert.deepEqual((await save({ logDays: '60' }, settings)).value.changedElsewhere, []);
  assert.ok(await until(async () => (await search('type:ops.settings.changed')).length >= 3));
  assert.equal((await search('type:ops.settings.changed')).length, 3);
});

test('two administrators editing the same Operations item: the first change stays, the rest of the second is saved, and an older view never un-pauses', async t => {
  const { api, studio } = setup(t);
  await studio.start();
  const save = async (item, loaded) => api('config', { body: { kind: 'monitor', action: 'save', id: item.id, item, loaded } });
  const first = (await api('config', { body: { kind: 'monitor', action: 'save', item: { name: 'API', scope: 'default', type: 'push', push: { period: 3600 } } } })).value.item;
  assert.equal((await save({ ...first, name: 'Theirs' }, first)).status, 200);
  assert.equal((await api('config', { body: { kind: 'monitor', action: 'pause', id: first.id } })).status, 200);
  const mixed = await save({ ...first, name: 'Mine', interval: 900 }, first);
  assert.equal(mixed.status, 200);
  assert.deepEqual(mixed.value.changedElsewhere, ['name']);
  const stored = (await api('config')).value.monitors.find(item => item.id === first.id);
  assert.deepEqual([stored.name, stored.interval, stored.paused], ['Theirs', 900, true]);
  assert.deepEqual(mixed.value.item, stored);
  assert.deepEqual((await save({ ...first, name: 'Again' }, first)).value.changedElsewhere, ['name']);
  const missing = await save({ ...first, name: 'Blind' });
  assert.equal(missing.status, 409);
  assert.equal(missing.value.error, 'This page is out of date. Reload it and try again.');
  assert.deepEqual((await save({ ...stored, name: 'Later' }, stored)).value.changedElsewhere, []);
  assert.equal((await api('config')).value.monitors.find(item => item.id === first.id).name, 'Later');
});

test('a card monitor’s notifications saved from an older dialog never un-pause it, and say which setting someone else changed', async t => {
  const { api, studio } = setup(t);
  await studio.start();
  const channel = (await api('config', { body: { kind: 'channel', action: 'save', item: { name: 'Hook', type: 'webhook', url: 'https://hook.example.test' } } })).value.item;
  const save = body => api('config', { body: { kind: 'override', id: 'card:made-up', ...body } });
  assert.equal((await save({ loaded: null, paused: true })).status, 200);
  const late = await save({ loaded: null, paused: false, notify: { channels: [channel.id] } });
  assert.deepEqual([late.status, late.value.changedElsewhere], [200, []]);
  assert.deepEqual([late.value.override.paused, late.value.override.notify.channels], [true, [channel.id]]);
  const stored = (await api('config')).value.overrides['card:made-up'];
  const both = await save({ loaded: null, paused: false, notify: { channels: [channel.id], resendMinutes: 30 } });
  assert.deepEqual(both.value.changedElsewhere, ['notify']);
  assert.deepEqual((await api('config')).value.overrides['card:made-up'], stored);
  const missing = await save({ paused: false });
  assert.equal(missing.status, 409);
});

test('a save from an older view that changes only a secret stores the secret and keeps the other administrator’s name', async t => {
  const { api, studio, root } = setup(t);
  await studio.start();
  const stored = () => JSON.parse(readFileSync(join(root, 'observability.json'), 'utf8'));
  const old = (await api('config', { body: { kind: 'channel', action: 'save', item: { name: 'Chan', type: 'webhook', url: 'https://old.example.test/hook' } } })).value.item;
  assert.equal((await api('config', { body: { kind: 'channel', action: 'save', id: old.id, item: { ...old, name: 'Chan A' }, loaded: old } })).status, 200);
  const late = await api('config', { body: { kind: 'channel', action: 'save', id: old.id, item: { ...old, url: 'https://new.example.test/hook' }, loaded: old } });
  assert.equal(late.status, 200);
  assert.deepEqual(late.value.changedElsewhere, []);
  const channel = stored().channels.find(item => item.id === old.id);
  assert.deepEqual([channel.name, channel.url], ['Chan A', 'https://new.example.test/hook']);
  const monitor = (await api('config', { body: { kind: 'monitor', action: 'save', item: { name: 'API', scope: 'default', type: 'http', interval: 600, http: { url: 'https://watched.example.test', headers: [{ name: 'Authorization', value: 'Bearer old' }] } } } })).value.item;
  assert.equal((await api('config', { body: { kind: 'monitor', action: 'save', id: monitor.id, item: { ...monitor, failures: 5 }, loaded: monitor } })).status, 200);
  const header = await api('config', { body: { kind: 'monitor', action: 'save', id: monitor.id, item: { ...monitor, http: { ...monitor.http, headers: [{ name: 'Authorization', value: 'Bearer new' }] } }, loaded: monitor } });
  assert.equal(header.status, 200);
  const saved = stored().monitors.find(item => item.id === monitor.id);
  assert.deepEqual([saved.failures, saved.http.headers.map(item => item.value)], [5, ['Bearer new']]);
});

test('Logs name session policies and devices as the pages do, and keep the event types', async t => {
  const { studio, search } = setup(t);
  await studio.start();
  for (const type of ['policy-changed', 'sessions-revoked', 'session-ended', 'signed-in']) studio.auditEvent({ type, by: 'u1' }, { username: 'robin' });
  assert.ok(await until(async () => (await search('type:auth.*')).length === 4));
  const events = Object.fromEntries((await search('type:auth.*')).map(event => [event.event_type, event.message]));
  assert.deepEqual(events, {
    'auth.policy-changed': 'robin: session policy changed',
    'auth.sessions-revoked': 'robin: devices signed out',
    'auth.session-ended': 'robin: device signed out',
    'auth.signed-in': 'robin: signed in',
  });
});
