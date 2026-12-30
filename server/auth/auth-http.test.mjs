import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createStudioServer, NATIVE_PROTOCOL, UPSTREAM_COMMIT } from '../index.mjs';
import { SIGN_IN_MARKER } from '../dashboard-paths.mjs';
import { base32Decode, hotp, totpStep } from './primitives.mjs';
import { checkHealth } from '../../scripts/healthcheck.mjs';
import { withLoadedValues } from '../fixtures/loaded-values.mjs';
const onPrimary = target => (/^\/(?:api\/|studio\/(?:api\/(?!dashboards|overview|ops\/|preview|platform|backups|saved-items|trusted-certificates)|catalog\.json|edit|settings)|_next\/(?!static\/))/.test(target) ? '/home' + target : target);


const HOST = 'localhost:3001';
const ORIGIN = `http://${HOST}`;
const PASSWORD = 'correct horse battery staple';

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return server.address().port;
}
async function close(server) {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
}

async function setup(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'homepage-studio-auth-'));
  const configDir = path.join(directory, 'config');
  const stateDir = path.join(directory, 'state');
  await fs.mkdir(configDir);
  await fs.writeFile(path.join(configDir, 'services.yaml'), '[]\n');
  await fs.writeFile(path.join(configDir, 'widgets.yaml'), '[]\n');
  await fs.writeFile(path.join(configDir, 'settings.yaml'), 'title: Auth test\n');
  await fs.writeFile(path.join(configDir, 'bookmarks.yaml'), '[]\n');
  for (const file of ['docker.yaml', 'kubernetes.yaml', 'proxmox.yaml']) await fs.writeFile(path.join(configDir, file), '{}\n');
  const upstreamCalls = [];
  const upstream = http.createServer((req, res) => {
    upstreamCalls.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.url === '/api/studio/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ protocolVersion: NATIVE_PROTOCOL, upstreamCommit: UPSTREAM_COMMIT, buildRevision: 'unreleased' })); }
    if (req.url === '/api/studio/sources') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ protocolVersion: NATIVE_PROTOCOL, upstreamCommit: UPSTREAM_COMMIT, sources: [], warnings: [] })); }
    if (req.url === '/api/studio/connection-test') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, kind: 'key', message: 'The key was refused.', errorClass: 'auth' })); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>native</title>');
  });
  const upstreamPort = await listen(upstream);
  const app = createStudioServer({ configDir, stateDir, upstream: `http://127.0.0.1:${upstreamPort}`, allowedHosts: HOST, auth: 'on', publicOrigin: ORIGIN, ...options });
  const port = await listen(app.server);
  t.after(async () => {
    await close(app.server);
    await close(upstream);
    await app.shutdown({ graceMs: 0 }).catch(() => {});
    await fs.rm(directory, { recursive: true, force: true });
  });
  function request(target, { method = 'GET', headers = {}, body, cookie } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: onPrimary(target), method, agent: false, headers: { host: HOST, ...(cookie ? { cookie } : {}), ...headers } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json; try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      req.on('error', reject);
      req.setTimeout(10000, () => req.destroy(new Error('Request timed out.')));
      req.end(body);
    });
  }
  const post = async (target, value, { cookie, headers = {} } = {}) => request(target, { method: 'POST', cookie, body: JSON.stringify(await withLoadedValues(request, target, value, cookie) ?? {}), headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-studio-request': '1', ...headers } });
  return { request, post, port, configDir, stateDir, upstreamPort, upstreamCalls, app };
}

const sessionCookie = response => {
  const value = [].concat(response.headers['set-cookie'] ?? []).map(item => item.split(';')[0]).find(item => item.startsWith('studio_session=') && item.length > 'studio_session='.length);
  assert.ok(value, 'a session cookie is set');
  return value;
};
const currentCode = secret => hotp(base32Decode(secret), totpStep());
const html = { accept: 'text/html,application/xhtml+xml' };

async function createAdmin({ request, post }) {
  const started = await post('/studio/auth/setup/start', { username: 'admin', displayName: 'Admin', password: PASSWORD });
  assert.equal(started.status, 200, started.text);
  const totp = await post('/studio/auth/enroll/totp/start', { token: started.json.token });
  assert.match(totp.json.qr, /^data:image\/svg\+xml;base64,/);
  const confirmed = await post('/studio/auth/enroll/totp/confirm', { token: started.json.token, code: currentCode(totp.json.secret) });
  assert.equal(confirmed.json.enrollment.complete, true);
  const finished = await post('/studio/auth/enroll/finish', { token: started.json.token });
  assert.equal(finished.status, 200, finished.text);
  assert.equal(finished.json.backupCodes.length, 10);
  const cookie = sessionCookie(finished);
  const overview = await request('/studio/api/overview', { cookie });
  assert.equal(overview.json.mainNeedsAddress, true);
  assert.equal(overview.json.suggestedSlug, 'dashboard');
  const dashboardPage = await request('/home/studio/edit', { cookie, headers: html });
  assert.equal(dashboardPage.status, 404, 'nothing answers at an address that was never chosen');
  const registry = await request('/studio/api/dashboards', { cookie });
  const addressed = await post('/studio/api/dashboards', { revision: registry.json.revision, action: 'update', id: 'default', name: 'Main dashboard', slug: 'home' }, { cookie });
  assert.equal(addressed.status, 200, addressed.text);
  assert.equal((await request('/studio/api/overview', { cookie })).json.mainNeedsAddress, false);
  return { cookie, backupCodes: finished.json.backupCodes, request };
}

async function inviteMember({ post }, adminCookie, username = 'member') {
  const invited = await post('/studio/auth/admin/invite', { username, displayName: 'Member' }, { cookie: adminCookie });
  assert.equal(invited.status, 200, invited.text);
  const invite = new URL(invited.json.link).hash.slice(1);
  assert.equal(new URL(invited.json.link).pathname, '/studio/auth/enroll');
  const started = await post('/studio/auth/invite/start', { invite, password: PASSWORD });
  assert.equal(started.status, 200, started.text);
  const totp = await post('/studio/auth/enroll/totp/start', { token: started.json.token });
  await post('/studio/auth/enroll/totp/confirm', { token: started.json.token, code: currentCode(totp.json.secret) });
  const finished = await post('/studio/auth/enroll/finish', { token: started.json.token });
  assert.equal(finished.status, 200, finished.text);
  assert.equal((await post('/studio/auth/invite/details', { invite })).status, 410);
  return { cookie: sessionCookie(finished), backupCodes: finished.json.backupCodes, invited: invited.json.user };
}

test('a fresh install sends everyone to first-administrator setup and locks every dashboard', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const home = await request('/', { headers: html });
  assert.equal(home.status, 302);
  assert.equal(home.headers.location, '/studio/auth/setup');
  const api = await request('/studio/api/board');
  assert.equal(api.status, 401);
  assert.equal(api.json.code, 'SETUP_REQUIRED');
  assert.equal((await request('/api/anything')).status, 401);
  assert.equal(context.upstreamCalls.filter(call => call.url === '/api/anything').length, 0, 'nothing reaches the dashboard before setup');
  const state = await request('/studio/auth/state');
  assert.equal(state.json.setupRequired, true);
  const page = await request('/studio/auth/setup', { headers: html });
  assert.equal(page.status, 200);
  assert.match(String(page.headers['content-security-policy']), /script-src 'self'/);
  const weak = await post('/studio/auth/setup/start', { username: 'admin', password: 'short' });
  assert.equal(weak.status, 400);
  assert.equal(weak.json.code, 'WEAK_PASSWORD');
  const started = await post('/studio/auth/setup/start', { username: 'admin', password: PASSWORD });
  const early = await post('/studio/auth/enroll/finish', { token: started.json.token });
  assert.equal(early.json.code, 'FACTOR_REQUIRED');
  const second = await post('/studio/auth/setup/start', { username: 'intruder', password: PASSWORD });
  assert.equal(second.status, 409);
  assert.equal(second.json.code, 'SETUP_IN_PROGRESS');
});

test('the first administrator signs in, sees everything, and setup closes for good', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const access = await request('/studio/api/access', { cookie: admin.cookie });
  assert.equal(access.status, 200);
  assert.equal(access.json.level, 'admin');
  assert.equal(access.json.user.username, 'admin');
  assert.equal((await request('/studio/api/state', { cookie: admin.cookie })).status, 200);
  const again = await post('/studio/auth/setup/start', { username: 'second', password: PASSWORD });
  assert.equal(again.status, 409);
  assert.equal(again.json.code, 'SETUP_DONE');
  const signIn = await request('/studio/auth/sign-in', { headers: html });
  assert.equal(signIn.status, 200, 'sign-in is available once setup is done');
  await request('/api/native-call', { cookie: admin.cookie + '; studio_flow=x; studio_setup=y; other=1' });
  const forwarded = context.upstreamCalls.find(call => call.url === '/api/native-call');
  assert.ok(forwarded);
  assert.doesNotMatch(String(forwarded.headers.cookie ?? ''), /studio_(session|flow|setup)/);
  assert.match(String(forwarded.headers.cookie ?? ''), /other=1/);
});

test('members only reach dashboards shared with them, at the shared level', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);

  const home = await request('/', { cookie: member.cookie, headers: html });
  assert.equal(home.status, 307);
  assert.equal(home.headers.location, '/studio/dashboards');
  for (const target of ['/studio', '/studio/']) {
    const signedOut = await request(target, { headers: html });
    assert.equal(signedOut.status, 302, target);
    assert.match(signedOut.headers.location, /^\/studio\/auth\/sign-in\?next=/, target);
    const studio = await request(target, { cookie: member.cookie, headers: html });
    assert.equal(studio.status, 307, target);
    assert.equal(studio.headers.location, '/studio/dashboards', target);
  }
  assert.deepEqual((await request('/studio/api/overview', { cookie: member.cookie })).json.dashboards, []);
  assert.equal((await request('/studio/api/board', { cookie: member.cookie })).status, 404, 'an unshared dashboard looks like a missing one');
  assert.equal((await request('/studio/api/history?panel=missing&range=24h', { cookie: member.cookie })).status, 404);
  assert.equal((await request('/studio/api/history?panel=missing&range=24h')).status, 401, 'chart history needs sign-in');
  const list = await request('/studio/api/dashboards', { cookie: member.cookie });
  assert.deepEqual(list.json.dashboards, []);

  const shared = await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level: 'view' }] }, { cookie: admin.cookie });
  assert.equal(shared.status, 200, shared.text);
  const access = await request('/studio/api/access', { cookie: member.cookie });
  assert.equal(access.json.level, 'view');
  assert.equal((await request('/studio/api/board', { cookie: member.cookie })).status, 200);
  assert.equal((await request('/home', { cookie: member.cookie, headers: html })).status, 200);
  const board = await request('/studio/api/board', { cookie: member.cookie });
  const arrange = await post('/studio/api/board', { revision: board.json.revision, board: board.json.board }, { cookie: member.cookie });
  assert.equal(arrange.status, 403);
  for (const target of ['/studio/api/state', '/studio/api/export', '/studio/api/backups', '/studio/ready']) {
    assert.equal((await request(target, { cookie: member.cookie })).status, 403, target);
  }
  assert.equal((await post('/studio/api/save', { revision: board.json.revision }, { cookie: member.cookie })).status, 403);
  assert.equal((await request('/studio/api/history?panel=missing&range=24h', { cookie: member.cookie })).status, 404, 'viewers reach chart history');
  assert.equal((await post('/studio/api/history/probe', { panel: 'missing' }, { cookie: member.cookie })).status, 403);
  assert.equal((await request('/studio/auth/admin/overview', { cookie: member.cookie })).status, 403);
  assert.equal((await request('/api/mcp', { cookie: member.cookie })).status, 403, 'the native MCP endpoint stays off with sign-in on');

  await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level: 'arrange' }] }, { cookie: admin.cookie });
  const arranged = await post('/studio/api/board', { revision: board.json.revision, board: board.json.board }, { cookie: member.cookie });
  assert.equal(arranged.status, 200, arranged.text);
  assert.equal(arranged.json.servicesYaml, undefined);
  assert.equal((await post('/studio/api/history/probe', { panel: 'missing' }, { cookie: member.cookie })).status, 404);
  const firstPanel = board.json.board.panels[0];
  if (firstPanel) assert.equal((await post('/studio/api/history/probe', { panel: firstPanel.id, extra: 1 }, { cookie: member.cookie })).status, 404, 'only the panel is sent');
  const appearance = await request('/studio/api/appearance', { cookie: member.cookie });
  assert.equal(appearance.status, 200, appearance.text);
  assert.equal((await request('/studio/api/state', { cookie: member.cookie })).status, 403);
  for (const studioTheme of [
    { note: '{{STUDIO_CONNECTION_0123456789ABCDEF_KEY}}' },
    { env: '{{HOMEPAGE_VAR_REVIEW_SECRET}}' },
    { accent: '{{HOMEPAGE_VAR_REVIEW_SECRET}}' },
    { card: { edge: 'line', label: '{{HOMEPAGE_VAR_REVIEW_SECRET}}' } },
    { pageBackground: { source: 'library', id: '{{HOMEPAGE_VAR_REVIEW_SECRET}}' } },
  ]) {
    const refused = await post('/studio/api/appearance', { revision: appearance.json.revision, config: { studioTheme } }, { cookie: member.cookie });
    assert.equal(refused.status, 400, JSON.stringify(studioTheme));
  }
  const fine = await post('/studio/api/appearance', { revision: appearance.json.revision, config: { studioTheme: { mode: 'light', accent: '#81A8C8', spacing: 'roomy', card: { edge: 'line' } } } }, { cookie: member.cookie });
  assert.equal(fine.status, 200, fine.text);

  const disabled = await post('/studio/auth/admin/update', { id: member.invited.id, disabled: true }, { cookie: admin.cookie });
  assert.equal(disabled.status, 200, disabled.text);
  assert.equal((await request('/studio/api/board', { cookie: member.cookie })).status, 401);
});

test('the bare address, the Dashboards page and the editor pages follow each person and their access', async t => {
  const context = await setup(t);
  const { request, post, upstreamCalls } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const landing = async cookie => (await request('/', { cookie, headers: html })).headers.location;

  assert.equal(await landing(admin.cookie), '/studio/dashboards');
  const page = await request('/studio/dashboards', { cookie: admin.cookie, headers: html });
  assert.equal(page.status, 200);
  assert.match(page.text, /data-page="dashboards"/);
  assert.equal((await post('/studio/auth/account/default-dashboard', { dashboardId: 'default' }, { cookie: admin.cookie })).status, 200);
  assert.equal(await landing(admin.cookie), '/home');
  await post('/studio/auth/account/default-dashboard', { dashboardId: null }, { cookie: admin.cookie });
  assert.equal(await landing(admin.cookie), '/studio/dashboards');

  const registry = await request('/studio/api/dashboards', { cookie: admin.cookie });
  const media = (await post('/studio/api/dashboards', { revision: registry.json.revision, action: 'create', name: 'Media', slug: 'media' }, { cookie: admin.cookie })).json.dashboard;
  await post('/studio/auth/admin/group', { action: 'create', name: 'Family' }, { cookie: admin.cookie });
  await post('/studio/auth/admin/group', { action: 'create', name: 'Movies' }, { cookie: admin.cookie });
  const groups = (await request('/studio/auth/admin/overview', { cookie: admin.cookie })).json.groups;
  const [family, movies] = ['Family', 'Movies'].map(name => groups.find(group => group.name === name));
  assert.equal((await post('/studio/auth/admin/group', { action: 'update', id: family.id, defaultDashboardId: 'default' }, { cookie: admin.cookie })).status, 200);
  assert.equal((await post('/studio/auth/admin/group', { action: 'update', id: movies.id, defaultDashboardId: media.id }, { cookie: admin.cookie })).status, 200);
  assert.equal((await post('/studio/auth/admin/group', { action: 'update', id: movies.id, defaultDashboardId: 'missing' }, { cookie: admin.cookie })).status, 400);
  await post('/studio/auth/admin/update', { id: member.invited.id, groupIds: [family.id, movies.id] }, { cookie: admin.cookie });

  assert.equal(await landing(member.cookie), '/studio/dashboards');
  await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'group:' + family.id, level: 'view' }] }, { cookie: admin.cookie });
  await post('/studio/auth/admin/grants', { dashboardId: media.id, grants: [{ subject: 'group:' + movies.id, level: 'view' }] }, { cookie: admin.cookie });
  assert.equal(await landing(member.cookie), '/home');
  assert.equal((await post('/studio/auth/admin/group', { action: 'move', id: movies.id, direction: 'up' }, { cookie: admin.cookie })).status, 200);
  assert.equal(await landing(member.cookie), '/media');
  assert.equal((await post('/studio/auth/admin/group', { action: 'reorder', ids: [family.id, movies.id] }, { cookie: admin.cookie })).status, 200);
  assert.equal(await landing(member.cookie), '/home');
  assert.equal((await post('/studio/auth/admin/group', { action: 'reorder', ids: [movies.id] }, { cookie: admin.cookie })).status, 409);
  assert.equal((await post('/studio/auth/admin/group', { action: 'reorder', ids: [movies.id, movies.id] }, { cookie: admin.cookie })).status, 409);
  assert.equal((await post('/studio/auth/admin/group', { action: 'reorder', ids: [movies.id, family.id] }, { cookie: admin.cookie })).status, 200);
  assert.equal(await landing(member.cookie), '/media');
  assert.equal((await post('/studio/auth/account/default-dashboard', { dashboardId: 'default' }, { cookie: member.cookie })).status, 200);
  assert.equal(await landing(member.cookie), '/home');
  const other = (await post('/studio/api/dashboards', { revision: (await request('/studio/api/dashboards', { cookie: admin.cookie })).json.revision, action: 'create', name: 'Private', slug: 'private' }, { cookie: admin.cookie })).json.dashboard;
  assert.equal((await post('/studio/auth/account/default-dashboard', { dashboardId: other.id }, { cookie: member.cookie })).status, 400);
  const overview = (await request('/studio/api/overview', { cookie: member.cookie })).json;
  assert.deepEqual(overview.dashboards.map(entry => [entry.name, entry.path, entry.level]), [['Main dashboard', '/home', 'view'], ['Media', '/media', 'view']]);
  assert.equal(overview.landingId, 'default');
  assert.equal(overview.revision, undefined, 'members do not get the registry revision');
  const callsBefore = upstreamCalls.length;
  const drawn = await request('/studio/api/preview/default', { cookie: member.cookie });
  assert.equal(drawn.status, 200, drawn.text);
  assert.ok(Array.isArray(drawn.json.units) && drawn.json.columns === 24);
  assert.equal((await request('/studio/api/preview/' + other.id, { cookie: member.cookie })).status, 404, 'an unshared dashboard has no preview');
  assert.equal((await request('/studio/api/preview/nope', { cookie: member.cookie })).status, 404);
  assert.equal(upstreamCalls.length, callsBefore, 'no preview starts a dashboard');

  const viewEdit = await request('/home/studio/edit', { cookie: member.cookie, headers: html });
  assert.equal(viewEdit.status, 303);
  assert.equal(viewEdit.headers.location, '/home');
  assert.ok(!upstreamCalls.some(call => call.url.includes('studio-edit')));
  await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'group:' + family.id, level: 'arrange' }] }, { cookie: admin.cookie });
  for (const [target, nativePage] of [['/home/studio/edit', 'studio-edit'], ['/home/studio/settings?x=1', 'studio-settings?x=1']]) {
    const opened = await request(target, { cookie: member.cookie, headers: html });
    assert.equal(opened.status, 200, target);
    assert.ok(upstreamCalls.at(-1).url.endsWith(nativePage), upstreamCalls.at(-1).url);
  }
  for (const target of ['/home/studio-edit', '/home/studio-settings', '/home/_next/data/build/studio-edit.json']) {
    assert.equal((await request(target, { cookie: admin.cookie })).status, 404, target);
  }
  assert.equal((await post('/home/studio/edit', {}, { cookie: admin.cookie })).status, 405);
  const signedOut = await request('/home/studio/edit', { headers: html });
  assert.equal(signedOut.status, 302);
  assert.match(signedOut.headers.location, /^\/studio\/auth\/sign-in\?next=%2Fhome%2Fstudio%2Fedit$/);
});

test('sign-in needs the password and a second factor, and failures stay generic', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const wrong = await post('/studio/auth/password', { username: 'member', password: 'not the password at all' });
  assert.equal(wrong.status, 401);
  const unknown = await post('/studio/auth/password', { username: 'nobody', password: 'not the password at all' });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json.error, wrong.json.error, 'unknown accounts and wrong passwords look the same');
  const first = await post('/studio/auth/password', { username: 'member', password: PASSWORD });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.next, 'second-factor');
  assert.ok(first.json.methods.includes('totp') && first.json.methods.includes('backup'));
  assert.equal(first.headers['set-cookie'], undefined, 'a password alone never creates a session');
  const badCode = await post('/studio/auth/second-factor', { token: first.json.token, method: 'backup', code: 'AAAAA-AAAAA' });
  assert.equal(badCode.status, 401);
  const good = await post('/studio/auth/second-factor', { token: first.json.token, method: 'backup', code: member.backupCodes[0] });
  assert.equal(good.status, 200, good.text);
  assert.equal(good.json.backupCodesLeft, 9);
  const cookie = sessionCookie(good);
  assert.equal((await request('/studio/auth/account', { cookie })).status, 200);
  const again = await post('/studio/auth/password', { username: 'member', password: PASSWORD });
  const reused = await post('/studio/auth/second-factor', { token: again.json.token, method: 'backup', code: member.backupCodes[0] });
  assert.equal(reused.status, 401);
  const out = await post('/studio/auth/sign-out', {}, { cookie });
  assert.equal(out.status, 200);
  assert.equal((await request('/studio/auth/account', { cookie })).status, 401);
});

test('after many wrong guesses a correct password can still finish with its code once the wait is over', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const context = await setup(t);
  const { post } = context;
  const admin = await createAdmin(context);
  const wrong = () => post('/studio/auth/password', { username: 'admin', password: 'not the password at all' });
  const waits = [];
  for (let failed = 0; failed < 16;) {
    const answer = await wrong();
    if (answer.status === 401) { failed++; continue; }
    assert.equal(answer.status, 429, answer.text);
    waits.push(answer.json.error);
    t.mock.timers.tick(Number(answer.headers['retry-after']) * 1000);
  }
  assert.equal(waits[0], 'Too many attempts. Wait 1 second and try again.');
  assert.equal(waits[1], 'Too many attempts. Wait 2 seconds and try again.');
  assert.equal(waits.at(-1), 'Too many attempts. Wait 15 minutes and try again.');
  for (let failed = 0; failed < 4; failed++) assert.equal((await wrong()).status, 401);
  assert.equal((await wrong()).json.error, 'Too many attempts. Wait 1 second and try again.');
  t.mock.timers.tick(15 * 60000);
  const step = await post('/studio/auth/password', { username: 'admin', password: PASSWORD });
  assert.equal(step.status, 200, step.text);
  assert.equal((await post('/studio/auth/second-factor', { token: step.json.token, method: 'backup', code: 'AAAAA-AAAAA' })).status, 401);
  const done = await post('/studio/auth/second-factor', { token: step.json.token, method: 'backup', code: admin.backupCodes[0] });
  assert.equal(done.status, 200, done.text);
});

test('one wrong guess after the longest wait does not close sign-in again', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const context = await setup(t);
  const { post } = context;
  const admin = await createAdmin(context);
  const wrong = () => post('/studio/auth/password', { username: 'admin', password: 'not the password at all' });
  for (let failed = 0; failed < 16;) {
    const answer = await wrong();
    if (answer.status === 401) { failed++; continue; }
    t.mock.timers.tick(Number(answer.headers['retry-after']) * 1000);
  }
  t.mock.timers.tick(15 * 60000);
  assert.equal((await wrong()).status, 401);
  const step = await post('/studio/auth/password', { username: 'admin', password: PASSWORD });
  assert.equal(step.status, 200, step.text);
  const done = await post('/studio/auth/second-factor', { token: step.json.token, method: 'backup', code: admin.backupCodes[0] });
  assert.equal(done.status, 200, done.text);
});

test('auth pages accept cross-site navigation but sign-in actions do not', async t => {
  const context = await setup(t);
  const { request, post } = context;
  await createAdmin(context);
  const crossSite = { ...html, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' };
  assert.equal((await request('/studio/auth/sign-in', { headers: crossSite })).status, 200, 'a bookmark or redirect lands on sign-in');
  assert.equal((await request('/studio/auth/enroll', { headers: crossSite })).status, 200, 'an emailed invitation opens');
  const forged = await post('/studio/auth/password', { username: 'admin', password: PASSWORD }, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(forged.status, 403);
  const noHeader = await request('/studio/auth/password', { method: 'POST', body: JSON.stringify({ username: 'admin', password: PASSWORD }), headers: { 'content-type': 'application/json', origin: ORIGIN } });
  assert.equal(noHeader.status, 403, 'state-changing requests need the editor header');
  const foreignOrigin = await post('/studio/auth/password', { username: 'admin', password: PASSWORD }, { headers: { origin: 'https://evil.example' } });
  assert.equal(foreignOrigin.status, 403);
});

test('the request-origin rules cover every editor endpoint at a dashboard address, and links to the editor still open', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const { cookie } = await createAdmin(context);
  for (const name of ['preferences', 'my-images', 'my-images/delete', 'my-images/use', 'my-connections', 'my-connections/use', 'library', 'library/use', 'client-errors', 'access', 'panel-status']) {
    const target = '/home/studio/api/' + name;
    assert.equal((await post(target, {}, { cookie, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, target + ' cross-site');
    assert.equal((await post(target, {}, { cookie, headers: { origin: 'https://evil.example' } })).status, 403, target + ' foreign origin');
    assert.equal((await request(target, { method: 'POST', cookie, body: '{}', headers: { 'content-type': 'application/json', origin: ORIGIN } })).status, 403, target + ' without the editor header');
  }
  assert.equal((await post('/home/studio/api/preferences', { preferences: {} }, { cookie, headers: { 'sec-fetch-site': 'same-origin' } })).status, 200);
  for (const target of ['/home', '/home/studio/edit', '/home/studio/settings']) {
    assert.equal((await request(target, { cookie, headers: { ...html, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } })).status, 200, target);
  }
});

test('one authenticator code completes one sign-in, even in overlapping requests', async t => {
  const context = await setup(t);
  const { post } = context;
  const started = await post('/studio/auth/setup/start', { username: 'admin', password: PASSWORD });
  const { secret } = (await post('/studio/auth/enroll/totp/start', { token: started.json.token })).json;
  await post('/studio/auth/enroll/totp/confirm', { token: started.json.token, code: currentCode(secret) });
  assert.equal((await post('/studio/auth/enroll/finish', { token: started.json.token })).status, 200);
  const tokens = [];
  for (let index = 0; index < 2; index++) tokens.push((await post('/studio/auth/password', { username: 'admin', password: PASSWORD })).json.token);
  const code = hotp(base32Decode(secret), totpStep() + 1);
  const results = await Promise.all(tokens.map(token => post('/studio/auth/second-factor', { token, method: 'totp', code })));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
});

test("an administrator can't reset their own sign-in", async t => {
  const context = await setup(t);
  const { request, post } = context;
  const { cookie } = await createAdmin(context);
  const member = await inviteMember(context, cookie);
  assert.equal((await post('/studio/auth/admin/update', { id: member.invited.id, role: 'admin' }, { cookie })).status, 200);
  const id = (await request('/studio/auth/account', { cookie })).json.user.id;
  const refused = await post('/studio/auth/admin/reset', { id }, { cookie });
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.code, 'SELF_RESET');
  assert.equal((await request('/studio/auth/account', { cookie })).status, 200, 'the session carries on');
  assert.equal((await post('/studio/auth/admin/reset', { id: member.invited.id }, { cookie })).status, 200);
});

test('with sign-in on, liveness gives the start id but not the version', async t => {
  const { request } = await setup(t);
  for (const target of ['/studio/live', '/studio/health']) {
    const live = await request(target);
    assert.equal(live.status, 200);
    assert.ok(live.json.start);
    assert.equal(live.json.version, undefined, target);
  }
});

test('a malformed preview or backup name is not found, not a server error', async t => {
  const context = await setup(t);
  const { cookie } = await createAdmin(context);
  for (const target of ['/studio/api/preview/%E0%A4%A', '/studio/api/backups/file/%E0%A4%A']) {
    assert.equal((await context.request(target, { cookie })).status, 404, target);
  }
});

test('a failed connection test is logged with its error class, which the browser is not sent', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const { cookie } = await createAdmin(context);
  const tested = await post('/studio/api/connection-test', { widget: { type: 'jellyfin', url: 'https://media.example.test', key: 'typed-in' } }, { cookie });
  assert.deepEqual(tested.json, { ok: false, kind: 'key', message: 'The key was refused.' });
  let event;
  for (let index = 0; index < 100 && !event; index++) {
    event = (await request('/studio/api/ops/logs/search?range=1h&q=jellyfin', { cookie })).json.events?.find(item => item.event_type === 'connection.test-failed');
    if (!event) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(event?.error_class, 'auth');
});

test('an unsafe next address after sign-in falls back to the home page', async t => {
  const context = await setup(t);
  const admin = await createAdmin(context);
  for (const next of ['//evil.example/', 'https://evil.example/', '/\\evil.example', '/studio/auth/sign-out']) {
    const response = await context.request('/studio/auth/sign-in?next=' + encodeURIComponent(next), { cookie: admin.cookie, headers: html });
    assert.equal(response.status, 302);
    assert.equal(response.headers.location, '/', next);
  }
});

test('a save on a full volume says the disk is full, and other storage failures keep their sentence', async t => {
  const context = await setup(t);
  const admin = await createAdmin(context);
  const { request, post } = context;
  const rename = fs.rename;
  const attempts = async code => {
    const failing = t.mock.method(fs, 'rename', (from, to) => (['settings.yaml', 'studio-platform.json', 'auth.json'].includes(path.basename(to)) ? Promise.reject(Object.assign(new Error('storage'), { code })) : rename(from, to)));
    try {
      const board = await request('/studio/api/board', { cookie: admin.cookie });
      const platform = await request('/studio/api/platform', { cookie: admin.cookie });
      return {
        editor: await post('/studio/api/save', { revision: board.json.revision, settingsYaml: 'title: Full\n' }, { cookie: admin.cookie }),
        studioPage: await post('/studio/api/platform', { revision: platform.json.revision, mode: 'light', accent: '#91b09e', base: 'graphite', background: null, css: '' }, { cookie: admin.cookie }),
        signIn: await post('/studio/auth/admin/settings', { deploymentName: 'Full disk' }, { cookie: admin.cookie }),
      };
    } finally { failing.mock.restore(); }
  };
  const full = 'The disk is full. Free space on the configuration or state volume, then try again.';
  const answers = await attempts('ENOSPC');
  for (const [name, answer] of Object.entries(answers)) {
    assert.equal(answer.status, 500, `${name}: ${answer.text}`);
    assert.equal(answer.json.error, full, name);
  }
  assert.equal(answers.editor.json.code, 'ENOSPC');
  assert.equal(answers.studioPage.json.code, 'ENOSPC');
  const denied = await attempts('EACCES');
  assert.equal(denied.editor.json.error, 'The editor could not read or save its configuration. Check the configuration and state volume permissions.');
  assert.equal(denied.studioPage.json.error, 'The dashboard could not be opened. Check the application logs and persistent storage.');
  assert.equal(denied.signIn.json.error, 'Sign-in failed unexpectedly. Check the application logs.');
  for (const answer of Object.values(denied)) assert.equal(answer.status, 500, answer.text);
});

test('sign-in data that cannot be read fails closed', async t => {
  const context = await setup(t);
  await createAdmin(context);
  await context.app.shutdown({ graceMs: 0 });
  const authFile = path.join(context.stateDir, 'auth', 'auth.json');
  await fs.writeFile(authFile, '{not json');
  const directory = path.dirname(context.stateDir);
  const configDir = path.join(directory, 'config');
  const app = createStudioServer({ configDir, stateDir: context.stateDir, upstream: 'http://127.0.0.1:9', allowedHosts: HOST, auth: 'on', publicOrigin: ORIGIN });
  const port = await listen(app.server);
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/', headers: { host: HOST } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
    });
  } finally {
    await close(app.server);
    await app.shutdown({ graceMs: 0 }).catch(() => {});
  }
  assert.equal(response, 503);
});

test('a sign-in marker that cannot be written is logged as such and keeps sign-in and the restore\'s Activity entry', async t => {
  const { writeFile } = fs;
  fs.writeFile = async (target, ...rest) => (path.basename(String(target)) === SIGN_IN_MARKER ? Promise.reject(Object.assign(new Error('read-only'), { code: 'EROFS' })) : writeFile(target, ...rest));
  t.after(() => { fs.writeFile = writeFile; });
  const errors = [];
  const error = console.error;
  console.error = (...line) => errors.push(line.join(' '));
  t.after(() => { console.error = error; });
  const context = await setup(t, { restore: { restored: 'studio-backup-20261230-101500.json.gz' } });
  const state = await context.request('/studio/auth/state');
  assert.equal(state.status, 200);
  assert.equal(state.json.ready, true);
  const { cookie } = await createAdmin(context);
  console.error = error;
  assert.ok(errors.some(line => line.includes(SIGN_IN_MARKER) && line.includes('EROFS')), errors.join('\n'));
  assert.ok(!errors.some(line => line.includes('Sign-in storage is unavailable')), errors.join('\n'));
  const { events } = (await context.request('/studio/auth/admin/audit', { cookie })).json;
  assert.deepEqual(events.filter(event => event.type === 'backup-restored').map(event => event.name), ['studio-backup-20261230-101500.json.gz']);
});

test('a missing auth.json on a deployment that was set up before closes setup, also after a restore without one', async t => {
  const context = await setup(t);
  await createAdmin(context);
  await context.app.shutdown({ graceMs: 0 });
  const configDir = path.join(path.dirname(context.stateDir), 'config');
  await fs.access(path.join(configDir, 'studio-dashboards.initialized'));
  await fs.access(path.join(configDir, SIGN_IN_MARKER));
  const authFile = path.join(context.stateDir, 'auth', 'auth.json');
  const { createBackupStore, applyPendingRestore, parseBackup } = await import('../backups.mjs');
  const backups = createBackupStore({ configRoot: configDir, stateRoot: context.stateDir });
  const made = await backups.create();
  assert.ok(!(await parseBackup(await backups.read(made.name))).files.some(file => file.path.includes(SIGN_IN_MARKER)), 'a backup lists no sign-in marker');
  const fresh = async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'homepage-studio-auth-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const where = { configDir: path.join(directory, 'config'), stateDir: path.join(directory, 'state') };
    await fs.cp(configDir, where.configDir, { recursive: true, filter: source => source === configDir || ['services.yaml', 'widgets.yaml', 'settings.yaml', 'bookmarks.yaml', 'docker.yaml', 'kubernetes.yaml', 'proxmox.yaml'].includes(path.basename(source)) });
    return where;
  };
  const startAgain = async ({ configDir: configRoot = configDir, stateDir = context.stateDir, ...options } = {}) => {
    const errors = [];
    const error = console.error;
    console.error = (...line) => errors.push(line.join(' '));
    const app = createStudioServer({ configDir: configRoot, stateDir, upstream: 'http://127.0.0.1:9', allowedHosts: HOST, auth: 'on', publicOrigin: ORIGIN, ...options });
    const port = await listen(app.server);
    const ask = (target, method = 'GET') => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: target, method, agent: false, headers: { host: HOST, 'content-type': 'application/json', origin: ORIGIN, 'x-studio-request': '1' } }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => { let json; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {} resolve({ status: res.statusCode, json }); });
      });
      req.on('error', reject);
      req.end(method === 'POST' ? JSON.stringify({ username: 'intruder', password: PASSWORD }) : undefined);
    });
    try {
      return { state: await ask('/studio/auth/state'), setup: await ask('/studio/auth/setup/start', 'POST'), ready: await ask('/studio/application-ready'), errors };
    } finally {
      console.error = error;
      await close(app.server);
      await app.shutdown({ graceMs: 0 }).catch(() => {});
    }
  };
  const closed = async (label, result) => {
    for (const name of ['state', 'setup', 'ready']) assert.equal(result[name].status, 503, `${label} ${name}`);
    await assert.rejects(fs.access(authFile), { code: 'ENOENT' }, label);
    assert.ok(result.errors.some(line => line.includes('AUTH_DATA_MISSING') && line.includes('first-administrator setup stays closed')), `${label}: ${result.errors.join('\n')}`);
  };
  const opens = (label, result) => {
    assert.equal(result.state.status, 200, label);
    assert.equal(result.state.json.setupRequired, true, label);
    assert.notEqual(result.setup.status, 503, label);
  };
  const locked = await fresh();
  const lockedStart = await startAgain({ ...locked, publicOrigin: 'http://dashboard.example.test:3001', allowedHosts: 'dashboard.example.test:3001,' + HOST });
  assert.ok(lockedStart.errors.some(line => line.startsWith('Sign-in is locked:')), lockedStart.errors.join('\n'));
  await fs.access(path.join(locked.configDir, 'studio-dashboards.initialized'));
  opens('first start locked for plain HTTP, then fixed', await startAgain(locked));
  const off = await fresh();
  await startAgain({ ...off, auth: 'off' });
  await fs.access(path.join(off.configDir, 'studio-dashboards.initialized'));
  const offBackup = await createBackupStore({ configRoot: off.configDir, stateRoot: off.stateDir }).create();
  opens('dashboards made with sign-in off, then sign-in turned on', await startAgain(off));
  await fs.rm(authFile);
  await closed('removed', await startAgain());
  await closed('restarted', await startAgain());
  await fs.copyFile(path.join(off.stateDir, 'studio-backups', offBackup.name), path.join(context.stateDir, 'studio-backups', offBackup.name));
  await backups.stageRestore(offBackup.name);
  assert.equal((await applyPendingRestore({ configRoot: configDir, stateRoot: context.stateDir, log: { log() {}, error() {} } })).restored, offBackup.name);
  await fs.access(path.join(configDir, SIGN_IN_MARKER));
  await closed('restored from a backup made with sign-in off', await startAgain());
  const seeded = await startAgain({ adminUsername: 'owner', adminPassword: PASSWORD });
  assert.equal(seeded.state.status, 200);
  assert.equal(seeded.state.json.setupRequired, false);
  await fs.access(authFile);
});

test('plain HTTP with sign-in on starts locked and explains the fix', async t => {
  const rendererDir = await fs.mkdtemp(path.join(os.tmpdir(), 'homepage-studio-runtime-'));
  t.after(() => fs.rm(rendererDir, { recursive: true, force: true }));
  for (const name of ['.next/static', 'public']) await fs.mkdir(path.join(rendererDir, name), { recursive: true });
  for (const name of ['server.js', '.next/BUILD_ID', '.next/build-manifest.json']) await fs.writeFile(path.join(rendererDir, name), 'fixture');
  const context = await setup(t, { rendererDir, publicOrigin: 'http://dashboard.example.test:3001', allowedHosts: 'dashboard.example.test:3001,' + HOST });
  const page = await context.request('/', { headers: { ...html, host: 'dashboard.example.test:3001' } });
  assert.equal(page.status, 503);
  assert.match(page.text, /needs HTTPS/);
  for (const address of ['/studio/auth/sign-in?next=%2Fhome', '/studio/auth/setup', '/studio/auth/recovery', '/studio/dashboards', '/studio/admin', '/studio/account', '/studio/operations']) {
    const studio = await context.request(address, { headers: { ...html, host: 'dashboard.example.test:3001' } });
    assert.equal(studio.status, 503, address);
    assert.match(studio.headers['content-type'], /^text\/html/, address);
    assert.match(studio.text, /needs HTTPS/, address);
  }
  assert.equal((await context.request('/studio/auth/state', { headers: { ...html, host: 'dashboard.example.test:3001' } })).json.code, 'HTTPS_REQUIRED');
  const api = await context.request('/studio/api/board', { headers: { host: 'dashboard.example.test:3001' } });
  assert.equal(api.status, 503);
  assert.equal(api.json.code, 'HTTPS_REQUIRED');
  const health = await checkHealth({ url: `http://127.0.0.1:${context.port}/studio/application-ready`, host: 'dashboard.example.test:3001', kind: 'application' });
  assert.equal(health.status, 'ready');
});

test('the command-line recovery link signs in once, for one browser session', async t => {
  const context = await setup(t);
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const { run } = await import('./cli.mjs');
  const lines = [];
  await run(['recover', 'member', '--promote'], { STUDIO_STATE_DIR: context.stateDir, STUDIO_PUBLIC_ORIGIN: ORIGIN }, { log: line => lines.push(line) });
  const link = new URL(lines.join('\n').match(/http:\/\/\S+/)[0]);
  assert.equal(link.pathname, '/studio/auth/recovery');
  const token = link.hash.slice(1);
  assert.equal((await context.post('/studio/auth/recovery/redeem', { token: 'wrong' + token })).status, 410);
  const redeemed = await context.post('/studio/auth/recovery/redeem', { token });
  assert.equal(redeemed.status, 200, redeemed.text);
  assert.doesNotMatch(String(redeemed.headers['set-cookie']), /Max-Age/, 'a recovery session ends with the browser');
  const cookie = sessionCookie(redeemed);
  const account = await context.request('/studio/auth/account', { cookie });
  assert.equal(account.json.recovery, true);
  assert.equal(account.json.user.role, 'admin', '--promote made them an administrator');
  assert.equal(account.json.user.id, member.invited.id);
  assert.equal((await context.post('/studio/auth/recovery/redeem', { token })).status, 410, 'the link works once');
  const listed = [];
  await run(['list'], { STUDIO_STATE_DIR: context.stateDir }, { log: line => listed.push(line) });
  assert.match(listed.join('\n'), /member\tadministrator\tlocal\tactive/);
});

test('a signed-out dashboard inside a frame offers sign-in in a new tab instead of a blocked frame', async t => {
  const context = await setup(t);
  await createAdmin(context);
  const framed = await context.request('/?view=1', { headers: { ...html, 'sec-fetch-dest': 'iframe' } });
  assert.equal(framed.status, 401);
  assert.match(framed.text, /target="_blank"/);
  assert.match(framed.text, /href="http:\/\/localhost:3001\/studio\/auth\/sign-in\?next=%2F%3Fview%3D1"/);
  assert.match(framed.text, /href="">Reload/, 'reload reuses the current address rather than reflecting it');
  assert.doesNotMatch(String(framed.headers['content-security-policy']), /frame-ancestors 'none'/);
  const top = await context.request('/', { headers: html });
  assert.equal(top.status, 302, 'a top-level visit still goes to the sign-in page');
});

test('a refused email is reported to the administrator and recorded in Activity with the server answer', async t => {
  const sent = [];
  const transport = { sendMail: async message => {
    sent.push(message);
    const error = new Error("Can't send mail - all recipients were rejected"); error.code = 'EENVELOPE'; error.responseCode = 550; error.response = '550 5.7.1 Sender address is not verified';
    throw error;
  } };
  const context = await setup(t, { smtpHost: 'smtp.example.test', smtpFromAddress: 'studio@example.test', smtpFromName: 'Family Dashboards', mailTransport: transport });
  const { cookie } = await createAdmin(context);
  const invited = await context.post('/studio/auth/admin/invite', { username: 'mailtest', email: 'person@example.test', sendEmail: true }, { cookie });
  assert.equal(invited.status, 200, invited.text);
  assert.equal(invited.json.emailed, false);
  assert.match(invited.json.emailError, /EENVELOPE 550: 550 5\.7\.1 Sender address is not verified/);
  assert.deepEqual(sent[0].from, { name: 'Family Dashboards', address: 'studio@example.test' });
  const { events } = (await context.request('/studio/auth/admin/audit', { cookie })).json;
  const failure = events.find(event => event.type === 'email-failed');
  assert.equal(failure.kind, 'Invitation');
  assert.match(failure.reason, /not verified/);
  assert.doesNotMatch(JSON.stringify(failure), /password/i);
});

test('monitoring is given the name chosen in Sign-in settings and the platform accent, at once and after a restart', async t => {
  const names = [];
  const post = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) { if (message?.call === 'definitions') names.push(`${message.params.siteName} ${message.params.accent}`); return post.call(this, message, ...rest); });
  const until = async (fn, tries = 100) => { for (let i = 0; i < tries && !fn(); i++) await new Promise(resolve => setTimeout(resolve, 100)); return fn(); };
  const context = await setup(t, { deploymentName: 'Family Hub' });
  const admin = await createAdmin(context);
  assert.equal((await context.post('/studio/auth/admin/settings', { deploymentName: 'The Smiths' }, { cookie: admin.cookie })).status, 200);
  assert.ok(await until(() => names.at(-1) === 'The Smiths #b299be'), names.join(', '));
  const accent = await context.post('/studio/api/platform', { ...(await context.request('/studio/api/platform', { cookie: admin.cookie })).json, backgroundChoices: undefined, baseChoices: undefined, accent: '#2a6f4e' }, { cookie: admin.cookie });
  assert.equal(accent.status, 200, accent.text);
  assert.ok(await until(() => names.at(-1) === 'The Smiths #2a6f4e'), names.join(', '));
  await context.app.shutdown({ graceMs: 0 });
  names.length = 0;
  let release, holding = false;
  const held = new Promise(resolve => { release = resolve; });
  const mkdir = fs.mkdir;
  t.mock.method(fs, 'mkdir', async (target, ...rest) => { if (path.basename(String(target)) === 'auth') { holding = true; await held; } return mkdir(target, ...rest); });
  const again = createStudioServer({ configDir: context.configDir, stateDir: context.stateDir, upstream: `http://127.0.0.1:${context.upstreamPort}`, allowedHosts: HOST, auth: 'on', publicOrigin: ORIGIN, deploymentName: 'Family Hub' });
  t.after(() => again.shutdown({ graceMs: 0 }).catch(() => {}));
  await until(() => names.length > 0, 30);
  assert.ok(holding, 'sign-in start is held where it makes its auth folder');
  release();
  assert.ok(await until(() => names.length > 0));
  assert.deepEqual([...new Set(names)], ['The Smiths #2a6f4e']);
});

test('a dashboard deleted after its archive time has its monitors paused', async t => {
  const context = await setup(t, { archiveSweepMs: 100 });
  const admin = await createAdmin(context);
  const registry = await context.request('/studio/api/dashboards', { cookie: admin.cookie });
  const garden = (await context.post('/studio/api/dashboards', { revision: registry.json.revision, action: 'create', name: 'Garden', slug: 'garden' }, { cookie: admin.cookie })).json.dashboard;
  const save = await context.post('/studio/api/ops/config', { kind: 'monitor', action: 'save', item: { name: 'Shed', scope: garden.id, type: 'http', interval: 600, http: { url: 'http://127.0.0.1:9/' } } }, { cookie: admin.cookie });
  assert.equal(save.status, 200, save.text);
  const archived = await context.post('/studio/api/dashboards', { revision: (await context.request('/studio/api/dashboards', { cookie: admin.cookie })).json.revision, action: 'archive', id: garden.id, confirmed: true }, { cookie: admin.cookie });
  assert.equal(archived.status, 200, archived.text);
  const paused = async () => JSON.parse(await fs.readFile(path.join(context.stateDir, 'observability.json'), 'utf8')).monitors.map(monitor => [monitor.name, monitor.paused]);
  assert.deepEqual(await paused(), [['Shed', false]]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31 * 86400e3 });
  let found;
  for (let i = 0; i < 100 && (found = await paused())[0][1] !== true; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(found, [['Shed', true]]);
});

test('the deployment name comes from the environment, an administrator can change it, and the logo is public', async t => {
  const context = await setup(t, { deploymentName: 'Family Hub' });
  const { request, post } = context;
  for (const [target, type] of [['/favicon.ico', 'image/x-icon'], ['/studio/brand/logo.svg', 'image/svg+xml'], ['/studio/brand/apple-touch-icon.png', 'image/png']]) {
    const response = await request(target);
    assert.equal(response.status, 200, target);
    assert.equal(response.headers['content-type'], type);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  }
  assert.equal((await request('/studio/brand/../index.mjs')).status === 200, false);
  assert.equal((await request('/studio/brand/other.svg')).status === 200, false);
  const setupPage = await request('/studio/auth/setup', { headers: html });
  assert.match(setupPage.text, /<title>Family Hub<\/title>/);
  assert.match(setupPage.text, /data-deployment-name="Family Hub"/);
  assert.match(setupPage.text, /rel="icon" href="\/studio\/brand\/logo.svg"/);
  const admin = await createAdmin(context);
  assert.equal((await request('/studio/api/overview', { cookie: admin.cookie })).json.deploymentName, 'Family Hub');
  const refused = await post('/studio/auth/admin/settings', { deploymentName: '<b>Hub</b>' }, { cookie: admin.cookie });
  assert.equal(refused.status, 400);
  const saved = await post('/studio/auth/admin/settings', { deploymentName: '  The Smiths  ' }, { cookie: admin.cookie });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.settings.deploymentName, 'The Smiths');
  assert.equal(saved.json.deploymentNameDefault, 'Family Hub');
  assert.equal((await request('/studio/api/overview', { cookie: admin.cookie })).json.deploymentName, 'The Smiths');
  assert.match((await request('/studio/account', { cookie: admin.cookie, headers: html })).text, /<title>The Smiths<\/title>/);
  await post('/studio/auth/admin/settings', { deploymentName: '' }, { cookie: admin.cookie });
  assert.equal((await request('/studio/api/overview', { cookie: admin.cookie })).json.deploymentName, 'Family Hub');
  const changes = async () => (await request('/studio/auth/admin/audit', { cookie: admin.cookie })).json.events.filter(event => event.type === 'settings-changed');
  const before = (await changes()).length;
  for (const body of [{}, { deploymentName: '' }, { action: 'x', __proto__: null, emailCode: false }]) assert.equal((await post('/studio/auth/admin/settings', body, { cookie: admin.cookie })).status, 200);
  assert.equal((await changes()).length, before);
  await post('/studio/auth/admin/settings', { deploymentName: 'Hub', emailCode: false }, { cookie: admin.cookie });
  const [latest] = await changes();
  assert.equal((await changes()).length, before + 1);
  assert.deepEqual(latest.fields ?? latest.details?.fields, ['deploymentName']);
});

test('a single sign-on setting left out of a change stays, and a list sent empty is emptied', async t => {
  const context = await setup(t);
  const admin = await createAdmin(context);
  const save = async oidc => (await context.post('/studio/auth/admin/settings', { oidc }, { cookie: admin.cookie })).json.settings.oidc;
  await save({ adminGroups: ['studio-admins'], allowedGroups: ['family'], autoCreate: false });
  assert.deepEqual(await save({ allowedGroups: ['family', 'guests'] }), { adminGroups: ['studio-admins'], allowedGroups: ['family', 'guests'], autoCreate: false });
  assert.deepEqual(await save({ autoCreate: true }), { adminGroups: ['studio-admins'], allowedGroups: ['family', 'guests'], autoCreate: true });
  assert.deepEqual(await save({ adminGroups: [] }), { adminGroups: [], allowedGroups: ['family', 'guests'], autoCreate: true });
});

test('until the main dashboard has an address, administrators are sent to choose it and members never see it', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const started = await post('/studio/auth/setup/start', { username: 'admin', displayName: 'Admin', password: PASSWORD });
  const totp = await post('/studio/auth/enroll/totp/start', { token: started.json.token });
  await post('/studio/auth/enroll/totp/confirm', { token: started.json.token, code: currentCode(totp.json.secret) });
  const cookie = sessionCookie(await post('/studio/auth/enroll/finish', { token: started.json.token }));
  const registry = await request('/studio/api/dashboards', { cookie });
  const kitchen = await post('/studio/api/dashboards', { revision: registry.json.revision, action: 'create', name: 'Kitchen', slug: 'dashboard' }, { cookie });
  assert.equal(kitchen.status, 200, kitchen.text);
  const overview = await request('/studio/api/overview', { cookie });
  assert.equal(overview.json.mainNeedsAddress, true);
  assert.equal(overview.json.suggestedSlug, 'dashboard-2');
  assert.equal(overview.json.dashboards.find(entry => entry.id === 'default').path, null);
  const page = await request('/dashboard', { cookie, headers: html });
  assert.equal(page.status, 303);
  assert.equal(page.headers.location, '/studio/dashboards');
  assert.equal((await request('/dashboard/studio/api/state', { cookie })).status, 200);
  await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [] }, { cookie });
  const member = await inviteMember(context, cookie);
  const shared = await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level: 'view' }] }, { cookie });
  assert.equal(shared.status, 200, shared.text);
  const cards = (await request('/studio/api/overview', { cookie })).json.dashboards;
  assert.deepEqual(cards.find(entry => entry.id === 'default').audience, { groups: [], people: ['Member'] });
  assert.ok(!Number.isNaN(Date.parse(cards.find(entry => entry.id === 'default').lastChanged)));
  const memberView = await request('/studio/api/overview', { cookie: member.cookie });
  assert.equal(memberView.json.mainNeedsAddress, false);
  assert.equal(memberView.json.suggestedSlug, undefined);
  assert.deepEqual(memberView.json.dashboards, []);
  const landing = await request('/', { cookie: member.cookie, headers: html });
  assert.equal(landing.headers.location, '/studio/dashboards');
});

test('a dashboard logo can be changed by anyone who can arrange it, and only administrators set the platform look', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const share = level => post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level }] }, { cookie: admin.cookie });
  assert.equal((await share('view')).status, 200);
  const fallback = await request('/home/studio/logo', { cookie: member.cookie });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers['content-type'], 'image/svg+xml');
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
  assert.equal((await post('/home/studio/api/logo', { image: png }, { cookie: member.cookie })).status, 403, 'viewers cannot change it');
  assert.equal((await share('arrange')).status, 200);
  const saved = await post('/home/studio/api/logo', { image: png }, { cookie: member.cookie });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.logo.type, 'image/png');
  const own = await request('/home/studio/logo', { cookie: member.cookie });
  assert.equal(own.headers['content-type'], 'image/png');
  assert.match(String(own.headers['content-security-policy']), /sandbox/);
  assert.deepEqual((await request('/home/studio/api/access', { cookie: member.cookie })).json.dashboard.logo, saved.json.logo);
  assert.equal((await post('/home/studio/api/logo', { image: 'data:text/html;base64,' + Buffer.from('<script>1</script>').toString('base64') }, { cookie: member.cookie })).status, 400);
  const upload = await post('/home/studio/api/images', { kind: 'background', name: 'sky.png', image: png }, { cookie: member.cookie });
  assert.equal(upload.status, 200, upload.text);
  const imageId = upload.json.image.id;
  const served = await request('/home/studio/api/images/' + imageId, { cookie: member.cookie });
  assert.equal(served.headers['content-type'], 'image/png');
  assert.match(String(served.headers['content-security-policy']), /sandbox/);
  assert.equal(served.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual((await request('/home/studio/api/images', { cookie: member.cookie })).json.images.map(image => image.id), [imageId]);
  const board = await request('/home/studio/api/board', { cookie: member.cookie });
  const pages = [{ ...board.json.board.pages[0], background: { source: 'library', id: imageId } }];
  assert.equal((await post('/home/studio/api/board', { revision: board.json.revision, board: { ...board.json.board, pages } }, { cookie: member.cookie })).status, 200);
  const inUse = await post('/home/studio/api/images/delete', { id: imageId }, { cookie: member.cookie });
  assert.equal(inUse.status, 409);
  assert.deepEqual(inUse.json.details.usedIn, [{ kind: 'page', name: pages[0].name }]);
  const registry = await request('/studio/api/dashboards', { cookie: admin.cookie });
  const copy = await post('/studio/api/dashboards', { revision: registry.json.revision, action: 'create', name: 'Copy', slug: 'copy', sourceId: 'default' }, { cookie: admin.cookie });
  assert.equal(copy.status, 200, copy.text);
  assert.deepEqual((await request('/copy/studio/api/access', { cookie: admin.cookie })).json.dashboard.logo, saved.json.logo);
  assert.equal((await request('/copy/studio/api/images/' + imageId, { cookie: admin.cookie })).headers['content-type'], 'image/png');
  assert.equal((await request('/home/studio/api/connections', { cookie: member.cookie })).status, 403);
  assert.equal((await post('/home/studio/api/connections', { action: 'add', name: 'Router', url: 'https://router.example.org', key: 'k' }, { cookie: member.cookie })).status, 403);
  const added = await post('/home/studio/api/connections', { action: 'add', name: 'Router', url: 'https://router.example.org/', key: 'secret-key-1' }, { cookie: admin.cookie });
  assert.equal(added.status, 200, added.text);
  const connectionId = added.json.connection.id;
  assert.doesNotMatch(added.text, /secret-key-1/);
  const listed = await request('/home/studio/api/connections', { cookie: admin.cookie });
  assert.doesNotMatch(listed.text, /secret-key-1/);
  assert.deepEqual(listed.json.connections.map(entry => [entry.name, entry.url, entry.has.key, entry.usedBy]), [['Router', 'https://router.example.org', true, []]]);
  assert.equal((await post('/home/studio/api/connections', { action: 'add', name: 'x', url: 'https://a.example.org', secret: 1 }, { cookie: admin.cookie })).status, 400);
  const renamed = await post('/home/studio/api/connections', { action: 'update', id: connectionId, name: 'Main router', key: '' }, { cookie: admin.cookie });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.json.connection.has.key, true, 'an empty key keeps the saved one');
  const copy2 = await post('/studio/api/dashboards', { revision: (await request('/studio/api/dashboards', { cookie: admin.cookie })).json.revision, action: 'create', name: 'Copy two', slug: 'copy-two', sourceId: 'default' }, { cookie: admin.cookie });
  assert.equal(copy2.status, 200, copy2.text);
  assert.deepEqual((await request('/copy-two/studio/api/connections', { cookie: admin.cookie })).json.connections.map(entry => [entry.id, entry.name, entry.has.key]), [[connectionId, 'Main router', true]]);
  const removedConnection = await post('/home/studio/api/connections', { action: 'delete', id: connectionId }, { cookie: admin.cookie });
  assert.equal(removedConnection.status, 200, removedConnection.text);
  assert.deepEqual((await request('/home/studio/api/connections', { cookie: admin.cookie })).json.connections, []);
  assert.equal((await request('/copy-two/studio/api/connections', { cookie: admin.cookie })).json.connections.length, 1, 'the copy keeps its own');
  assert.equal((await request('/home/studio/api/my-connections', { cookie: member.cookie })).status, 403);
  assert.equal((await post('/home/studio/api/connection-test', { widget: { type: 'sonarr', url: 'https://tv.example.org' } }, { cookie: member.cookie })).status, 403);
  assert.equal((await post('/home/studio/api/connection-test', { widget: { type: 'sonarr' }, extra: 1 }, { cookie: admin.cookie })).status, 400);
  assert.equal((await post('/home/studio/api/connection-test', { widget: [] }, { cookie: admin.cookie })).status, 400);
  const elsewhere = await post('/home/studio/api/connection-test', { widget: { type: 'sonarr', url: 'https://elsewhere.example.org', key: '{{STUDIO_CONNECTION_0123456789ABCDEF_KEY}}' } }, { cookie: admin.cookie });
  assert.equal(elsewhere.status, 200, elsewhere.text);
  assert.equal(elsewhere.json.ok, false);
  assert.match(elsewhere.json.message, /only sent to its own connection/);
  assert.equal((await post('/home/studio/api/connection-test', { status: { check: 'web', address: 'https://a.example.org' } }, { cookie: member.cookie })).status, 403);
  assert.equal((await post('/home/studio/api/connection-test', { status: { check: 'dns', address: 'https://a.example.org' } }, { cookie: admin.cookie })).status, 400);
  assert.equal((await post('/home/studio/api/connection-test', { status: { check: 'web', address: 'x', extra: 1 } }, { cookie: admin.cookie })).status, 400);
  const keyCheck = await post('/home/studio/api/connection-test', { status: { check: 'web', address: 'https://e.example.org/{{STUDIO_CONNECTION_0123456789ABCDEF_KEY}}' } }, { cookie: admin.cookie });
  assert.equal(keyCheck.json.ok, false);
  assert.match(keyCheck.json.message, /Only a saved connection’s address/);
  const mineAdded = await post('/home/studio/api/my-connections', { action: 'add', name: 'Media server', url: 'https://media.example.org', key: 'personal-key' }, { cookie: admin.cookie });
  assert.equal(mineAdded.status, 200, mineAdded.text);
  assert.doesNotMatch(mineAdded.text, /personal-key/);
  assert.deepEqual((await request('/copy/studio/api/my-connections', { cookie: admin.cookie })).json.connections.map(entry => entry.name), ['Media server']);
  assert.deepEqual((await request('/home/studio/api/connections', { cookie: admin.cookie })).json.connections, [], 'personal ones are not on the dashboard');
  const used = await post('/home/studio/api/my-connections/use', { id: mineAdded.json.connection.id }, { cookie: admin.cookie });
  assert.equal(used.status, 200, used.text);
  assert.equal(used.json.connection.id, mineAdded.json.connection.id);
  assert.equal((await post('/home/studio/api/my-connections/use', { id: mineAdded.json.connection.id }, { cookie: admin.cookie })).status, 200, 'using it again refreshes the copy');
  const mySaved = await request('/studio/auth/account/saved', { cookie: admin.cookie });
  assert.equal(mySaved.status, 200, mySaved.text);
  const media = mySaved.json.items.find(item => item.name === 'Media server');
  assert.equal(media.kind, 'connection');
  assert.ok(media.usedOn.length >= 1);
  assert.doesNotMatch(mySaved.text, /personal-key/);
  assert.deepEqual((await request('/studio/auth/account/saved', { cookie: member.cookie })).json.items, []);
  assert.equal((await request('/studio/api/saved-items', { cookie: member.cookie })).status, 403);
  const everyone = await request('/studio/api/saved-items', { cookie: admin.cookie });
  assert.equal(everyone.status, 200, everyone.text);
  const mediaAdmin = everyone.json.items.find(item => item.name === 'Media server' && item.place.type === 'person');
  assert.ok(mediaAdmin.owner);
  assert.ok(everyone.json.items.some(item => item.kind === 'connection' && item.place.type === 'dashboard' && item.canChange === false));
  assert.doesNotMatch(everyone.text, /personal-key|secret-key/);
  const renamedMine = await post('/studio/auth/account/saved', { action: 'rename', kind: 'connection', id: media.id, name: 'Media box' }, { cookie: admin.cookie });
  assert.equal(renamedMine.status, 200, renamedMine.text);
  assert.ok(renamedMine.json.items.some(item => item.name === 'Media box'));
  assert.equal((await post('/studio/auth/account/saved', { action: 'rename', kind: 'connection', id: media.id, name: 'Media server' }, { cookie: admin.cookie })).status, 200);
  assert.equal((await post('/studio/api/saved-items', { action: 'delete', place: { type: 'dashboard', id: 'default' }, kind: 'connection', id: 'ABCDEF0123456789' }, { cookie: admin.cookie })).status, 400);
  assert.equal((await request('/studio/api/trusted-certificates', { cookie: member.cookie })).status, 403);
  assert.equal((await post('/studio/api/trusted-certificates', { action: 'add', pem: 'x' }, { cookie: member.cookie })).status, 403);
  const trustedList = await request('/studio/api/trusted-certificates', { cookie: admin.cookie });
  assert.equal(trustedList.status, 200, trustedList.text);
  assert.deepEqual(trustedList.json.certificates, []);
  assert.equal((await post('/studio/api/trusted-certificates', { action: 'add', pem: 'not a certificate' }, { cookie: admin.cookie })).status, 400);
  const clash = await post('/home/studio/api/my-connections', { action: 'add', name: 'Media server', url: 'https://other.example.org' }, { cookie: admin.cookie });
  assert.equal(clash.status, 400, 'names are unique within one person too');
  const twin = await post('/copy/studio/api/connections', { action: 'add', name: 'Twin', url: 'https://twin.example.org' }, { cookie: admin.cookie });
  assert.equal(twin.status, 200, twin.text);
  const mineTwin = await post('/home/studio/api/my-connections', { action: 'add', name: 'Twin', url: 'https://twin.example.org' }, { cookie: admin.cookie });
  const taken = await post('/copy/studio/api/my-connections/use', { id: mineTwin.json.connection.id }, { cookie: admin.cookie });
  assert.equal(taken.status, 409);
  assert.equal(taken.json.code, 'CONNECTION_NAME_TAKEN');
  assert.match(taken.json.error, /Choose that one under This dashboard/);
  assert.equal((await post('/home/studio/api/my-connections', { action: 'delete', id: mineTwin.json.connection.id }, { cookie: admin.cookie })).status, 200);
  assert.equal((await post('/home/studio/api/my-connections', { action: 'delete', id: mineAdded.json.connection.id }, { cookie: admin.cookie })).status, 200);
  assert.deepEqual((await request('/home/studio/api/connections', { cookie: admin.cookie })).json.connections.map(entry => [entry.name, entry.has.key]), [['Media server', true]], 'the dashboard keeps its copy');
  assert.equal((await post('/home/studio/api/images/delete', { id: imageId, confirm: true }, { cookie: member.cookie })).status, 200);
  assert.equal((await request('/home/studio/api/images/' + imageId, { cookie: member.cookie })).status, 404);
  assert.equal((await request('/copy/studio/api/images/' + imageId, { cookie: admin.cookie })).status, 200, 'the copy keeps its own');
  assert.equal((await post('/home/studio/api/logo', { reset: true }, { cookie: member.cookie })).status, 200);
  assert.equal((await request('/home/studio/logo', { cookie: member.cookie })).headers['content-type'], 'image/svg+xml');
  assert.equal((await request('/copy/studio/logo', { cookie: admin.cookie })).headers['content-type'], 'image/png');
  assert.equal((await request('/studio/api/platform', { cookie: member.cookie })).status, 403);
  const platform = await request('/studio/api/platform', { cookie: admin.cookie });
  const changed = await post('/studio/api/platform', { revision: platform.json.revision, mode: 'light', accent: '#91b09e', base: 'graphite', background: null, css: 'body { --platform: 1; }' }, { cookie: admin.cookie });
  assert.equal(changed.status, 200, changed.text);
  const css = await request('/studio/platform.css', { cookie: member.cookie });
  assert.equal(css.text, 'body { --platform: 1; }');
  assert.equal((await request('/studio/platform.css')).status === 200, false, 'signed-out visitors get nothing');
  const theme = await request('/studio/theme.css');
  assert.equal(theme.status, 200);
  assert.equal(theme.headers['content-type'], 'text/css; charset=utf-8');
  assert.match(theme.text, /^:root\{color-scheme:light;/);
  assert.match(theme.text, /--focus:#[0-9a-f]{6};/);
  assert.doesNotMatch(theme.text, /--platform|@media/);
  const dashboardsPage = await request('/studio/dashboards', { cookie: member.cookie });
  assert.match(dashboardsPage.text, /<link rel="stylesheet" href="\/studio\/theme.css" id="studio-theme">/);
  const pagePolicy = String(dashboardsPage.headers['content-security-policy']);
  assert.match(pagePolicy, /img-src 'self' data:;/);
  assert.doesNotMatch(pagePolicy, /frame-src/);
  assert.match(pagePolicy, /frame-ancestors 'none'/);
  assert.deepEqual((await request('/home/studio/api/appearance', { cookie: member.cookie })).json.platform, { mode: 'light', accent: '#91b09e', base: 'graphite', background: null });
  const appearance = (await request('/home/studio/api/appearance', { cookie: member.cookie })).json;
  const refused = await post('/home/studio/api/appearance', { revision: appearance.revision, config: { studioTheme: { platformCss: false } } }, { cookie: member.cookie });
  assert.equal(refused.status, 403);
  const accent = await post('/home/studio/api/appearance', { revision: appearance.revision, config: { studioTheme: { accent: '#81a8c8' } } }, { cookie: member.cookie });
  assert.equal(accent.status, 200, accent.text);
});

test('only someone signed in makes Studio download an icon; a signed-out caller gets what is already there', async t => {
  const asked = [];
  const picture = Buffer.alloc(40); picture.write('RIFF', 0); picture.write('WEBP', 8);
  const context = await setup(t, { iconFetch: async url => { asked.push(String(url).split('/').pop()); return new Response(picture); } });
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const status = async (name, cookie, headers) => (await request(`/studio-icons/sh/${name}.webp`, { cookie, headers })).status;
  assert.equal(await status('app'), 404);
  assert.equal(await status('app', 'studio_session=made-up'), 404);
  assert.equal(await status('app', member.cookie, { 'sec-fetch-site': 'cross-site' }), 404);
  assert.deepEqual(asked, []);
  assert.equal(await status('app', member.cookie), 200);
  assert.equal(await status('app'), 200);
  assert.deepEqual(asked, ['app.webp']);
  await post('/studio/auth/sign-out', {}, { cookie: member.cookie });
  assert.equal(await status('later', member.cookie), 404);
  assert.deepEqual(asked, ['app.webp']);
});

test('an appearance change keeps studioTheme keys Studio does not know, untouched', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level: 'arrange' }] }, { cookie: admin.cookie });
  const state = await request('/studio/api/state', { cookie: admin.cookie });
  const note = '  myOwnNote:\n    text: "keep: this" # mine\n';
  const raw = await post('/studio/api/save', { revision: state.json.revision, settingsYaml: 'title: Auth test\nstudioTheme:\n  accent: "#3366aa"\n' + note }, { cookie: admin.cookie });
  assert.equal(raw.status, 200, raw.text);
  const file = () => fs.readFile(path.join(context.configDir, 'settings.yaml'), 'utf8');
  const change = async studioTheme => {
    const { revision } = (await request('/studio/api/appearance', { cookie: member.cookie })).json;
    return post('/studio/api/appearance', { revision, config: { studioTheme } }, { cookie: member.cookie });
  };
  const stored = (await request('/studio/api/appearance', { cookie: member.cookie })).json.settings.studioTheme;
  const dark = await change({ ...stored, mode: 'dark' });
  assert.equal(dark.status, 200, dark.text);
  assert.match(await file(), /mode: dark/);
  assert.ok((await file()).includes(note), await file());
  assert.equal((await change({ mode: 'light' })).status, 200);
  assert.equal((await change({ mode: 'light', myOwnNote: '{{HOMEPAGE_VAR_REVIEW_SECRET}}' })).status, 200);
  assert.equal((await change(null)).status, 200);
  assert.doesNotMatch(await file(), /mode:|accent:|REVIEW_SECRET/);
  assert.ok((await file()).includes(note), await file());
  assert.equal((await change({ another: 'note' })).status, 400, 'a new unknown key is still refused');
});

test('an appearance change is not refused for stored studioTheme values it leaves alone', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level: 'arrange' }] }, { cookie: admin.cookie });
  const appearance = async () => (await request('/studio/api/appearance', { cookie: member.cookie })).json;
  const change = async studioTheme => post('/studio/api/appearance', { revision: (await appearance()).revision, config: { studioTheme } }, { cookie: member.cookie });
  for (const [key, lines, other] of [
    ['card', '  card:\n    edge: line\n    myNote: keep # mine\n', { edge: 'line', myNote: 'changed' }],
    ['pageBackground', '  pageBackground:\n    source: none\n    myNote: keep\n', { source: 'none', myNote: 'changed' }],
    ['spacing', '  spacing: huge\n', 'enormous'],
    ['accent', '  accent: purple\n', '{{HOMEPAGE_VAR_REVIEW_SECRET}}'],
    ['platformCss', '  platformCss: true\n', 'yes'],
  ]) {
    const { revision } = (await request('/studio/api/state', { cookie: admin.cookie })).json;
    const raw = await post('/studio/api/save', { revision, settingsYaml: 'title: Auth test\nstudioTheme:\n' + lines }, { cookie: admin.cookie });
    assert.equal(raw.status, 200, raw.text);
    const stored = (await appearance()).settings.studioTheme;
    const light = await change({ ...stored, mode: 'light' });
    assert.equal(light.status, 200, key + ': ' + light.text);
    const file = await fs.readFile(path.join(context.configDir, 'settings.yaml'), 'utf8');
    assert.match(file, /mode: light/);
    assert.ok(file.includes(lines), file);
    assert.equal((await change({ ...stored, [key]: other })).status, 400, key + ': another invalid value is still refused');
    if (key === 'platformCss') {
      assert.equal((await change({ ...stored, platformCss: false })).status, 403, 'only an administrator changes the platform CSS switch');
      assert.equal((await change({ mode: 'light' })).status, 403, 'or removes it');
      assert.equal((await change(null)).status, 403);
      assert.ok((await fs.readFile(path.join(context.configDir, 'settings.yaml'), 'utf8')).includes(lines));
      continue;
    }
    assert.equal((await change({ mode: 'light' })).status, 200);
    assert.equal(Object.hasOwn((await appearance()).settings.studioTheme, key), false, key + ' can still be removed');
  }
  const { revision } = (await request('/studio/api/state', { cookie: admin.cookie })).json;
  assert.equal((await post('/studio/api/save', { revision, settingsYaml: 'title: Auth test\nstudioTheme:\n  platformCss: false\n' }, { cookie: admin.cookie })).status, 200);
  assert.equal((await change({ platformCss: false, mode: 'light' })).status, 200);
  assert.equal((await change({ mode: 'light' })).status, 403);
});

test('"Used on" for a saved item names only dashboards that person can open', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level: 'arrange' }] }, { cookie: admin.cookie });
  const registry = await request('/studio/api/dashboards', { cookie: admin.cookie });
  const created = await post('/studio/api/dashboards', { revision: registry.json.revision, action: 'create', name: 'Secret project', slug: 'secret' }, { cookie: admin.cookie });
  assert.equal(created.status, 200, created.text);
  const image = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]).toString('base64');
  for (const [target, cookie] of [['/secret/studio/api/images', admin.cookie], ['/home/studio/api/images', admin.cookie], ['/home/studio/api/my-images', member.cookie], ['/home/studio/api/my-images', admin.cookie]]) {
    const added = await post(target, { kind: 'logo', name: 'logo.png', image }, { cookie });
    assert.equal(added.status, 200, added.text);
  }
  const usedOn = async cookie => (await request('/studio/auth/account/saved', { cookie })).json.items[0].usedOn;
  assert.deepEqual(await usedOn(member.cookie), ['Main dashboard']);
  assert.deepEqual((await usedOn(admin.cookie)).sort(), ['Main dashboard', 'Secret project']);
  const { id } = (await request('/studio/auth/account/saved', { cookie: member.cookie })).json.items[0];
  const renamed = await post('/studio/auth/account/saved', { action: 'rename', kind: 'logo', id, name: 'Mine' }, { cookie: member.cookie });
  assert.deepEqual(renamed.json.items[0].usedOn, ['Main dashboard'], 'the answer to a change says no more');
});

test('saving the platform look needs a recent sign-in, as a dashboard custom.css does', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  t.mock.timers.tick(30 * 60000);
  const platform = await request('/studio/api/platform', { cookie: admin.cookie });
  assert.equal(platform.status, 200, 'reading it needs no confirmation');
  const stale = await post('/studio/api/platform', { revision: platform.json.revision, mode: 'light', accent: '#91b09e', base: 'graphite', background: null, css: '' }, { cookie: admin.cookie });
  assert.equal(stale.status, 401);
  assert.equal(stale.json.code, 'REAUTH_REQUIRED');
  assert.equal((await request('/studio/api/platform', { cookie: admin.cookie })).json.revision, platform.json.revision, 'nothing was saved');
});

test('backups are for administrators, need a recent sign-in, download as files and stage a restart to restore', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let restarts = 0;
  const context = await setup(t, { onRestoreStaged: () => { restarts++; } });
  const { request, post, stateDir } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  assert.equal((await request('/studio/api/backups', { cookie: member.cookie })).status, 403);
  assert.equal((await post('/studio/api/backups', { action: 'create' }, { cookie: member.cookie })).status, 403);
  assert.equal((await request('/studio/api/backups')).status === 200, false, 'signed-out visitors get nothing');
  const made = await post('/studio/api/backups', { action: 'create' }, { cookie: admin.cookie });
  assert.equal(made.status, 200, made.text);
  const listed = await request('/studio/api/backups', { cookie: admin.cookie });
  assert.deepEqual(listed.json.backups.map(item => item.name), [made.json.name]);
  const file = await request('/studio/api/backups/file/' + made.json.name, { cookie: admin.cookie });
  assert.equal(file.status, 200);
  assert.equal(file.headers['content-type'], 'application/gzip');
  assert.match(file.headers['content-disposition'], /^attachment; filename="studio-backup-/);
  assert.equal((await request('/studio/api/backups/file/..%2Fauth%2Fauth.json', { cookie: admin.cookie })).status, 404);
  const raw = await fs.readFile(path.join(stateDir, 'studio-backups', made.json.name));
  assert.equal((await request('/studio/api/backups/upload', { method: 'POST', cookie: admin.cookie, body: raw, headers: { 'content-type': 'application/gzip', origin: ORIGIN } })).status, 403);
  const uploaded = await request('/studio/api/backups/upload', { method: 'POST', cookie: admin.cookie, body: raw, headers: { 'content-type': 'application/gzip', origin: ORIGIN, 'x-studio-request': '1' } });
  assert.equal(uploaded.status, 200, uploaded.text);
  assert.equal((await request('/studio/api/backups/upload', { method: 'POST', cookie: admin.cookie, body: 'nope', headers: { 'content-type': 'application/gzip', origin: ORIGIN, 'x-studio-request': '1' } })).status, 400);
  assert.equal((await post('/studio/api/backups', { action: 'restore', name: made.json.name }, { cookie: admin.cookie })).status, 400, 'a restore must be confirmed');
  const restore = await post('/studio/api/backups', { action: 'restore', name: made.json.name, confirmed: true }, { cookie: admin.cookie });
  assert.equal(restore.status, 202, restore.text);
  assert.equal(restore.json.restarting, true);
  assert.equal(restarts, 1);
  assert.equal(JSON.parse(await fs.readFile(path.join(stateDir, 'studio-restore.json'), 'utf8')).name, made.json.name);
  t.mock.timers.tick(30 * 60000);
  assert.equal((await request('/studio/api/backups', { cookie: admin.cookie })).status, 200);
  for (const stale of [await post('/studio/api/backups', { action: 'create' }, { cookie: admin.cookie }), await request('/studio/api/backups/file/' + made.json.name, { cookie: admin.cookie }), await post('/studio/api/backups', { action: 'delete', name: made.json.name }, { cookie: admin.cookie })]) {
    assert.equal(stale.status, 401);
    assert.equal(stale.json.code, 'REAUTH_REQUIRED');
  }
});

test('each person keeps their own images and preferences; using an image copies it into the dashboard', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const share = level => post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level }] }, { cookie: admin.cookie });
  assert.equal((await share('view')).status, 200);
  assert.deepEqual((await request('/home/studio/api/preferences', { cookie: member.cookie })).json, { available: true, preferences: {} });
  const saved = await post('/home/studio/api/preferences', { preferences: { searchEngine: 'duckduckgo', searchOpens: 'new', mode: 'dark' } }, { cookie: member.cookie });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json.preferences, { searchEngine: 'duckduckgo', mode: 'dark' });
  assert.equal((await post('/home/studio/api/preferences', { preferences: { searchEngine: 'custom' } }, { cookie: member.cookie })).status, 400, 'custom needs an address');
  assert.equal((await post('/home/studio/api/preferences', { preferences: { searchEngine: 'custom', searchUrl: 'javascript:alert(1)//%s' } }, { cookie: member.cookie })).status, 400);
  assert.deepEqual((await request('/home/studio/api/preferences', { cookie: admin.cookie })).json.preferences, {}, 'preferences belong to one person');
  const pageCalls = () => context.upstreamCalls.filter(call => call.url === '/home' || call.url === '/home/' || call.url === '/');
  await request('/home/', { cookie: member.cookie, headers: { ...html, 'x-studio-language': 'fr' } });
  assert.equal(pageCalls().at(-1)?.headers['x-studio-language'], undefined);
  assert.equal((await post('/home/studio/api/preferences', { preferences: { searchEngine: 'duckduckgo', mode: 'dark', language: 'xx' } }, { cookie: member.cookie })).status, 400);
  assert.equal((await post('/home/studio/api/preferences', { preferences: { searchEngine: 'duckduckgo', mode: 'dark', language: 'de' } }, { cookie: member.cookie })).status, 200);
  await request('/home/', { cookie: member.cookie, headers: { ...html, 'x-studio-language': 'fr' } });
  assert.equal(pageCalls().at(-1)?.headers['x-studio-language'], 'de');
  assert.ok((await request('/studio/auth/account/preferences', { cookie: member.cookie })).json.languages.includes('de'));
  assert.equal((await post('/home/studio/api/preferences', { preferences: { searchEngine: 'duckduckgo', mode: 'dark' } }, { cookie: member.cookie })).status, 200);
  assert.deepEqual((await request('/studio/auth/account/preferences', { cookie: member.cookie })).json.preferences, { searchEngine: 'duckduckgo', mode: 'dark' });
  const fromAccount = await post('/studio/auth/account/preferences', { preferences: { searchEngine: 'kagi' } }, { cookie: member.cookie });
  assert.equal(fromAccount.status, 200, fromAccount.text);
  assert.deepEqual((await request('/home/studio/api/preferences', { cookie: member.cookie })).json.preferences, { searchEngine: 'kagi' });
  assert.equal((await post('/studio/auth/account/preferences', { preferences: { motion: 'wild' } }, { cookie: member.cookie })).status, 400);
  assert.equal((await request('/studio/auth/account/preferences')).status, 401);
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]).toString('base64');
  assert.equal((await post('/home/studio/api/my-images', { kind: 'logo', name: 'mine.png', image: png }, { cookie: member.cookie })).status, 403);
  assert.equal((await share('arrange')).status, 200);
  const mine = await post('/home/studio/api/my-images', { kind: 'logo', name: 'mine.png', image: png }, { cookie: member.cookie });
  assert.equal(mine.status, 200, mine.text);
  const id = mine.json.image.id;
  assert.equal((await request('/home/studio/api/my-images/' + id, { cookie: member.cookie })).headers['content-type'], 'image/png');
  assert.equal((await request('/home/studio/api/my-images/' + id, { cookie: admin.cookie })).status, 404, 'nobody else sees it, administrators included');
  assert.deepEqual((await request('/home/studio/api/my-images', { cookie: admin.cookie })).json.images, []);
  assert.equal((await request('/home/studio/api/images/' + id, { cookie: member.cookie })).status, 404, 'not on the dashboard until used');
  const used = await post('/home/studio/api/my-images/use', { id }, { cookie: member.cookie });
  assert.equal(used.status, 200, used.text);
  assert.equal(used.json.image.id, id);
  assert.equal((await request('/home/studio/api/images/' + id, { cookie: member.cookie })).status, 200);
  assert.equal((await post('/home/studio/api/my-images/delete', { id }, { cookie: member.cookie })).status, 200);
  assert.equal((await request('/home/studio/api/my-images/' + id, { cookie: member.cookie })).status, 404);
  assert.equal((await request('/home/studio/api/images/' + id, { cookie: member.cookie })).status, 200);
  const look = await post('/home/studio/api/library', { action: 'add', kind: 'look', scope: 'me', name: 'Night', look: { fill: 'tint' } }, { cookie: member.cookie });
  assert.equal(look.status, 200, look.text);
  const library = await request('/home/studio/api/library', { cookie: member.cookie });
  assert.deepEqual(library.json.scopes, ['me', 'dashboard', 'everyone']);
  assert.deepEqual(library.json.looks.map(item => item.name), ['Night']);
  assert.deepEqual(library.json.widgets, []);
  assert.deepEqual((await request('/home/studio/api/library', { cookie: admin.cookie })).json.looks, [], 'saved looks belong to one person');
  assert.equal((await post('/home/studio/api/library', { action: 'add', kind: 'widget', scope: 'dashboard', name: 'W', panelId: 'x' }, { cookie: member.cookie })).status, 403);
  const state = await request('/home/studio/api/state', { cookie: admin.cookie });
  const added = await post('/home/studio/api/info-widget', { revision: state.json.revision, action: 'add', type: 'datetime', config: { text_size: 'xl', locale: 'en-GB' } }, { cookie: admin.cookie });
  assert.equal(added.status, 200, added.text);
  const clock = added.json.board.panels.find(item => item.kind === 'informationWidget');
  const kept = await post('/home/studio/api/library', { action: 'add', kind: 'widget', scope: 'dashboard', name: 'Big clock', panelId: clock.id }, { cookie: admin.cookie });
  assert.equal(kept.status, 200, kept.text);
  const listed = await request('/home/studio/api/library', { cookie: member.cookie });
  assert.deepEqual(listed.json.widgets.map(item => [item.name, item.type, item.scope]), [['Big clock', 'datetime', 'dashboard']]);
  assert.doesNotMatch(listed.text, /en-GB|text_size/, 'an arranger sees names and types, never settings');
  const board = await request('/home/studio/api/board', { cookie: member.cookie });
  const placed = await post('/home/studio/api/library/use', { scope: 'dashboard', id: kept.json.entry.id, revision: board.json.revision, pageId: 'home' }, { cookie: member.cookie });
  assert.equal(placed.status, 200, placed.text);
  assert.equal(placed.json.board.panels.filter(item => item.kind === 'informationWidget').length, 2, 'a new, independent widget');
  assert.equal(placed.json.infoWidgets, undefined, 'an arranger gets the board back, never the files');
  assert.doesNotMatch(placed.text, /en-GB|text_size/);
  assert.equal((await post('/home/studio/api/library', { action: 'rename', kind: 'widget', scope: 'dashboard', id: kept.json.entry.id, name: 'Mine now' }, { cookie: member.cookie })).status, 403, 'only administrators rename or delete them');
  assert.equal((await post('/home/studio/api/library', { action: 'delete', kind: 'widget', scope: 'dashboard', id: kept.json.entry.id }, { cookie: member.cookie })).status, 403);
  await share('view');
  assert.equal((await post('/home/studio/api/library/use', { scope: 'dashboard', id: kept.json.entry.id, revision: placed.json.revision, pageId: 'home' }, { cookie: member.cookie })).status, 403, 'viewers cannot place them');
  await share('arrange');
  assert.equal((await post('/home/studio/api/library', { action: 'add', kind: 'look', scope: 'dashboard', name: 'D', look: { fill: 'tint' } }, { cookie: member.cookie })).status, 400, "This dashboard's looks are saved with its board");
  const folder = path.join(context.stateDir, 'people', member.invited.id);
  assert.ok((await fs.stat(folder)).isDirectory());
  assert.equal((await post('/studio/auth/admin/delete', { id: member.invited.id }, { cookie: admin.cookie })).status, 200);
  await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
});

test('administration events record the address they came from, and Activity names a proxy Studio does not trust', async t => {
  const context = await setup(t);
  const { cookie } = await createAdmin(context);
  const forwarded = { 'x-forwarded-for': '198.51.100.7' };
  await context.request('/studio/auth/session', { headers: forwarded });
  await context.request('/', { headers: { ...forwarded, accept: 'text/html' } });
  assert.equal((await context.request('/studio/auth/admin/overview', { cookie })).json.proxy.untrusted, null);
  const invited = await context.post('/studio/auth/admin/invite', { username: 'addressed' }, { cookie, headers: forwarded });
  assert.equal(invited.status, 200, invited.text);
  const { events } = (await context.request('/studio/auth/admin/audit', { cookie })).json;
  assert.equal(events.find(event => event.type === 'user-invited').ip, '127.0.0.1');
  const overview = (await context.request('/studio/auth/admin/overview', { cookie })).json;
  assert.deepEqual(overview.proxy, { trustedConfigured: false, untrusted: '127.0.0.1' });
});

test('with the proxy trusted, events record the visitor address and no proxy warning shows', async t => {
  const context = await setup(t, { trustedProxies: '127.0.0.1/32' });
  const { cookie } = await createAdmin(context);
  const forwarded = { 'x-forwarded-for': '198.51.100.7' };
  const invited = await context.post('/studio/auth/admin/invite', { username: 'addressed' }, { cookie, headers: forwarded });
  assert.equal(invited.status, 200, invited.text);
  const { events } = (await context.request('/studio/auth/admin/audit', { cookie, headers: forwarded })).json;
  assert.equal(events.find(event => event.type === 'user-invited').ip, '198.51.100.7');
  const overview = (await context.request('/studio/auth/admin/overview', { cookie, headers: forwarded })).json;
  assert.deepEqual(overview.proxy, { trustedConfigured: true, untrusted: null });
});

test('deleting an archived dashboard for good and changing how long archives are kept need a recent sign-in', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  t.mock.timers.tick(30 * 60000);
  const { revision } = (await request('/studio/api/dashboards', { cookie: admin.cookie })).json;
  for (const change of [{ action: 'retention', days: 7 }, { action: 'delete', id: '00000000-0000-4000-8000-000000000000', confirmName: 'Gone' }]) {
    const stale = await post('/studio/api/dashboards', { revision, ...change }, { cookie: admin.cookie });
    assert.equal(stale.status, 401, stale.text);
    assert.equal(stale.json.code, 'REAUTH_REQUIRED');
  }
  assert.equal((await request('/studio/api/dashboards', { cookie: admin.cookie })).json.revision, revision, 'nothing changed');
});

test('a dashboard that cannot load shows its reason to administrators and arrangers, never to viewers (UI review M1)', async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const arranger = await inviteMember(context, admin.cookie, 'arranger');
  assert.equal((await post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level: 'view' }, { subject: 'user:' + arranger.invited.id, level: 'arrange' }] }, { cookie: admin.cookie })).status, 200);
  await fs.writeFile(path.join(context.stateDir, 'state.json'), '{"version":3,"board":{"panels":"<b>x</b>"}}');
  const again = createStudioServer({ configDir: context.configDir, stateDir: context.stateDir, upstream: `http://127.0.0.1:${context.upstreamPort}`, allowedHosts: HOST, auth: 'on', publicOrigin: ORIGIN });
  const port = await listen(again.server);
  try {
    const open = (cookie, target = '/home') => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: target, agent: false, headers: { host: HOST, cookie, ...html } }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      }).on('error', reject);
    });
    const shown = await open(admin.cookie);
    assert.equal(shown.status, 503, shown.text);
    assert.match(shown.text, /<p class="detail">[^<]+<\/p>/);
    assert.doesNotMatch(shown.text, /<b>/);
    assert.match(shown.text, /<a href="\/studio\/admin#backups">Open Backups<\/a>/);
    for (const target of ['/home/studio/edit', '/home/studio/settings']) {
      const page = await open(admin.cookie, target);
      assert.equal(page.status, 503, target);
      assert.match(page.text, /<p class="detail">/, target);
    }
    const viewer = await open(member.cookie);
    assert.equal(viewer.status, 503, viewer.text);
    assert.doesNotMatch(viewer.text, /class="detail"/);
    const arranged = await open(arranger.cookie);
    assert.match(arranged.text, /<p class="detail">/);
    assert.doesNotMatch(arranged.text, /Open Backups/, 'Backups are for administrators');
    assert.match((await open(arranger.cookie, '/home/studio/edit')).text, /<p class="detail">/);
    void request;
  } finally { await close(again.server); await again.shutdown({ graceMs: 0 }).catch(() => {}); }
});

test("viewers load the dashboard's images but not their own uploads", async t => {
  const context = await setup(t);
  const { request, post } = context;
  const admin = await createAdmin(context);
  const member = await inviteMember(context, admin.cookie);
  const share = level => post('/studio/auth/admin/grants', { dashboardId: 'default', grants: [{ subject: 'user:' + member.invited.id, level }] }, { cookie: admin.cookie });
  assert.equal((await share('arrange')).status, 200);
  const image = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9]).toString('base64');
  const uploaded = await post('/studio/api/my-images', { kind: 'logo', name: 'mine.png', image }, { cookie: member.cookie });
  assert.equal(uploaded.status, 200, uploaded.text);
  const { id } = uploaded.json.image;
  assert.equal((await post('/studio/api/my-images/use', { id }, { cookie: member.cookie })).status, 200);
  assert.equal((await share('view')).status, 200);
  assert.equal((await request('/studio/api/images/' + id, { cookie: member.cookie })).status, 200);
  assert.equal((await request('/studio/api/my-images/' + id, { cookie: member.cookie })).status, 403);
});

test('the sign-in pages get the passkey browser library', async t => {
  const { request } = await setup(t);
  const library = await request('/studio/auth/assets/webauthn.js');
  assert.equal(library.status, 200);
  assert.match(library.headers['content-type'], /^text\/javascript/);
  assert.match(library.text, /SimpleWebAuthnBrowser/);
  assert.match(library.text, /startRegistration/);
});

test('with sign-in off, the Dashboards page and its files are still served', async t => {
  const { request } = await setup(t, { auth: 'off' });
  const page = await request('/studio/dashboards', { headers: html });
  assert.equal(page.status, 200, page.text);
  assert.match(page.text, /<body data-page="dashboards"/);
  for (const [name, type] of [['app.js', /javascript/], ['app.css', /css/], ['ops.js', /javascript/]]) {
    const file = await request('/studio/auth/assets/' + name);
    assert.equal(file.status, 200, name);
    assert.match(file.headers['content-type'], type, name);
  }
});

test('Studio pages load the shared control styles before their own', async t => {
  const { request } = await setup(t, { auth: 'off' });
  const page = await request('/studio/dashboards', { headers: html });
  const links = [...page.text.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(links.slice(0, 2), ['/studio/auth/assets/studio-ui.css', '/studio/auth/assets/app.css']);
  const shared = await request('/studio/auth/assets/studio-ui.css');
  assert.equal(shared.status, 200);
  assert.equal(shared.headers['content-type'], 'text/css; charset=utf-8');
  assert.equal(shared.text, await fs.readFile(new URL('../../homepage/src/styles/studio-ui.css', import.meta.url), 'utf8'));
});

test('adding, changing, deleting and using saved connections need a recent sign-in, on a dashboard and in My account', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const context = await setup(t);
  const { request, post } = context;
  const { cookie } = await createAdmin(context);
  const places = ['/home/studio/api/connections', '/home/studio/api/my-connections'];
  const ids = [];
  for (const place of places) {
    const added = await post(place, { action: 'add', name: 'Media', url: 'https://media.example.test' }, { cookie });
    assert.equal(added.status, 200, added.text);
    ids.push(added.json.connection.id);
  }
  t.mock.timers.tick(30 * 60000);
  const stale = [];
  for (const [index, place] of places.entries()) {
    for (const change of [{ action: 'add', name: 'Other', url: 'https://other.example.test' }, { action: 'update', id: ids[index], name: 'Renamed' }, { action: 'delete', id: ids[index] }]) stale.push(await post(place, change, { cookie }));
  }
  for (const change of [{ action: 'rename', name: 'Renamed' }, { action: 'delete' }]) stale.push(await post('/studio/auth/account/saved', { ...change, kind: 'connection', id: ids[1] }, { cookie }));
  stale.push(await post('/home/studio/api/my-connections/use', { id: ids[1] }, { cookie }));
  for (const answer of stale) {
    assert.equal(answer.status, 401, answer.text);
    assert.equal(answer.json.code, 'REAUTH_REQUIRED');
  }
  for (const place of places) {
    const listed = await request(place, { cookie });
    assert.equal(listed.status, 200, 'reading them needs no confirmation');
    assert.deepEqual(listed.json.connections.map(entry => entry.name), ['Media'], 'nothing changed');
  }
});

test('a sign-in settings request without an object for single sign-on answers 400', async t => {
  const context = await setup(t);
  const { cookie } = await createAdmin(context);
  const refused = await context.post('/studio/auth/admin/settings', { oidc: null }, { cookie });
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.json.code, 'INVALID_SETTINGS');
});
