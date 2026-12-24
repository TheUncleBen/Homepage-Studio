import test from 'node:test';
import assert from 'node:assert/strict';
import { hotp, verifyTotp, base32Encode, base32Decode, hashPassword, verifyPassword, passwordProblem, backupCodeHash, backupCode, deriveKey, sealSecret, openSecret, safeEqual } from './primitives.mjs';
import { requiredLevel, dashboardLevel, effectivePolicy, validGrantList, landingDashboard } from './access.mjs';
import { readAuthConfig, parseTrustedProxies } from './config.mjs';
import { emptyAuthData } from './store.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

test('TOTP matches the RFC 6238 SHA-1 test vectors', () => {
  const secret = Buffer.from('12345678901234567890');
  const vectors = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [seconds, code] of vectors) {
    assert.equal(hotp(secret, Math.floor(seconds / 30), 8), code, `T=${seconds}`);
    assert.equal(verifyTotp(secret, code.slice(2), { now: seconds * 1000, window: 0 }), Math.floor(seconds / 30));
  }
});

test('TOTP accepts one step of clock drift and refuses a replayed step', () => {
  const secret = Buffer.from('12345678901234567890');
  const now = 1111111111 * 1000;
  const step = Math.floor(now / 30000);
  assert.equal(verifyTotp(secret, hotp(secret, step - 1), { now }), step - 1);
  assert.equal(verifyTotp(secret, hotp(secret, step + 1), { now }), step + 1);
  assert.equal(verifyTotp(secret, hotp(secret, step - 2), { now }), null);
  assert.equal(verifyTotp(secret, hotp(secret, step), { now, lastStep: step }), null, 'a code already used cannot be used again');
  assert.equal(verifyTotp(secret, 'abcdef', { now }), null);
  assert.equal(verifyTotp(secret, undefined, { now }), null);
});

test('base32 round-trips authenticator secrets', () => {
  for (const length of [1, 5, 10, 20, 32]) {
    const bytes = Buffer.from(Array.from({ length }, (_, index) => (index * 37 + 11) & 255));
    assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
  }
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
});

test('passwords hash with scrypt, verify, and refuse weak choices', async () => {
  const stored = await hashPassword('correct horse battery staple');
  assert.match(stored, /^scrypt\$131072\$8\$1\$/);
  assert.equal(await verifyPassword('correct horse battery staple', stored), true);
  assert.equal(await verifyPassword('correct horse battery stapl', stored), false);
  assert.equal(await verifyPassword('anything', undefined), false, 'a missing account never verifies');
  assert.equal(await verifyPassword('anything', 'plain-text'), false);
  const composed = await hashPassword('ｆｕｌｌｗｉｄｔｈ ｐａｓｓ');
  assert.equal(await verifyPassword('fullwidth pass', composed), true);
  assert.ok(passwordProblem('short'));
  assert.ok(passwordProblem('passwordpassword'));
  assert.ok(passwordProblem('aaaaaaaaaaaaaaaa'));
  assert.ok(passwordProblem('x'.repeat(129)));
  assert.equal(passwordProblem('a long and unusual passphrase'), null);
});

test('backup codes ignore case, spaces and look-alike characters', () => {
  const code = backupCode();
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(backupCodeHash(code.toLowerCase().replace('-', ' ')), backupCodeHash(code));
  assert.equal(backupCodeHash('O0IL1-AAAAA'), backupCodeHash('00111AAAAA'));
});

test('sealed secrets need the key and detect tampering', () => {
  const key = deriveKey(Buffer.from('operator key material'));
  const secret = Buffer.from('authenticator seed');
  const sealed = sealSecret(secret, key);
  assert.equal(sealed.plain, undefined);
  assert.deepEqual(openSecret(sealed, key), secret);
  assert.throws(() => openSecret(sealed, null), /STUDIO_AUTH_KEY/);
  assert.throws(() => openSecret({ ...sealed, data: Buffer.from('tampered!').toString('base64url') }, key));
  assert.throws(() => openSecret(sealed, deriveKey(Buffer.from('another key'))));
  assert.deepEqual(openSecret(sealSecret(secret, null), null), secret);
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
});

test('access levels default to administrator for anything not listed', () => {
  assert.deepEqual(requiredLevel('GET', '/'), { level: 'view' });
  assert.deepEqual(requiredLevel('POST', '/api/services/proxy'), { level: 'view' });
  assert.deepEqual(requiredLevel('GET', '/api/mcp'), { level: 'blocked' });
  assert.deepEqual(requiredLevel('GET', '/studio/api/board'), { level: 'view' });
  assert.deepEqual(requiredLevel('POST', '/studio/api/board'), { level: 'arrange' });
  assert.deepEqual(requiredLevel('POST', '/studio/api/discovery-visibility'), { level: 'arrange' });
  assert.deepEqual(requiredLevel('POST', '/studio/api/appearance'), { level: 'arrange' });
  assert.deepEqual(requiredLevel('GET', '/studio/api/state'), { level: 'admin', stepUp: false });
  assert.deepEqual(requiredLevel('POST', '/studio/api/service'), { level: 'admin', stepUp: false });
  assert.deepEqual(requiredLevel('POST', '/studio/api/widgets-delete'), { level: 'admin', stepUp: false });
  assert.deepEqual(requiredLevel('POST', '/studio/api/widgets-duplicate'), { level: 'admin', stepUp: false });
  assert.deepEqual(requiredLevel('POST', '/studio/api/save'), { level: 'admin', stepUp: true });
  assert.deepEqual(requiredLevel('GET', '/studio/api/export'), { level: 'admin', stepUp: true });
  assert.deepEqual(requiredLevel('GET', '/studio/api/backups/one.json'), { level: 'admin', stepUp: true });
  assert.deepEqual(requiredLevel('GET', '/studio/api/something-new'), { level: 'admin', stepUp: false });
  assert.deepEqual(requiredLevel('GET', '/studio/edit'), { level: 'arrange' });
  assert.deepEqual(requiredLevel('GET', '/studio/settings'), { level: 'arrange' });
  assert.deepEqual(requiredLevel('POST', '/studio/edit'), { level: 'admin', stepUp: false });
});

test('the landing dashboard: own choice, then the first group in order with a default, then the Dashboards page', () => {
  const data = emptyAuthData();
  data.groups.push({ id: 'g1', kind: 'local', name: 'One', defaultDashboardId: 'd1' }, { id: 'g2', kind: 'local', name: 'Two', defaultDashboardId: 'd2' });
  data.grants = { d1: [{ subject: 'group:g1', level: 'view' }], d2: [{ subject: 'group:g2', level: 'view' }], d3: [{ subject: 'user:u1', level: 'arrange' }] };
  const dashboards = ['d1', 'd2', 'd3', 'd4'].map(id => ({ id, archived: id === 'd4' }));
  const member = { id: 'u1', role: 'member', groupIds: ['g1', 'g2'] };
  assert.equal(landingDashboard(data, member, dashboards), 'd1');
  data.groups.reverse();
  assert.equal(landingDashboard(data, member, dashboards), 'd2');
  assert.equal(landingDashboard(data, { ...member, defaultDashboardId: 'd3' }, dashboards), 'd3');
  assert.equal(landingDashboard(data, { ...member, defaultDashboardId: 'd4' }, dashboards), 'd2');
  data.grants.d2 = [];
  assert.equal(landingDashboard(data, member, dashboards), 'd1');
  data.grants.d1 = [];
  assert.equal(landingDashboard(data, member, dashboards), null);
  const admin = { id: 'u2', role: 'admin', groupIds: ['g1'] };
  data.grants.d1 = [{ subject: 'group:g1', level: 'view' }];
  assert.equal(landingDashboard(data, admin, dashboards), null);
  assert.equal(landingDashboard(data, { ...admin, defaultDashboardId: 'd4' }, dashboards), null);
  assert.equal(landingDashboard(data, { ...admin, defaultDashboardId: 'd2' }, dashboards), 'd2');
});

function sample() {
  const data = emptyAuthData();
  data.users.push({ id: 'u1', role: 'member', groupIds: ['g1'], oidcGroups: ['family'], policyId: null });
  data.users.push({ id: 'u2', role: 'admin', groupIds: [], oidcGroups: [] });
  data.groups.push({ id: 'g1', kind: 'local', name: 'Kids', policyId: 'short' });
  data.groups.push({ id: 'g2', kind: 'idp', name: 'family', policyId: 'medium' });
  data.policies.push({ id: 'short', name: 'Short', idleMinutes: 60, absoluteMinutes: null, persistent: false, stepUpMinutes: 10, maxSessions: 3 });
  data.policies.push({ id: 'medium', name: 'Medium', idleMinutes: 1440, absoluteMinutes: 10080, persistent: true, stepUpMinutes: 30, maxSessions: null });
  data.grants.default = [{ subject: 'group:g2', level: 'view' }, { subject: 'user:u1', level: 'arrange' }];
  data.grants.other = [{ subject: 'group:g1', level: 'view' }];
  return data;
}

test('dashboard levels take the best grant across the person and their groups', () => {
  const data = sample();
  assert.equal(dashboardLevel(data, data.users[0], 'default'), 'arrange');
  assert.equal(dashboardLevel(data, data.users[0], 'other'), 'view');
  assert.equal(dashboardLevel(data, data.users[0], 'missing'), 'none');
  assert.equal(dashboardLevel(data, data.users[1], 'missing'), 'admin');
  assert.equal(dashboardLevel(data, { ...data.users[0], disabled: true }, 'default'), 'none');
  assert.equal(dashboardLevel(data, { id: 'u3', role: 'member', groupIds: [], oidcGroups: ['Kids'] }, 'other'), 'none');
});

test('session policy: personal wins, otherwise the strictest group values', () => {
  const data = sample();
  const policy = effectivePolicy(data, data.users[0]);
  assert.equal(policy.idleMinutes, 60);
  assert.equal(policy.absoluteMinutes, 10080, 'a finite limit is stricter than never');
  assert.equal(policy.persistent, false);
  assert.equal(policy.stepUpMinutes, 10);
  assert.equal(policy.maxSessions, 3);
  assert.equal(effectivePolicy(data, { ...data.users[0], policyId: 'medium' }).idleMinutes, 1440);
  assert.equal(effectivePolicy(data, data.users[1]).id, 'default');
});

test('grant lists only name existing subjects at view or arrange, once each', () => {
  const data = sample();
  assert.equal(validGrantList([{ subject: 'user:u1', level: 'view' }], data), true);
  assert.equal(validGrantList([{ subject: 'user:u1', level: 'admin' }], data), false);
  assert.equal(validGrantList([{ subject: 'user:nobody', level: 'view' }], data), false);
  assert.equal(validGrantList([{ subject: 'user:u1', level: 'view' }, { subject: 'user:u1', level: 'arrange' }], data), false);
  assert.equal(validGrantList([{ subject: 'user:u1', level: 'view', extra: true }], data), false);
  assert.equal(validGrantList('nope', data), false);
});

test('sign-in configuration requires HTTPS except on localhost', () => {
  assert.deepEqual(readAuthConfig({}, { STUDIO_AUTH: 'off' }), { enabled: false });
  assert.throws(() => readAuthConfig({}, { STUDIO_AUTH: 'maybe' }), /STUDIO_AUTH/);
  assert.throws(() => readAuthConfig({}, {}), /STUDIO_PUBLIC_ORIGIN/);
  assert.match(readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: 'http://studio.example.test' }).blocked, /https/);
  const local = readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: 'http://localhost:3000' });
  assert.equal(local.secure, false);
  assert.equal(local.cookieName, 'studio_session');
  const secure = readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: 'https://studio.example.test' });
  assert.equal(secure.cookieName, '__Host-studio_session');
  assert.equal(secure.rpID, 'studio.example.test');
  assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: 'https://studio.example.test', STUDIO_OIDC_ISSUER: 'https://id.example.test' }), /together/);
  assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: 'https://studio.example.test', STUDIO_OIDC_ISSUER: 'http://id.example.test', STUDIO_OIDC_CLIENT_ID: 'a', STUDIO_OIDC_CLIENT_SECRET: 'b' }), /https/);
  assert.throws(() => parseTrustedProxies('10.0.0.0/40'), /prefix/);
  assert.throws(() => parseTrustedProxies('proxy.local'), /not an IP/);
  assert.equal(parseTrustedProxies('10.0.0.0/8, 172.16.0.1').check('10.1.2.3', 'ipv4'), true);
  assert.equal(parseTrustedProxies(''), null);
});

test('an administrator email set without its username is named in the start-up message', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'studio-seed-email-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const off = path.join(directory, 'off');
  writeFileSync(off, 'off\n');
  const origin = 'http://localhost:3000';
  for (const env of [{ STUDIO_ADMIN_EMAIL: 'owner@example.test' }, { STUDIO_ADMIN_EMAIL: 'owner@example.test', STUDIO_ADMIN_PASSWORD_FILE: off }]) {
    assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, ...env }), /STUDIO_ADMIN_EMAIL empty/, JSON.stringify(Object.keys(env)));
  }
  assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_ADMIN_USERNAME: 'owner' }), /STUDIO_ADMIN_USERNAME and STUDIO_ADMIN_EMAIL empty/);
});

test('secrets come from mounted files, and an unused optional one says off', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'studio-secrets-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const secret = (name, text) => { const file = path.join(directory, name); writeFileSync(file, text); return file; };
  const origin = 'https://studio.example.test';
  const key = secret('key', 'k'.repeat(48) + '\n');
  const off = secret('off', 'off\n');
  const empty = secret('empty', '');
  const client = secret('client', ' client-secret \n');
  const mail = secret('mail', 'mail-password');
  const plain = readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_AUTH_KEY_FILE: key, STUDIO_OIDC_CLIENT_SECRET_FILE: off, STUDIO_SMTP_PASSWORD_FILE: secret('OFF', 'OFF') });
  assert.ok(plain.key);
  assert.equal(plain.oidc, null);
  assert.equal(plain.smtp, null);
  assert.deepEqual(readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_AUTH_KEY_FILE: key, STUDIO_AUTH_KEY: 'other' }).key, plain.key);
  assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_AUTH_KEY_FILE: off }), /STUDIO_AUTH_KEY_FILE .*required/);
  assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_AUTH_KEY_FILE: empty }), /STUDIO_AUTH_KEY_FILE .*required/);
  assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_AUTH_KEY_FILE: path.join(directory, 'missing') }), /could not be read/);
  const sso = readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_AUTH_KEY_FILE: key, STUDIO_OIDC_ISSUER: 'https://id.example.test/application/o/studio/', STUDIO_OIDC_CLIENT_ID: 'studio', STUDIO_OIDC_CLIENT_SECRET_FILE: client, STUDIO_SMTP_HOST: 'smtp.example.test', STUDIO_SMTP_FROM_ADDRESS: 'studio@example.test', STUDIO_SMTP_USER: 'studio', STUDIO_SMTP_PASSWORD_FILE: mail });
  assert.equal(sso.oidc.clientSecret, 'client-secret');
  assert.equal(sso.smtp.password, 'mail-password');
  assert.equal(readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_SMTP_HOST: 'smtp.example.test', STUDIO_SMTP_FROM_ADDRESS: 'studio@example.test', STUDIO_SMTP_PASSWORD_FILE: off }).smtp.password, undefined);
  assert.throws(() => readAuthConfig({}, { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_OIDC_ISSUER: 'https://id.example.test/', STUDIO_OIDC_CLIENT_ID: 'studio', STUDIO_OIDC_CLIENT_SECRET_FILE: off }), /STUDIO_OIDC_CLIENT_SECRET_FILE .*says off/);
  assert.deepEqual(readAuthConfig({}, { STUDIO_AUTH: 'off', STUDIO_AUTH_KEY_FILE: path.join(directory, 'missing') }), { enabled: false });
});

test('the [hidden] attribute always hides, whatever a component class sets', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('./ui/app.css', import.meta.url), 'utf8');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test('the sign-in page only follows an address on this site', async () => {
  const { readFile } = await import('node:fs/promises');
  const script = await readFile(new URL('./ui/app.js', import.meta.url), 'utf8');
  const safeNext = new Function(/function safeNext\(value\) \{[\s\S]*?\n  \}/.exec(script)[0] + '; return safeNext;')();
  const page = 'https://studio.example.test/studio/auth/sign-in';
  for (const query of ['/%09/evil.example', '/%0a/evil.example', '/%0D/evil.example', '%09//evil.example', '/%00/evil.example', '/%1f/evil.example', '/home%09', '//evil.example', '/%2Fevil.example', '%2F%2Fevil.example', '/%5Cevil.example', '%5C%5Cevil.example', '/%09%5Cevil.example', 'https://evil.example', '/studio/auth/sign-in']) {
    assert.equal(safeNext(new URLSearchParams('next=' + query).get('next')), '/', query);
  }
  for (const next of ['/', '/home', '/studio/account?confirmed=1', '/studio/admin#backups', '/home?q=//a', '/%2F/evil.example', '/%09/evil.example', '/.//evil.example']) {
    assert.equal(safeNext(next), next);
    assert.equal(new URL(next, page).host, 'studio.example.test', next);
  }
});

test('placeholder text in grouped rows is readable in every base and mode', async () => {
  const { readFile } = await import('node:fs/promises');
  const { appearanceTokens, BASES } = await import('../../homepage/src/components/studio/appearance.mjs');
  const css = await readFile(new URL('./ui/app.css', import.meta.url), 'utf8');
  const [, token, opacity] = /\.row-control input::placeholder \{ color: var\(--([\w-]+)\); opacity: ([\d.]+); \}/.exec(css);
  const channels = color => [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16));
  const luminance = values => { const [r, g, b] = values.map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  for (const base of Object.keys(BASES)) for (const mode of ['light', 'dark']) {
    const { tokens } = appearanceTokens({ studioTheme: { mode, accent: '#b299be', base } }, mode === 'dark');
    for (const behind of ['surface', 'raised']) {
      const under = channels(tokens[behind]);
      const shown = channels(tokens[token]).map((value, index) => value * opacity + under[index] * (1 - opacity));
      const [high, low] = [luminance(shown), luminance(under)].sort((a, b) => b - a);
      const ratio = (high + 0.05) / (low + 0.05);
      assert.ok(ratio >= 4.5, `${base} ${mode} on ${behind}: ${ratio.toFixed(2)}:1`);
    }
  }
});

test('the email sender name and address are separate settings', () => {
  const origin = 'https://studio.example.test';
  const base = { STUDIO_PUBLIC_ORIGIN: origin, STUDIO_SMTP_HOST: 'smtp.example.test' };
  assert.deepEqual(readAuthConfig({}, { ...base, STUDIO_SMTP_FROM_ADDRESS: 'studio@example.test', STUDIO_SMTP_FROM_NAME: 'Family Dashboards' }).smtp.from, { name: 'Family Dashboards', address: 'studio@example.test' });
  assert.deepEqual(readAuthConfig({}, { ...base, STUDIO_SMTP_FROM_ADDRESS: 'studio@example.test' }).smtp.from, { name: null, address: 'studio@example.test' });
  assert.throws(() => readAuthConfig({}, { ...base, STUDIO_SMTP_FROM_NAME: 'Name only' }), /needs STUDIO_SMTP_FROM_ADDRESS/);
  assert.throws(() => readAuthConfig({}, { ...base, STUDIO_SMTP_FROM_ADDRESS: 'Name <studio@example.test>' }), /plain email address/);
  assert.throws(() => readAuthConfig({}, base), /STUDIO_SMTP_FROM_ADDRESS/);
});

test('settings passed as empty text count as not set', () => {
  const empty = Object.fromEntries(['STUDIO_AUTH', 'STUDIO_DEPLOYMENT_NAME', 'STUDIO_AUTH_KEY', 'STUDIO_TRUSTED_PROXIES', 'STUDIO_ADMIN_USERNAME', 'STUDIO_OIDC_ISSUER', 'STUDIO_OIDC_CLIENT_ID', 'STUDIO_OIDC_CLIENT_SECRET', 'STUDIO_OIDC_NAME', 'STUDIO_OIDC_REFRESH_MINUTES', 'STUDIO_SMTP_HOST', 'STUDIO_SMTP_PORT'].map(name => [name, '']));
  const origin = { STUDIO_PUBLIC_ORIGIN: 'https://studio.example.test' };
  const config = readAuthConfig({}, { ...empty, ...origin });
  assert.equal(config.enabled, true);
  assert.equal(config.oidc, null);
  assert.equal(config.smtp, null);
  assert.deepEqual(config, readAuthConfig({}, origin));
  const used = readAuthConfig({}, { ...empty, ...origin, STUDIO_OIDC_ISSUER: 'https://id.example.test', STUDIO_OIDC_CLIENT_ID: 'studio', STUDIO_OIDC_CLIENT_SECRET: 'secret', STUDIO_SMTP_HOST: 'smtp.example.test', STUDIO_SMTP_FROM_ADDRESS: 'studio@example.test' });
  assert.equal(used.oidc.name, 'Single sign-on');
  assert.equal(used.oidc.refreshMinutes, 15);
  assert.equal(used.smtp.port, 587);
});

function holdHashing(t) {
  const original = crypto.scrypt;
  const held = [];
  crypto.scrypt = (password, salt, length, options, done) => { held.push({ options, finish: () => done(null, Buffer.alloc(length)) }); };
  syncBuiltinESMExports();
  t.after(() => { crypto.scrypt = original; syncBuiltinESMExports(); });
  return held;
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('at most two passwords are hashed at once', async t => {
  const held = holdHashing(t);
  const hashes = [1, 2, 3].map(() => hashPassword('correct horse battery staple'));
  await settle();
  assert.equal(held.length, 2);
  held[0].finish();
  await hashes[0];
  await settle();
  assert.equal(held.length, 3);
  held[1].finish();
  held[2].finish();
  await Promise.all(hashes);
});

test('with two passwords hashing and eight waiting, the next is refused at once', async t => {
  await verifyPassword('anything', undefined);
  const stored = await hashPassword('correct horse battery staple');
  const held = holdHashing(t);
  const accepted = Array.from({ length: 10 }, () => hashPassword('correct horse battery staple'));
  const busy = { code: 'TOO_MANY_ATTEMPTS', status: 429, retryAfter: 5 };
  await assert.rejects(hashPassword('correct horse battery staple'), busy);
  await assert.rejects(verifyPassword('correct horse battery staple', stored), busy);
  for (let index = 0; index < accepted.length; index++) {
    await settle();
    held[index].finish();
  }
  assert.equal((await Promise.all(accepted)).length, 10);
});

test('checking a password for a missing account does the same hashing work as a wrong password', async t => {
  await verifyPassword('anything', undefined);
  const stored = await hashPassword('correct horse battery staple');
  const held = holdHashing(t);
  const work = async hash => {
    const checked = verifyPassword('wrong password', hash);
    await settle();
    assert.equal(held.length, 1);
    const { options, finish } = held.pop();
    finish();
    assert.equal(await checked, false);
    assert.equal(held.length, 0);
    return options;
  };
  assert.deepEqual(await work(undefined), await work(stored));
});

test('changing saved connections needs a recent sign-in, reading them does not', () => {
  for (const path of ['/studio/api/connections', '/studio/api/my-connections']) {
    assert.deepEqual(requiredLevel('POST', path), { level: 'admin', stepUp: true });
    assert.deepEqual(requiredLevel('GET', path), { level: 'admin', stepUp: false });
  }
});

test('a hashing failure at the first check does not stay, and never ends the process', async t => {
  const { hashPassword: hash, verifyPassword: verify } = await import('./primitives.mjs?failing-first');
  const stored = await hash('correct horse battery staple');
  const unhandled = [];
  const seen = error => unhandled.push(error);
  process.on('unhandledRejection', seen);
  t.after(() => process.off('unhandledRejection', seen));
  const original = crypto.scrypt;
  t.after(() => { crypto.scrypt = original; syncBuiltinESMExports(); });
  let calls = 0;
  crypto.scrypt = (password, salt, length, options, done) => { const first = ++calls === 1; setImmediate(() => (first ? done(new Error('out of memory')) : done(null, Buffer.alloc(length)))); };
  syncBuiltinESMExports();
  await verify('wrong password', stored).catch(() => {});
  await settle();
  assert.equal(await verify('anything', undefined), false);
  await settle();
  assert.deepEqual(unhandled, []);
});

test('the first check with one place left is not refused as too many attempts', async t => {
  const { hashPassword: hash, verifyPassword: verify } = await import('./primitives.mjs?one-place');
  const stored = await hash('correct horse battery staple');
  const held = holdHashing(t);
  const others = Array.from({ length: 9 }, () => hash('correct horse battery staple'));
  let refused = null;
  const checked = verify('wrong password', stored).catch(error => { refused = error.code; });
  await settle();
  for (let index = 0; index < 11; index++) { held[index]?.finish(); await settle(); }
  await Promise.all([...others, checked]);
  assert.equal(refused, null);
});
