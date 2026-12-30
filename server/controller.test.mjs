import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createStudioServer, NATIVE_BODY_BUDGET, NATIVE_BODY_LIMIT, NATIVE_PROTOCOL, UPSTREAM_COMMIT } from './index.mjs';
import { base32Decode, hotp, tokenHash, totpStep } from './auth/primitives.mjs';
import { createAuthStore } from './auth/store.mjs';
import { ConfigError, createConfigStore } from './config.mjs';
import { dashboardConfigDir } from './dashboard-paths.mjs';
import { RendererError } from './renderer-pool.mjs';
import { addressMainDashboard, seedMainAddress } from './fixtures/main-address.mjs';
import { withLoadedValues } from './fixtures/loaded-values.mjs';

const HOST = 'localhost:3001';
const ORIGIN = `http://${HOST}`;
const PASSWORD = 'correct horse battery staple';
const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
const HTML = { accept: 'text/html' };
const APP = '- Lab:\n    - App:\n        href: https://app.example.test\n';
const WIDGET = '- Lab:\n    - App:\n        href: https://app.example.test\n        widget:\n          type: pfsense\n          url: https://app.example.test\n';
const FILE_FIELDS = /"(?:servicesYaml|widgetsYaml|bookmarksYaml|settingsYaml|dockerYaml|kubernetesYaml|proxmoxYaml|customCss|customJs|settingsConfig|services|serviceWidgets)"/;

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(condition, message = 'the expected state', timeout = 8000) {
  const deadline = process.hrtime.bigint() + BigInt(timeout) * 1000000n;
  while (!(await condition())) {
    if (process.hrtime.bigint() > deadline) assert.fail('Timed out waiting for ' + message);
    await new Promise(resolve => setImmediate(resolve));
  }
}
async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; }

async function setup(t, { services = '[]\n', widgets = '[]\n', sources = [], native, beforeStart, address, signIn = false, ...options } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-controller-'));
  const configDir = path.join(root, 'config'), stateDir = path.join(root, 'state'), rendererDir = path.join(root, 'renderer');
  await fs.mkdir(configDir);
  for (const name of ['.next/static', 'public']) await fs.mkdir(path.join(rendererDir, name), { recursive: true });
  for (const name of ['server.js', '.next/BUILD_ID', '.next/build-manifest.json']) await fs.writeFile(path.join(rendererDir, name), 'fixture');
  for (const [name, text] of [['services.yaml', services], ['widgets.yaml', widgets], ['settings.yaml', 'title: Controller test\n'], ['bookmarks.yaml', '[]\n'], ['docker.yaml', '{}\n'], ['kubernetes.yaml', '{}\n'], ['proxmox.yaml', '{}\n']]) await fs.writeFile(path.join(configDir, name), text);
  const calls = [], natives = new Map(), closes = [], answers = [];
  const answerNative = async (entry, req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = { dashboard: entry.id, url: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
    calls.push(call);
    if (await native?.(call, res)) return;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/studio/sources') return res.end(JSON.stringify({ protocolVersion: NATIVE_PROTOCOL, upstreamCommit: UPSTREAM_COMMIT, sources, warnings: [] }));
    if (req.url === '/api/studio/collect') return res.end(JSON.stringify({ results: Object.fromEntries(JSON.parse(call.body).panels.map(panel => [panel.id, { values: [{ field: 'load', value: 3, format: 'plain' }] }])) }));
    if (req.url === '/api/studio/status-targets') return res.end(JSON.stringify({ targets: Object.fromEntries(JSON.parse(call.body).panels.map(panel => [panel.id, { check: 'web', url: 'https://app.example.test' }])) }));
    res.end('{}');
  };
  const rendererPool = {
    async acquire(entry) {
      if (!natives.has(entry.id)) natives.set(entry.id, (async () => { const server = http.createServer((req, res) => answerNative(entry, req, res)); return { server, port: await listen(server) }; })());
      const { port } = await natives.get(entry.id);
      return { origin: new URL(`http://127.0.0.1:${port}`), release() {} };
    },
    async drain() {}, async drainAll() {}, async close() { closes.push('renderer'); },
  };
  await beforeStart?.({ configDir, stateDir });
  const app = createStudioServer({ configDir, stateDir, rendererDir, rendererPool, allowedHosts: HOST, publicOrigin: ORIGIN, auth: signIn ? 'on' : 'off', collectMs: 0, archiveSweepMs: 0, ...options });
  const remote = {};
  app.server.prependListener('connection', socket => { if (remote.address) Object.defineProperty(socket, 'remoteAddress', { value: remote.address }); });
  const port = await listen(app.server);
  t.after(async () => {
    app.server.closeAllConnections();
    await app.shutdown({ graceMs: 0 });
    for (const pending of natives.values()) { const { server } = await pending; server.closeAllConnections(); await new Promise(done => server.close(done)); }
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (target, { method = 'GET', headers = {}, body, cookie } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, agent: false, headers: { host: HOST, ...(cookie ? { cookie } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', error => reject(Object.assign(error, { received: Buffer.concat(chunks).toString('utf8'), status: res.statusCode })));
      res.on('end', () => { const buffer = Buffer.concat(chunks), text = buffer.toString('utf8'); answers.push(JSON.stringify(res.headers) + text); let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, buffer, text, json }); });
    });
    req.on('error', reject);
    req.end(body);
  });
  const post = async (target, value, { cookie, headers = {} } = {}) => request(target, { method: 'POST', cookie, body: JSON.stringify(await withLoadedValues(request, target, value, cookie)), headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-studio-request': '1', ...headers } });
  if (!signIn && !address) await addressMainDashboard({ port, host: HOST, origin: ORIGIN });
  const context = { app, root, configDir, stateDir, port, remote, calls, closes, answers, request, post };
  context.create = async (slug, extra = {}, cookie) => {
    const { revision } = (await request('/studio/api/dashboards', { cookie })).json;
    const made = await post('/studio/api/dashboards', { revision, action: 'create', name: slug, slug, ...extra }, { cookie });
    assert.equal(made.status, 200, made.text);
    return made.json.dashboard;
  };
  return context;
}

const cookieOf = response => [].concat(response.headers['set-cookie'] ?? []).map(value => value.split(';')[0]).find(value => /^studio_session=./.test(value));
async function enroll({ post }, started) {
  assert.equal(started.status, 200, started.text);
  const { token } = started.json;
  const totp = await post('/studio/auth/enroll/totp/start', { token });
  await post('/studio/auth/enroll/totp/confirm', { token, code: hotp(base32Decode(totp.json.secret), totpStep()) });
  const finished = await post('/studio/auth/enroll/finish', { token });
  assert.equal(finished.status, 200, finished.text);
  return cookieOf(finished);
}
async function administrator(context) {
  const cookie = await enroll(context, await context.post('/studio/auth/setup/start', { username: 'admin', displayName: 'Admin', password: PASSWORD }));
  const { revision, dashboards } = (await context.request('/studio/api/dashboards', { cookie })).json;
  if (!dashboards[0].slug) assert.equal((await context.post('/studio/api/dashboards', { revision, action: 'update', id: 'default', name: 'Main dashboard', slug: 'home' }, { cookie })).status, 200);
  return cookie;
}
async function member(context, admin, grant = { level: 'view' }) {
  const invited = await context.post('/studio/auth/admin/invite', { username: 'member', displayName: 'Member' }, { cookie: admin });
  assert.equal(invited.status, 200, invited.text);
  const { id } = invited.json.user;
  const cookie = await enroll(context, await context.post('/studio/auth/invite/start', { invite: new URL(invited.json.link).hash.slice(1), password: PASSWORD }));
  const share = async (value, dashboardId = 'default') => { const shared = await context.post('/studio/auth/admin/grants', { dashboardId, grants: [{ subject: 'user:' + id, ...value }] }, { cookie: admin }); assert.equal(shared.status, 200, shared.text); };
  if (grant) await share(grant);
  return { id, cookie, share };
}
const discovered = () => {
  const id = 'discovered-service-0123456789abcdef0123456789abcdef';
  return { id, kind: 'service', title: 'Found', group: 'Lab', nativeLocator: { discovered: true, discoveryId: id, serviceId: id, groupPath: ['Lab'], name: 'Found', origin: 'docker' } };
};
async function charted(context, slug = 'home') {
  const { json } = await context.request(`/${slug}/studio/api/board`);
  const board = { ...json.board, panels: json.board.panels.map(panel => ({ ...panel, look: { blocks: [{ id: 'b1', type: 'chart' }] }, behaviour: { status: 'web' } })) };
  const saved = await context.post(`/${slug}/studio/api/board`, { revision: json.revision, board });
  assert.equal(saved.status, 200, saved.text);
  return saved.json;
}
const logged = (spy, text) => spy.mock.calls.map(call => call.arguments.map(String).join(' ')).filter(line => line.includes(text));

test('an error after an answer began to stream ends the connection without a second answer', async t => {
  const f = await setup(t);
  f.app.observability.handlePublic = async (req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('first part'); await new Promise(resolve => setImmediate(resolve)); throw new Error('broke half-way'); };
  const failure = await f.request('/studio/push/abcdefghijklmnop').then(() => null, error => error);
  assert.ok(failure, 'the answer is cut off, not completed');
  assert.equal(failure.status, 200);
  assert.equal(failure.received, 'first part');
});

test('a widget catalog that could not be read is read again on the next request', async t => {
  const fresh = await import('./index.mjs?catalog-retry');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-catalog-'));
  const readFile = fs.readFile;
  let broken = true;
  fs.readFile = (file, ...rest) => (broken && String(file).endsWith('catalog.json') ? Promise.reject(Object.assign(new Error('busy'), { code: 'EMFILE' })) : readFile(file, ...rest));
  syncBuiltinESMExports();
  const app = fresh.createStudioServer({ configDir: path.join(root, 'config'), stateDir: path.join(root, 'state'), upstream: 'http://127.0.0.1:9', allowedHosts: HOST, publicOrigin: ORIGIN, auth: 'off', observability: false, collectMs: 0, archiveSweepMs: 0 });
  t.after(async () => { fs.readFile = readFile; syncBuiltinESMExports(); await app.shutdown({ graceMs: 0 }); await fs.rm(root, { recursive: true, force: true }); });
  t.mock.method(console, 'error', () => {});
  const port = await listen(app.server);
  await addressMainDashboard({ port, host: HOST, origin: ORIGIN });
  const get = () => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/home/studio/catalog.json', agent: false, headers: { host: HOST } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject));
  assert.equal(await get(), 500);
  broken = false;
  assert.equal(await get(), 200);
});

test('a dashboard that keeps failing to load is logged once per reason, and its readiness address says the reason', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const f = await setup(t, { address: true, beforeStart: async ({ configDir }) => { await seedMainAddress(configDir); await fs.writeFile(path.join(configDir, 'settings.yaml'), 'title: [\n'); } });
  for (let attempt = 0; attempt < 3; attempt += 1) assert.equal((await f.request('/home/api/anything')).status, 503);
  assert.equal(logged(errors, 'is not ready (INVALID_YAML)').length, 1);
  const ready = await f.request('/studio/config-ready');
  assert.equal(ready.status, 503);
  assert.match(ready.json.error, /settings\.yaml contains invalid YAML at line/);
  const settings = path.join(f.configDir, 'settings.yaml');
  await fs.rm(settings);
  await fs.symlink('/dev/null', settings);
  for (let attempt = 0; attempt < 2; attempt += 1) assert.equal((await f.request('/home/api/anything')).status, 503);
  assert.equal(logged(errors, 'is not ready (UNSAFE_PATH)').length, 1);
  assert.equal(logged(errors, 'is not ready (').length, 2);
});

test('a file-system error is never shown to a browser, not even to an administrator', async t => {
  t.mock.method(console, 'error', () => {});
  const open = fs.open;
  const secret = '/app/config/private-volume/services.yaml';
  const f = await setup(t, { signIn: true, address: true, beforeStart: async ({ configDir }) => {
    await seedMainAddress(configDir);
    t.mock.method(fs, 'open', (file, ...rest) => (file === path.join(configDir, 'services.yaml') ? Promise.reject(Object.assign(new Error(`EACCES: permission denied, open '${secret}'`), { code: 'EACCES' })) : open(file, ...rest)));
  } });
  const cookie = await administrator(f);
  const page = await f.request('/home', { cookie, headers: HTML });
  assert.equal(page.status, 503);
  assert.match(page.text, /can&#39;t load right now/);
  assert.doesNotMatch(page.text, /class="detail"|EACCES|private-volume/);
  const ready = await f.request('/studio/config-ready', { cookie });
  assert.equal(ready.status, 503);
  assert.equal(ready.json.error, 'Configuration or state storage is not writable.');
  assert.doesNotMatch(ready.text, /private-volume/);
});

test('a connection test the renderer cannot finish answers 502 and is logged, and the renderer gives an address less time than the controller waits', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  let mode = 'drop';
  const f = await setup(t, { native: ({ url }, res) => { if (url !== '/api/studio/connection-test') return false; if (mode === 'drop') res.destroy(); return true; } });
  const request = http.request, waits = [];
  t.mock.method(http, 'request', (...args) => {
    const options = args.find(value => value?.path === '/api/studio/connection-test');
    if (!options) return request(...args);
    waits.push(options.timeout);
    return request(...args.map(value => (value === options ? { ...options, timeout: 50 } : value)));
  });
  for (mode of ['drop', 'hang']) {
    const answer = await f.post('/home/studio/api/connection-test', { status: { check: 'web', address: 'https://slow.example.test' } });
    assert.equal(answer.status, 502, mode);
    assert.equal(answer.json.error, 'The test could not finish. Try again.', mode);
  }
  assert.equal(logged(errors, 'Editor request failed').length, 2);
  const renderer = await fs.readFile(new URL('../homepage/src/pages/api/studio/connection-test.js', import.meta.url), 'utf8');
  const limit = Number(/const TEST_TIMEOUT_MS = ([\d_]+);/.exec(renderer)[1].replaceAll('_', ''));
  assert.ok(waits.length === 2 && waits.every(wait => wait > limit), `${waits} > ${limit}`);
});

test('requests refused because too many arrive at once are not logged', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const f = await setup(t);
  const sockets = [];
  t.after(() => sockets.forEach(socket => socket.destroy()));
  for (let index = 0; index < NATIVE_BODY_BUDGET / NATIVE_BODY_LIMIT; index += 1) {
    const socket = net.connect(f.port, '127.0.0.1');
    sockets.push(socket);
    socket.on('error', () => {});
    socket.write(`POST /home/api/upload HTTP/1.1\r\nHost: ${HOST}\r\nContent-Type: application/json\r\nContent-Length: ${NATIVE_BODY_LIMIT}\r\n\r\n`);
  }
  await until(() => f.app.nativeBodyBytesInFlight === NATIVE_BODY_BUDGET);
  const refused = await f.post('/home/api/upload', {});
  assert.equal(refused.status, 503, refused.text);
  assert.ok(refused.headers['retry-after']);
  assert.deepEqual(logged(errors, 'Editor request failed'), []);
});

test('card check addresses are asked for once per dashboard change, and again after ten minutes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = await setup(t, { services: WIDGET, collectMs: 50 });
  let rounds = 0;
  f.app.observability.syncCards = async () => { rounds += 1; };
  const asked = () => f.calls.filter(call => call.url === '/api/studio/status-targets').length;
  const more = async count => { const from = rounds; await until(() => rounds >= from + count, 'more rounds'); };
  await charted(f);
  await more(4);
  const settled = asked();
  await more(4);
  assert.equal(asked(), settled);
  t.mock.timers.tick(9 * 60000);
  await more(3);
  assert.equal(asked(), settled);
  t.mock.timers.tick(61000);
  await more(3);
  assert.equal(asked(), settled + 1);
  const { json } = await f.request('/home/studio/api/state');
  assert.equal((await f.post('/home/studio/api/save', { revision: json.revision, settingsYaml: 'title: Changed\n' })).status, 200);
  await more(3);
  assert.equal(asked(), settled + 2);
});

test('people who may arrange a dashboard cannot delete or duplicate its pages and widgets', async t => {
  const f = await setup(t, { signIn: true, services: APP });
  const admin = await administrator(f);
  const { cookie } = await member(f, admin, { level: 'arrange' });
  const { revision, board } = (await f.request('/home/studio/api/board', { cookie })).json;
  const ids = board.panels.map(panel => panel.id);
  for (const [name, change] of [['page-delete', { pageId: 'home' }], ['page-duplicate', { pageId: 'home' }], ['widgets-delete', { ids }], ['widgets-duplicate', { ids }]]) {
    const answer = await f.post('/home/studio/api/' + name, { revision, ...change }, { cookie });
    assert.equal(answer.status, 403, name);
  }
  assert.equal((await f.request('/home/studio/api/board', { cookie })).json.revision, revision);
});

test('hiding a discovered widget and changing the appearance answer with the board, never the configuration files', async t => {
  const f = await setup(t, { signIn: true, services: APP, sources: [discovered()] });
  const admin = await administrator(f);
  const { cookie } = await member(f, admin, { level: 'arrange' });
  const { revision } = (await f.request('/home/studio/api/board', { cookie })).json;
  const hidden = await f.post('/home/studio/api/discovery-visibility', { revision, id: discovered().id, hidden: true }, { cookie });
  assert.equal(hidden.status, 200, hidden.text);
  const look = await f.post('/home/studio/api/appearance', { revision: hidden.json.revision, config: { theme: 'light' } }, { cookie });
  assert.equal(look.status, 200, look.text);
  for (const answer of [hidden, look]) {
    assert.ok(answer.json.board.panels.length);
    assert.doesNotMatch(answer.text, FILE_FIELDS);
  }
});

test('an uploaded image may be cached for good, because its address names its content', async t => {
  const f = await setup(t);
  const { json } = await f.post('/home/studio/api/images', { kind: 'logo', name: 'a.png', image: PNG });
  const bytes = Buffer.from(PNG.split(',')[1], 'base64');
  assert.equal(json.image.id, createHash('sha256').update('logo').update(bytes).digest('hex').slice(0, 24));
  const answer = await f.request('/home/studio/api/images/' + json.image.id);
  assert.equal(answer.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.ok(answer.buffer.equals(bytes));
});

test('a chart history probe the renderer cannot finish answers 502 with its own error', async t => {
  t.mock.method(console, 'error', () => {});
  let mode;
  const f = await setup(t, { services: WIDGET, native: ({ url }, res) => { if (url !== '/api/studio/collect') return false; if (mode === 'drop') res.destroy(); else { res.statusCode = mode === 'refused' ? 500 : 200; res.end(mode === 'refused' ? '{}' : 'not JSON'); } return true; } });
  const { board } = (await f.request('/home/studio/api/board')).json;
  const { id } = board.panels.find(panel => panel.kind === 'serviceWidget');
  for (mode of ['refused', 'text', 'drop']) {
    const answer = await f.post('/home/studio/api/history/probe', { panel: id });
    assert.deepEqual([answer.status, answer.json], [502, { error: 'Collection failed', code: 'HISTORY_COLLECT_FAILED' }], mode);
  }
});

test('anyone who can view a dashboard reads the history of its widgets, and of no others', async t => {
  const f = await setup(t, { signIn: true, services: APP });
  const admin = await administrator(f);
  const { cookie } = await member(f, admin);
  const { board } = (await f.request('/home/studio/api/board', { cookie })).json;
  const own = await f.request('/home/studio/api/history?panel=' + encodeURIComponent(board.panels[0].id), { cookie });
  assert.equal(own.status, 200, own.text);
  assert.match(own.headers['cache-control'], /no-store/);
  assert.equal((await f.request('/home/studio/api/history?panel=not-here', { cookie })).status, 404);
});

test('asking which numbers a widget has starts its history, and adds nothing when it already has a recent one', async t => {
  const f = await setup(t, { services: WIDGET });
  const { board } = (await f.request('/home/studio/api/board')).json;
  const { id } = board.panels.find(panel => panel.kind === 'serviceWidget');
  const points = async () => (await f.request('/home/studio/api/history?range=1h&panel=' + encodeURIComponent(id))).json;
  assert.deepEqual((await points()).points, []);
  assert.equal((await f.post('/home/studio/api/history/probe', { panel: id })).status, 200);
  const started = await points();
  assert.equal(started.points.length, 1);
  assert.deepEqual(started.latest.values, { load: 3 });
  assert.equal((await f.post('/home/studio/api/history/probe', { panel: id })).status, 200);
  assert.deepEqual(await points(), started);
});

test('checking a status address sends on a saved connection\'s address, never its key, user name or password', async t => {
  const f = await setup(t, { native: ({ url }, res) => { if (url !== '/api/studio/connection-test') return false; res.end(JSON.stringify({ ok: true, kind: 'up', message: 'Up' })); return true; } });
  const check = address => f.post('/home/studio/api/connection-test', { status: { check: 'web', address } });
  const tests = () => f.calls.filter(call => call.url === '/api/studio/connection-test').length;
  for (const address of ['{{STUDIO_CONNECTION_0123456789ABCDEF_KEY}}', 'https://e.example.test/{{STUDIO_CONNECTION_0123456789ABCDEF_PASSWORD}}', '{{STUDIO_CONNECTION_0123456789ABCDEF_USERNAME}}', '{{STUDIO_CONNECTION_0123456789ABCDEF_URL}}/more']) {
    const { json } = await check(address);
    assert.equal(json.ok, false, address);
    assert.equal(json.kind, 'address', address);
  }
  assert.equal(tests(), 0);
  assert.equal((await check('{{STUDIO_CONNECTION_0123456789ABCDEF_URL}}')).json.ok, true);
  assert.equal(tests(), 1);
});

test('saved connections are for administrators, and no answer ever holds what they keep secret', async t => {
  const f = await setup(t, { signIn: true });
  const cookie = await administrator(f);
  const other = await member(f, cookie, { level: 'arrange' });
  const secrets = { key: 'hidden-key-1', username: 'hidden-user-1', password: 'hidden-password-1' };
  const added = await f.post('/home/studio/api/connections', { action: 'add', name: 'Media', url: 'https://media.example.test', ...secrets }, { cookie });
  assert.equal(added.status, 200, added.text);
  const { id } = added.json.connection;
  const updated = await f.post('/home/studio/api/connections', { action: 'update', id, name: 'Media 2', key: 'hidden-key-2' }, { cookie });
  const listed = await f.request('/home/studio/api/connections', { cookie });
  const exported = await f.request('/home/studio/api/export', { cookie });
  for (const answer of [added, updated, listed, exported]) {
    assert.equal(answer.status, 200, answer.text);
    assert.doesNotMatch(answer.text, /hidden-|"secrets"/);
  }
  assert.deepEqual(exported.json.connections, [{ id, name: 'Media 2', url: 'https://media.example.test' }]);
  for (const connection of [added.json.connection, updated.json.connection, listed.json.connections[0]]) {
    assert.deepEqual(connection.has, { key: true, username: true, password: true });
    assert.deepEqual(Object.keys(connection).filter(key => !['id', 'name', 'url', 'has', 'updatedAt', 'savedBy', 'usedBy'].includes(key)), []);
  }
  assert.equal((await f.request('/home/studio/api/connections', { cookie: other.cookie })).status, 403);
  assert.equal((await f.post('/home/studio/api/connections', { action: 'delete', id }, { cookie: other.cookie })).status, 403);
  assert.equal((await f.request('/home/studio/api/connections', { cookie })).json.connections.length, 1);
});

test('an exported saved widget leaves the keys of its connections behind, and one from before the block widgets imports converted', async t => {
  const f = await setup(t);
  const id = '0123456789ABCDEF';
  const old = { kind: 'serviceWidget', type: 'pfsense', title: 'Edge', config: { url: `{{STUDIO_CONNECTION_${id}_URL}}` }, look: { layout: 'quiet' }, connections: [{ id, name: 'Firewall', url: 'https://fw.example.test', secrets: { key: 'widget-secret' } }] };
  const archive = { ...(await f.request('/home/studio/api/export')).json, savedWidgets: [{ name: 'Edge firewall', widget: old }] };
  const { revision } = (await f.request('/home/studio/api/state')).json;
  const imported = await f.post('/home/studio/api/import', { revision, archive });
  assert.equal(imported.status, 200, imported.text);
  assert.equal(imported.json.importNotes, undefined);
  assert.match(await fs.readFile(path.join(f.stateDir, 'studio-library.json'), 'utf8'), /widget-secret/);
  const exported = await f.request('/home/studio/api/export');
  assert.doesNotMatch(exported.text, /widget-secret/);
  assert.deepEqual(exported.json.savedWidgets, [{ name: 'Edge firewall', widget: { kind: 'serviceWidget', type: 'pfsense', title: 'Edge', config: old.config, look: { blocks: [{ id: 'b1', type: 'quiet' }] } } }]);
});

test('the controller\'s own headers sent by a browser never reach the renderer', async t => {
  const f = await setup(t, { internalToken: 'controller-token' });
  for (const target of ['/home/api/anything', '/home/api/studio/connection-test']) {
    const method = target.endsWith('test') ? 'POST' : 'GET';
    await f.request(target, { method, body: method === 'POST' ? '{}' : undefined, headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-studio-request': '1', 'x-studio-internal': 'controller-token', 'X-Studio-Anything': 'x', 'x-other': 'kept' } });
    const call = f.calls.at(-1);
    assert.equal(call.url, target.slice('/home'.length));
    assert.equal(call.headers['x-other'], 'kept');
    assert.deepEqual(Object.keys(call.headers).filter(name => name.startsWith('x-studio-')), []);
  }
  await f.post('/home/studio/api/connection-test', { status: { check: 'web', address: 'https://a.example.test' } });
  assert.equal(f.calls.at(-1).headers['x-studio-internal'], 'controller-token');
});

test('deleting a personal connection leaves the copy a dashboard uses, key included', async t => {
  const f = await setup(t, { signIn: true });
  const cookie = await administrator(f);
  const mine = await f.post('/home/studio/api/my-connections', { action: 'add', name: 'Media', url: 'https://media.example.test', key: 'personal-key' }, { cookie });
  const { id } = mine.json.connection;
  assert.equal((await f.post('/home/studio/api/my-connections/use', { id }, { cookie })).status, 200);
  assert.equal((await f.post('/home/studio/api/my-connections', { action: 'delete', id }, { cookie })).status, 200);
  assert.deepEqual((await f.request('/home/studio/api/my-connections', { cookie })).json.connections, []);
  assert.deepEqual((await f.request('/home/studio/api/connections', { cookie })).json.connections.map(entry => [entry.id, entry.has.key]), [[id, true]]);
});

test('a saved widget leaves out an icon uploaded to its dashboard and keeps its link, status check and description', async t => {
  const f = await setup(t);
  const { image } = (await f.post('/home/studio/api/images', { kind: 'logo', name: 'a.png', image: PNG })).json;
  const icon = '/studio/api/images/' + image.id;
  const service = { href: 'https://app.example.test', siteMonitor: 'https://app.example.test/up', description: 'Mine', icon };
  const { revision } = (await f.request('/home/studio/api/state')).json;
  const added = await f.post('/home/studio/api/service-widget', { revision, action: 'add', newService: { name: 'App' }, service, type: 'pfsense', config: { url: 'https://app.example.test' } });
  assert.equal(added.status, 200, added.text);
  assert.equal(added.json.services[0].config.icon, icon);
  const saved = await f.post('/home/studio/api/library', { action: 'add', kind: 'widget', scope: 'everyone', name: 'App', panelId: added.json.serviceWidgets[0].id });
  assert.equal(saved.status, 200, saved.text);
  const [entry] = JSON.parse(await fs.readFile(path.join(f.stateDir, 'studio-shared-library.json'), 'utf8')).entries;
  const { icon: omitted, ...kept } = service;
  assert.deepEqual(entry.widget.service, kept);
});

test('while sign-in is locked, only the container\'s own health check gets the full readiness answer', async t => {
  t.mock.method(console, 'error', () => {});
  const f = await setup(t, { signIn: true, publicOrigin: 'http://studio.example.test:3001', allowedHosts: `studio.example.test:3001,${HOST}` });
  const full = await f.request('/studio/application-ready');
  assert.equal(full.status, 200);
  assert.ok(full.json.checks && full.json.buildRevision);
  f.remote.address = '192.0.2.7';
  assert.deepEqual((await f.request('/studio/application-ready')).json, { status: 'ready' });
  assert.equal((await f.request('/home/studio/api/board')).json.code, 'HTTPS_REQUIRED');
});

test('with sign-in on, only administrators and the container\'s own health check see build details', async t => {
  const f = await setup(t, { signIn: true });
  const admin = await administrator(f);
  const { cookie } = await member(f, admin);
  assert.ok((await f.request('/studio/application-ready')).json.version);
  f.remote.address = '192.0.2.7';
  for (const reader of [undefined, cookie]) assert.deepEqual((await f.request('/studio/application-ready', { cookie: reader })).json, { status: 'ready' });
  const full = (await f.request('/studio/application-ready', { cookie: admin })).json;
  assert.ok(full.version && full.checks && full.buildRevision);
});

test('a changed role starts a new undo history, and the key behind it never leaves the server', async t => {
  const spies = ['log', 'error', 'warn'].map(name => t.mock.method(console, name, () => {}));
  const f = await setup(t, { signIn: true, services: APP });
  const admin = await administrator(f);
  const person = await member(f, admin, { level: 'arrange' });
  const editSession = 'editor-one';
  const move = async y => {
    const { revision, board } = (await f.request('/home/studio/api/board', { cookie: person.cookie })).json;
    const saved = await f.post('/home/studio/api/board', { revision, editSession, board: { ...board, panels: board.panels.map(panel => ({ ...panel, rect: { ...panel.rect, y } })) } }, { cookie: person.cookie });
    assert.equal(saved.status, 200, saved.text);
    return saved.json.revision;
  };
  const undo = revision => f.post('/home/studio/api/undo', { revision, editSession }, { cookie: person.cookie });
  assert.equal((await undo(await move(5))).status, 200);
  const revision = await move(9);
  const promoted = await f.post('/studio/auth/admin/update', { id: person.id, role: 'admin' }, { cookie: admin });
  assert.equal(promoted.status, 200, promoted.text);
  const refused = await undo(revision);
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.code, 'NOTHING_TO_UNDO');
  const session = tokenHash(person.cookie.slice('studio_session='.length));
  const keys = ['member', 'admin'].map(role => createHash('sha256').update(JSON.stringify([session, role])).digest('hex').slice(0, 32));
  const seen = f.answers.join('\n') + spies.flatMap(spy => logged(spy, '')).join('\n');
  for (const key of keys) assert.ok(!seen.includes(key));
});

test('Operations is offered to administrators and to anyone with Monitoring or Logs on a dashboard in use', async t => {
  const f = await setup(t, { signIn: true });
  const admin = await administrator(f);
  const { cookie, share } = await member(f, admin);
  const lab = await f.create('lab', {}, admin);
  const offered = async reader => (await f.request('/studio/api/overview', { cookie: reader })).json.operations;
  assert.equal(await offered(admin), true);
  assert.equal(await offered(cookie), false);
  await share({ level: 'view', logs: true }, lab.id);
  assert.equal(await offered(cookie), true);
  await share({ level: 'view', monitoring: true }, lab.id);
  assert.equal(await offered(cookie), true);
  const { revision } = (await f.request('/studio/api/dashboards', { cookie: admin })).json;
  assert.equal((await f.post('/studio/api/dashboards', { revision, action: 'archive', id: lab.id, confirmed: true }, { cookie: admin })).status, 200);
  assert.equal(await offered(cookie), false);
  const open = await setup(t);
  assert.equal((await open.request('/studio/api/overview')).json.operations, false);
});

test('trusted certificates and everyone\'s saved items change only after a recent sign-in, by administrators', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = await setup(t, { signIn: true });
  const admin = await administrator(f);
  const { cookie } = await member(f, admin, { level: 'arrange' });
  const pem = await fs.readFile(new URL('./fixtures/example-ca.pem', import.meta.url), 'utf8');
  const added = await f.post('/studio/api/trusted-certificates', { action: 'add', pem }, { cookie: admin });
  assert.equal(added.status, 200, added.text);
  assert.equal((await f.post('/home/studio/api/connections', { action: 'add', name: 'Media', url: 'https://media.example.test' }, { cookie: admin })).status, 200);
  const items = (await f.request('/studio/api/saved-items', { cookie: admin })).json.items;
  const changes = [
    ['/studio/api/trusted-certificates', { action: 'add', pem }],
    ['/studio/api/trusted-certificates', { action: 'remove', id: added.json.certificates[0].id }],
    ['/studio/api/saved-items', { action: 'rename', place: items[0].place, kind: items[0].kind, id: items[0].id, name: 'Renamed' }],
    ['/studio/api/saved-items', { action: 'delete', place: items[0].place, kind: items[0].kind, id: items[0].id }],
  ];
  for (const [target, change] of changes) assert.equal((await f.post(target, change, { cookie })).status, 403, target);
  for (const target of ['/studio/api/trusted-certificates', '/studio/api/saved-items']) assert.equal((await f.request(target, { cookie })).status, 403, target);
  t.mock.timers.tick(30 * 60000);
  for (const [target, change] of changes) {
    const stale = await f.post(target, change, { cookie: admin });
    assert.equal(stale.status, 401, `${target} ${change.action}`);
    assert.equal(stale.json.code, 'REAUTH_REQUIRED');
  }
  assert.deepEqual((await f.request('/studio/api/trusted-certificates', { cookie: admin })).json.certificates.map(entry => entry.id), [added.json.certificates[0].id]);
  assert.deepEqual((await f.request('/studio/api/saved-items', { cookie: admin })).json.items.map(item => item.name), items.map(item => item.name));
});

test('only signed-in people can report a failed widget to the logs', async t => {
  const report = { errors: [{ message: 'It failed', widget: 'glances' }] };
  for (const signIn of [false, true]) {
    const f = await setup(t, { signIn });
    const cookie = signIn ? await administrator(f) : undefined;
    const events = [];
    f.app.observability.log = event => events.push(event);
    const anonymous = await f.post('/home/studio/api/client-errors', report);
    assert.equal(anonymous.status, signIn ? 401 : 404, anonymous.text);
    assert.deepEqual(events, []);
    if (!signIn) continue;
    assert.equal((await f.post('/home/studio/api/client-errors', report, { cookie })).status, 202);
    assert.deepEqual(events.map(event => event.event_type), ['widget.error']);
  }
});

test('a configuration error keeps its own status for the editor and is a plain "unavailable" everywhere else', async t => {
  const f = await setup(t, { widgets: '- datetime:\n    text_size: xl\n' });
  const { board, revision } = (await f.request('/home/studio/api/board')).json;
  const saved = await f.post('/home/studio/api/library', { action: 'add', kind: 'widget', scope: 'dashboard', name: 'Clock', panelId: board.panels[0].id });
  const stale = await f.post('/home/studio/api/library/use', { scope: 'dashboard', id: saved.json.entry.id, revision: revision + 'x' });
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.json.code, 'REVISION_CONFLICT');
  f.app.observability.handlePublic = async () => { throw new ConfigError('Changed elsewhere.', 'REVISION_CONFLICT', 409); };
  assert.equal((await f.request('/studio/push/abcdefghijklmnop')).status, 503);
});

test('a collection round that is still running is not started again, and one failing dashboard does not stop the rest', async t => {
  t.mock.method(console, 'error', () => {});
  const gate = deferred();
  let hold = false, held = 0, fail = false;
  const f = await setup(t, { services: WIDGET, collectMs: 50, native: async ({ url, dashboard }, res) => {
    if (url !== '/api/studio/collect' || dashboard !== 'default') return false;
    if (fail) { res.statusCode = 500; res.end('{}'); return true; }
    if (hold) { held += 1; await gate.promise; }
    return false;
  } });
  await charted(f);
  const lab = await f.create('lab', { sourceId: 'default' });
  const collected = () => f.calls.filter(call => call.url === '/api/studio/collect' && call.dashboard === lab.id).length;
  await until(() => collected() > 0, 'the second dashboard');
  hold = true;
  await until(() => held === 1, 'a held collection');
  const during = collected();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(held, 1);
  assert.equal(collected(), during);
  fail = true; hold = false; gate.resolve();
  await until(() => collected() >= during + 3, 'rounds past the failing dashboard');
});

test('a collection failure is logged once until a round succeeds, and dashboards that are not set up yet are never logged', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  let fail = false, collects = 0;
  const f = await setup(t, { services: WIDGET, collectMs: 50, native: ({ url }, res) => {
    if (url !== '/api/studio/collect') return false;
    collects += 1;
    if (!fail) return false;
    res.statusCode = 500; res.end('{}');
    return true;
  } });
  await charted(f);
  const failures = (code = 'HISTORY_COLLECT_FAILED') => logged(errors, 'Chart history collection failed: ' + code).length;
  const rounds = async count => { const from = collects; await until(() => collects >= from + count, 'more rounds'); };
  await rounds(2);
  fail = true;
  await rounds(4);
  assert.equal(failures(), 1);
  fail = false;
  await rounds(3);
  fail = true;
  await rounds(3);
  assert.equal(failures(), 2);
  fail = false;
  await rounds(3);
  await fs.rm(path.join(f.configDir, 'studio-dashboards.json'));
  let refreshed = 0;
  const read = f.app.registry.read;
  f.app.registry.read = async () => { refreshed += 1; return read(); };
  await until(() => refreshed >= 3, 'rounds without a dashboard list');
  assert.equal(failures('DASHBOARDS_NOT_READY'), 0);
});

test('an archived dashboard has no card monitors', async t => {
  const f = await setup(t, { services: WIDGET, collectMs: 50 });
  await charted(f);
  const lab = await f.create('lab', { sourceId: 'default' });
  const synced = [];
  f.app.observability.syncCards = async (entry, targets) => { synced.push([entry.id, targets.length]); };
  const last = id => synced.filter(([dashboard]) => dashboard === id).at(-1)?.[1];
  await until(() => last('default') === 1 && last(lab.id) === 1, 'both dashboards');
  const { revision } = (await f.request('/studio/api/dashboards')).json;
  assert.equal((await f.post('/studio/api/dashboards', { revision, action: 'archive', id: lab.id, confirmed: true })).status, 200);
  await until(() => last(lab.id) === 0, 'the archived dashboard to lose its monitors');
  await until(() => last('default') === 1, 'the other dashboard to keep its own');
});

test('card monitors are set before chart numbers are waited for', async t => {
  let cards = 0, cardsAtCollect = null;
  const gate = deferred();
  const f = await setup(t, { services: WIDGET, address: true, collectMs: 1000, beforeStart: async ({ configDir, stateDir }) => {
    await seedMainAddress(configDir);
    const store = createConfigStore({ configDir, stateDir });
    const { revision, board } = await store.initialize();
    await store.saveBoard({ revision, board: { ...board, panels: board.panels.map(panel => ({ ...panel, look: { blocks: [{ id: 'b1', type: 'chart' }] }, behaviour: { status: 'web' } })) } });
  }, native: async ({ url }) => {
    if (url !== '/api/studio/collect') return false;
    cardsAtCollect ??= cards;
    await gate.promise;
    return false;
  } });
  t.after(() => gate.resolve());
  f.app.observability.syncCards = async (entry, targets) => { if (targets.length) cards += 1; };
  await until(() => cardsAtCollect !== null, 'the collection');
  assert.equal(cardsAtCollect, 1);
});

test('the first card round runs within five seconds of the start', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await setup(t, { services: APP, collectMs: 60000 });
  let synced = 0;
  f.app.observability.syncCards = async () => { synced += 1; };
  t.mock.timers.tick(5000);
  await until(() => synced > 0, 'the first round');
});

test('archived dashboards past their time are deleted on their own soon after the start, then hourly', async t => {
  t.mock.method(console, 'log', () => {});
  const gone = [randomUUID(), randomUUID()];
  const entry = (id, index, archivedAt) => ({ id, slug: 'old-' + index, name: 'Old ' + index, archived: true, archivedAt });
  const past = new Date(Date.now() - 40 * 86400000).toISOString();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await setup(t, { observability: false, address: true, archiveSweepMs: undefined, beforeStart: async ({ configDir }) => {
    await seedMainAddress(configDir);
    const file = path.join(configDir, 'studio-dashboards.json');
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    manifest.dashboards.push(entry(gone[0], 0, past), entry(gone[1], 1, new Date().toISOString()));
    await fs.writeFile(file, JSON.stringify(manifest));
    for (const id of gone) await fs.mkdir(dashboardConfigDir(configDir, id), { recursive: true });
  } });
  const ids = async () => (await f.app.registry.read()).dashboards.map(item => item.id);
  assert.deepEqual(await ids(), ['default', ...gone]);
  t.mock.timers.tick(60 * 1000);
  await until(async () => !(await ids()).includes(gone[0]), 'the first sweep');
  assert.ok((await ids()).includes(gone[1]));
  await until(() => fs.access(dashboardConfigDir(f.configDir, gone[0])).then(() => false, () => true), 'its files to go');
  await until(async () => !(await f.app.registry.read()).pendingRemoval, 'the first sweep to finish');
  const file = path.join(f.configDir, 'studio-dashboards.json');
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  manifest.dashboards.find(item => item.id === gone[1]).archivedAt = past;
  await fs.writeFile(file, JSON.stringify(manifest));
  t.mock.timers.tick(60 * 60 * 1000);
  await until(async () => !(await ids()).includes(gone[1]), 'the hourly sweep');
  await until(async () => !(await f.app.registry.read()).pendingRemoval, 'the hourly sweep to finish');
});

test('expired sessions are removed on their own soon after the start, then hourly', async t => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const minutesLeft = (id, minutes) => ({ id, userId: 'ann', method: 'local', createdAt: Date.now() + (minutes - 30 * 24 * 60) * 60000, lastSeenAt: Date.now() });
  const f = await setup(t, { signIn: true, observability: false, archiveSweepMs: undefined, beforeStart: async ({ stateDir }) => {
    const store = createAuthStore({ stateRoot: stateDir });
    await store.initialize();
    await store.mutate(data => { data.users.push({ id: 'ann', username: 'ann', displayName: 'Ann', role: 'admin', status: 'active', source: 'local' }); });
    for (const session of [minutesLeft('over', 0), minutesLeft('soon', 30), minutesLeft('later', 24 * 60)]) await store.sessions.put(session);
    await store.close();
  } });
  const stored = async () => JSON.parse(await fs.readFile(path.join(f.stateDir, 'auth', 'sessions.json'), 'utf8')).sessions.map(session => session.id).join();
  assert.equal(await stored(), 'over,soon,later');
  assert.equal((await f.request('/studio/auth/state')).status, 200);
  t.mock.timers.tick(30 * 1000);
  await until(async () => (await stored()) === 'soon,later', 'the first sweep', 3000);
  t.mock.timers.tick(60 * 60 * 1000);
  await until(async () => (await stored()) === 'later', 'the hourly sweep', 3000);
});

for (const [work, folder] of [['the dashboard list', '.studio-registry-'], ['sign-in storage', path.sep + 'auth' + path.sep]]) {
  test(`shutting down waits for ${work} to finish starting before anything is closed`, async t => {
    const gate = deferred();
    t.after(() => gate.resolve());
    const open = fs.open;
    let waiting = false;
    const f = await setup(t, { signIn: true, beforeStart: ({ configDir, stateDir }) => {
      t.mock.method(fs, 'open', async (file, ...rest) => {
        if (!waiting && String(file).startsWith(folder.startsWith('.') ? path.join(configDir, folder) : stateDir + folder)) { waiting = true; await gate.promise; }
        return open(file, ...rest);
      });
    } });
    await until(() => waiting, 'start-up to reach its first write');
    const stop = f.app.observability.stop;
    f.app.observability.stop = async () => { f.closes.push('monitoring'); await stop(); };
    const closed = f.app.shutdown({ graceMs: 0 });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(f.closes, []);
    gate.resolve();
    await closed;
    assert.deepEqual(f.closes, ['renderer', 'monitoring']);
  });
}

test('with sign-in on, robots.txt names no dashboard address', async t => {
  const f = await setup(t, { signIn: true });
  const cookie = await administrator(f);
  await f.create('family', {}, cookie);
  for (const reader of [undefined, cookie]) {
    const robots = await f.request('/robots.txt', { cookie: reader });
    assert.equal(robots.status, 200);
    assert.equal(robots.text, 'User-agent: *\nDisallow: /\n');
  }
});

test('an unknown address below a dashboard shows Studio\'s own not-found page in a browser; other callers keep the renderer\'s answer', async t => {
  const f = await setup(t, { native: ({ url }, res) => { if (!url.includes('nope')) return false; res.writeHead(404, { 'content-type': 'text/html', 'x-renderer': 'yes' }); res.end('<h1>This page could not be found.</h1>'); return true; } });
  const page = await f.request('/home/nope/deeper', { headers: HTML });
  assert.equal(page.status, 404);
  assert.match(page.text, /<h1>This dashboard isn&#39;t available<\/h1>/);
  assert.match(page.text, /<a href="\/studio\/dashboards">Open Dashboards<\/a>/);
  assert.doesNotMatch(page.text, /could not be found/);
  assert.equal(page.headers['x-renderer'], undefined);
  assert.equal((await f.request('/home/nope/deeper', { method: 'HEAD', headers: HTML })).status, 404);
  for (const [target, headers] of [['/home/nope/deeper', {}], ['/home/api/nope', HTML]]) {
    const passed = await f.request(target, { headers });
    assert.equal(passed.status, 404, target);
    assert.equal(passed.headers['x-renderer'], 'yes', target);
  }
});

test('a busy, failed or unreachable renderer gives a browser the unavailable page and other callers JSON', async t => {
  t.mock.method(console, 'error', () => {});
  let mode = 'answer';
  const f = await setup(t, { native: ({ url }, res) => {
    if (url.startsWith('/api/studio/') || mode === 'answer') return false;
    if (mode === 'drop') res.destroy(); else { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('bad gateway'); }
    return true;
  } });
  const { acquire } = f.app.rendererPool;
  const refusals = {
    busy: new RendererError('All dashboard renderers are busy. Retry shortly, or increase STUDIO_RENDERER_MAX_WORKERS for this deployment.', 'RENDERER_CAPACITY'),
    failed: new RendererError('The dashboard renderer could not start. Check the application logs and runtime files.'),
  };
  f.app.rendererPool.acquire = async entry => { if (refusals[mode]) throw refusals[mode]; return acquire(entry); };
  const unavailable = 'This dashboard renderer is temporarily unavailable. Retry after checking the application logs.';
  for (const [next, status, message] of [['busy', 503, refusals.busy.message], ['failed', 503, refusals.failed.message], ['drop', 502, unavailable], ['bad', 502, unavailable]]) {
    mode = next;
    const page = await f.request('/home', { headers: HTML });
    assert.equal(page.status, status, mode);
    assert.equal(page.headers['content-type'], 'text/html; charset=utf-8', mode);
    assert.match(page.text, /<h1>This dashboard can&#39;t load right now<\/h1>/, mode);
    assert.ok(page.text.includes(`Error ${status}`) && page.text.includes('Try again in a moment. If it keeps happening, ask the person who runs Studio.') && page.text.includes(message), page.text);
    assert.doesNotMatch(page.text, /configuration/, mode);
    if (mode === 'bad') continue;
    for (const [target, headers] of [['/home', {}], ['/home/api/services', HTML]]) {
      const answer = await f.request(target, { headers });
      assert.equal(answer.status, status, `${mode} ${target}`);
      assert.equal(answer.json?.error, message, `${mode} ${target}`);
    }
  }
});

test('a deleted dashboard\'s monitors are paused at once although its folder stays, and a pause that fails is tried again', async t => {
  for (const broken of ['folder', 'pause', 'sign-in']) await t.test(broken, async t => {
    t.mock.method(console, 'error', () => {});
    const f = await setup(t, { signIn: true });
    const cookie = await administrator(f);
    const { id } = await f.create('garden', {}, cookie);
    const saved = await f.post('/studio/api/ops/config', { kind: 'monitor', action: 'save', item: { name: 'Garden site', type: 'http', scope: id, http: { url: 'http://127.0.0.1:9/' } } }, { cookie });
    assert.equal(saved.status, 200, saved.text);
    const paused = async () => JSON.parse(await fs.readFile(path.join(f.stateDir, 'observability.json'), 'utf8')).monitors.map(item => item.paused);
    const change = async body => f.post('/studio/api/dashboards', { revision: (await f.request('/studio/api/dashboards', { cookie })).json.revision, id, ...body }, { cookie });
    assert.equal((await change({ action: 'archive', confirmed: true })).status, 200);
    assert.deepEqual(await paused(), [false]);
    const fail = () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
    const { rm, open, rename } = fs;
    if (broken === 'folder') fs.rm = async (target, ...rest) => (String(target).includes(id) ? fail() : rm(target, ...rest));
    if (broken === 'pause') fs.open = async (target, ...rest) => (path.basename(String(target)).startsWith('.observability-') ? fail() : open(target, ...rest));
    if (broken === 'sign-in') fs.rename = async (from, to) => (path.basename(String(to)) === 'auth.json' ? fail() : rename(from, to));
    const restore = () => Object.assign(fs, { rm, open, rename });
    t.after(restore);
    const deleted = await change({ action: 'delete', confirmName: 'garden' });
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.json.cleanupPending, true);
    assert.deepEqual(await paused(), [broken !== 'pause']);
    const folder = () => fs.stat(dashboardConfigDir(f.configDir, id)).then(() => true, () => false);
    assert.equal(await folder(), broken === 'folder');
    restore();
    const { revision } = await f.app.registry.read();
    assert.deepEqual((await f.app.registry.mutate({ revision, action: 'expire' })).failed, []);
    assert.deepEqual(await paused(), [true]);
    assert.equal(await folder(), false);
    assert.equal((await f.app.registry.read()).pendingRemoval, undefined);
  });
});

test('a restore applied at the start leaves one Activity entry naming the backup and who asked for it', async t => {
  const name = 'studio-backup-20261224-051500.json.gz';
  const f = await setup(t, { signIn: true, restore: { restored: name, before: 'studio-backup-20261224-051600-before-restore.json.gz', by: { id: 'u-ben', username: 'ben', ip: '192.0.2.10' } } });
  const cookie = await administrator(f);
  const { events } = (await f.request('/studio/auth/admin/audit', { cookie })).json;
  const restored = events.filter(event => event.type === 'backup-restored');
  assert.deepEqual(restored.map(({ at, ...event }) => event), [{ type: 'backup-restored', name, by: 'u-ben', byUsername: 'ben', ip: '192.0.2.10' }]);
  const { id } = (await f.request('/studio/auth/admin/overview', { cookie })).json.users[0];
  const made = (await f.post('/studio/api/backups', { action: 'create' }, { cookie })).json.name;
  assert.equal((await f.post('/studio/api/backups', { action: 'restore', name: made, confirmed: true }, { cookie })).status, 202);
  const staged = JSON.parse(await fs.readFile(path.join(f.stateDir, 'studio-restore.json'), 'utf8'));
  assert.deepEqual(staged.by, { id, username: 'admin', ip: '127.0.0.1' });
});

test('Activity records who made, downloaded, uploaded or deleted a backup and who trusted or removed a certificate', async t => {
  const f = await setup(t, { signIn: true });
  const cookie = await administrator(f);
  const { id } = (await f.request('/studio/auth/admin/overview', { cookie })).json.users[0];
  const made = (await f.post('/studio/api/backups', { action: 'create' }, { cookie })).json.name;
  const file = await f.request('/studio/api/backups/file/' + made, { cookie });
  const sent = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: f.port, path: '/studio/api/backups/upload', method: 'POST', agent: false, headers: { host: HOST, cookie, origin: ORIGIN, 'x-studio-request': '1', 'content-type': 'application/gzip' } }, async res => { let text = ''; for await (const chunk of res) text += chunk; resolve(JSON.parse(text)); });
    req.on('error', reject);
    req.end(file.buffer);
  });
  assert.equal((await f.post('/studio/api/backups', { action: 'delete', name: made }, { cookie })).status, 200);
  assert.equal((await f.post('/studio/api/backups', { action: 'delete', name: made }, { cookie })).status, 404);
  const pem = await fs.readFile(new URL('./fixtures/example-ca.pem', import.meta.url), 'utf8');
  const trusted = await f.post('/studio/api/trusted-certificates', { action: 'add', pem }, { cookie });
  assert.equal((await f.post('/studio/api/trusted-certificates', { action: 'add', pem }, { cookie })).status, 400);
  const certificate = trusted.json.certificates.find(entry => entry.source === 'added');
  assert.equal((await f.post('/studio/api/trusted-certificates', { action: 'remove', id: certificate.id }, { cookie })).status, 200);
  assert.equal((await f.post('/studio/api/trusted-certificates', { action: 'remove', id: certificate.id }, { cookie })).status, 404);
  const { events } = (await f.request('/studio/auth/admin/audit', { cookie })).json;
  const recorded = events.filter(event => /^(?:backup|certificate)-/.test(event.type)).reverse();
  assert.deepEqual(recorded.map(event => [event.type, event.name]), [['backup-created', made], ['backup-downloaded', made], ['backup-uploaded', sent.name], ['backup-deleted', made], ['certificate-trusted', certificate.name], ['certificate-removed', certificate.name]]);
  for (const event of recorded) assert.deepEqual([event.by, event.ip, Number.isFinite(Date.parse(event.at)), Object.keys(event).sort().join()], [id, '127.0.0.1', true, 'at,by,byUsername,ip,name,type']);
});

test('Activity records each dashboard, default look, platform CSS, dashboard file and saved item change once, with its name and administrator', async t => {
  const f = await setup(t, { signIn: true });
  const cookie = await administrator(f);
  const { id } = (await f.request('/studio/auth/admin/overview', { cookie })).json.users[0];
  const before = (await f.request('/studio/auth/admin/audit', { cookie })).json.events.length;
  const operations = [];
  t.mock.method(f.app.observability, 'log', event => operations.push(event.event_type));
  t.mock.method(f.app.observability, 'auditEvent', event => operations.push('auth.' + event.type));
  let { revision, dashboards } = (await f.request('/studio/api/dashboards', { cookie })).json;
  const main = dashboards.find(entry => entry.id === 'default').name;
  const change = async body => {
    const answer = await f.post('/studio/api/dashboards', { revision, ...body }, { cookie });
    assert.equal(answer.status, 200, answer.text);
    revision = answer.json.registry.revision;
    return answer.json.dashboard;
  };
  const garden = await change({ action: 'create', name: 'Garden', slug: 'garden' });
  const copy = await change({ action: 'create', name: 'Garden copy', slug: 'garden-copy', sourceId: garden.id, copyAccess: true });
  await change({ action: 'update', id: garden.id, name: 'Yard', slug: 'garden' });
  await change({ action: 'update', id: garden.id, name: 'Yard', slug: 'yard' });
  await change({ action: 'archive', id: copy.id, confirmed: true });
  await change({ action: 'restore', id: copy.id });
  await change({ action: 'archive', id: copy.id, confirmed: true });
  await change({ action: 'delete', id: copy.id, confirmName: 'Garden copy' });
  await change({ action: 'retention', days: 90 });
  await change({ action: 'retention', days: 'never' });
  const look = (await f.request('/studio/api/platform', { cookie })).json;
  const { backgroundChoices, baseChoices, ...stored } = look;
  assert.ok(backgroundChoices && baseChoices);
  const cssOnly = await f.post('/studio/api/platform', { ...stored, css: '.studio { color: red; }' }, { cookie });
  assert.equal(cssOnly.status, 200, cssOnly.text);
  const { backgroundChoices: _choices, baseChoices: _bases, ...afterCss } = cssOnly.json;
  assert.equal((await f.post('/studio/api/platform', { ...afterCss, accent: '#336699' }, { cookie })).status, 200);
  const { revision: state } = (await f.request('/home/studio/api/state', { cookie })).json;
  assert.equal((await f.post('/home/studio/api/save', { revision: state, settingsYaml: 'title: Changed\n' }, { cookie })).status, 200);
  const exported = await f.request('/home/studio/api/export', { cookie });
  assert.equal(exported.status, 200);
  const { revision: again } = (await f.request('/home/studio/api/state', { cookie })).json;
  assert.equal((await f.post('/home/studio/api/import', { revision: again, archive: exported.json }, { cookie })).status, 200);
  const saved = await f.post('/home/studio/api/my-connections', { action: 'add', name: 'Media', url: 'https://media.example.test' }, { cookie });
  assert.equal(saved.status, 200, saved.text);
  const item = (await f.request('/studio/api/saved-items', { cookie })).json.items.find(entry => entry.name === 'Media');
  assert.equal((await f.post('/studio/api/saved-items', { action: 'rename', place: item.place, kind: item.kind, id: item.id, name: 'Media look' }, { cookie })).status, 200);
  assert.equal((await f.post('/studio/api/saved-items', { action: 'delete', place: item.place, kind: item.kind, id: item.id }, { cookie })).status, 200);
  const { events } = (await f.request('/studio/auth/admin/audit', { cookie })).json;
  const NEW = /^(?:dashboard-|retention-changed|default-look-changed|platform-css-changed|saved-item-|access-changed)/;
  const recorded = events.slice(0, events.length - before).filter(event => NEW.test(event.type)).reverse();
  assert.deepEqual(recorded.map(event => [event.type, event.name ?? event.days ?? null]), [
    ['dashboard-created', 'Garden'],
    ['dashboard-duplicated', 'Garden copy'],
    ['access-changed', 'Garden copy'],
    ['dashboard-renamed', 'Yard'],
    ['dashboard-address-changed', 'Yard'],
    ['dashboard-archived', 'Garden copy'],
    ['dashboard-restored', 'Garden copy'],
    ['dashboard-archived', 'Garden copy'],
    ['dashboard-deleted', 'Garden copy'],
    ['retention-changed', 90],
    ['retention-changed', null],
    ['platform-css-changed', null],
    ['default-look-changed', null],
    ['dashboard-files-changed', main],
    ['dashboard-exported', main],
    ['dashboard-imported', main],
    ['saved-item-renamed', 'Media look'],
    ['saved-item-deleted', 'Media look'],
  ]);
  for (const event of recorded) assert.deepEqual([event.by, event.byUsername ?? event.username, event.ip], [id, 'admin', '127.0.0.1'], event.type);
  assert.deepEqual(recorded.filter(event => event.type.startsWith('saved-item-')).map(event => event.userId), [id, id]);
  const dashboardLines = operations.filter(type => /dashboard/.test(type) && !/files|exported|imported/.test(type));
  assert.deepEqual(dashboardLines, ['dashboard.create', 'dashboard.create', 'dashboard.update', 'dashboard.update', 'dashboard.archive', 'dashboard.restore', 'dashboard.archive', 'dashboard.delete', 'dashboard.retention', 'dashboard.retention']);
});

test('an owner renaming a Just me item from an older list keeps the name an administrator gave it, and is told', async t => {
  const f = await setup(t, { signIn: true });
  const cookie = await administrator(f);
  const added = await f.post('/home/studio/api/my-connections', { action: 'add', name: 'Media', url: 'https://media.example.test' }, { cookie });
  const connection = added.json.connection;
  const item = (await f.request('/studio/api/saved-items', { cookie })).json.items.find(entry => entry.id === connection.id);
  assert.equal((await f.post('/studio/api/saved-items', { action: 'rename', place: item.place, kind: item.kind, id: item.id, name: 'Named by admin' }, { cookie })).status, 200);
  const account = await f.post('/studio/auth/account/saved', { action: 'rename', kind: 'connection', id: connection.id, name: 'Mine', loaded: { name: 'Media' } }, { cookie });
  assert.deepEqual([account.status, account.json.changedElsewhere], [200, ['name']]);
  const editor = await f.post('/home/studio/api/my-connections', { action: 'update', id: connection.id, name: 'Mine', url: connection.url, loaded: connection }, { cookie });
  assert.deepEqual([editor.status, editor.json.changedElsewhere], [200, ['name']]);
  assert.equal((await f.request('/home/studio/api/my-connections', { cookie })).json.connections[0].name, 'Named by admin');
});

test('Activity records a snapshot restore and each change to a dashboard’s saved connections, with the dashboard, the connection and the administrator', async t => {
  const f = await setup(t, { signIn: true });
  const cookie = await administrator(f);
  const { id } = (await f.request('/studio/auth/admin/overview', { cookie })).json.users[0];
  const before = (await f.request('/studio/auth/admin/audit', { cookie })).json.events.length;
  const main = (await f.request('/studio/api/dashboards', { cookie })).json.dashboards.find(entry => entry.id === 'default').name;
  const { revision } = (await f.request('/home/studio/api/state', { cookie })).json;
  const saved = await f.post('/home/studio/api/save', { revision, settingsYaml: 'title: Changed\n' }, { cookie });
  assert.equal(saved.status, 200, saved.text);
  const [snapshot] = (await f.request('/home/studio/api/backups', { cookie })).json;
  assert.ok(snapshot?.id, 'a snapshot to restore');
  const restored = await f.post('/home/studio/api/restore', { revision: saved.json.revision, backupId: snapshot.id }, { cookie });
  assert.equal(restored.status, 200, restored.text);
  const added = await f.post('/home/studio/api/connections', { action: 'add', name: 'Media', url: 'https://media.example.test' }, { cookie });
  assert.equal(added.status, 200, added.text);
  const connection = added.json.connection.id;
  assert.equal((await f.post('/home/studio/api/connections', { action: 'update', id: connection, name: 'Media 2' }, { cookie })).status, 200);
  const stale = await f.post('/home/studio/api/connections', { action: 'update', id: connection, name: 'Media old', loaded: { name: 'Media', url: 'https://media.example.test' } }, { cookie });
  assert.deepEqual([stale.status, stale.json.changedElsewhere], [200, ['name']]);
  assert.equal((await f.post('/home/studio/api/connections', { action: 'delete', id: connection }, { cookie })).status, 200);
  assert.equal((await f.post('/home/studio/api/connections', { action: 'delete', id: connection }, { cookie })).status, 404);
  const { events } = (await f.request('/studio/auth/admin/audit', { cookie })).json;
  const recorded = events.slice(0, events.length - before).filter(event => /^(?:snapshot-|connection-)/.test(event.type)).reverse();
  assert.deepEqual(recorded.map(event => [event.type, event.name, event.dashboard]), [
    ['snapshot-restored', main, undefined],
    ['connection-added', 'Media', main],
    ['connection-changed', 'Media 2', main],
    ['connection-deleted', 'Media 2', main],
  ]);
  for (const event of recorded) assert.deepEqual([event.by, event.byUsername, event.ip], [id, 'admin', '127.0.0.1'], event.type);
});

test('an archived dashboard deleted after its time leaves an Activity entry naming it, by Studio itself', async t => {
  t.mock.method(console, 'log', () => {});
  const past = new Date(Date.now() - 40 * 86400000).toISOString();
  const gone = randomUUID();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await setup(t, { signIn: true, observability: false, address: true, archiveSweepMs: undefined, beforeStart: async ({ configDir }) => {
    await seedMainAddress(configDir);
    const file = path.join(configDir, 'studio-dashboards.json');
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    manifest.dashboards.push({ id: gone, slug: 'old', name: 'Old garden', archived: true, archivedAt: past });
    await fs.writeFile(file, JSON.stringify(manifest));
    await fs.mkdir(dashboardConfigDir(configDir, gone), { recursive: true });
  } });
  const cookie = await administrator(f);
  t.mock.timers.tick(60 * 1000);
  await until(async () => !(await f.app.registry.read()).dashboards.some(item => item.id === gone), 'the sweep');
  await until(async () => !(await f.app.registry.read()).pendingRemoval, 'the sweep to finish');
  const deletedEntries = async () => (await f.request('/studio/auth/admin/audit', { cookie })).json.events.filter(event => event.type === 'dashboard-deleted');
  await until(async () => (await deletedEntries()).length > 0, 'the Activity entry');
  const deleted = await deletedEntries();
  assert.deepEqual(deleted.map(({ type, name, reason, by, ip }) => ({ type, name, reason, by, ip })), [{ type: 'dashboard-deleted', name: 'Old garden', reason: 'archive-time-passed', by: undefined, ip: undefined }]);
});
