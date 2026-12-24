import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createStudioServer, NATIVE_PROTOCOL, UPSTREAM_COMMIT } from '../index.mjs';
import { base32Decode, hotp, totpStep } from '../auth/primitives.mjs';

const HOST = 'localhost:3001';
const ORIGIN = `http://${HOST}`;
const PASSWORD = 'correct horse battery staple';
const ROOT = new URL('../..', import.meta.url);
const PNG = colour => 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, colour, 2, 3]).toString('base64');
const SVG = colour => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="${colour}"/></svg>`).toString('base64');
const SERVICES = '- Lab:\n    - App:\n        href: https://app.example.test\n        widget:\n          type: pfsense\n          url: https://app.example.test\n    - Second:\n        href: https://second.example.test\n';
const DISCOVERED_ID = 'discovered-service-0123456789abcdef0123456789abcdef';
const DISCOVERED = { id: DISCOVERED_ID, kind: 'service', title: 'Found', group: 'Lab', nativeLocator: { discovered: true, discoveryId: DISCOVERED_ID, serviceId: DISCOVERED_ID, groupPath: ['Lab'], name: 'Found', origin: 'docker' } };

export function discoverEndpoints() {
  const read = file => readFileSync(new URL(file, ROOT), 'utf8');
  const endpoints = new Set();
  for (const file of ['server/index.mjs', 'server/auth/routes.mjs']) {
    for (const match of read(file).matchAll(/'(\/studio\/(?:api|auth|push|ingest)\/[^'\s?]*)/g)) endpoints.add(match[1]);
  }
  const ops = read('server/observability/controller.mjs');
  const api = ops.slice(ops.indexOf('async function handleApi'), ops.indexOf('const KINDS'));
  for (const match of api.matchAll(/route === '([^']+)'/g)) endpoints.add('/studio/api/ops/' + match[1]);
  for (const match of api.matchAll(/route\.startsWith\('([^']+)'\)/g)) endpoints.add('/studio/api/ops/' + match[1]);
  for (const match of api.matchAll(/\/\^([a-z]+)\\\//g)) endpoints.add('/studio/api/ops/' + match[1] + '/');
  const kinds = ops.slice(ops.indexOf('const KINDS'), ops.indexOf('async function audit'));
  const opsKinds = new Set([...kinds.matchAll(/^ {4}(\w+): \{ list:/gm), ...kinds.matchAll(/kind === '(\w+)'/g)].map(match => match[1]));
  const registry = read('server/dashboards.mjs').match(/const fields = \{([^}]+)\}/)[1];
  const registryActions = new Set([...registry.matchAll(/(\w+): \[/g)].map(match => match[1]));
  return { endpoints, opsKinds, registryActions };
}

async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; }

export async function startStudio(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-save-reread-'));
  const configDir = path.join(root, 'config'), stateDir = path.join(root, 'state'), rendererDir = path.join(root, 'renderer');
  await fs.mkdir(configDir);
  for (const name of ['.next/static', 'public']) await fs.mkdir(path.join(rendererDir, name), { recursive: true });
  for (const name of ['server.js', '.next/BUILD_ID', '.next/build-manifest.json']) await fs.writeFile(path.join(rendererDir, name), 'fixture');
  for (const [name, text] of [['services.yaml', SERVICES], ['widgets.yaml', '[]\n'], ['settings.yaml', 'title: Save check\n'], ['bookmarks.yaml', '[]\n'], ['docker.yaml', '{}\n'], ['kubernetes.yaml', '{}\n'], ['proxmox.yaml', '{}\n']]) await fs.writeFile(path.join(configDir, name), text);
  const natives = new Map();
  const answerNative = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/studio/sources') return res.end(JSON.stringify({ protocolVersion: NATIVE_PROTOCOL, upstreamCommit: UPSTREAM_COMMIT, sources: [DISCOVERED], warnings: [] }));
    if (req.url === '/api/studio/collect') return res.end(JSON.stringify({ results: Object.fromEntries(JSON.parse(body).panels.map(panel => [panel.id, { values: [] }])) }));
    if (req.url === '/api/studio/status-targets') return res.end(JSON.stringify({ targets: {} }));
    res.end('{}');
  };
  const rendererPool = {
    async acquire(entry) {
      if (!natives.has(entry.id)) natives.set(entry.id, (async () => { const server = http.createServer(answerNative); return { server, port: await listen(server) }; })());
      const { port } = await natives.get(entry.id);
      return { origin: new URL(`http://127.0.0.1:${port}`), release() {} };
    },
    async drain() {}, async drainAll() {}, async close() {},
  };
  const app = createStudioServer({ configDir, stateDir, rendererDir, rendererPool, allowedHosts: HOST, publicOrigin: ORIGIN, auth: 'on', collectMs: 0, archiveSweepMs: 0 });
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
      res.on('end', () => { const buffer = Buffer.concat(chunks), text = buffer.toString('utf8'); let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, buffer, text, json }); });
    });
    req.on('error', reject);
    req.end(body);
  });
  const post = (target, value, cookie) => request(target, { method: 'POST', cookie, body: JSON.stringify(value), headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-studio-request': '1' } });
  const cookieOf = response => [].concat(response.headers['set-cookie'] ?? []).map(value => value.split(';')[0]).find(value => /^studio_session=./.test(value));
  const enroll = async started => {
    assert.equal(started.status, 200, started.text);
    const { token } = started.json;
    const totp = await post('/studio/auth/enroll/totp/start', { token });
    await post('/studio/auth/enroll/totp/confirm', { token, code: hotp(base32Decode(totp.json.secret), totpStep()) });
    const finished = await post('/studio/auth/enroll/finish', { token });
    assert.equal(finished.status, 200, finished.text);
    secrets.push(totp.json.secret);
    return cookieOf(finished);
  };
  const secrets = [];
  const a = await enroll(await post('/studio/auth/setup/start', { username: 'ada', displayName: 'Ada', password: PASSWORD }));
  const registry = (await request('/studio/api/dashboards', { cookie: a })).json;
  assert.equal((await post('/studio/api/dashboards', { revision: registry.revision, action: 'update', id: 'default', name: 'Main dashboard', slug: 'home' }, a)).status, 200);
  const invited = await post('/studio/auth/admin/invite', { username: 'bea', displayName: 'Bea', role: 'admin' }, a);
  assert.equal(invited.status, 200, invited.text);
  const b = await enroll(await post('/studio/auth/invite/start', { invite: new URL(invited.json.link).hash.slice(1), password: PASSWORD }));
  const again = async () => {
    const first = await post('/studio/auth/password', { username: 'ada', password: PASSWORD });
    assert.equal(first.json?.next, 'second-factor', first.text);
    const done = await post('/studio/auth/second-factor', { token: first.json.token, method: 'totp', code: hotp(base32Decode(secrets[0]), totpStep() + 1) });
    assert.equal(done.status, 200, done.text);
    return cookieOf(done);
  };
  return { app, root, configDir, stateDir, request, post, a, b, bId: invited.json.user.id, again };
}
