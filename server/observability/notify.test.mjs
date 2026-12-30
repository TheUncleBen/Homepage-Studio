import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isBuiltin, registerHooks } from 'node:module';
import { createNotifier, requestFor, send } from './notify.mjs';

const message = { title: 'Plex is down', text: 'Connection refused', urgent: true, data: { monitor: 'm1' } };

test('a webhook with a secret is signed as sha256 HMAC of "timestamp.body"', () => {
  const request = requestFor({ type: 'webhook', url: 'https://hooks.example.test/x', secret: 's3cret' }, message);
  const stamp = request.headers['x-studio-timestamp'];
  assert.match(stamp, /^\d+$/);
  assert.equal(request.headers['x-studio-signature'], 'sha256=' + createHmac('sha256', 's3cret').update(`${stamp}.${request.body}`).digest('hex'));
  assert.deepEqual(JSON.parse(request.body), { title: 'Plex is down', message: 'Connection refused', monitor: 'm1' });
  const unsigned = requestFor({ type: 'webhook', url: 'https://hooks.example.test/x' }, message);
  assert.equal(unsigned.headers['x-studio-signature'], undefined);
});

test('send delivers the body and reports a refusal with its status', async t => {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      if (req.url === '/refuse') { res.writeHead(403); return res.end('nope'); }
      if (req.url === '/redirect') { res.writeHead(302, { location: '/ok' }); return res.end(); }
      res.writeHead(204); res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = requestFor({ type: 'webhook', url: base + '/ok' }, message);
  assert.equal(await send(request.url, request), 204);
  assert.equal(received[0].headers['content-type'], 'application/json');
  assert.equal(JSON.parse(received[0].body).title, 'Plex is down');
  await assert.rejects(send(base + '/refuse', { body: 'x' }), /HTTP 403 · nope/);
  await assert.rejects(send(base + '/redirect', { body: 'x' }), /HTTP 302/);
  assert.equal(received.filter(item => item.path === '/ok').length, 1);
  await assert.rejects(send('file:///etc/passwd'), { code: 'BAD_ADDRESS' });
});

test('a retry gives way to a newer notice about the same monitor, and only to that', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const arrived = [], rows = new Map();
  let failing = true;
  const notifier = createNotifier({ db: { run: (sql, id, channel, ts, subject, status) => rows.set(subject, status) }, sendRequest: async (url, { body }) => { if (failing) throw new Error('HTTP 502'); arrived.push(JSON.parse(body).title); } });
  const channel = { id: 'c1', name: 'Hook', type: 'webhook', url: 'http://hook.example.com/' };
  const notice = (title, topic, to = channel) => notifier.deliver(to, { title, text: 'x', topic });
  await notice('Router is down', 'router');
  await notice('Plex is down', 'plex');
  await notice('Router on another channel', 'router', { ...channel, id: 'c2' });
  await notice('Certificate', null);
  failing = false;
  await notice('Router is up again', 'router');
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(arrived, ['Router is up again', 'Plex is down', 'Router on another channel', 'Certificate']);
  assert.equal(rows.get('Router is down'), 'failed', 'not left as retrying');
});

test('a key in a channel\'s error is masked before the reason is cut, stored and returned', async t => {
  const key = 'channelkey-0123456789';
  const server = http.createServer((req, res) => { res.writeHead(401); res.end(req.url === '/long' ? `${'x'.repeat(145)} ${key}` : `no application with token ${key}`); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const errors = [];
  const notifier = createNotifier({ db: { run: (sql, id, channel, ts, subject, status, attempts, error) => errors.push(error) }, mask: text => text.replaceAll(key, '[key]') });
  const channel = path => ({ id: 'c1', name: 'Hook', type: 'webhook', url: `http://127.0.0.1:${server.address().port}${path}` });
  assert.equal((await notifier.test(channel('/'))).error, 'HTTP 401 · no application with token [key]');
  await notifier.test(channel('/long'));
  assert.deepEqual(errors, ['HTTP 401 · no application with token [key]', `HTTP 401 · ${'x'.repeat(145)} [key]`]);
});

test('notifications need no library: only Node itself and Studio\'s mailer are loaded, and Apprise is a server that is called', async () => {
  const url = new URL('./notify.mjs?imports', import.meta.url).href;
  const loaded = [];
  const hooks = registerHooks({ resolve(specifier, context, next) { if (context.parentURL === url) loaded.push(specifier); return next(specifier, context); } });
  try { await import(url); } finally { hooks.deregister(); }
  assert.ok(loaded.length >= 3);
  assert.deepEqual(loaded.filter(specifier => !isBuiltin(specifier)), ['../auth/mail.mjs']);
  const request = requestFor({ type: 'apprise', url: 'http://apprise.example.com/notify/home' }, message);
  assert.equal(request.url, 'http://apprise.example.com/notify/home');
  assert.deepEqual(JSON.parse(request.body), { title: 'Plex is down', body: 'Connection refused', type: 'failure' });
});

test('test notices and Discord messages use the deployment\'s name, and no other observability text names Homepage Studio', async () => {
  const sent = [], subjects = [];
  const notifier = createNotifier({ db: { run: (sql, id, channel, ts, subject) => subjects.push(subject) }, siteName: () => 'Lab', sendRequest: async (url, { body }) => sent.push(JSON.parse(body)) });
  assert.equal((await notifier.test({ id: 'c1', name: 'Chat', type: 'discord', url: 'https://discord.example.test/api/webhooks/1/x' })).ok, true);
  await notifier.deliver({ id: 'c2', name: 'Chat', type: 'discord', url: 'https://discord.example.test/api/webhooks/1/x' }, message);
  await notifier.test({ id: 'c3', name: 'Hook', type: 'webhook', url: 'https://hooks.example.test/x' });
  assert.deepEqual(subjects, ['Test from Lab', 'Plex is down', 'Test from Lab']);
  assert.deepEqual(sent.map(body => body.username), ['Lab', 'Lab', undefined]);
  assert.equal(sent[0].content, 'Test from Lab\nIf you can read this, this channel works.');
  assert.equal(sent[2].title, 'Test from Lab');
  const defaults = { 'controller.mjs': "siteName = () => 'Homepage Studio'", 'engine.mjs': "config.siteName ?? 'Homepage Studio'", 'host.mjs': "siteName = 'Homepage Studio'", 'notify.mjs': "siteName = () => 'Homepage Studio'" };
  const read = ['controller.mjs'], found = [];
  for (const name of read) {
    let source = readFileSync(new URL(name, import.meta.url), 'utf8');
    for (const [, next] of source.matchAll(/(?:from |new URL\()'\.\/([\w-]+\.mjs)'/g)) if (!read.includes(next)) read.push(next);
    if (defaults[name]) { assert.ok(source.includes(defaults[name]), `${name} keeps its default`); source = source.replace(defaults[name], ''); }
    for (const line of source.split('\n')) if (/(['"`])[^'"`\n]*Homepage Studio/.test(line)) found.push(`${name}: ${line.trim()}`);
  }
  assert.ok(['notify.mjs', 'engine.mjs', 'host.mjs', 'query-worker.mjs', 'monitors.mjs'].every(name => read.includes(name)), read.join(', '));
  assert.deepEqual(found, []);
});
