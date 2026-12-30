import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createStorage } from './storage.mjs';
import { createIngest } from './ingest.mjs';
import { createRedactor } from './redact.mjs';
import { buildFilter, createQueryRunner, parseQuery } from './query.mjs';
import { createQueryHost } from './host.mjs';
import { SEGMENT_SCHEMA } from './schema.mjs';
import { openDatabase } from './sqlite.mjs';
import { eventId, fingerprint, normalizeEvent } from './model.mjs';

async function setup(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-obs-'));
  const storage = createStorage({ dir });
  const redactor = createRedactor();
  let clock = options.now ?? Date.now();
  const ingest = createIngest({ storage, redactor, now: () => clock });
  const query = createQueryRunner({ dir });
  t.after(async () => { query.close(); storage.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { dir, storage, redactor, ingest, query, tick: ms => { clock += ms; }, get now() { return clock; } };
}

const range = now => ({ from: now - 86400e3, to: now + 1000 });

test('events are stored, found by words and by coded errors, and limited to the scopes a person may read', async t => {
  const env = await setup(t);
  const dashA = '11111111-1111-4111-8111-111111111111', dashB = '22222222-2222-4222-8222-222222222222';
  env.ingest.add({ message: 'connect ECONNREFUSED 10.0.0.5:8989', source_type: 'renderer', source_id: dashA, scope: dashA, severity: 'error', category: 'integration', resource: 'Sonarr', error_class: 'refused' });
  env.ingest.add({ message: 'HTTP 401 calling https://sonarr.example.org/api', source_type: 'renderer', source_id: dashB, scope: dashB, severity: 'error', category: 'integration', resource: 'Sonarr' });
  env.ingest.add({ message: 'Studio started', source_type: 'studio', severity: 'info' });
  env.ingest.flush();
  const all = env.query.search({ query: '', ...range(env.now), scopes: null, restricted: true });
  assert.equal(all.events.length, 3);
  assert.equal(env.query.search({ query: 'refused', ...range(env.now), scopes: null }).events.length, 1, 'plain word finds ECONNREFUSED');
  assert.equal(env.query.search({ query: 'unauthorized', ...range(env.now), scopes: null }).events.length, 1, 'plain word finds a 401');
  const onlyA = env.query.search({ query: 'resource:Sonarr', ...range(env.now), scopes: [dashA] });
  assert.deepEqual(onlyA.events.map(event => event.scope), [dashA]);
  assert.equal(env.query.search({ query: '', ...range(env.now), scopes: [] }).events.length, 0, 'no scopes, nothing');
  assert.equal(env.query.search({ query: 'severity:error -resource:Sonarr', ...range(env.now), scopes: null }).events.length, 0);
  const facets = env.query.facets({ query: '', ...range(env.now), scopes: [dashA, dashB] });
  assert.equal(facets.total, 2);
  assert.deepEqual(facets.facets.resource, [{ value: 'Sonarr', count: 2 }]);
});

test('secrets never reach storage, and audit events stay administrator-only', async t => {
  const env = await setup(t);
  env.redactor.setSecrets(new Map([['s3cr3t-api-key-value', 'Sonarr key']]));
  env.ingest.add({ message: 'GET https://host.example.org/api?apikey=abcdef123456&x=1 failed with key s3cr3t-api-key-value', severity: 'error' });
  env.ingest.add({ message: 'Authorization: Bearer abcdefghijklmnop', severity: 'warning' });
  env.ingest.add({ message: 'structured', severity: 'info', fields: { password: 'hunter2hunter2', api_key: 'K3Y-VALUE-998', nested: { token: 'tok-123456789' }, code: 200 } });
  env.ingest.add({ message: 'sign-in-failed', event_type: 'auth.sign-in-failed', category: 'security', source_type: 'audit', fields: { ip: '192.0.2.4', username: 'admni' } });
  env.ingest.flush();
  const found = env.query.search({ query: '', ...range(env.now), scopes: null, restricted: true }).events;
  const text = JSON.stringify(found);
  assert.ok(!text.includes('s3cr3t-api-key-value'));
  assert.ok(!text.includes('abcdef123456'));
  assert.ok(!text.includes('abcdefghijklmnop'));
  assert.ok(text.includes('[secret: Sonarr key]'));
  for (const leaked of ['hunter2hunter2', 'K3Y-VALUE-998', 'tok-123456789']) assert.ok(!text.includes(leaked), leaked);
  assert.equal(found.find(event => event.message === 'structured').fields.code, 200);
  assert.equal(env.query.search({ query: 's3cr3t', ...range(env.now), scopes: null, restricted: true }).events.length, 0);
  const audit = found.find(event => event.event_type === 'auth.sign-in-failed');
  assert.equal(audit.restricted, true);
  assert.equal(audit.fields.ip, undefined, 'personal fields are kept apart');
  assert.equal(audit.personal.ip, '192.0.2.4');
  assert.equal(env.query.search({ query: '', ...range(env.now), scopes: null, restricted: false }).events.some(event => event.restricted), false);
});

test('identical repeats within seconds fold into one row with a count; pages continue by cursor', async t => {
  const env = await setup(t);
  for (let i = 0; i < 30; i++) env.ingest.add({ message: 'HTTP 401 calling widget', resource: 'Sonarr', severity: 'error' });
  for (let i = 0; i < 250; i++) { env.ingest.add({ message: `line ${i} unique ${'x'.repeat(i % 7)} ${String.fromCharCode(97 + (i % 26))}${i}`, source_type: 'renderer', source_id: 'r' + i }); env.tick(1); }
  env.ingest.flush();
  const grouped = env.query.search({ query: 'widget', ...range(env.now), scopes: null });
  assert.equal(grouped.events.length, 1);
  assert.equal(grouped.events[0].repeat, 30);
  const first = env.query.search({ query: 'line', ...range(env.now), scopes: null, limit: 200 });
  assert.equal(first.events.length, 200);
  assert.ok(first.next);
  const second = env.query.search({ query: 'line', ...range(env.now), scopes: null, limit: 200, before: first.next });
  assert.equal(second.events.length, 50);
  assert.equal(new Set([...first.events, ...second.events].map(event => event.id)).size, 250);
  const hist = env.query.histogram({ query: '', ...range(env.now), scopes: null, buckets: 24 });
  assert.equal(hist.bars.reduce((sum, bar) => sum + bar.n, 0), 251);
});

test('events that differ only in numbers, or are minutes apart, stay separate rows (UI review H2)', async t => {
  const env = await setup(t);
  const base = env.now - 40 * 60e3;
  for (let i = 0; i < 40; i++) env.ingest.add({ message: `Snapshot ${1003 + i} created`, resource: 'nas', ts: base + i * 60e3 });
  for (let i = 0; i < 3; i++) env.ingest.add({ message: 'Backup finished', resource: 'nas', ts: base + i * 60e3 });
  env.ingest.flush();
  const snapshots = env.query.search({ query: 'snapshot', ...range(env.now), scopes: null, limit: 100 });
  assert.equal(snapshots.events.length, 40);
  assert.ok(snapshots.events.every(event => event.repeat === 1));
  assert.equal(env.query.search({ query: '"Snapshot 1042"', ...range(env.now), scopes: null }).events.length, 1, 'a later one can be found');
  assert.equal(env.query.search({ query: 'backup', ...range(env.now), scopes: null }).events.length, 3);
  const groups = env.query.groups({ query: 'snapshot', ...range(env.now), scopes: null });
  assert.equal(groups.groups.length, 1);
  assert.equal(groups.groups[0].count, 40);
});

test('retention removes whole segments by age and never the one being written', async t => {
  const start = Date.parse('2026-10-01T12:00:00');
  const env = await setup(t, { now: start });
  for (let day = 0; day < 5; day++) { env.ingest.add({ message: `day ${day}` }); env.ingest.flush(); env.tick(86400e3); }
  assert.equal(env.storage.main.all("SELECT seq FROM segment WHERE stream = 'logs'").length, 5);
  const removed = env.storage.retain({ logDays: 2, auditDays: 400, budgetBytes: 1e12, now: env.now });
  assert.ok(removed.length >= 2);
  assert.ok(env.storage.main.get("SELECT COUNT(*) AS n FROM segment WHERE stream = 'logs'").n >= 2);
  assert.deepEqual(env.storage.retain({ logDays: 2, auditDays: 400, budgetBytes: 1e12, now: start - 365 * 86400e3 }), []);
});

test('the search language: fields, phrases, negation and prefixes', () => {
  assert.deepEqual(parseQuery('sonarr -class:timeout "key refused" type:auth.*').map(term => [term.kind, term.field ?? null, term.negate, term.value]), [
    ['text', null, false, 'sonarr'], ['field', 'class', true, 'timeout'], ['text', null, false, 'key refused'], ['field', 'type', false, 'auth.*'],
  ]);
  assert.equal(fingerprint('x', 'HTTP 401 calling 10.0.0.5:8989 id 42'), fingerprint('x', 'HTTP 402 calling 10.0.0.6:80 id 7'));
  const event = normalizeEvent({ message: '\u001b[31mred\u001b[0m and \u0007bell', severity: 'warn', ts: Date.now() - 3 * 86400e3 }, { redact: (text, limit) => createRedactor().text(text, limit), now: Date.now() });
  assert.equal(event.message, 'red and \\x07bell');
  assert.equal(event.severity, 4);
  assert.ok(Math.abs(event.ts - Date.now()) < 5000, 'times far from receipt use the receive time');
});

test('the renderer start-up banner is Studio debug output, not a dashboard event (UI review M4)', async () => {
  const { parseWorkerLine } = await import('./controller.mjs');
  for (const line of ['   ▲ Next.js 16.4.2', '   - Local:        http://127.0.0.1:38173', '   - Network:      http://10.0.0.5:38173', ' ✓ Ready in 0ms', ' ✓ Starting...']) {
    const parsed = parseWorkerLine(line, 'stdout');
    assert.equal(parsed.startup, true, line);
    assert.equal(parsed.severity, 7);
  }
  const widget = parseWorkerLine('[2026-11-06T10:00:00.000Z] error: <httpProxy> Error calling http://plex', 'stdout');
  assert.equal(widget.startup, undefined);
  assert.equal(widget.label, 'httpProxy');
  assert.equal(widget.severity, 3);
});

test('a repeat that keeps coming stays one row for a few minutes, then starts another (UI review M4)', async t => {
  const env = await setup(t);
  for (let i = 0; i < 42; i++) { env.ingest.add({ message: 'Error calling https://nas: Self-signed certificate', resource: 'glances', severity: 'error', source_type: 'renderer', source_id: 'r' }); env.tick(10000); env.ingest.flush(); }
  const rows = env.query.search({ query: 'certificate', ...range(env.now), scopes: null, limit: 50 }).events;
  assert.equal(rows.length, 2, 'one row for the first five minutes, one after');
  assert.equal(rows.reduce((sum, row) => sum + row.repeat, 0), 42);
});

test('renderer error lines carry their class (UI review M4)', async () => {
  const { workerEvent } = await import('./controller.mjs');
  const event = workerEvent('11111111-1111-4111-8111-111111111111', 'stdout', '[2026-11-07T03:00:00.000Z] error: <httpProxy> Error calling https://nas: Self-signed certificate (DEPTH_ZERO_SELF_SIGNED_CERT)');
  assert.equal(event.error_class, 'tls-untrusted');
  assert.equal(workerEvent('default', 'stdout', '[2026-11-07T03:00:00.000Z] info: <x> all good').error_class, undefined);
});

test('the Logs page knows the same filter names and levels as the search (audit, 11 Nov 2026)', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../auth/ui/ops.js', import.meta.url), 'utf8');
  const list = name => JSON.parse(source.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`))[1].replace(/'/g, '"'));
  const query = readFileSync(new URL('./query.mjs', import.meta.url), 'utf8');
  const keys = name => Object.keys(Function(`return ${query.match(new RegExp(`const ${name} = (\\{[^}]*\\});`))[1]}`)()).sort();
  assert.deepEqual(list('FILTERS').sort(), keys('FIELD_ALIASES'));
  assert.deepEqual(list('LEVEL_WORDS').sort(), keys('SEVERITY_WORDS'));
});

test('a log alert whose search can never match is refused with the reason (audit, 11 Nov 2026)', async () => {
  const { queryProblem } = await import('./query.mjs');
  const { cleanAlert } = await import('./definitions.mjs');
  assert.equal(queryProblem('severity:error resource:plex "backup failed"'), '');
  assert.equal(queryProblem('level:3 -type:monitor.* http://nas:5000'), '');
  assert.match(queryProblem('severity:eror'), /^Levels are/);
  assert.match(queryProblem('sevrity:error'), /isn’t a filter/);
  assert.match(queryProblem('"backup failed'), /quote is left open/);
  assert.match(queryProblem('constructor:x'), /isn’t a filter/);
  assert.match(queryProblem('level:constructor'), /^Levels are/);
  assert.equal(parseQuery('constructor:x')[0].kind, 'text');
  assert.equal(queryProblem('sshd: Failed password'), '');
  assert.equal(queryProblem('severity:"error"'), '');
  assert.equal(queryProblem('"say \\"hi\\" now"'), '');
  const channels = [{ id: 'c1' }];
  assert.throws(() => cleanAlert({ name: 'Errors', query: 'severity:eror', channels: ['c1'] }, { channels }), /Levels are/);
  assert.equal(cleanAlert({ name: 'Errors', query: 'severity:error', channels: ['c1'] }, { channels }).query, 'severity:error');
});

const mask = text => createRedactor().text(text);

test('secrets are masked under prefixed names, after a colon, in quotes and in JSON', () => {
  for (const [line, masked] of [
    ['DB_PASSWORD=hunter2hunter2', 'DB_PASSWORD=[redacted]'],
    ['MYSQL_ROOT_PASSWORD=s3cretvalue POSTGRES_PASSWORD=pgpass123', 'MYSQL_ROOT_PASSWORD=[redacted] POSTGRES_PASSWORD=[redacted]'],
    ['GITHUB_TOKEN=ghp_abcdefghijklmnop1234', 'GITHUB_TOKEN=[redacted]'],
    ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCY', 'AWS_SECRET_ACCESS_KEY=[redacted]'],
    ['AWS_SECRET_ACCESS_KEY: wJalrXUtnFEMIK7MDENGbPxRfiCY', 'AWS_SECRET_ACCESS_KEY: [redacted]'],
    ['login failed password: hunter2hunter2', 'login failed password: [redacted]'],
    ["config { password: 'hunter2hunter2', token: 'tok_abcdef123456' }", "config { password: '[redacted]', token: '[redacted]' }"],
    ['PGPASSWORD=hunter2hunter2 psql', 'PGPASSWORD=[redacted] psql'],
    ['PGPASSWORD: hunter2hunter2', 'PGPASSWORD: [redacted]'],
    ["PGPASSWORD='two words' {\"PGPASSWORD\":\"hunter2hunter2\"}", "PGPASSWORD='[redacted]' {\"PGPASSWORD\":\"[redacted]\"}"],
    ['dbpassword=hunter2 GITHUBTOKEN=ghp_abcdef', 'dbpassword=[redacted] GITHUBTOKEN=[redacted]'],
    ['passphrase=hunter2hunter2', 'passphrase=[redacted]'],
    ['PASSPHRASE: hunter2hunter2', 'PASSPHRASE: [redacted]'],
    ['{"passphrase":"hunter2hunter2"}', '{"passphrase":"[redacted]"}'],
    ['DB_PASSWORD="two words" next', 'DB_PASSWORD="[redacted]" next'],
    ['{"cookie":"studio_session=abcdef0123456789"}', '{"cookie":"[redacted]"}'],
    ['{"x-api-key":"abcdef0123456789"}', '{"x-api-key":"[redacted]"}'],
    ['{"db_password":"hunter2hunter2"}', '{"db_password":"[redacted]"}'],
    ['{"password":"abc\\"defSECRETTAIL"}', '{"password":"[redacted]"}'],
    ['{"password":"cut off here', '{"password":"[redacted]'],
    ['password=hunter2hunter2', 'password=[redacted]'],
    ['/api?apikey=abcdef123456&x=1', '/api?apikey=[redacted]&x=1'],
    ['Authorization: Bearer abcdefgh12345678', 'Authorization: [redacted]'],
    ['https://u:p4ssw0rd@host.example.com/', 'https://[redacted]@host.example.com/'],
    ['{"password":"hunter2hunter2","x":1}', '{"password":"[redacted]","x":1}'],
    ['got eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefgh-123 back', 'got [token] back'],
  ]) {
    assert.equal(mask(line), masked);
    assert.equal(mask(masked), masked, 'masking twice changes nothing');
  }
});

test('secrets are masked in header lists, numbers, escaped JSON, camelCase names, curl and addresses without a user', () => {
  for (const [line, masked] of [
    ['redis://:hunter2hunter2@cache.example.com:6379', 'redis://[redacted]@cache.example.com:6379'],
    ['{"set-cookie":[ "sid=abc]def; Path=/", "t=xyz987" ],"x":1}', '{"set-cookie":[ "[redacted]" ],"x":1}'],
    [`{ 'set-cookie': [ 'sid=abcdef', "t='xyz987'" ] }`, `{ 'set-cookie': [ '[redacted]' ] }`],
    ['set-cookie: [ "sid=abcdef" ]', 'set-cookie: [ "[redacted]" ]'],
    ['{\\"set-cookie\\":[\\"sid=abcdef\\",\\"t=xyz987\\"]}', '{\\"set-cookie\\":[\\"[redacted]\\"]}'],
    ['{"X-Api-Key":["abcdef0123"]}', '{"X-Api-Key":["[redacted]"]}'],
    ['{"password":12345678,"x":1}', '{"password":"[redacted]","x":1}'],
    ['{\\"db_password\\": -12.5e3}', '{\\"db_password\\": \\"[redacted]\\"}'],
    ['{\\"password\\":\\"two \\\\\\"words\\",\\"x\\":1}', '{\\"password\\":\\"[redacted]\\",\\"x\\":1}'],
    ['{\\"password\\":\\"cut off here', '{\\"password\\":\\"[redacted]\\"'],
    ['{"msg":"password=\\"two words\\" next"}', '{"msg":"password=\\"[redacted]\\" next"}'],
    ['authorization=\\"rawtoken\\"', 'authorization=\\"[redacted]\\"'],
    ['dbPassword=hunter2 DBPassword=hunter3', 'dbPassword=[redacted] DBPassword=[redacted]'],
    ['apiKey: abcdef, sonarrApiKey: abcdef', 'apiKey: [redacted] sonarrApiKey: [redacted]'],
    ['accessToken=abcdef&userToken=ghijkl', 'accessToken=[redacted]&userToken=[redacted]'],
    ['secretKey=abcdef', 'secretKey=[redacted]'],
    [`{"dbPassword":"hunter2","clientSecret":7} smtpPass: 'x y'`, `{"dbPassword":"[redacted]","clientSecret":"[redacted]"} smtpPass: '[redacted]'`],
    ['curl -u admin:hunter2 https://host.example.com', 'curl -u [redacted] https://host.example.com'],
    ['curl -sSu "admin:hun ter2" https://host.example.com', 'curl -sSu "[redacted]" https://host.example.com'],
    ["curl https://host.example.com \\\n --user 'admin:hunter2'", "curl https://host.example.com \\\n --user '[redacted]'"],
    ['{"cmd":"curl --proxy-user \\"admin:hunter2\\" -uadmin:hunter3"}', '{"cmd":"curl --proxy-user \\"[redacted]\\" -u[redacted]"}'],
    ['curl -u tok_abcdef: https://host.example.com', 'curl -u [redacted] https://host.example.com'],
  ]) {
    assert.equal(mask(line), masked);
    assert.equal(mask(masked), masked, 'masking twice changes nothing');
  }
  const redactor = createRedactor();
  redactor.setSecrets(new Map([['s3cr3t-api-key-value', 'Sonarr key']]));
  for (const line of ['curl -u admin:s3cr3t-api-key-value x', 'dbPassword=s3cr3t-api-key-value x']) assert.equal(redactor.text(redactor.text(line)), line.replace('s3cr3t-api-key-value', '[secret: Sonarr key]'));
});

test('ordinary text next to those forms is not masked', () => {
  for (const line of [
    'monkeyBusiness=1', '{"keyboard":"us"}', 'tokenCount=5', '{"tokenCount":5,"maxTokens":100}', '{\\"keyboard\\":\\"us\\"}', 'sortKey=name', 'cacheKey: page-1',
    'passwordless=true', 'encompass=1', 'ExpiredToken: The security token has expired', 'JsonWebTokenError: invalid signature', '{"key":42,"pass":12}', '{"password":null,"hasPassword":true}',
    '-u', 'ls -u', 'sort -u a:b', 'docker run --user 1000:1000 app', 'curl -u admin https://host.example.com:8443/x', 'curl --negotiate -u : https://host.example.com', 'curl -v https://host.example.com:8443/', '{"allow":["a","b"],"cookies":["x"]}',
    'http://:8080/ and redis://cache.example.com:6379', 'listening on tcp://:9000 for jane@example.com',
  ]) assert.equal(mask(line), line);
});

test('a megabyte of near misses is masked in linear time', () => {
  for (const part of ['set-cookie:["a', 'cookie":["a","', "cookie:['a',", 'cookie:[', 'cookie  ', '\\', 'password\\', 'password=\\"', 'password=\\"\\\\\\"', '"password":1', '"password":', 'a', 'A', 'aToken', 'dbPassword=', 'dbPassword: ', 'dbPassword ', 'PGPASSWORD', 'PGPASSWORD=', 'PGPASSWORD: ', 'A ', 'passphrase', 'secretKey', '://:', '://:a', 'curl ', 'curl\n', 'curl -u ', 'curl -u "a', "curl -u 'a:", 'curl -u a:[secret: ', ' -u ', '-uuuuuuuu', 'curl -u a:b', 'curl \\\n']) {
    const text = part.repeat(1024 * 1024 / part.length);
    for (const line of [text, `curl ${text}`]) {
      const start = performance.now();
      mask(line);
      const ms = performance.now() - start;
      assert.ok(ms < 1500, `${JSON.stringify(part)} took ${Math.round(ms)} ms`);
    }
  }
});

test('ordinary text is not masked', () => {
  for (const line of [
    'monkey=banana', 'keyboard: us', 'tokenizer=bert', 'max_tokens=100', 'author: Jane', 'bypass=true', 'compass: north',
    'duplicate primary key: 42', 'tests pass: 12, fail: 0', 'Enter password:\nConnecting', 'Failed password for root from 192.0.2.4',
    'GET https://host.example.com:8443/path?page=2 200', 'mail sent to jane@example.com', 'the secret is out', '{"name":"Jane","keyboard":"us"}',
  ]) assert.equal(mask(line), line);
  const redactor = createRedactor();
  redactor.setSecrets(new Map([['s3cr3t-api-key-value', 'Sonarr key']]));
  const once = redactor.text('token: s3cr3t-api-key-value refused');
  assert.equal(once, 'token: [secret: Sonarr key] refused');
  assert.equal(redactor.text(once), once);
});

test('a very long field is masked in milliseconds, up to where it is cut', () => {
  const redactor = createRedactor();
  const redact = (text, limit) => redactor.text(text, limit);
  const timed = fn => { const start = performance.now(); const result = fn(); return [performance.now() - start, result]; };
  for (const part of ['a.', 'eyJaaaaaa-', 'eyJaaaaaa.', '\u001b]', 'password_', 'password="\\"', "'key':'", 'a://b:', '-----BEGIN A']) {
    const [ms] = timed(() => redact(part.repeat(256 * 1024 / part.length), 1024));
    assert.ok(ms < 500, `${JSON.stringify(part)} took ${Math.round(ms)} ms`);
  }
  const [ms, event] = timed(() => normalizeEvent({ message: 'x', fields: { note: 'a.'.repeat(128 * 1024) } }, { redact }));
  assert.ok(ms < 500, `an event took ${Math.round(ms)} ms`);
  assert.equal(event.fields.note.length, 1024);
  for (const pad of [1000, 1015, 4090]) assert.doesNotMatch(redact(`${'p '.repeat(pad / 2)}https://user:hunter2hunter2@host.example.com`, 1024), /hunter|user/);
  assert.doesNotMatch(redact(`password=${'x'.repeat(4070)} https://user:hunter2hunter2@host.example.com`, 1024), /hunter|user/);
});

test('widget and connection failures keep their own source', () => {
  const event = normalizeEvent({ source_type: 'integration', message: 'Sonarr did not answer' }, { redact: text => text });
  assert.equal(event.source_type, 'integration');
});

test('a log alert counts each repeat of an event; the Logs page still shows one entry', async t => {
  const env = await setup(t);
  for (let i = 0; i < 30; i++) { env.ingest.add({ message: 'Plex: connection refused', severity: 'error' }); env.tick(5000); }
  for (let i = 0; i < 4; i++) env.ingest.add({ message: 'Sonarr: too slow', severity: 'warning' });
  env.ingest.add({ message: 'Radarr: connection refused', severity: 'error' });
  env.ingest.flush();
  const count = (query, from = env.now - 5 * 60000) => env.query.count({ query, from, to: env.now, scopes: null, restricted: true });
  assert.equal(count('severity:error'), 31);
  assert.equal(count('refused -Radarr'), 30);
  assert.equal(count('severity:warning -severity:error'), 4);
  assert.equal(count(''), 35);
  assert.equal(count('nothing'), 0);
  assert.equal(count('severity:error', env.now), 1, 'only entries from the time asked for');
  assert.equal(env.query.facets({ query: 'severity:error', ...range(env.now), scopes: null }).total, 2);
});

test('Similar together counts the repeats of every entry in the group', async t => {
  const env = await setup(t);
  for (let i = 0; i < 2; i++) {
    for (let n = 0; n < 30; n++) env.ingest.add({ message: 'Plex: connection refused', severity: 'error' });
    env.ingest.add({ message: 'Radarr: too slow', severity: 'warning' });
    env.ingest.flush();
    env.tick(10 * 60000);
  }
  const groups = query => env.query.groups({ query, ...range(env.now), scopes: null }).groups.map(group => [group.event.message, group.count]);
  assert.deepEqual(env.query.search({ query: 'refused', ...range(env.now), scopes: null }).events.map(event => event.repeat), [30, 30]);
  assert.deepEqual(groups(''), [['Plex: connection refused', 60], ['Radarr: too slow', 2]]);
  assert.deepEqual(groups('Radarr'), [['Radarr: too slow', 2]]);
});

test('a repeated event that could not be written is forgotten, so the next one is stored', async t => {
  const env = await setup(t);
  const { logs } = env.storage.streams, { write } = logs;
  logs.write = () => { throw new Error('database or disk is full'); };
  for (let i = 0; i < 2; i++) env.ingest.add({ message: 'refused while full' });
  env.ingest.flush();
  logs.write = write;
  assert.equal(env.ingest.stats().groups, 0);
  for (let i = 0; i < 3; i++) env.ingest.add({ message: 'refused while full' });
  env.ingest.flush();
  assert.deepEqual(env.query.search({ query: 'refused', ...range(env.now), scopes: null }).events.map(event => event.repeat), [3]);
});

test('events stored while main.db is full are not counted as dropped, and their details follow once there is space', async t => {
  const refuse = "SELECT RAISE(ABORT, 'database or disk is full')";
  const atCommit = 'INSERT INTO wanted VALUES (1)';
  for (const [name, trigger] of [['the segment list', `BEFORE UPDATE ON segment BEGIN ${refuse}`], ['personal details', `BEFORE INSERT ON personal BEGIN ${refuse}`], ['repeat counts at the statement', `BEFORE INSERT ON event_repeat BEGIN ${refuse}`], ['repeat counts at the commit', `AFTER INSERT ON event_repeat BEGIN ${atCommit}`]]) {
    await t.test(name, async t => {
      const env = await setup(t);
      env.ingest.add({ message: 'first' });
      env.ingest.add({ message: 'signed in', event_type: 'auth.first', category: 'security', source_type: 'audit' });
      env.ingest.flush();
      env.storage.main.exec(`CREATE TABLE space (id INTEGER PRIMARY KEY); CREATE TABLE wanted (id INTEGER REFERENCES space (id) DEFERRABLE INITIALLY DEFERRED); CREATE TRIGGER full ${trigger}; END`);
      env.tick(60000);
      for (let i = 0; i < 3; i++) env.ingest.add({ message: 'stored while full' });
      env.ingest.add({ message: 'sign-in-failed', event_type: 'auth.sign-in-failed', category: 'security', source_type: 'audit', fields: { ip: '192.0.2.4', username: 'admni' } });
      env.ingest.flush();
      assert.deepEqual([env.ingest.stats().dropped, env.ingest.stats().written], [0, 4]);
      env.storage.main.exec('DROP TRIGGER full');
      env.tick(60000);
      env.ingest.add({ message: 'last' });
      env.ingest.add({ message: 'signed in', event_type: 'auth.last', category: 'security', source_type: 'audit' });
      env.ingest.flush();
      const events = env.query.search({ query: '', ...range(env.now), scopes: null, restricted: true }).events;
      assert.equal(events.length, 6, 'each stored once');
      assert.equal(events.find(event => event.message === 'stored while full').repeat, 3);
      assert.equal(events.find(event => event.event_type === 'auth.sign-in-failed').personal?.ip, '192.0.2.4');
      assert.equal(env.storage.main.get('SELECT SUM(events) AS n FROM segment').n, 6);
    });
  }
});

test('a full queue lets go of its least severe event first, and never of a sign-in or audit event', async t => {
  const queue = () => {
    const kept = [];
    const stream = { write: events => { kept.push(...events.map(event => event.message)); return { stream: 'logs', seq: 1 }; } };
    const ingest = createIngest({ storage: { streams: { logs: stream, audit: stream }, main: { transaction: fn => fn(), run() {} } }, redactor: { text: text => text }, batchMax: Infinity, now: () => 1e12 });
    return { kept, ingest };
  };
  const audit = message => ({ message, category: 'audit', source_type: 'audit', severity: 7 });
  await t.test('ordinary events', () => {
    const { kept, ingest } = queue();
    ingest.add(audit('audit first'));
    for (let i = 0; i < 9998; i++) { if (i === 5000) ingest.add({ message: 'debug', severity: 7 }); ingest.add({ message: `info ${i}`, severity: 6, source_id: `s${i % 20}` }); }
    assert.deepEqual([ingest.stats().queued, ingest.stats().dropped], [10000, 0]);
    ingest.add({ message: 'error', severity: 3 });
    assert.deepEqual([ingest.stats().queued, ingest.stats().dropped], [10000, 1]);
    ingest.add({ message: 'one info too many', severity: 6 });
    ingest.add(audit('audit last'));
    assert.deepEqual([ingest.stats().queued, ingest.stats().dropped], [10000, 3]);
    ingest.flush();
    assert.equal(kept.filter(message => message.startsWith('info ')).length, 9997);
    for (const message of ['audit first', 'error', 'audit last']) assert.ok(kept.includes(message), message);
    for (const message of ['debug', 'one info too many']) assert.equal(kept.includes(message), false, message);
  });
  await t.test('only audit events', () => {
    const { kept, ingest } = queue();
    for (let i = 0; i < 10000; i++) ingest.add(audit(`audit ${i}`));
    ingest.add({ message: 'critical', severity: 2 });
    ingest.flush();
    assert.equal(kept.length, 10000);
    assert.equal(kept.includes('critical'), false);
  });
});

test('events of one millisecond keep their order, and pages through them show each exactly once', async t => {
  const env = await setup(t);
  const ids = Array.from({ length: 500 }, () => eventId(env.now + 5000));
  assert.deepEqual(ids.toSorted(), ids);
  for (let i = 0; i < 250; i++) env.ingest.add({ message: `same moment ${i}` });
  env.ingest.flush();
  const seen = [];
  let before = null;
  do {
    const page = env.query.search({ query: 'moment', ...range(env.now), scopes: null, limit: 100, before });
    seen.push(...page.events.map(event => event.message));
    before = page.next;
  } while (before && seen.length < 1000);
  assert.deepEqual(seen, Array.from({ length: 250 }, (_, i) => `same moment ${249 - i}`));
});

async function threeDays(t) {
  const env = await setup(t, { now: Date.parse('2026-10-01T12:00:00') });
  for (let day = 0; day < 3; day++) { env.ingest.add({ message: `day ${day}` }); env.ingest.flush(); env.tick(86400e3); }
  const all = { query: '', from: env.now - 10 * 86400e3, to: env.now, scopes: null };
  return { ...env, all, messages: options => env.query.search({ ...all, ...options }).events.map(event => event.message) };
}

test('a search that runs out of time answers with what it found by then and says so', async t => {
  const env = await threeDays(t);
  let calls = 0;
  t.mock.method(Date, 'now', () => (++calls > 2 ? 1e12 + 5000 : 1e12));
  const result = env.query.search({ ...env.all, budgetMs: 1000 });
  assert.deepEqual([result.events.map(event => event.message), result.partial], [['day 2'], true]);
  assert.ok(result.next);
});

test('a search returns the newest events overall, also when an older file holds some of them', async t => {
  const env = await setup(t, { now: Date.parse('2026-10-01T12:00:00') });
  const start = env.now;
  const add = (message, ts) => env.ingest.add({ message, ts });
  add('first', start - 3000); add('third', start - 1000);
  env.ingest.flush();
  env.tick(12.5 * 3600e3);
  add('second', start - 2000); add('last', env.now);
  env.ingest.flush();
  assert.equal(env.storage.main.get("SELECT COUNT(*) AS n FROM segment WHERE stream = 'logs'").n, 2);
  const newest = limit => env.query.search({ query: '', from: start - 86400e3, to: env.now, scopes: null, limit }).events.map(event => event.message);
  assert.deepEqual([newest(1), newest(2), newest(3)], [['last'], ['last', 'third'], ['last', 'third', 'second']]);
});

test('a page that ends exactly at the end of a log file still says older events follow', async t => {
  const env = await setup(t, { now: Date.parse('2026-10-01T12:00:00') });
  for (let i = 0; i < 7; i++) env.ingest.add({ message: `older ${String.fromCharCode(97 + i)}`, ts: env.now + i });
  env.ingest.flush();
  env.tick(86400e3);
  for (let i = 0; i < 5; i++) env.ingest.add({ message: `newer ${String.fromCharCode(97 + i)}`, ts: env.now + i });
  env.ingest.flush();
  assert.equal(env.storage.main.get("SELECT COUNT(*) AS n FROM segment WHERE stream = 'logs'").n, 2);
  const all = { query: '', from: env.now - 5 * 86400e3, to: env.now + 1000, scopes: null };
  for (const limit of [4, 5, 6, 7, 12]) {
    const seen = [];
    let before = null;
    do {
      const page = env.query.search({ ...all, limit, before });
      seen.push(...page.events.map(event => event.message));
      before = page.next;
    } while (before && seen.length < 100);
    assert.equal(new Set(seen).size, 12, `pages of ${limit}`);
  }
});

test('a log file that retention removed is let go by the next search', { skip: !existsSync('/proc/self/fd') }, async t => {
  const env = await threeDays(t);
  assert.deepEqual(env.messages(), ['day 2', 'day 1', 'day 0']);
  const open = () => readdirSync('/proc/self/fd').map(fd => { try { return readlinkSync(`/proc/self/fd/${fd}`); } catch { return ''; } }).filter(name => name.startsWith(path.join(env.dir, 'logs')) && name.endsWith(' (deleted)')).length;
  assert.equal(env.storage.retain({ logDays: 1, auditDays: 400, budgetBytes: 1e12, now: env.now }).length, 2);
  assert.ok(open() > 0);
  assert.deepEqual(env.messages(), ['day 2']);
  assert.equal(open(), 0);
});

test('a log search before anything was written is an empty answer, not a failure', async t => {
  for (const [name, prepare] of [['no database', () => {}], ['a database without tables', dir => openDatabase(path.join(dir, 'main.db')).close()]]) {
    await t.test(name, async t => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-obs-'));
      prepare(dir);
      const host = createQueryHost({ dir });
      t.after(async () => { await host.stop(); await fs.rm(dir, { recursive: true, force: true }); });
      host.start();
      for (const method of ['search', 'facets', 'histogram', 'groups']) assert.equal(await host.call(method, { query: '', from: 0, to: 1, scopes: null }), null, method);
    });
  }
});

test('log searches cannot write: every database they open is read-only', async t => {
  const sqlite = createRequire(import.meta.url)('node:sqlite');
  const name = sqlite.Database ? 'Database' : 'DatabaseSync';
  const Real = sqlite[name];
  const env = await setup(t);
  env.ingest.add({ message: 'kept' });
  env.ingest.flush();
  const opened = [];
  sqlite[name] = class extends Real { constructor(...args) { super(...args); opened.push(this); } };
  try { assert.equal(env.query.search({ query: '', ...range(env.now), scopes: null }).events.length, 1); } finally { sqlite[name] = Real; }
  assert.equal(opened.length, 2);
  for (const db of opened) assert.throws(() => db.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('x', 'y')"), /readonly/);
});

test('a saved key shorter than six characters is masked after its name, not wherever its letters occur', () => {
  const redactor = createRedactor();
  redactor.setSecrets(new Map([['plex1', 'Short key'], ['sonarr-key', 'Long key']]));
  assert.equal(redactor.text('plex10 and complex1 answered sonarr-key'), 'plex10 and complex1 answered [secret: Long key]');
  assert.equal(redactor.text('password=plex1 apikey: plex1'), 'password=[redacted] apikey: [redacted]');
});

test('a saved key that contains another is masked whole', () => {
  const redactor = createRedactor();
  redactor.setSecrets(new Map([['abcdef', 'Short'], ['abcdef-ghijkl', 'Long']]));
  assert.equal(redactor.text('sent abcdef-ghijkl and abcdef'), 'sent [secret: Long] and [secret: Short]');
});

const panelIndex = db => db.get("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'event_panel_ts'")?.name;

test('a log file from before the panel index gets it when it is opened again', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-obs-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const event = message => ({ ...normalizeEvent({ message }, { redact: text => text }), sensitivity: 'normal' });
  const session = message => { const storage = createStorage({ dir }); storage.streams.logs.write([event(message)]); const { file } = storage.main.get('SELECT file FROM segment ORDER BY seq DESC LIMIT 1'); storage.main.run("UPDATE meta SET value = '1' WHERE key = 'schema'"); storage.close(); return path.join(dir, 'logs', file); };
  const file = session('before');
  let db = openDatabase(file);
  db.exec('DROP INDEX event_panel_ts');
  assert.equal(panelIndex(db), undefined);
  db.close();
  assert.equal(session('after'), file);
  db = openDatabase(file);
  try {
    assert.equal(panelIndex(db), 'event_panel_ts');
    assert.equal(db.get('SELECT COUNT(*) AS n FROM event').n, 2);
  } finally { db.close(); }
});

test('the latest lines of one widget are found through the panel index, without reading or sorting the whole file', () => {
  const db = openDatabase(':memory:', { journal: 'DELETE' });
  try {
    db.exec(SEGMENT_SCHEMA);
    assert.equal(panelIndex(db), 'event_panel_ts');
    const filter = buildFilter(parseQuery('panel:p1'), { from: 0, to: 1e13, scopes: ['default'], restricted: false });
    const plan = db.all(`EXPLAIN QUERY PLAN SELECT e.id FROM event e WHERE ${filter.sql} ORDER BY e.ts DESC, e.id DESC LIMIT ?`, ...filter.args, 11).map(row => row.detail);
    assert.match(plan[0], /USING INDEX event_panel_ts \(panel=\? AND ts>\? AND ts<\?\)/);
    assert.ok(plan.every(line => !/^SCAN|TEMP B-TREE FOR ORDER BY/.test(line)), plan.join('\n'));
  } finally { db.close(); }
});

test('a clock set back keeps writing to the current file', async t => {
  const { storage } = await setup(t);
  const write = day => storage.streams.logs.write([{ ...normalizeEvent({ message: day }, { redact: text => text, now: Date.parse(`${day}T12:00:00`) }), sensitivity: 'normal' }]);
  for (const day of ['2026-10-05', '2026-10-02', '2026-10-03', '2026-10-05']) assert.deepEqual(write(day), { stream: 'logs', seq: 1 }, day);
  assert.deepEqual(storage.main.all("SELECT seq, day, closed, events FROM segment WHERE stream = 'logs'").map(row => ({ ...row })), [{ seq: 1, day: '20261005', closed: 0, events: 4 }]);
  assert.equal(write('2026-10-06').seq, 2);
});

const steady = (env, message, every, times) => { for (let i = 0; i < times; i++) { env.ingest.add({ message, severity: 'error' }); env.ingest.flush(); if (i < times - 1) env.tick(every); } };

test('a log alert counts a repeat at its own time, also when its entry began before the window or in an earlier file', async t => {
  const env = await setup(t, { now: Date.parse('2026-10-01T23:58:00') });
  steady(env, 'Plex: connection refused', 10000, 19);
  assert.equal(env.query.search({ query: 'refused', ...range(env.now), scopes: null }).events.length, 1);
  env.ingest.add({ message: 'a line of the next day' });
  env.ingest.flush();
  assert.equal(env.storage.main.get("SELECT COUNT(*) AS n FROM segment WHERE stream = 'logs'").n, 2);
  const count = (from, to = env.now) => env.query.count({ query: 'refused', from, to, scopes: null, restricted: true });
  assert.deepEqual([count(env.now - 60e3), count(env.now - 180e3), count(env.now - 150e3, env.now - 100e3)], [7, 19, 6]);
  const [group] = env.query.groups({ query: 'refused', from: env.now - 60e3, to: env.now, scopes: null }).groups;
  assert.deepEqual([group.event.message, group.count, group.first, group.last], ['Plex: connection refused', 7, env.now - 60e3, env.now]);
});

test('a count is never above the real number, whatever the window', async t => {
  const env = await setup(t);
  const at = [];
  for (let i = 0; i < 300; i++) { env.ingest.add({ message: 'refused', severity: 'error' }); at.push(env.now); if (i % 7 === 0) env.ingest.flush(); env.tick((i * 7919) % 4300); }
  env.ingest.flush();
  for (let i = 0; i < 200; i++) {
    const from = at[0] - 5000 + i * 3000, to = from + 1000 + ((i * 104729) % 240000);
    const real = at.filter(ts => ts >= from && ts <= to).length;
    const seen = env.query.count({ query: 'refused', from, to, scopes: null });
    assert.ok(seen <= real && seen >= real - 3, `${seen} counted of ${real}`);
    assert.equal(env.query.groups({ query: 'refused', from, to, scopes: null }).groups[0]?.count ?? 0, seen);
  }
  assert.equal(env.query.count({ query: 'refused', from: at[0], to: env.now, scopes: null }), 300);
});

test('repeats stored before their times were kept still count, by when their entry began, and only once they are all inside the window', async t => {
  const env = await setup(t);
  steady(env, 'Plex: connection refused', 10000, 7);
  env.storage.main.exec('DROP TABLE IF EXISTS event_repeat_time');
  createStorage({ dir: env.dir }).close();
  const began = env.now - 60e3;
  const count = (from, to) => env.query.count({ query: 'refused', from, to, scopes: null });
  assert.deepEqual([count(began, env.now), count(began - 1000, env.now + 1000), count(began + 1, env.now), count(began, env.now - 1000)], [7, 7, 0, 1]);
  assert.equal(env.query.groups({ query: 'refused', ...range(env.now), scopes: null }).groups[0].count, 7);
});

test('the times of repeats go with the log file they belong to', async t => {
  const env = await setup(t);
  steady(env, 'refused', 1000, 5);
  env.tick(3 * 86400e3);
  env.ingest.add({ message: 'later' });
  env.ingest.flush();
  assert.ok(env.storage.main.get("SELECT 1 AS ok FROM sqlite_master WHERE name = 'event_repeat_time'"), 'the times are stored');
  const kept = () => env.storage.main.get('SELECT COUNT(*) AS n FROM event_repeat_time').n;
  assert.equal(kept(), 4);
  env.storage.retain({ logDays: 1, auditDays: 400, budgetBytes: 1e12, now: env.now });
  assert.equal(kept(), 0);
});

test('events are accepted when the clock is set back', async t => {
  const env = await setup(t);
  const add = count => Array.from({ length: count }, (_, i) => env.ingest.add({ message: `line ${env.now} ${i}`, source_id: 'app' })).filter(Boolean).length;
  assert.equal(add(3), 3);
  env.tick(-3600e3);
  assert.equal(add(3), 3);
  assert.equal(add(2000), 994, 'the limit itself still holds');
});

test('a damaged current log file is set aside whole, and events go on in a new one', async t => {
  const garbage = bytes => bytes.fill(0x41);
  const pages = bytes => bytes.fill(0x5a, 4096, 4096 * 6);
  for (const stream of ['logs', 'audit']) for (const [name, damage] of [['not a database', garbage], ['damaged pages', pages]]) await t.test(`${stream}: ${name}`, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-obs-'));
    let storage, query;
    t.after(async () => { query?.close(); storage.close(); await fs.rm(dir, { recursive: true, force: true }); });
    const session = (message, count) => {
      storage = createStorage({ dir });
      const ingest = createIngest({ storage, redactor: createRedactor() });
      for (let i = 0; i < count; i++) ingest.add(stream === 'audit' ? { message: `${message} ${i}`, source_type: 'audit', category: 'security' } : { message: `${message} ${i}` });
      if (stream === 'logs') ingest.add({ message: `${message} 0` });
      ingest.flush();
      return ingest.stats();
    };
    session('before', 300);
    storage.close();
    const file = path.join(dir, stream, '000001.db');
    const bytes = damage(readFileSync(file));
    await fs.writeFile(file, bytes);
    const { written, dropped, writeFailures } = session('after', 5);
    assert.deepEqual({ written, dropped, writeFailures }, { written: 5, dropped: 0, writeFailures: 0 });
    const aside = readdirSync(dir).filter(item => item.startsWith('set-aside-'));
    assert.equal(aside.length, 1);
    const kept = readFileSync(path.join(dir, aside[0], stream, '000001.db'));
    assert.equal(kept.length, bytes.length);
    if (name === 'not a database') assert.ok(kept.equals(bytes));
    assert.equal(storage.main.get("SELECT value FROM meta WHERE key = 'damaged'").value, aside[0]);
    assert.deepEqual(storage.main.all('SELECT stream, seq, events FROM segment').map(row => ({ ...row })), [{ stream, seq: 2, events: 5 }]);
    assert.deepEqual(storage.main.all('SELECT DISTINCT seq FROM event_repeat').map(row => row.seq), stream === 'logs' ? [2] : []);
    query = createQueryRunner({ dir });
    assert.equal(query.search({ query: '', ...range(Date.now()), scopes: null, restricted: true }).events.length, 5);
    storage.close();
    session('later', 5);
    assert.equal(storage.main.get('SELECT events FROM segment').events, 10, 'the new file goes on after another start');
  });
});

test('a log file damaged again is set aside beside the first, never over it', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-obs-'));
  let storage;
  t.after(async () => { storage.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const event = message => ({ ...normalizeEvent({ message }, { redact: text => text }), sensitivity: 'normal' });
  const damaged = [];
  for (const [name, file] of [['first', 'main.db'], ['second', 'logs/000001.db'], ['third', 'logs/000002.db']]) {
    storage = createStorage({ dir });
    assert.doesNotThrow(() => storage.streams.logs.write([event(name)]), name);
    storage.close();
    damaged.push(`${name} `.repeat(1000));
    await fs.writeFile(path.join(dir, file), damaged.at(-1));
  }
  storage = createStorage({ dir });
  assert.equal(storage.streams.logs.write([event('fourth')]).seq, 3);
  const aside = readdirSync(dir).filter(item => item.startsWith('set-aside-'));
  assert.deepEqual(aside, [storage.main.get("SELECT value FROM meta WHERE key = 'damaged'").value]);
  const kept = readdirSync(path.join(dir, aside[0]), { recursive: true }).filter(item => item.endsWith('.db')).map(item => readFileSync(path.join(dir, aside[0], item), 'latin1'));
  assert.equal(kept.length, 4);
  for (const text of damaged) assert.ok(kept.includes(text), text.slice(0, 6));
});

const damagedOlder = async (t, damage) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-obs-'));
  const now = Date.now(), day = 86400e3;
  const event = (message, ts) => ({ ...normalizeEvent({ message, actor: 'ann', ts }, { redact: text => text, now: ts }), sensitivity: 'normal' });
  let storage = createStorage({ dir });
  storage.streams.logs.write(Array.from({ length: 300 }, (_, i) => event(`ann did old thing ${i}`, now - 3 * day + i)));
  storage.streams.logs.write([event('ann did middle thing', now - 2 * day)]);
  storage.streams.logs.write([event('ann did new thing', now - 1000)]);
  storage.close();
  const file = path.join(dir, 'logs', '000001.db');
  await fs.writeFile(file, damage(readFileSync(file)));
  storage = createStorage({ dir });
  const reported = [];
  const query = createQueryRunner({ dir, onDamaged: found => { reported.push(found); storage.streams[found.stream].setAside(found.seq); } });
  t.after(async () => { query.close(); storage.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const aside = () => readdirSync(dir).filter(item => item.startsWith('set-aside-')).flatMap(item => readdirSync(path.join(dir, item, 'logs')));
  const files = () => storage.main.all('SELECT seq FROM segment ORDER BY seq').map(row => row.seq);
  return { storage, query, reported, aside, files, all: { query: '', from: now - 4 * day, to: now + 1000, scopes: null } };
};
const DAMAGES = [['not a database', bytes => bytes.fill(0x41)], ['damaged pages', bytes => bytes.fill(0x5a, 4096)]];

test('a search that meets a damaged older log file answers from the others, and the file is set aside', async t => {
  for (const [name, damage] of DAMAGES) for (const [method, read] of [
    ['search', result => result.events.length], ['facets', result => result.total], ['groups', result => result.groups.length],
    ['histogram', result => result.bars.reduce((sum, bar) => sum + bar.n, 0)], ['count', result => result], ['busiest', result => result],
  ]) await t.test(`${name}: ${method}`, async t => {
    const { query, reported, aside, files, all } = await damagedOlder(t, damage);
    const ask = () => query[method]({ ...all, span: 5 * 86400e3 });
    let answer;
    assert.doesNotThrow(() => { answer = ask(); });
    assert.equal(read(answer), 2);
    if (typeof answer === 'object') assert.equal(answer.partial, true);
    assert.deepEqual(reported, [{ stream: 'logs', seq: 1 }]);
    assert.deepEqual([aside().filter(item => item.endsWith('.db')), files()], [['000001.db'], [2, 3]]);
    const again = ask();
    assert.equal(read(again), 2);
    if (typeof again === 'object') assert.deepEqual([again.partial, again.damaged], [true, true]);
    assert.equal(reported.length, 1);
  });
});

test('every search over the time of a damaged log file says results are missing, until its set-aside folder is deleted', async t => {
  for (const [name, damage] of DAMAGES) for (const method of ['search', 'facets', 'groups', 'histogram']) await t.test(`${name}: ${method}`, async t => {
    const { storage, query, all } = await damagedOlder(t, damage);
    const ask = (range = all) => query[method](range);
    const lastHour = { ...all, from: Date.now() - 3600e3 };
    assert.equal(ask().damaged, true, 'the search that meets the file');
    assert.equal(ask().damaged, true, 'the second search over that time');
    assert.deepEqual([ask().damaged, ask().partial], [true, true], 'the third');
    assert.equal(ask({ ...all, to: all.from + 86400e3 + 60e3 }).damaged, true, 'a search that only touches its time');
    assert.equal(ask(lastHour).damaged, false, 'a search over another hour');
    const folder = storage.main.get("SELECT value FROM meta WHERE key = 'damaged-log'").value;
    await fs.rm(path.join(storage.dir, folder), { recursive: true });
    assert.deepEqual([ask().damaged, ask().partial], [false, false], 'none once the folder is deleted');
    storage.retain({ logDays: 30, auditDays: 365, budgetBytes: 1e12 });
    assert.equal(storage.main.get("SELECT value FROM meta WHERE key = 'damaged-log-spans'"), undefined);
  });
});

test('the clean-up of old logs sets a damaged older log file aside', async t => {
  const { storage, aside, files } = await damagedOlder(t, DAMAGES[0][1]);
  assert.doesNotThrow(() => storage.streams.logs.mergeStep(1));
  assert.deepEqual([aside(), files()], [['000001.db'], [2, 3]]);
});

test('removing a name goes on past a damaged log file, which is set aside', async t => {
  for (const [name, damage] of DAMAGES) await t.test(name, async t => {
    const { storage, query, aside, files, all } = await damagedOlder(t, damage);
    let changed;
    assert.doesNotThrow(() => { changed = storage.streams.logs.forgetNames(['ann'], 'removed person'); });
    assert.equal(changed, 2);
    assert.deepEqual(query.search(all).events.map(event => `${event.actor}: ${event.message}`), ['removed person: removed person did new thing', 'removed person: removed person did middle thing']);
    assert.deepEqual([aside().filter(item => item.endsWith('.db')), files()], [['000001.db'], [2, 3]]);
  });
});

test('a group whose entry began before the chosen range opens with that entry, and Events, the bars and the total show it too', async t => {
  const env = await setup(t);
  const began = env.now;
  steady(env, 'Plex: connection refused', 10000, 21);
  const search = (query, from, to = env.now, more = {}) => env.query.search({ query, from, to, scopes: null, ...more }).events.map(event => event.ts - began);
  const during = { from: began + 60e3, to: env.now, scopes: null };
  const [group] = env.query.groups(during).groups;
  assert.equal(group.count, 15);
  assert.deepEqual(search(`group:${group.fingerprint}`, during.from), [0]);
  assert.deepEqual(search('', during.from), [0]);
  assert.equal(env.query.facets(during).total, 1);
  const { bars } = env.query.histogram(during);
  assert.deepEqual([bars[0].n, bars.reduce((sum, bar) => sum + bar.n, 0)], [1, 1]);
  assert.deepEqual(search('', began + 1000, began + 9000), [], 'not when no repeat is inside the range');
  assert.deepEqual(search('', env.now + 1, env.now + 1000), []);
  for (let i = 0; i < 5; i++) env.ingest.add({ message: `one ${i}` });
  env.ingest.flush();
  env.tick(1000);
  assert.deepEqual(search('', env.now - 500), []);
  const pages = [];
  for (let before = null, page; ; before = page.next) {
    page = env.query.search({ query: '', ...during, limit: 2, before });
    pages.push(...page.events.map(event => event.ts - began));
    if (!page.next) break;
  }
  assert.deepEqual(pages, [200000, 200000, 200000, 200000, 200000, 0]);
});

test('a start or a write that fails leaves no database open, however often it is tried again', { skip: !existsSync('/proc/self/fd') }, async t => {
  const event = { ...normalizeEvent({ message: 'line' }, { redact: text => text }), sensitivity: 'normal' };
  const full = table => `CREATE TRIGGER full BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`;
  for (const [name, prepare] of [
    ['the disk is full at the first write', (dir, storage) => { storage.main.exec(full('meta')); storage.close(); return () => createStorage({ dir }); }],
    ['the log folder can\'t be made', async (dir, storage) => { storage.close(); await fs.rm(path.join(dir, 'logs'), { recursive: true }); await fs.writeFile(path.join(dir, 'logs'), ''); return () => createStorage({ dir }); }],
    ['a new log file can\'t be noted', (dir, storage) => { storage.main.exec(full('segment')); return () => storage.streams.logs.write([event]); }],
  ]) await t.test(name, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-obs-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const storage = createStorage({ dir });
    t.after(() => { try { storage.close(); } catch {} });
    const attempt = await prepare(dir, storage);
    const open = () => readdirSync('/proc/self/fd').filter(fd => { try { return readlinkSync(`/proc/self/fd/${fd}`).startsWith(dir); } catch { return false; } }).length;
    const before = open();
    for (let i = 0; i < 5; i++) assert.throws(attempt);
    assert.equal(open(), before);
  });
});

test('the guide says what happens to a time far from arrival, and how long each log file covers', async t => {
  const now = Date.parse('2026-10-15T12:00:00');
  for (const ts of [now - 5 * 86400e3, now + 2 * 86400e3]) assert.equal(normalizeEvent({ message: 'm', ts }, { redact: text => text, now }).ts, now);
  assert.equal(normalizeEvent({ message: 'm', ts: now - 3600e3 }, { redact: text => text, now }).ts, now - 3600e3);
  const { storage } = await setup(t);
  const write = (stream, day) => storage.streams[stream].write([{ ...normalizeEvent({ message: day }, { redact: text => text, now: Date.parse(`${day}T12:00:00`) }), sensitivity: stream === 'audit' ? 'restricted' : 'normal' }]).seq;
  assert.deepEqual(['2026-10-01', '2026-10-20', '2026-11-02'].map(day => write('audit', day)), [1, 1, 2]);
  assert.deepEqual(['2026-10-01', '2026-10-02'].map(day => write('logs', day)), [1, 2]);
  const guide = readFileSync(new URL('../../docs/LOGS.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(guide, /A time more than a day away from when the event arrives is replaced by the time it arrived\./);
  assert.match(guide, /in SQLite files of about a day each for logs and a month each for sign-in and audit events\./);
  assert.match(guide, /past that, events less serious than a warning are left out\. Overview › Studio counts them under \*\*Not kept\*\*, .* syslog messages that are too large \(about 16 KB\)\./);
});

test('past the allowance, warnings and worse are still kept, and less important events are left out and counted', async t => {
  const env = await setup(t);
  for (let i = 0; i < 1000; i++) env.ingest.add({ message: `debug line ${i}`, severity: 'debug', source_id: 'app' });
  assert.equal(env.ingest.stats().dropped, 0);
  for (const severity of ['critical', 'error', 'warning', 'notice', 'info', 'debug']) env.ingest.add({ message: `past the limit ${severity}`, severity, source_id: 'app' });
  env.ingest.flush();
  const kept = env.query.search({ query: '"past the limit"', ...range(env.now), scopes: null }).events.map(event => event.message).sort();
  assert.deepEqual(kept, ['past the limit critical', 'past the limit error', 'past the limit warning']);
  assert.equal(env.ingest.stats().dropped, 3);
});
