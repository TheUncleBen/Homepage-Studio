import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAuthService, effectiveRole } from './service.mjs';
import { MAX_SESSIONS } from './store.mjs';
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
  assert.equal((await service.account.profile(current, { displayName: 'Ann B', loaded: { displayName: 'ann' } })).user.displayName, 'Ann B');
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
  await assert.rejects(service.account.profile(current, { username: 'anna', loaded: { username: 'ann' } }), { code: 'REAUTH_REQUIRED' });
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
  await service.admin.update(current, { id: 'id-ann', role: 'admin', loaded: { role: 'member' } });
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
  await service.admin.settings(current, { deploymentName: 'After', loaded: { deploymentName: null } });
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

const mailTo = mail => ({ smtpHost: 'mail.test', smtpFromAddress: 'studio@example.test', mailTransport: { sendMail: async message => { mail.push(message); } } });

test('resetting a sign-in says so by email, and a new invitation link still invites', async t => {
  const mail = [];
  const { service, open } = await setup(t, {
    users: [person('admin', { role: 'admin' }), person('ann', { email: 'ann@example.test' }), person('new', { email: 'new@example.test', status: 'invited', password: null, totp: null, backupCodes: [] })],
    config: mailTo(mail),
  });
  const { current } = await open('admin');
  const { link } = await service.admin.reset(current, { id: 'id-ann', sendEmail: true });
  await service.admin.reset(current, { id: 'id-new', sendEmail: true });
  assert.match(mail[0].text, /An administrator reset your sign-in\. Use this link to set it up again\./);
  assert.ok(mail[0].text.includes(link));
  assert.doesNotMatch(mail[0].text, /created/);
  assert.equal(mail[0].subject, 'Reset Your Homepage Studio Sign-In');
  assert.equal(mail[1].subject, 'You’re Invited to Homepage Studio');
});

test('an emailed sign-in code is in the email but not in its subject', async t => {
  const mail = [];
  const { service } = await setup(t, { users: [person('ann', { email: 'ann@example.test', password: await hashPassword(PASSWORD) })], settings: { emailCode: true }, config: mailTo(mail) });
  const step = await service.passwordStep(request(), { username: 'ann', password: PASSWORD });
  await service.sendEmailCode({ token: step.token });
  assert.match(mail[0].text, /code is \d{6}/);
  assert.doesNotMatch(mail[0].subject, /\d/);
});

test('a refused mail login keeps the mail user name and password out of Activity, the log and the answer', async t => {
  const events = [];
  const logged = t.mock.method(console, 'error', () => {});
  const response = '535 5.7.8 Authentication failed for smtp-user with mail-password';
  const { service, open } = await setup(t, {
    users: [person('admin', { role: 'admin' })], onAudit: event => events.push(event),
    config: { ...mailTo([]), smtpUser: 'smtp-user', smtpPassword: 'mail-password', mailTransport: { sendMail: async () => { throw Object.assign(new Error('Invalid login: ' + response), { code: 'EAUTH', responseCode: 535, response }); } } },
  });
  const { current } = await open('admin');
  const invited = await service.admin.invite(current, { username: 'ann', email: 'ann@example.test', sendEmail: true });
  assert.match(invited.emailError, /Authentication failed for/);
  const all = JSON.stringify([invited, events, logged.mock.calls.map(call => call.arguments)]);
  assert.doesNotMatch(all, /smtp-user|mail-password/);
});

test('a session Studio ends leaves one Activity entry with the reason', async t => {
  const events = [];
  const { service, clock, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann'), person('sso', { source: 'oidc' })], onAudit: event => events.push(event) });
  const ended = () => events.filter(event => event.type === 'session-ended').map(event => [event.userId, event.reason]);
  const refused = async cookie => {
    events.length = 0;
    assert.deepEqual(await Promise.all([1, 2].map(() => service.principal(request(cookie)))), [null, null]);
    assert.equal(await service.principal(request(cookie)), null);
    return ended();
  };
  const put = async username => {
    const token = randomToken();
    await service.store.sessions.put({ id: tokenHash(token), userId: 'id-' + username, createdAt: clock.time, lastSeenAt: clock.time, authAt: clock.time, method: 'local', persistent: true, recovery: false, oidc: null });
    return 'studio_session=' + token;
  };

  assert.deepEqual(await refused(await put('sso')), [['id-sso', 'single-sign-on-only']]);

  const old = await put('ann');
  clock.time += 31 * 24 * HOUR;
  assert.deepEqual(await refused(old), [['id-ann', 'expired']]);

  const local = await put('ann');
  await service.store.mutate(data => { data.settings.localSignIn = false; });
  assert.deepEqual(await refused(local), [['id-ann', 'local-sign-in-off']]);
  await service.store.mutate(data => { data.settings.localSignIn = true; });

  const left = await put('ann');
  await service.store.mutate(data => { data.users.find(user => user.username === 'ann').disabled = true; });
  assert.deepEqual(await refused(left), [['id-ann', 'disabled']]);
  await service.store.mutate(data => { data.users.find(user => user.username === 'ann').disabled = false; });

  await put('ann');
  await put('ann');
  const { current } = await open('admin');
  events.length = 0;
  await service.admin.update(current, { id: 'id-ann', disabled: true });
  assert.deepEqual(ended(), [['id-ann', 'disabled'], ['id-ann', 'disabled']]);
  await service.admin.update(current, { id: 'id-ann', disabled: true });
  assert.equal(ended().length, 2);
});

test('expired sessions go without their browser returning, each with one Activity entry; the others stay', async t => {
  const events = [];
  const { service, clock, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann'), person('bob', { policyId: 'long' })], onAudit: event => events.push(event) });
  await service.store.mutate(data => { data.policies.push({ ...data.policies[0], id: 'long', name: 'Long', idleMinutes: null, absoluteMinutes: null }); });
  for (const username of ['ann', 'ann', 'bob']) await open(username);
  clock.time += 31 * 24 * HOUR;
  const { current } = await open('admin');
  await service.expireSessions?.();
  await service.expireSessions?.();
  const { users } = await service.admin.overview(current);
  assert.deepEqual(users.map(user => [user.username, user.sessionCount]), [['admin', 1], ['ann', 0], ['bob', 1]]);
  assert.deepEqual(events.map(event => [event.type, event.userId, event.reason]), [['session-ended', 'id-ann', 'expired'], ['session-ended', 'id-ann', 'expired']]);
  assert.equal(service.account.view((await open('ann')).current).sessions.length, 1);
});

test('a session ended by a device limit leaves one Activity entry with the reason', async t => {
  const events = [];
  const onAudit = event => events.push(event);
  const { service, clock, stateRoot } = await setup(t, { users: [person('ann', { password: await hashPassword(PASSWORD) }), person('bob')], onAudit });
  const signIn = async (code, service) => {
    const res = response();
    const step = await service.passwordStep(request(), { username: 'ann', password: PASSWORD });
    await service.secondFactorStep(request(), res, { token: step.token, method: 'backup', code });
    return res.cookie;
  };
  const ended = () => events.splice(0).filter(event => event.type === 'session-ended').map(event => [event.userId, event.reason]);
  await service.store.mutate(data => { data.policies[0].maxSessions = 1; });
  const first = await signIn(BACKUP_CODES[0], service);
  assert.deepEqual(ended(), []);
  await signIn(BACKUP_CODES[1], service);
  assert.deepEqual(ended(), [['id-ann', 'device-limit']]);
  assert.equal(await service.principal(request(first)), null);
  assert.deepEqual(ended(), []);

  await service.store.mutate(data => { data.policies[0].maxSessions = null; data.users[0].backupCodes = BACKUP_CODES.map(code => ({ hash: backupCodeHash(code), used: false })); });
  await service.close();
  const sessions = Array.from({ length: MAX_SESSIONS }, (_, index) => ({ id: 's' + index, userId: index === 1234 ? 'id-bob' : 'id-ann', createdAt: clock.time, lastSeenAt: clock.time - (index === 1234 ? 1000 : 0), method: 'local' }));
  await fs.writeFile(path.join(stateRoot, 'auth', 'sessions.json'), JSON.stringify({ version: 1, sessions }));
  const full = createAuthService({ config: service.config, stateRoot, now: () => clock.time, onAudit });
  await full.initialize();
  t.after(() => full.close());
  await signIn(BACKUP_CODES[0], full);
  assert.deepEqual(ended(), [['id-bob', 'device-limit']]);
  assert.equal(full.store.sessions.get('s1234'), null);
});

test('roles follow administrator groups the deployment changed, from the start', async t => {
  const provider = { oidcIssuer: 'https://id.example.test', oidcClientId: 'studio', oidcClientSecret: 'secret' };
  const member = (username, group, providerAdmin) => person(username, { source: 'oidc', oidc: { issuer: provider.oidcIssuer, subject: username }, oidcGroups: [group], providerAdmin });
  const { service, stateRoot } = await setup(t, { users: [member('old', 'old-admins', true), member('new', 'new-admins', false)], config: { ...provider, oidcAdminGroups: 'old-admins' } });
  await service.close();
  const next = createAuthService({ config: readAuthConfig({ publicOrigin: ORIGIN, ...provider, oidcAdminGroups: 'new-admins' }, {}), stateRoot });
  await next.initialize();
  t.after(() => next.close());
  const data = next.store.read();
  assert.deepEqual(data.users.map(user => [user.username, effectiveRole(data, user, 'oidc')]), [['old', 'member'], ['new', 'admin']]);
});

test('a disabled account cannot sign in with its password', async t => {
  const { service } = await setup(t, { users: [person('ann', { password: await hashPassword(PASSWORD), disabled: true })] });
  await assert.rejects(service.passwordStep(request(), { username: 'ann', password: PASSWORD }), { code: 'SIGN_IN_FAILED', status: 401 });
  await service.store.mutate(data => { data.users[0].disabled = false; });
  assert.equal((await service.passwordStep(request(), { username: 'ann', password: PASSWORD })).next, 'second-factor');
});

test('single sign-on settings that are not an object are refused as a bad request', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' })] });
  const { current } = await open('admin');
  for (const oidc of [null, 'text', 1, true, []]) await assert.rejects(service.admin.settings(current, { oidc }), { code: 'INVALID_SETTINGS', status: 400 });
});

test('two administrators with the same sign-in setting: the first save stays, the rest of the second is saved', async t => {
  const events = [];
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('second', { role: 'admin' })], onAudit: event => events.push([event.type, event.fields]) });
  const first = (await open('admin')).current, second = (await open('second')).current;
  const loaded = service.store.read().settings;
  const save = (current, change, seen = loaded) => service.admin.settings(current, { ...change, loaded: seen });
  const stored = () => service.store.read().settings;

  await save(first, { deploymentName: 'First', oidc: { adminGroups: ['one'] } });
  const mixed = await save(second, { deploymentName: 'Second', emailCode: true, oidc: { adminGroups: ['two'], allowedGroups: ['family'] } });
  assert.equal(stored().deploymentName, 'First');
  assert.equal(stored().emailCode, true);
  assert.deepEqual(stored().oidc, { adminGroups: ['one'], allowedGroups: ['family'], autoCreate: true });
  assert.deepEqual(mixed.changedElsewhere, ['adminGroups', 'deploymentName']);
  assert.equal(mixed.settings.deploymentName, 'First');
  assert.deepEqual(service.store.read().groups.map(group => group.name), ['one', 'family']);
  assert.deepEqual(events.at(-1), ['settings-changed', ['emailCode', 'oidc']]);

  const count = events.length;
  assert.deepEqual((await save(second, { deploymentName: 'Second' })).changedElsewhere, ['deploymentName']);
  assert.equal(events.length, count);
  assert.deepEqual((await save(second, { deploymentName: 'First' })).changedElsewhere, []);
  assert.deepEqual((await save(second, { deploymentName: 'Second' }, stored())).changedElsewhere, []);
  assert.equal(stored().deploymentName, 'Second');
});

test('two administrators sharing the same dashboard: the first access list stays', async t => {
  const events = [];
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann'), person('kim')], listDashboards: async () => [{ id: 'default' }, { id: 'lab' }], onAudit: event => events.push(event.type) });
  const { current } = await open('admin');
  const share = (dashboardId, username, loaded) => service.admin.grants(current, { dashboardId, grants: [{ subject: 'user:id-' + username, level: 'view' }], loaded });
  assert.deepEqual((await share('default', 'ann', [])).changedElsewhere, []);
  const refused = await share('default', 'kim', []);
  assert.deepEqual(refused, { grants: [{ subject: 'user:id-ann', level: 'view' }], changedElsewhere: ['grants'] });
  assert.deepEqual(service.store.read().grants.default, [{ subject: 'user:id-ann', level: 'view' }]);
  assert.deepEqual(events, ['access-changed']);
  assert.deepEqual((await share('lab', 'kim', [])).changedElsewhere, []);
  assert.deepEqual((await share('default', 'kim', refused.grants)).changedElsewhere, []);
  assert.deepEqual(service.store.read().grants.default, [{ subject: 'user:id-kim', level: 'view' }]);
});

test('a profile field changed elsewhere meanwhile stays, the other fields are saved', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann')] });
  const admin = (await open('admin')).current;
  const loaded = { displayName: 'ann', username: 'ann', email: null };
  await service.admin.update(admin, { id: 'id-ann', displayName: 'Ann from the administrator', loaded: { displayName: 'ann' } });
  const { current } = await open('ann');
  const saved = await service.account.profile(current, { displayName: 'Mine', email: 'ann@example.test', loaded });
  const user = service.store.read().users.find(item => item.id === 'id-ann');
  assert.equal(user.displayName, 'Ann from the administrator');
  assert.equal(user.email, 'ann@example.test');
  assert.deepEqual(saved.changedElsewhere, ['displayName']);
  assert.equal(saved.user.displayName, 'Ann from the administrator');
});

test('two administrators with the same session policy: the first save stays, the rest of the second is saved', async t => {
  const events = [];
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('second', { role: 'admin' })], onAudit: event => events.push(event.type) });
  const first = (await open('admin')).current, second = (await open('second')).current;
  const loaded = service.store.read().policies[0];
  const save = (current, change, seen = loaded) => service.admin.policy(current, { action: 'update', id: 'default', ...change, loaded: seen });
  const stored = () => service.store.read().policies[0];

  await save(first, { ...loaded, absoluteMinutes: 1440 });
  assert.deepEqual(stored(), { ...loaded, absoluteMinutes: 1440 });
  const mixed = await save(second, { ...loaded, absoluteMinutes: 2880, maxSessions: 3, persistent: false });
  assert.deepEqual(stored(), { ...loaded, absoluteMinutes: 1440, maxSessions: 3, persistent: false });
  assert.deepEqual(mixed.changedElsewhere, ['absoluteMinutes']);
  assert.equal(mixed.policies[0].absoluteMinutes, 1440);

  assert.deepEqual(events, ['policy-changed', 'policy-changed']);
  assert.deepEqual((await save(second, { absoluteMinutes: 2880 })).changedElsewhere, ['absoluteMinutes']);
  assert.equal(events.length, 2);
  assert.deepEqual((await save(second, { absoluteMinutes: 1440 })).changedElsewhere, []);
  assert.deepEqual((await save(second, { absoluteMinutes: null }, stored())).changedElsewhere, []);
  assert.equal(stored().absoluteMinutes, null);
});

test('two administrators with the same person: the first save stays, the rest of the second is saved', async t => {
  const events = [];
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann', { groupIds: undefined })], listDashboards: async () => [{ id: 'default' }, { id: 'lab' }], onAudit: event => events.push([event.type, event.fields]) });
  await service.store.mutate(data => { data.groups.push(...['family', 'movies'].map(id => ({ id, kind: 'local', name: id, policyId: null }))); });
  const { current } = await open('admin');
  const loaded = { displayName: 'ann', username: 'ann', email: '', role: 'member', policyId: null, defaultDashboardId: null, groupIds: [] };
  const save = change => service.admin.update(current, { id: 'id-ann', ...change, loaded });
  const stored = () => service.store.read().users.find(user => user.id === 'id-ann');

  const theirs = { displayName: 'Ann', username: 'anna', email: 'ann@example.test', role: 'admin', policyId: 'default', defaultDashboardId: 'default', groupIds: ['family'] };
  assert.deepEqual((await save(theirs)).changedElsewhere, []);
  const count = events.length;
  const mine = { displayName: 'Mine', username: 'mine', email: 'mine@example.test', role: 'owner', policyId: 'gone', defaultDashboardId: 'lab', groupIds: ['movies'] };
  assert.deepEqual((await save(mine)).changedElsewhere.sort(), Object.keys(theirs).sort());
  for (const [key, value] of Object.entries(theirs)) assert.deepEqual(stored()[key], value, key);
  assert.equal(events.length, count);

  const mixed = await service.admin.update(current, { id: 'id-ann', displayName: 'Mine', groupIds: ['movies', 'family'], loaded: { ...loaded, groupIds: ['family'] } });
  assert.deepEqual(mixed.changedElsewhere, ['displayName']);
  assert.equal(stored().displayName, 'Ann');
  assert.deepEqual(stored().groupIds, ['movies', 'family']);
  assert.deepEqual(events.at(-1), ['user-updated', ['groupIds']]);
});

test('two administrators with the same group: the first save stays, the rest of the second is saved', async t => {
  const events = [];
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' })], listDashboards: async () => [{ id: 'default' }, { id: 'lab' }], onAudit: event => events.push(event.type) });
  const { current } = await open('admin');
  const group = (await service.admin.group(current, { action: 'create', name: 'Family' })).groups[0];
  const loaded = { name: 'Family', policyId: null, defaultDashboardId: null };
  const save = change => service.admin.group(current, { action: 'update', id: group.id, ...change, loaded });
  await save({ name: 'Theirs', defaultDashboardId: 'default' });
  const mixed = await save({ name: 'Mine', defaultDashboardId: 'lab', policyId: 'default' });
  assert.deepEqual(mixed.changedElsewhere, ['name', 'defaultDashboardId']);
  assert.deepEqual(service.store.read().groups, [{ id: group.id, kind: 'local', name: 'Theirs', policyId: 'default', defaultDashboardId: 'default' }]);
  const count = events.length;
  assert.deepEqual((await save({ name: 'Mine' })).changedElsewhere, ['name']);
  assert.equal(events.length, count);
});

test('a person, group or session policy request that does not say what its page was loaded with changes nothing', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann')] });
  const { current } = await open('admin');
  const group = (await service.admin.group(current, { action: 'create', name: 'Family' })).groups[0];
  const before = service.store.read();
  const refused = { code: 'LOADED_VALUES_MISSING', status: 409, message: 'This page is out of date. Reload it and try again.' };
  for (const change of [{ displayName: 'Mine' }, { role: 'admin' }, { groupIds: [group.id] }, { role: 'admin', loaded: { displayName: 'ann' } }]) await assert.rejects(service.admin.update(current, { id: 'id-ann', ...change }), refused);
  await assert.rejects(service.admin.group(current, { action: 'update', id: group.id, name: 'Mine' }), refused);
  await assert.rejects(service.admin.policy(current, { action: 'update', ...before.policies[0], name: 'Mine' }), refused);
  assert.deepEqual(service.store.read(), before);
});

test('a request that does not say what its page was loaded with changes nothing', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann')], listDashboards: async () => [{ id: 'default' }] });
  const { current } = await open('admin');
  const before = service.store.read();
  const refused = { code: 'LOADED_VALUES_MISSING', status: 409, message: 'This page is out of date. Reload it and try again.' };
  for (const change of [{ deploymentName: 'Mine' }, { emailCode: true }, { oidc: { allowedGroups: ['family'] } }, { deploymentName: 'Mine', loaded: { emailCode: false } }]) await assert.rejects(service.admin.settings(current, change), refused);
  await assert.rejects(service.admin.grants(current, { dashboardId: 'default', grants: [{ subject: 'user:id-ann', level: 'view' }] }), refused);
  await assert.rejects(service.account.profile(current, { displayName: 'Mine' }), refused);
  assert.deepEqual(service.store.read(), before);
});

test('a second link before a reset person finishes still says their sign-in was reset', async t => {
  const mail = [];
  const { service, open } = await setup(t, {
    users: [person('admin', { role: 'admin' }), person('ann', { email: 'ann@example.test' }), person('old', { email: 'old@example.test', status: 'invited', password: null, totp: null, backupCodes: [] })],
    config: mailTo(mail),
  });
  const { current } = await open('admin');
  for (const id of ['id-ann', 'id-ann', 'id-ann', 'id-old', 'id-old']) await service.admin.reset(current, { id, sendEmail: true });
  assert.deepEqual(mail.map(message => message.subject), [...Array(3).fill('Reset Your Homepage Studio Sign-In'), ...Array(2).fill('You’re Invited to Homepage Studio')]);
});

test('an email address changed by its owner or an administrator is announced to the old and the new address', async t => {
  const mail = [];
  const { service, open } = await setup(t, {
    users: [person('admin', { role: 'admin' }), person('ann', { email: 'ann@example.test' }), person('bob', { email: 'bob@example.test' })],
    config: mailTo(mail),
  });
  const { current: ann } = await open('ann');
  await service.account.profile(ann, { email: 'intruder@example.net', loaded: { email: 'ann@example.test' } });
  const { current: admin } = await open('admin');
  await service.admin.update(admin, { id: 'id-bob', email: 'bob@example.org', loaded: { email: 'bob@example.test' } });
  await service.admin.update(admin, { id: 'id-bob', displayName: 'Bob', loaded: { displayName: 'bob' } });
  await service.settled();
  assert.deepEqual(mail.map(message => [message.to, message.subject]).sort(), [
    ['ann@example.test', 'Security Alert: Your Email Address Was Changed'],
    ['bob@example.org', 'Security Alert: Your Email Address Was Changed'],
    ['bob@example.test', 'Security Alert: Your Email Address Was Changed'],
    ['intruder@example.net', 'Security Alert: Your Email Address Was Changed'],
  ]);
});

test('a username and email changed together by an administrator: the username alert reaches the old address too', async t => {
  const mail = [];
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('bob', { email: 'bob@example.test' })], config: mailTo(mail) });
  const { current: admin } = await open('admin');
  await service.admin.update(admin, { id: 'id-bob', username: 'robert', email: 'robert@example.org', loaded: { username: 'bob', email: 'bob@example.test' } });
  await service.admin.update(admin, { id: 'id-bob', username: 'rob', loaded: { username: 'robert' } });
  await service.settled();
  const renames = mail.filter(message => /Username/.test(message.subject)).map(message => message.to);
  assert.deepEqual(renames, ['robert@example.org', 'bob@example.test', 'robert@example.org']);
});

test('a password reset link is refused once local sign-in is off, and the sessions stay', async t => {
  const mail = [];
  const { service, clock, open } = await setup(t, { users: [person('ann', { email: 'ann@example.test', oidc: { subject: 'ann' } })], config: mailTo(mail) });
  await service.requestRecovery(request(), { identifier: 'ann' });
  await service.settled();
  const token = /#([\w-]+)/.exec(mail[0].text)[1];
  await open('ann', { method: 'oidc' });
  await service.store.mutate(data => { data.settings.localSignIn = false; });
  await assert.rejects(service.recoveryDetails({ token }), { code: 'LOCAL_SIGN_IN_DISABLED', status: 403 });
  const code = hotp(Buffer.alloc(20, 7), totpStep(clock.time));
  await assert.rejects(service.finishRecovery(request(), response(), { token, password: 'a brand new password', method: 'totp', code }), { code: 'LOCAL_SIGN_IN_DISABLED', status: 403 });
  assert.equal(service.store.sessions.all().filter(item => item.userId === 'id-ann').length, 1);
  assert.equal(mail.length, 1);
});

test('a group cannot be renamed to the name of another group, as it cannot be created with one', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' })] });
  const { current } = await open('admin');
  await service.admin.group(current, { action: 'create', name: 'Family' });
  const { groups } = await service.admin.group(current, { action: 'create', name: 'Kids' });
  const [family, kids] = groups;
  await assert.rejects(service.admin.group(current, { action: 'create', name: 'family' }), { code: 'GROUP_EXISTS', status: 409 });
  await assert.rejects(service.admin.group(current, { action: 'update', id: kids.id, name: 'family', loaded: { name: 'Kids' } }), { code: 'GROUP_EXISTS', status: 409, message: 'A group with that name exists.' });
  await service.admin.group(current, { action: 'update', id: family.id, name: 'FAMILY', loaded: { name: 'Family' } });
  assert.deepEqual(service.store.read().groups.map(group => group.name), ['FAMILY', 'Kids']);
});

test('Activity keeps the name of a person after they are deleted, for entries about them and entries by them', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('boss', { role: 'admin' })] });
  const { current: admin } = await open('admin');
  const { current: boss } = await open('boss');
  const { user } = await service.admin.invite(boss, { username: 'ana' });
  await service.admin.update(boss, { id: user.id, displayName: 'Ana', loaded: { displayName: 'ana' } });
  await service.admin.remove(boss, { id: user.id });
  await service.admin.remove(admin, { id: 'id-boss' });
  const { events } = await service.admin.audit(admin);
  const aboutAna = events.filter(event => event.userId === user.id).reverse();
  assert.deepEqual(aboutAna.map(event => [event.type, event.username, event.byUsername]), [['user-invited', 'ana', 'boss'], ['user-updated', 'ana', 'boss'], ['user-deleted', 'ana', 'boss']]);
  assert.deepEqual(events.filter(event => event.userId === 'id-boss').map(event => [event.type, event.username, event.byUsername]), [['user-deleted', 'boss', 'admin']]);
});

test('the people list says which invited people had their sign-in reset', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('ann')] });
  const { current } = await open('admin');
  await service.admin.reset(current, { id: 'id-ann' });
  const { user } = await service.admin.invite(current, { username: 'mia' });
  const { users } = await service.admin.overview(current);
  assert.deepEqual(users.filter(item => item.status === 'invited').map(item => [item.username, item.signInReset]).sort(), [['ann', true], ['mia', false]]);
  assert.equal(user.signInReset, false);
});

test('Activity names the group, session policy and dashboard that changed, and which fields', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' })], listDashboards: async () => [{ id: 'default', name: 'Garden' }] });
  const { current } = await open('admin');
  await service.admin.group(current, { action: 'create', name: 'Family' });
  const group = service.store.read().groups.find(item => item.name === 'Family');
  await service.admin.group(current, { action: 'update', id: group.id, name: 'Kin', loaded: { name: 'Family' } });
  await service.admin.group(current, { action: 'delete', id: group.id });
  await service.admin.policy(current, { action: 'create', name: 'Strict', idleMinutes: null, absoluteMinutes: null, persistent: true, stepUpMinutes: 15, maxSessions: null });
  const policy = service.store.read().policies.find(item => item.name === 'Strict');
  await service.admin.policy(current, { action: 'update', id: policy.id, maxSessions: 2, loaded: { maxSessions: null } });
  await service.admin.policy(current, { action: 'delete', id: policy.id });
  await service.admin.grants(current, { dashboardId: 'default', grants: [], loaded: [] });
  const { events } = await service.admin.audit(current);
  const changes = events.filter(event => ['group-changed', 'policy-changed', 'access-changed'].includes(event.type)).reverse();
  assert.deepEqual(changes.map(event => [event.type, event.action, event.name, event.fields]), [
    ['group-changed', 'create', 'Family', undefined],
    ['group-changed', 'update', 'Kin', ['name']],
    ['group-changed', 'delete', 'Kin', undefined],
    ['policy-changed', 'create', 'Strict', undefined],
    ['policy-changed', 'update', 'Strict', ['maxSessions']],
    ['policy-changed', 'delete', 'Strict', undefined],
    ['access-changed', undefined, 'Garden', undefined],
  ]);
});

test('an unknown or inherited key in the request is not stored as a changed field', async t => {
  const { service, open } = await setup(t, { users: [person('admin', { role: 'admin' }), person('sam')], listDashboards: async () => [{ id: 'default', name: 'Garden' }] });
  const { current } = await open('admin');
  const sam = service.store.read().users.find(item => item.username === 'sam');
  const odd = JSON.parse('{"constructor":"x","toString":"y","__proto__":{"a":1},"extra":true}');
  await service.admin.group(current, { action: 'create', name: 'Family' });
  const group = service.store.read().groups.find(item => item.name === 'Family');
  await service.admin.group(current, { ...odd, action: 'update', id: group.id, name: 'Kin', loaded: { name: 'Family' } });
  await service.admin.policy(current, { action: 'create', name: 'Strict', idleMinutes: null, absoluteMinutes: null, persistent: true, stepUpMinutes: 15, maxSessions: null });
  const policy = service.store.read().policies.find(item => item.name === 'Strict');
  await service.admin.policy(current, { ...odd, action: 'update', id: policy.id, maxSessions: 2, loaded: { maxSessions: null } });
  await service.admin.update(current, { ...odd, id: sam.id, displayName: 'Samuel', loaded: { displayName: sam.displayName } });
  const { events } = await service.admin.audit(current);
  const updates = events.filter(event => ['group-changed', 'policy-changed', 'user-updated'].includes(event.type) && (event.action ?? 'update') === 'update').reverse();
  assert.deepEqual(updates.map(event => [event.type, event.fields]), [['group-changed', ['name']], ['policy-changed', ['maxSessions']], ['user-updated', ['displayName']]]);
});
