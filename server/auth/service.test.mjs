import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAuthService } from './service.mjs';
import { readAuthConfig } from './config.mjs';
import { backupCodeHash, base32Decode, hashPassword, hotp, randomToken, sealSecret, tokenHash, totpStep, verifyPassword } from './primitives.mjs';

const ORIGIN = 'http://localhost:3001';
const PASSWORD = 'correct horse battery staple';
const HOUR = 60 * 60000;
const BACKUP_CODES = ['AAAAA-AAAAA', 'BBBBB-BBBBB'];

const person = (username, fields = {}) => ({
  id: 'id-' + username, username, displayName: username, email: null, role: 'member', status: 'active', disabled: false, source: 'local', createdAt: 1,
  groupIds: [], oidcGroups: [], policyId: null, oidc: null, webauthnUserId: randomToken(), password: 'scrypt$unused',
  totp: { secret: sealSecret(Buffer.alloc(20, 7), null), lastStep: -1, createdAt: 1 }, passkeys: [], backupCodes: BACKUP_CODES.map(code => ({ hash: backupCodeHash(code), used: false })), ...fields,
});
const request = (cookie, headers = {}) => ({ headers: { ...(cookie ? { cookie } : {}), ...headers }, socket: { remoteAddress: '127.0.0.1' } });
function response() {
  const headers = {};
  return {
    getHeader: name => headers[name],
    setHeader: (name, value) => { headers[name] = value; },
    get cookie() { return [].concat(headers['set-cookie'] ?? []).map(item => item.split(';')[0]).find(item => /^studio_session=./.test(item)); },
  };
}

async function setup(t, { users = [], settings = {}, config = {}, ...options } = {}) {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-auth-service-'));
  const clock = { time: Date.now() };
  const service = createAuthService({ config: readAuthConfig({ publicOrigin: ORIGIN, ...config }, {}), stateRoot, now: () => clock.time, ...options });
  await service.initialize();
  t.after(async () => { await service.close(); await fs.rm(stateRoot, { recursive: true, force: true }); });
  await service.store.mutate(data => { data.users.push(...users); Object.assign(data.settings, settings); });
  async function open(username, fields = {}, headers = {}) {
    const token = randomToken();
    const user = service.store.read().users.find(item => item.username === username);
    await service.store.sessions.put({ id: tokenHash(token), userId: user.id, createdAt: clock.time, lastSeenAt: clock.time, authAt: clock.time, method: 'local', persistent: true, recovery: false, oidc: null, ...fields });
    const cookie = 'studio_session=' + token;
    return { cookie, current: await service.principal(request(cookie, headers)) };
  }
  return { service, clock, open, stateRoot };
}

function holdHashing(t) {
  const original = crypto.scrypt;
  const held = [];
  crypto.scrypt = (password, salt, length, options, done) => {
    held.push(() => done(null, createHash('sha256').update(password).update(salt).digest().subarray(0, length)));
  };
  syncBuiltinESMExports();
  t.after(() => { crypto.scrypt = original; syncBuiltinESMExports(); });
  return held;
}

test('a correct password does not lift the wait another failed attempt started meanwhile', async t => {
  await verifyPassword('anything', undefined);
  const held = holdHashing(t);
  const hash = hashPassword(PASSWORD);
  held.shift()();
  const { service, clock } = await setup(t, { users: [person('ann', { password: await hash })] });
  const attempt = password => service.passwordStep(request(), { username: 'ann', password });
  const wrong = async () => {
    const refused = assert.rejects(attempt('wrong password'), { code: 'SIGN_IN_FAILED' });
    held.pop()();
    await refused;
  };
  for (let index = 0; index < 4; index++) await wrong();
  const correct = attempt(PASSWORD);
  clock.time += 1001;
  await wrong();
  held.shift()();
  assert.equal((await correct).next, 'second-factor');
  await assert.rejects(attempt(PASSWORD), { code: 'TOO_MANY_ATTEMPTS' });
});

test('a local account cannot remove its last complete way to sign in', async t => {
  const passkey = { id: 'key-1', name: 'Key', createdAt: 1 };
  const { service, open } = await setup(t, { users: [person('app'), person('key', { password: null, totp: null, passkeys: [passkey] }), person('both', { passkeys: [passkey] })] });
  const stored = username => service.store.read().users.find(item => item.username === username);
  await assert.rejects(service.account.totpRemove((await open('app')).current), { code: 'FACTOR_REQUIRED' });
  assert.ok(stored('app').totp);
  await assert.rejects(service.account.passkeyRemove((await open('key')).current, { id: 'key-1' }), { code: 'FACTOR_REQUIRED' });
  assert.equal(stored('key').passkeys.length, 1);
  const { current } = await open('both');
  await service.account.totpRemove(current);
  assert.equal(stored('both').totp, null);
  await assert.rejects(service.account.passkeyRemove(current, { id: 'key-1' }), { code: 'FACTOR_REQUIRED' });
});

test("after confirming it's you, the earlier session cookie no longer signs in", async t => {
  const { service, open } = await setup(t, { users: [person('ann', { password: await hashPassword(PASSWORD) })] });
  const { cookie, current } = await open('ann');
  const step = await service.passwordStep(request(cookie), { password: PASSWORD }, { intent: 'reauth', current });
  const res = response();
  await service.secondFactorStep(request(cookie), res, { token: step.token, method: 'backup', code: BACKUP_CODES[0] }, current);
  assert.notEqual(res.cookie, cookie);
  assert.equal((await service.principal(request(res.cookie))).user.username, 'ann');
  assert.equal(await service.principal(request(cookie)), null);
});

test('every audit event also reaches the logs with the person it concerns, and a failing log never stops the action', async t => {
  const events = [];
  let failing = false;
  const onAudit = (event, user) => { events.push([event.type, user?.username]); if (failing) throw new Error('log full'); };
  const { service, open } = await setup(t, { users: [person('ann')], onAudit });
  const { current } = await open('ann');
  await service.account.revokeSessions(current, { id: 'others' });
  assert.deepEqual(events, [['sessions-revoked', 'ann']]);
  failing = true;
  assert.equal((await service.account.profile(current, { displayName: 'Ann B' })).user.displayName, 'Ann B');
  assert.deepEqual(events.at(-1), ['profile-changed', 'ann']);
});

test('a claimed local account can be linked only from the session that claimed it, for five minutes', async t => {
  const identity = { issuer: 'http://127.0.0.1:9', subject: 'sub-1' };
  const { service, clock, open } = await setup(t, {
    users: [person('local', { password: await hashPassword(PASSWORD) }), person('sso', { source: 'oidc', oidc: identity, password: null, totp: null, backupCodes: [] })],
    config: { oidcIssuer: identity.issuer, oidcClientId: 'studio', oidcClientSecret: 'secret', oidcAllowHttp: true },
  });
  const provider = { method: 'oidc', oidc: { subject: identity.subject, nextCheckAt: clock.time + HOUR } };
  const first = await open('sso', provider);
  const second = await open('sso', provider);
  const step = await service.passwordStep(request(first.cookie), { username: 'local', password: PASSWORD }, { intent: 'claim', current: first.current });
  const claimed = await service.secondFactorStep(request(first.cookie), response(), { token: step.token, method: 'backup', code: BACKUP_CODES[0] }, first.current);
  assert.equal(claimed.next, 'link');
  const start = ({ current }) => service.oidcStart(response(), { intent: 'link', current });
  t.mock.method(console, 'error', () => {});
  assert.equal(service.account.view(second.current).claimReady, false);
  await assert.rejects(start(second), { code: 'CLAIM_REQUIRED' });
  clock.time += 5 * 60000 - 1;
  assert.equal(service.account.view(first.current).claimReady, true);
  await assert.rejects(start(first), { code: 'OIDC_UNAVAILABLE' });
  clock.time += 1;
  assert.equal(service.account.view(first.current).claimReady, false);
  await assert.rejects(start(first), { code: 'CLAIM_REQUIRED' });
});

test('a reset request answers before anything is stored or sent', async t => {
  let release, deliver;
  const storage = new Promise(resolve => { release = resolve; });
  const delivery = new Promise(resolve => { deliver = resolve; });
  const mail = [];
  const { service } = await setup(t, {
    users: [person('ann', { email: 'ann@example.test' })],
    config: { smtpHost: 'mail.test', smtpFromAddress: 'studio@example.test', mailTransport: { sendMail: message => { mail.push(message); return delivery; } } },
  });
  const busy = service.store.mutate(() => storage);
  const known = await service.requestRecovery(request(), { identifier: 'ann' });
  assert.deepEqual(known, await service.requestRecovery(request(), { identifier: 'nobody' }));
  assert.deepEqual(service.store.read().invites, []);
  assert.equal(mail.length, 0);
  release();
  deliver();
  await busy;
  await service.settled();
  assert.equal(mail.length, 1);
  assert.equal(service.store.read().invites.length, 1);
});

test('changing your own username needs a recent sign-in', async t => {
  const { service, open } = await setup(t, { users: [person('ann')] });
  const { current } = await open('ann', { authAt: Date.now() - HOUR });
  await assert.rejects(service.account.profile(current, { username: 'anna' }), { code: 'REAUTH_REQUIRED' });
  assert.equal(service.store.read().users[0].username, 'ann');
});

test('saving an unchanged profile records nothing', async t => {
  const events = [];
  const { service, open } = await setup(t, { users: [person('ann', { displayName: 'Ann', email: 'ann@example.test' })], onAudit: event => events.push(event.type) });
  const { current } = await open('ann');
  const { revision } = service.store.read();
  await service.account.profile(current, { username: 'ann', displayName: 'Ann', email: 'ann@example.test' });
  assert.deepEqual(events, []);
  assert.equal(service.store.read().revision, revision);
});

test('an installation without an active administrator can still be repaired from a recovery session', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann')], settings: { localSignIn: false } });
  const { current } = await open('admin', { recovery: true });
  await service.admin.update(current, { id: 'id-ann', role: 'admin' });
  assert.equal(service.store.read().users.find(user => user.username === 'ann').role, 'admin');
});

test('a proxy Studio does not trust is named for a day after it was last seen', async t => {
  const { service, clock, open } = await setup(t, { users: [person('admin', { role: 'admin' })] });
  const { current } = await open('admin', {}, { 'x-forwarded-for': '198.51.100.7' });
  const named = async () => (await service.admin.overview(current)).proxy.untrusted;
  clock.time += 24 * HOUR - 1;
  assert.equal(await named(), '127.0.0.1');
  clock.time += 1;
  assert.equal(await named(), null);
});

test('deleting a person hands over the names to clear, except one somebody else still uses', async t => {
  const removed = [];
  const { service, open } = await setup(t, {
    users: [person('admin', { role: 'admin' }), person('sam', { displayName: 'Sam' }), person('samuel', { displayName: 'Sam' }), person('kim', { displayName: 'Kim' })],
    onUserRemoved: async (id, { names }) => { removed.push([id, names]); },
  });
  const { current } = await open('admin');
  await service.admin.remove(current, { id: 'id-sam' });
  await service.admin.remove(current, { id: 'id-kim' });
  assert.deepEqual(removed, [['id-sam', ['sam']], ['id-kim', ['kim', 'Kim']]]);
});

test('a session cookie value is never stored, only its hash', async t => {
  const { service, stateRoot } = await setup(t, { users: [person('ann', { password: await hashPassword(PASSWORD) })] });
  const step = await service.passwordStep(request(), { username: 'ann', password: PASSWORD });
  const res = response();
  await service.secondFactorStep(request(), res, { token: step.token, method: 'backup', code: BACKUP_CODES[0] });
  const token = res.cookie.split('=')[1];
  const folder = path.join(stateRoot, 'auth');
  for (const name of await fs.readdir(folder)) assert.ok(!(await fs.readFile(path.join(folder, name), 'utf8')).includes(token), name);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder, 'sessions.json'), 'utf8')).sessions.map(item => item.id), [tokenHash(token)]);
});

test('a new passkey carries the deployment name as it is now', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' })], config: { deploymentName: 'Before' } });
  const { current } = await open('admin');
  const name = async () => (await service.account.passkeyOptions(current)).options.rp.name;
  assert.equal(await name(), 'Before');
  await service.admin.settings(current, { deploymentName: 'After' });
  assert.equal(await name(), 'After');
});

test('emails carry no secret except the link or code they deliver', async t => {
  const mail = [];
  const { service, clock, open } = await setup(t, {
    users: [person('admin', { role: 'admin' })], settings: { emailCode: true },
    config: { smtpHost: 'mail.test', smtpFromAddress: 'studio@example.test', mailTransport: { sendMail: async message => { mail.push(message); } } },
  });
  const secrets = [PASSWORD, 'a brand new password'];
  const { current: admin } = await open('admin');
  const invited = await service.admin.invite(admin, { username: 'ann', email: 'ann@example.test', sendEmail: true });
  const started = await service.startInvite(request(), { invite: new URL(invited.link).hash.slice(1), password: PASSWORD });
  const app = await service.enrollTotpStart({ token: started.token });
  const code = secret => hotp(base32Decode(secret), totpStep(clock.time));
  await service.enrollTotpConfirm({ token: started.token, code: code(app.secret) });
  const res = response();
  const enrolled = await service.finishEnrollment(request(), res, { token: started.token });
  const ann = await service.principal(request(res.cookie));
  await service.account.password(ann, { password: 'a brand new password' });
  const replacement = await service.account.totpStart(ann);
  await service.account.totpConfirm(ann, { token: replacement.token, code: code(replacement.secret) });
  const { backupCodes } = await service.account.backupCodes(ann);
  const step = await service.passwordStep(request(), { username: 'ann', password: 'a brand new password' });
  await service.sendEmailCode({ token: step.token });
  await service.secondFactorStep(request(), response(), { token: step.token, method: 'backup', code: backupCodes[0] });
  await service.requestRecovery(request(), { identifier: 'ann' });
  await service.settled();
  secrets.push(app.secret, replacement.secret, res.cookie.split('=')[1], started.token, step.token, ...enrolled.backupCodes, ...backupCodes);

  const text = message => [message.subject, message.text, message.html].join('\n');
  assert.equal(mail.length, 7);
  for (const message of mail) for (const secret of secrets) assert.ok(!text(message).includes(secret), message.subject);
  const delivers = mail.map(message => (/#[\w-]{20,}/.test(message.text) ? 'link' : /\b\d{6}\b/.test(message.text) ? 'code' : 'nothing'));
  assert.deepEqual(delivers, ['link', 'nothing', 'nothing', 'nothing', 'code', 'nothing', 'link']);
});
