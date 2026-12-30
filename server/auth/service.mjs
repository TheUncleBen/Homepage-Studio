import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import {
  hashPassword, verifyPassword, passwordProblem, randomToken, tokenHash, safeEqual, verifyTotp, totpUri,
  base32Encode, backupCode, backupCodeHash, emailCode, sealSecret, openSecret,
} from './primitives.mjs';
import { createAuthStore, AuthError, DEFAULT_POLICY, keepTheirs, MAX_GROUPS } from './store.mjs';
import { dashboardLevel, dashboardOperations, effectivePolicy, landingDashboard, userGroupIds, validGrantList, rank, GRANT_LEVELS } from './access.mjs';
import { createPasskeys } from './webauthn.mjs';
import { createMailer, describeMailError, mailMessages } from './mail.mjs';
import { createOidc } from './oidc.mjs';

const MINUTE = 60000;
const PENDING_TTL = 10 * MINUTE;
const SETUP_TTL = 30 * MINUTE;
const INVITE_HOURS = 72;
const RECOVERY_MINUTES = 30;
const EMAIL_CODE_MINUTES = 10;
const BACKUP_CODE_COUNT = 10;
const MAX_FACTOR_ATTEMPTS = 5;
const TOUCH_INTERVAL = MINUTE;
const COOKIE_MAX_SECONDS = 400 * 24 * 60 * 60;
const LINK_MINUTES = 5;
export const RECOVERY_FILE = 'recovery.json';

const USERNAME = /^[a-z0-9][a-z0-9._@-]{0,63}$/;
const fail = (message, code, status = 400) => { throw new AuthError(message, code, status); };
const genericSignInFailure = () => fail("Those details didn't work. Check them and try again.", 'SIGN_IN_FAILED', 401);

function cleanText(value, max, label, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    fail(`Enter ${label}.`, 'INVALID_FIELD');
  }
  if (typeof value !== 'string') fail(`Enter ${label} as text.`, 'INVALID_FIELD');
  const text = value.trim().normalize('NFC');
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) fail(`Enter ${label} of 1 to ${max} characters.`, 'INVALID_FIELD');
  return text;
}
const trimmed = value => typeof value === 'string' ? value.trim() || null : value;
function providerName(value) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100).trim();
  return text || null;
}
export function normalizeUsername(value) {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!USERNAME.test(name)) fail('Use a username of 1 to 64 lowercase letters, numbers, dots, hyphens, underscores or @, starting with a letter or number.', 'INVALID_USERNAME');
  return name;
}
function cleanEmail(value) {
  const email = cleanText(value, 254, 'an email address', { optional: true });
  if (email !== null && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) fail('Enter a valid email address.', 'INVALID_EMAIL');
  return email;
}

function createThrottle(now) {
  const entries = new Map();
  const FREE = 5, MAX_DELAY = 15 * MINUTE;
  const delay = count => count >= FREE ? Math.min(MAX_DELAY, 1000 * 2 ** (count - FREE)) : 0;
  const throttle = {
    check(keys) {
      const time = now();
      for (const key of keys) {
        const entry = entries.get(key);
        if (entry && entry.until > time) {
          const seconds = Math.ceil((entry.until - time) / 1000);
          const [count, unit] = seconds < 60 ? [seconds, 'second'] : [Math.ceil(seconds / 60), 'minute'];
          throw Object.assign(new AuthError(`Too many attempts. Wait ${count} ${unit}${count === 1 ? '' : 's'} and try again.`, 'TOO_MANY_ATTEMPTS', 429), { retryAfter: seconds });
        }
      }
    },
    failure(keys) {
      const time = now();
      for (const key of keys) {
        const entry = entries.get(key) ?? { count: 0, until: 0 };
        if (entry.seen !== undefined && time - entry.seen >= MAX_DELAY) entry.count = 0;
        entry.count++;
        if (entry.count >= FREE) entry.until = time + delay(entry.count);
        entry.seen = time;
        entries.set(key, entry);
      }
      if (entries.size > 10000) for (const [key, entry] of entries) if (time - entry.seen > MAX_DELAY) entries.delete(key);
    },
    success(keys) { for (const key of keys) entries.delete(key); },
    attempt(keys) {
      throttle.check(keys);
      const before = keys.map(key => entries.get(key)?.until ?? 0);
      throttle.failure(keys);
      const started = keys.map(key => entries.get(key).until);
      return () => {
        for (const [index, key] of keys.entries()) {
          const entry = entries.get(key);
          if (!entry) continue;
          entry.count = Math.max(0, entry.count - 1);
          if (entry.until === started[index]) entry.until = before[index];
          else entry.until = entry.count >= FREE ? entry.seen + delay(entry.count) : 0;
        }
      };
    },
  };
  return throttle;
}

export function effectiveRole(data, user, method) {
  const mapped = (data?.settings?.oidc?.adminGroups?.length ?? 0) > 0;
  if (user.source === 'oidc') return mapped ? (user.providerAdmin ? 'admin' : 'member') : (user.role === 'admin' ? 'admin' : 'member');
  if (user.role === 'admin') return 'admin';
  return mapped && method === 'oidc' && user.providerAdmin && user.oidc ? 'admin' : 'member';
}

export function publicUser(user, data) {
  return {
    id: user.id, username: user.username, displayName: user.displayName, email: user.email ?? null,
    role: effectiveRole(data, user, user.source === 'oidc' ? 'oidc' : 'local'), manualRole: user.role, providerAdmin: Boolean(user.providerAdmin && user.oidc),
    disabled: Boolean(user.disabled), source: user.source, createdAt: user.createdAt,
    status: user.status, signInReset: Boolean(user.signInReset), groupIds: user.groupIds ?? [], oidcGroups: user.oidcGroups ?? [], policyId: user.policyId ?? null, defaultDashboardId: user.defaultDashboardId ?? null,
    linked: Boolean(user.oidc), emailFromProvider: Boolean(user.emailFromProvider && user.oidc), displayNameFromProvider: Boolean(user.displayNameFromProvider && user.oidc),
    factors: {
      password: Boolean(user.password), totp: Boolean(user.totp),
      passkeys: (user.passkeys ?? []).map(passkey => ({ id: passkey.id, name: passkey.name, createdAt: passkey.createdAt, lastUsedAt: passkey.lastUsedAt ?? null })),
      backupCodesLeft: (user.backupCodes ?? []).filter(code => !code.used).length,
    },
    effectiveGroups: data ? userGroupIds(data, user) : undefined,
  };
}

function hasCompleteLocalFactors(user) {
  return (user.passkeys?.length ?? 0) > 0 || (Boolean(user.password) && Boolean(user.totp));
}

const USER_FIELDS = ['displayName', 'username', 'email', 'role', 'policyId', 'defaultDashboardId', 'groupIds'];
const GROUP_FIELDS = ['name', 'policyId', 'defaultDashboardId'];

function activeAdmins(data) {
  const method = user => (user.source === 'oidc' || !data.settings.localSignIn ? 'oidc' : 'local');
  return data.users.filter(user => !user.disabled && user.status === 'active' && (method(user) === 'local' || user.oidc) && effectiveRole(data, user, method(user)) === 'admin');
}

export function createAuthService({ config, stateRoot, setUpBefore = false, now = () => Date.now(), listDashboards = async () => [], mailAccent, onUserRemoved = async () => {}, onAudit = () => {} }) {
  const siteName = () => (store.ready && store.read().settings.deploymentName) || config.deploymentName;
  const store = createAuthStore({ stateRoot, setUpBefore: setUpBefore && !config.adminSeed });
  const passkeys = createPasskeys({ ...config, rpName: siteName });
  const mailer = createMailer(config.smtp, siteName, mailAccent);
  const oidc = createOidc(config.oidc, config);
  const throttle = createThrottle(now);
  const pending = new Map();
  const background = new Set();

  function putPending(value, ttl = PENDING_TTL) {
    const token = randomToken();
    pending.set(tokenHash(token), { ...value, expiresAt: now() + ttl });
    if (pending.size > 5000) for (const [key, entry] of pending) if (entry.expiresAt <= now()) pending.delete(key);
    return token;
  }
  function takePending(token, kind, { keep = false } = {}) {
    const key = tokenHash(String(token ?? ''));
    const entry = pending.get(key);
    if (!entry || entry.kind !== kind || entry.expiresAt <= now()) {
      pending.delete(key);
      fail('This step has expired. Start again.', 'FLOW_EXPIRED', 410);
    }
    if (!keep) pending.delete(key);
    return entry;
  }
  const findUser = (data, id) => data.users.find(user => user.id === id);
  const deploymentGroups = key => config.oidc?.[key] ?? null;
  const sameNames = (a, b) => a.length === b.length && [...a].sort().every((name, index) => name === [...b].sort()[index]);

  async function initialize() {
    await store.initialize();
    const data = store.read();
    const adminGroups = deploymentGroups('adminGroups');
    const allowedGroups = deploymentGroups('allowedGroups');
    const settings = data.settings.oidc;
    const groupsDiffer = (adminGroups && !sameNames(adminGroups, settings.adminGroups)) || (allowedGroups && !sameNames(allowedGroups, settings.allowedGroups));
    const listed = [...(adminGroups ?? settings.adminGroups), ...(allowedGroups ?? settings.allowedGroups)];
    const missing = listed.some(name => !data.groups.some(group => group.kind === 'idp' && group.name === name));
    if (groupsDiffer || (oidc && missing)) {
      await store.mutate(draft => {
        if (adminGroups) draft.settings.oidc.adminGroups = [...adminGroups];
        if (allowedGroups) draft.settings.oidc.allowedGroups = [...allowedGroups];
        storeProviderRoles(draft);
        if (oidc) for (const name of listed) ensureIdpGroup(draft, name);
      });
      if (groupsDiffer) await audit('settings-changed', { by: 'deployment', fields: ['oidc'] });
    }
    const seed = config.adminSeed;
    if (!seed) return;
    if (store.read().users.length) {
      console.log('studio-auth: STUDIO_ADMIN_USERNAME is set but Studio already has accounts, so the administrator seed is ignored. You can remove it and its password secret.');
      return;
    }
    const passwordHash = await hashPassword(seed.password);
    const created = await store.mutate(draft => {
      if (draft.users.length) return null;
      const user = {
        id: randomUUID(), username: seed.username, displayName: seed.username, email: seed.email, role: 'admin', status: 'seeded',
        disabled: false, source: 'local', createdAt: now(), groupIds: [], oidcGroups: [], policyId: null, oidc: null,
        webauthnUserId: randomBytes(32).toString('base64url'), password: passwordHash, totp: null, passkeys: [], backupCodes: [],
      };
      draft.users.push(user);
      return user;
    });
    if (created) {
      await audit('admin-seeded', { userId: created.id, username: created.username });
      console.log(`studio-auth: created the administrator "${created.username}" from the deployment settings. Sign in with it to finish setup.`);
    }
  }

  async function sendMail(kind, user, to, message) {
    try { await mailer.send({ to, ...message }); return { sent: true }; }
    catch (error) {
      const reason = describeMailError(error);
      console.error(`${kind} email failed:`, reason);
      await audit('email-failed', { kind, userId: user?.id, reason }).catch(() => {});
      return { sent: false, reason };
    }
  }
  async function notify(user, title, event, to = user.email) {
    if (!mailer || !to) return;
    await sendMail('Security alert', user, to, mailMessages(siteName()).alert({ name: user.displayName || user.username, title, event, link: new URL('/studio/account', config.origin).href }));
  }
  async function notifyEmailChange(user, oldEmail, title, event) {
    await notify(user, title, event);
    if (oldEmail && oldEmail.toLowerCase() !== (user.email ?? '').toLowerCase()) await notify(user, title, event, oldEmail);
  }
  async function notifyNewEmail(user, oldEmail) {
    if ((user.email ?? null) !== (oldEmail ?? null)) await notifyEmailChange(user, oldEmail, 'Your email address was changed', `The email address of your Studio account was changed${user.email ? ` to ${user.email}` : ' and is now empty'}.`);
  }

  let untrustedProxy = null;
  function clientIp(req, { signedIn = false } = {}) {
    const remote = String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
    const family = remote.includes(':') ? 'ipv6' : 'ipv4';
    if (!remote) return remote;
    if (!config.trustedProxies || !config.trustedProxies.check(remote, family)) {
      if (signedIn && req.headers['x-forwarded-for']) untrustedProxy = { address: remote, at: now() };
      return remote;
    }
    const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map(part => part.trim().replace(/^::ffff:/, '')).filter(Boolean);
    for (let index = chain.length - 1; index >= 0; index--) {
      const address = chain[index];
      if (!config.trustedProxies.check(address, address.includes(':') ? 'ipv6' : 'ipv4')) return address;
    }
    return chain[0] ?? remote;
  }

  function readCookie(req, name) {
    for (const part of String(req.headers.cookie ?? '').split(';')) {
      const index = part.indexOf('=');
      if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
    }
    return null;
  }
  function cookie(name, value, { maxAge, path = '/' } = {}) {
    return [`${name}=${value}`, `Path=${path}`, 'HttpOnly', 'SameSite=Lax', ...(config.secure ? ['Secure'] : []), ...(maxAge !== undefined ? [`Max-Age=${maxAge}`] : [])].join('; ');
  }
  function appendCookie(res, value) {
    const current = res.getHeader('set-cookie');
    res.setHeader('set-cookie', [].concat(current ?? [], value));
  }
  const clearSessionCookie = res => appendCookie(res, cookie(config.cookieName, '', { maxAge: 0 }));

  async function createSession(req, res, user, { method, remember = true, recovery = false, oidcState = null, authAt }) {
    const data = store.read();
    const policy = effectivePolicy(data, user);
    const token = randomToken();
    const time = now();
    const persistent = Boolean(remember && policy.persistent);
    const session = {
      id: tokenHash(token), userId: user.id, createdAt: time, lastSeenAt: time, authAt: authAt ?? time,
      method, persistent, recovery, ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200),
      oidc: oidcState,
    };
    if (policy.maxSessions) {
      const mine = store.sessions.all().filter(item => item.userId === user.id).sort((a, b) => a.lastSeenAt - b.lastSeenAt);
      const excess = mine.length - policy.maxSessions + 1;
      if (excess > 0) { const remove = new Set(mine.slice(0, excess).map(item => item.id)); await endSessions(item => remove.has(item.id), 'device-limit', req); }
    }
    const dropped = await store.sessions.put(session);
    if (dropped) await audit('session-ended', { userId: dropped.userId, reason: 'device-limit' });
    const maxAge = persistent ? Math.min(COOKIE_MAX_SECONDS, policy.absoluteMinutes ? policy.absoluteMinutes * 60 : COOKIE_MAX_SECONDS) : undefined;
    appendCookie(res, cookie(config.cookieName, token, { maxAge }));
    return session;
  }

  async function refreshSession(res, session, fields = {}) {
    const token = randomToken();
    const next = { ...session, ...fields, id: tokenHash(token), authAt: now(), lastSeenAt: now() };
    await store.sessions.remove(item => item.id === session.id);
    await store.sessions.put(next);
    const data = store.read();
    const user = findUser(data, session.userId);
    const policy = effectivePolicy(data, user);
    const maxAge = next.persistent ? Math.min(COOKIE_MAX_SECONDS, policy.absoluteMinutes ? Math.max(1, Math.floor((next.createdAt + policy.absoluteMinutes * MINUTE - now()) / 1000)) : COOKIE_MAX_SECONDS) : undefined;
    appendCookie(res, cookie(config.cookieName, token, { maxAge }));
    return next;
  }

  function sessionExpired(session, policy, time) {
    if (policy.absoluteMinutes && session.createdAt + policy.absoluteMinutes * MINUTE <= time) return true;
    if (policy.idleMinutes && session.lastSeenAt + policy.idleMinutes * MINUTE <= time) return true;
    return false;
  }

  async function endSessions(predicate, reason, source) {
    const ended = [];
    await store.sessions.remove(item => predicate(item) && ended.push(item));
    for (const item of ended) await audit('session-ended', { userId: item.userId, reason }, source);
  }
  async function expireSessions() {
    const data = store.read(), time = now();
    await endSessions(item => {
      const user = findUser(data, item.userId);
      return user && sessionExpired(item, effectivePolicy(data, user), time);
    }, 'expired');
  }

  const rechecks = new Map();
  function recheckProvider(session, user) {
    if (!oidc || session.method !== 'oidc' || !session.oidc) return session;
    if ((session.oidc.nextCheckAt ?? 0) > now() || (session.oidc.retryAt ?? 0) > now()) return session;
    if (!rechecks.has(session.id)) rechecks.set(session.id, runRecheck(session.id, user).finally(() => rechecks.delete(session.id)));
    return rechecks.get(session.id);
  }
  let lastProviderSignIn = null;
  async function runRecheck(id, user) {
    const session = store.sessions.get(id);
    if (!session?.oidc) return null;
    if ((session.oidc.nextCheckAt ?? 0) > now() || (session.oidc.retryAt ?? 0) > now()) return session;
    if (!session.oidc.refresh) return null;
    let refreshToken;
    try { refreshToken = openSecret(session.oidc.refresh, config.key).toString('utf8'); } catch { return null; }
    let result;
    try { result = await oidc.refresh(refreshToken, user.oidc?.subject); }
    catch {
      if (now() > session.oidc.nextCheckAt + oidc.refreshMinutes * MINUTE) return null;
      const retry = { ...session, oidc: { ...session.oidc, retryAt: now() + MINUTE } };
      store.sessions.touch(id, { oidc: retry.oidc });
      return retry;
    }
    if (!result) return null;
    const allowed = applyProviderGroups(store.read(), user, result.groups).allowed;
    if (!allowed) return null;
    await store.mutate(data => {
      const target = findUser(data, user.id);
      if (!target) return;
      Object.assign(target, applyProviderGroups(data, target, result.groups).user);
      ensureConfiguredGroups(data, result.groups);
    });
    const updated = { ...session.oidc, refresh: sealSecret(Buffer.from(result.refreshToken), config.key), nextCheckAt: now() + oidc.refreshMinutes * MINUTE, retryAt: null };
    store.sessions.touch(id, { oidc: updated });
    return { ...session, oidc: updated };
  }

  async function principal(req) {
    if (!store.ready) return null;
    const token = readCookie(req, config.cookieName);
    if (!token || token.length > 100) return null;
    let session = store.sessions.get(tokenHash(token));
    if (!session) return null;
    let data = store.read();
    let user = findUser(data, session.userId);
    const time = now();
    const end = async reason => {
      const id = tokenHash(token);
      if (await store.sessions.remove(item => item.id === id)) await audit('session-ended', { userId: session?.userId ?? user.id, reason }, req);
      return null;
    };
    if (!user || user.disabled || user.status !== 'active') return end('disabled');
    let policy = effectivePolicy(data, user);
    if (sessionExpired(session, policy, time)) return end('expired');
    if ((!data.settings.localSignIn || user.source !== 'local') && session.method === 'local' && !session.recovery) return end(user.source !== 'local' ? 'single-sign-on-only' : 'local-sign-in-off');
    session = await recheckProvider(session, user);
    if (!session) return end('provider');
    data = store.read(); user = findUser(data, session.userId);
    if (!user || user.disabled) return null;
    user = { ...user, role: effectiveRole(data, user, session.method) };
    policy = effectivePolicy(data, user);
    if (time - session.lastSeenAt >= TOUCH_INTERVAL) store.sessions.touch(session.id, { lastSeenAt: time });
    return {
      user, session, policy, ip: clientIp(req, { signedIn: true }),
      level: dashboardId => dashboardLevel(data, user, dashboardId),
      operations: dashboardId => (dashboardLevel(data, user, dashboardId) === 'none' ? { monitoring: false, logs: false } : dashboardOperations(data, user, dashboardId)),
      landing: dashboards => landingDashboard(data, user, dashboards),
      fresh: () => time - session.authAt <= policy.stepUpMinutes * MINUTE,
    };
  }

  async function audit(type, fields = {}, source) {
    const ip = source?.socket ? clientIp(source) : source?.ip;
    const known = id => findUser(store.read(), id)?.username;
    const about = fields.userId && !fields.username ? known(fields.userId) : undefined;
    const byName = fields.by && fields.by !== fields.userId ? known(fields.by) : undefined;
    const event = { type, ...fields, ...(about ? { username: about } : {}), ...(byName ? { byUsername: byName } : {}), ...(ip ? { ip } : {}) };
    await store.audit(event);
    try { onAudit(event, findUser(store.read(), fields.userId ?? fields.by)); } catch {}
  }

  function ensureIdpGroup(data, name) {
    if (data.groups.some(group => group.kind === 'idp' && group.name === name)) return;
    if (data.groups.length >= MAX_GROUPS) return;
    data.groups.push({ id: randomUUID(), kind: 'idp', name, policyId: null });
  }
  function canAutoCreate(settings, groups) {
    const set = new Set(groups);
    return settings.autoCreate && [...settings.allowedGroups, ...settings.adminGroups].some(name => set.has(name));
  }
  function applyProviderGroups(data, user, groups) {
    const settings = data.settings.oidc;
    const set = new Set(groups);
    const providerAdmin = settings.adminGroups.some(name => set.has(name));
    const allowed = !settings.allowedGroups.length || settings.allowedGroups.some(name => set.has(name)) || providerAdmin;
    return { allowed, user: { ...user, oidcGroups: knownProviderGroups(data, groups), providerAdmin } };
  }
  function storeProviderRoles(data) {
    for (const user of data.users) if (user.oidc) user.providerAdmin = applyProviderGroups(data, user, user.oidcGroups ?? []).user.providerAdmin;
  }
  function knownProviderGroups(data, groups) {
    const settings = data.settings.oidc;
    const known = new Set([...settings.adminGroups, ...settings.allowedGroups, ...data.groups.filter(group => group.kind === 'idp').map(group => group.name)]);
    return [...new Set(groups)].filter(name => known.has(name));
  }
  function ensureConfiguredGroups(data, groups) {
    const configured = new Set([...data.settings.oidc.adminGroups, ...data.settings.oidc.allowedGroups]);
    for (const name of groups) if (configured.has(name)) ensureIdpGroup(data, name);
  }

  async function checkSecondFactor(user, entry, body) {
    const method = body?.method;
    if (method === 'totp') {
      if (!user.totp) genericSignInFailure();
      const step = verifyTotp(openSecret(user.totp.secret, config.key), String(body.code ?? ''), { now: now(), lastStep: user.totp.lastStep ?? -1 });
      if (step === null) return null;
      return data => {
        const target = findUser(data, user.id);
        if ((target.totp.lastStep ?? -1) >= step) genericSignInFailure();
        target.totp.lastStep = step;
      };
    }
    if (method === 'backup') {
      const hash = backupCodeHash(body.code);
      const match = (user.backupCodes ?? []).find(code => !code.used && safeEqual(code.hash, hash));
      if (!match) return null;
      return data => {
        const target = findUser(data, user.id);
        const code = target.backupCodes.find(item => item.hash === match.hash);
        if (!code || code.used) genericSignInFailure();
        code.used = true;
      };
    }
    if (method === 'email') {
      if (!entry?.emailCode || entry.emailCode.expiresAt <= now()) fail('That code has expired. Send a new one.', 'CODE_EXPIRED', 410);
      if (!safeEqual(entry.emailCode.hash, tokenHash('email:' + String(body.code ?? '').trim()))) return null;
      entry.emailCode = null;
      return () => {};
    }
    if (method === 'passkey') {
      if (!entry?.challenge) fail('Start the passkey step again.', 'FLOW_EXPIRED', 410);
      const passkey = (user.passkeys ?? []).find(item => item.id === body.response?.id);
      if (!passkey) return null;
      const { newCounter } = await passkeys.verifyAuthentication(body.response, entry.challenge, passkey);
      entry.challenge = null;
      return data => { const target = findUser(data, user.id).passkeys.find(item => item.id === passkey.id); target.counter = newCounter; target.lastUsedAt = now(); };
    }
    fail('Choose a sign-in method.', 'INVALID_METHOD');
  }

  function secondFactorMethods(data, user) {
    return [
      ...(user.totp ? ['totp'] : []),
      ...(user.passkeys?.length ? ['passkey'] : []),
      ...((user.backupCodes ?? []).some(code => !code.used) ? ['backup'] : []),
      ...(data.settings.emailCode && mailer && user.email ? ['email'] : []),
    ];
  }

  function requireLocalSignIn(data) {
    if (!data.settings.localSignIn) fail('Local sign-in is turned off. Use single sign-on.', 'LOCAL_SIGN_IN_DISABLED', 403);
  }
  function requireProviderSession(current) {
    if (!current || current.session.method !== 'oidc' || current.user.source !== 'oidc') fail('Sign in with single sign-on first, then claim your local account.', 'NOT_PROVIDER_ACCOUNT', 409);
  }
  async function claimed(req, current, user) {
    if (user.source !== 'local') genericSignInFailure();
    if (user.oidc) fail('That local account is already linked. Unlink it first from its account page.', 'ALREADY_LINKED', 409);
    pending.set('claim:' + current.session.id, { kind: 'claim', localUserId: user.id, expiresAt: now() + LINK_MINUTES * MINUTE });
    await audit('link-local-verified', { userId: user.id, by: current.user.id }, req);
    return { ok: true, next: 'link' };
  }

  async function passwordStep(req, body, { intent = 'signin', current } = {}) {
    const data = store.read();
    if (intent === 'signin' || intent === 'claim') requireLocalSignIn(data);
    if (intent === 'claim') requireProviderSession(current);
    const username = intent === 'reauth' ? current.user.username : (typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '');
    const keys = ['ip:' + clientIp(req), 'user:' + username];
    const correct = throttle.attempt(keys);
    const user = data.users.find(item => item.username === username);
    const ok = await verifyPassword(String(body?.password ?? ''), user?.password);
    const seeded = intent === 'signin' && user?.status === 'seeded';
    if (!ok || !user || user.disabled || (user.status !== 'active' && !seeded) || (intent !== 'reauth' && user.source !== 'local')) {
      await audit('sign-in-failed', { username: username.slice(0, 64), step: 'password' }, req);
      genericSignInFailure();
    }
    if (seeded) {
      correct();
      const token = putPending({ kind: 'enroll', purpose: 'seed', userId: user.id, username: user.username, displayName: user.displayName, email: user.email, passwordHash: user.password, passkeys: [], webauthnUserId: user.webauthnUserId }, SETUP_TTL);
      await audit('setup-started', { userId: user.id, seeded: true }, req);
      return { next: 'enroll', token, enrollment: enrollmentView(takePending(token, 'enroll', { keep: true })) };
    }
    const methods = secondFactorMethods(data, user);
    if (!methods.length) fail('This account has no second sign-in step. Ask an administrator to reset it.', 'NO_SECOND_FACTOR', 401);
    correct();
    const token = putPending({ kind: 'second-factor', intent, userId: user.id, sessionId: current?.session.id, remember: body?.remember !== false, attempts: 0, keys });
    return { next: 'second-factor', token, methods };
  }

  async function secondFactorPasskeyOptions(body) {
    const entry = takePending(body?.token, 'second-factor', { keep: true });
    const user = findUser(store.read(), entry.userId);
    if (!user?.passkeys?.length) fail('This account has no passkey.', 'NO_PASSKEY');
    const options = await passkeys.authenticationOptions(user.passkeys);
    entry.challenge = options.challenge;
    return { options };
  }

  async function sendEmailCode(body) {
    const entry = takePending(body?.token, 'second-factor', { keep: true });
    const data = store.read();
    const user = findUser(data, entry.userId);
    if (!data.settings.emailCode || !mailer || !user?.email) fail('Email codes are not available for this account.', 'EMAIL_CODE_UNAVAILABLE');
    if (entry.emailCode?.sentAt && now() - entry.emailCode.sentAt < MINUTE) fail('A code was just sent. Wait a minute before asking for another.', 'TOO_MANY_ATTEMPTS', 429);
    const code = emailCode();
    entry.emailCode = { hash: tokenHash('email:' + code), expiresAt: now() + EMAIL_CODE_MINUTES * MINUTE, sentAt: now() };
    if (!(await sendMail('Sign-in code', user, user.email, mailMessages(siteName()).code({ name: user.displayName || user.username, code, minutes: EMAIL_CODE_MINUTES }))).sent) fail("The code couldn't be sent. Use another method or try again later.", 'EMAIL_FAILED', 502);
    return { sent: true };
  }

  async function secondFactorStep(req, res, body, current) {
    const entry = takePending(body?.token, 'second-factor', { keep: true });
    throttle.check(entry.keys);
    const data = store.read();
    const user = findUser(data, entry.userId);
    if (!user || user.disabled || user.status !== 'active') genericSignInFailure();
    if (entry.intent === 'signin' || entry.intent === 'claim') requireLocalSignIn(data);
    if ((entry.intent === 'reauth' || entry.intent === 'claim') && current?.session.id !== entry.sessionId) fail('Start again from this browser.', 'FLOW_EXPIRED', 410);
    let apply;
    try { apply = await checkSecondFactor(user, entry, body); }
    catch (error) { if (error.code === 'PASSKEY_INVALID') apply = null; else throw error; }
    if (!apply) {
      throttle.failure(entry.keys);
      entry.attempts++;
      if (entry.attempts >= MAX_FACTOR_ATTEMPTS) pending.delete(tokenHash(body.token));
      await audit('sign-in-failed', { userId: user.id, step: body?.method }, req);
      fail("That code didn't work. Check it and try again.", 'SIGN_IN_FAILED', 401);
    }
    pending.delete(tokenHash(body.token));
    await store.mutate(apply);
    throttle.success(entry.keys);
    if (entry.intent === 'reauth') {
      await refreshSession(res, current.session);
      await audit('reauthenticated', { userId: user.id, method: body.method }, req);
      return { ok: true };
    }
    if (entry.intent === 'claim') {
      if (body.method === 'backup') await notify(store.read().users.find(item => item.id === user.id), 'A backup code was used', 'A backup code was used to confirm your local account for linking. Generate new codes if you are running low.');
      return claimed(req, current, user);
    }
    await createSession(req, res, user, { method: 'local', remember: entry.remember });
    await audit('signed-in', { userId: user.id, method: 'password+' + body.method }, req);
    if (body.method === 'backup') await notify(store.read().users.find(item => item.id === user.id), 'A backup code was used', 'A backup code was used to sign in. Generate new codes if you are running low.');
    return { ok: true, backupCodesLeft: findUser(store.read(), user.id).backupCodes.filter(code => !code.used).length };
  }

  async function passkeyOptions({ intent = 'signin', current } = {}) {
    const data = store.read();
    if (intent === 'signin' || intent === 'claim') requireLocalSignIn(data);
    if (intent === 'claim') requireProviderSession(current);
    const user = intent === 'reauth' ? findUser(data, current.user.id) : null;
    if (intent === 'reauth' && !user?.passkeys?.length) fail('This account has no passkey.', 'NO_PASSKEY');
    const options = await passkeys.authenticationOptions(user ? user.passkeys : undefined);
    const token = putPending({ kind: 'passkey', intent, challenge: options.challenge, sessionId: current?.session.id }, 5 * MINUTE);
    return { token, options };
  }

  async function passkeyStep(req, res, body, current) {
    const entry = takePending(body?.token, 'passkey');
    const keys = ['ip:' + clientIp(req)];
    throttle.check(keys);
    const data = store.read();
    if (entry.intent === 'signin' || entry.intent === 'claim') requireLocalSignIn(data);
    if ((entry.intent === 'reauth' || entry.intent === 'claim') && current?.session.id !== entry.sessionId) fail('Start again from this browser.', 'FLOW_EXPIRED', 410);
    const credentialId = body?.response?.id;
    const user = typeof credentialId === 'string' ? data.users.find(item => (item.passkeys ?? []).some(passkey => passkey.id === credentialId)) : null;
    if (!user || user.disabled || user.status !== 'active' || (entry.intent === 'reauth' && user.id !== current.user.id) || (entry.intent !== 'reauth' && user.source !== 'local')) {
      throttle.failure(keys);
      await audit('sign-in-failed', { step: 'passkey' }, req);
      fail("That passkey isn't registered here.", 'SIGN_IN_FAILED', 401);
    }
    const passkey = user.passkeys.find(item => item.id === credentialId);
    let verified;
    try { verified = await passkeys.verifyAuthentication(body.response, entry.challenge, passkey); }
    catch (error) { throttle.failure(keys); await audit('sign-in-failed', { userId: user.id, step: 'passkey' }, req); throw error; }
    await store.mutate(draft => { const target = findUser(draft, user.id).passkeys.find(item => item.id === passkey.id); target.counter = verified.newCounter; target.lastUsedAt = now(); });
    throttle.success(keys);
    if (entry.intent === 'reauth') { await refreshSession(res, current.session); await audit('reauthenticated', { userId: user.id, method: 'passkey' }, req); return { ok: true }; }
    if (entry.intent === 'claim') return claimed(req, current, user);
    await createSession(req, res, user, { method: 'local', remember: body?.remember !== false });
    await audit('signed-in', { userId: user.id, method: 'passkey' }, req);
    return { ok: true };
  }

  async function signOut(req, res, current) {
    clearSessionCookie(res);
    if (!current) return { ok: true };
    await store.sessions.remove(item => item.id === current.session.id);
    await audit('signed-out', { userId: current.user.id }, req);
    let logoutUrl = null;
    if (oidc && current.session.method === 'oidc' && current.session.oidc?.idToken) {
      let idToken;
      try { idToken = openSecret(current.session.oidc.idToken, config.key).toString('utf8'); } catch { idToken = undefined; }
      logoutUrl = await oidc.logoutUrl(idToken, new URL('/studio/auth/sign-in?signedOut=1', config.origin).href);
    }
    return { ok: true, logoutUrl };
  }

  function enrollmentView(entry) {
    return { username: entry.username, displayName: entry.displayName, hasTotp: Boolean(entry.totp?.confirmed), passkeys: entry.passkeys.map(item => ({ id: item.id, name: item.name })), complete: Boolean(entry.passkeys.length || entry.totp?.confirmed) };
  }

  let setupClaim = null;
  async function startSetup(req, res, body) {
    const data = store.read();
    if (data.users.length || config.adminSeed) fail('Studio is already set up. Sign in instead.', 'SETUP_DONE', 409);
    if (setupClaim && setupClaim.expiresAt > now() && pending.has(setupClaim.key)) fail('Setup was started in another browser or tab in the last 30 minutes. Finish it there, or wait until it expires and reload this page.', 'SETUP_IN_PROGRESS', 409);
    const username = normalizeUsername(body?.username);
    const displayName = cleanText(body?.displayName ?? username, 100, 'a display name');
    const email = cleanEmail(body?.email);
    const problem = passwordProblem(body?.password);
    if (problem) fail(problem, 'WEAK_PASSWORD');
    const token = putPending({ kind: 'enroll', purpose: 'setup', username, displayName, email, passwordHash: await hashPassword(body.password), passkeys: [], webauthnUserId: randomBytes(32).toString('base64url') }, SETUP_TTL);
    setupClaim = { key: tokenHash(token), expiresAt: now() + SETUP_TTL };
    appendCookie(res, cookie(config.setupCookieName, token, { maxAge: SETUP_TTL / 1000, path: '/' }));
    await audit('setup-started', { username }, req);
    return { token, enrollment: enrollmentView(takePending(token, 'enroll', { keep: true })) };
  }
  async function resumeSetup(req) {
    if (store.read().users.length) fail('Studio is already set up. Sign in instead.', 'SETUP_DONE', 409);
    const token = readCookie(req, config.setupCookieName);
    if (!token || !setupClaim || setupClaim.key !== tokenHash(token)) fail('There is no setup to continue in this browser.', 'FLOW_EXPIRED', 410);
    const entry = takePending(token, 'enroll', { keep: true });
    if (entry.purpose !== 'setup') fail('There is no setup to continue in this browser.', 'FLOW_EXPIRED', 410);
    return { token, enrollment: enrollmentView(entry) };
  }

  function inviteFor(data, token, purpose) {
    const hash = tokenHash(String(token ?? ''));
    const invite = data.invites.find(item => safeEqual(item.tokenHash, hash) && item.purpose === purpose && item.expiresAt > now());
    if (!invite) fail('This link has expired or was already used. Ask an administrator for a new one.', 'INVITE_INVALID', 410);
    return invite;
  }

  async function inviteDetails(body) {
    const data = store.read();
    const invite = inviteFor(data, body?.invite, 'enroll');
    const user = findUser(data, invite.userId);
    if (!user || user.disabled) fail('This link has expired or was already used. Ask an administrator for a new one.', 'INVITE_INVALID', 410);
    return { username: user.username, displayName: user.displayName, localSignIn: data.settings.localSignIn, oidc: oidc ? { name: oidc.name } : null };
  }

  async function startInvite(req, body) {
    const data = store.read();
    const invite = inviteFor(data, body?.invite, 'enroll');
    const user = findUser(data, invite.userId);
    if (!user || user.disabled) fail('This link has expired or was already used. Ask an administrator for a new one.', 'INVITE_INVALID', 410);
    requireLocalSignIn(data);
    const problem = passwordProblem(body?.password);
    if (problem) fail(problem, 'WEAK_PASSWORD');
    const displayName = body?.displayName === undefined ? user.displayName : cleanText(body.displayName, 100, 'a display name');
    const token = putPending({ kind: 'enroll', purpose: 'invite', inviteHash: invite.tokenHash, userId: user.id, username: user.username, displayName, email: user.email, passwordHash: await hashPassword(body.password), passkeys: [], webauthnUserId: user.webauthnUserId }, SETUP_TTL);
    return { token, enrollment: enrollmentView(takePending(token, 'enroll', { keep: true })) };
  }

  async function enrollTotpStart(body) {
    const entry = takePending(body?.token, 'enroll', { keep: true });
    const secret = randomBytes(20);
    entry.totp = { secret, confirmed: false };
    return { secret: base32Encode(secret), uri: totpUri({ secret, account: entry.username, issuer: siteName() }) };
  }
  async function enrollTotpConfirm(body) {
    const entry = takePending(body?.token, 'enroll', { keep: true });
    if (!entry.totp) fail('Start authenticator setup again.', 'FLOW_EXPIRED', 410);
    const step = verifyTotp(entry.totp.secret, String(body?.code ?? ''), { now: now() });
    if (step === null) fail("That code didn't match. Check the time on your phone and try the newest code.", 'TOTP_INVALID');
    entry.totp.confirmed = true;
    entry.totp.lastStep = step;
    return { enrollment: enrollmentView(entry) };
  }
  async function enrollPasskeyOptions(body) {
    const entry = takePending(body?.token, 'enroll', { keep: true });
    const options = await passkeys.registrationOptions({ username: entry.username, displayName: entry.displayName, webauthnUserId: entry.webauthnUserId, passkeys: entry.passkeys });
    entry.challenge = options.challenge;
    return { options };
  }
  async function enrollPasskeyVerify(body) {
    const entry = takePending(body?.token, 'enroll', { keep: true });
    if (!entry.challenge) fail('Start the passkey step again.', 'FLOW_EXPIRED', 410);
    const credential = await passkeys.verifyRegistration(body?.response, entry.challenge);
    entry.challenge = null;
    if (store.read().users.some(user => (user.passkeys ?? []).some(passkey => passkey.id === credential.id))) fail('That passkey is already registered.', 'PASSKEY_EXISTS', 409);
    entry.passkeys.push({ ...credential, name: cleanText(body?.name ?? 'Passkey', 60, 'a passkey name'), createdAt: now(), lastUsedAt: null });
    return { enrollment: enrollmentView(entry) };
  }

  function newBackupCodes() {
    const codes = Array.from({ length: BACKUP_CODE_COUNT }, backupCode);
    return { codes, stored: codes.map(code => ({ hash: backupCodeHash(code), used: false })) };
  }

  async function finishEnrollment(req, res, body) {
    const entry = takePending(body?.token, 'enroll', { keep: true });
    if (!entry.passkeys.length && !entry.totp?.confirmed) fail('Add an authenticator app or a passkey first.', 'FACTOR_REQUIRED');
    const backup = newBackupCodes();
    const factors = {
      password: entry.passwordHash,
      totp: entry.totp?.confirmed ? { secret: sealSecret(entry.totp.secret, config.key), lastStep: entry.totp.lastStep ?? -1, createdAt: now() } : null,
      passkeys: entry.passkeys,
      backupCodes: backup.stored,
    };
    const user = await store.mutate(data => {
      if (entry.purpose === 'setup') {
        if (data.users.length) fail('Studio was set up by someone else. Sign in instead.', 'SETUP_DONE', 409);
        const created = {
          id: randomUUID(), username: entry.username, displayName: entry.displayName, email: entry.email, role: 'admin', status: 'active',
          disabled: false, source: 'local', createdAt: now(), groupIds: [], oidcGroups: [], policyId: null, oidc: null,
          webauthnUserId: entry.webauthnUserId, ...factors,
        };
        data.users.push(created);
        data.setupCompletedAt = now();
        return created;
      }
      if (entry.purpose === 'seed') {
        const target = findUser(data, entry.userId);
        if (!target || target.status !== 'seeded' || target.disabled) fail('This account was already set up. Sign in instead.', 'SETUP_DONE', 409);
        Object.assign(target, factors, { status: 'active' });
        data.setupCompletedAt = now();
        return target;
      }
      const invite = data.invites.find(item => item.tokenHash === entry.inviteHash);
      const target = findUser(data, entry.userId);
      if (!invite || invite.expiresAt <= now() || !target || target.disabled) fail('This link has expired or was already used. Ask an administrator for a new one.', 'INVITE_INVALID', 410);
      data.invites = data.invites.filter(item => item !== invite);
      Object.assign(target, factors, { status: 'active', displayName: entry.displayName });
      return target;
    });
    pending.delete(tokenHash(body.token));
    if (entry.purpose === 'setup') { setupClaim = null; appendCookie(res, cookie(config.setupCookieName, '', { maxAge: 0 })); }
    await createSession(req, res, user, { method: 'local' });
    await audit(entry.purpose === 'invite' ? 'enrolled' : 'setup-completed', { userId: user.id }, req);
    return { ok: true, backupCodes: backup.codes };
  }

  async function requestRecovery(req, body) {
    const data = store.read();
    const keys = ['ip:' + clientIp(req), 'recover'];
    throttle.check(keys.slice(0, 1));
    throttle.failure(keys.slice(0, 1));
    const lookup = typeof body?.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
    const user = data.users.find(item => item.status === 'active' && !item.disabled && item.source === 'local' && (item.username === lookup || (item.email && item.email.toLowerCase() === lookup)));
    const answer = { ok: true, message: mailer ? 'If that account has an email address, a reset link is on its way.' : 'Email is not set up here. Ask an administrator to reset your account.' };
    if (!mailer || !user?.email || !data.settings.localSignIn) return answer;
    const ip = clientIp(req);
    const work = (async () => {
      const token = randomToken();
      await store.mutate(draft => {
        draft.invites = draft.invites.filter(item => !(item.userId === user.id && item.purpose === 'recover'));
        draft.invites.push({ tokenHash: tokenHash(token), userId: user.id, purpose: 'recover', expiresAt: now() + RECOVERY_MINUTES * MINUTE, createdAt: now() });
      });
      const link = new URL(`/studio/auth/recover#${token}`, config.origin).href;
      await sendMail('Password reset', user, user.email, mailMessages(siteName()).recovery({ name: user.displayName || user.username, link, minutes: RECOVERY_MINUTES }));
      await audit('recovery-requested', { userId: user.id, ip });
    })().catch(error => console.error('Recovery request failed:', error.code || error.name)).finally(() => background.delete(work));
    background.add(work);
    return answer;
  }

  async function recoveryDetails(body) {
    const data = store.read();
    const invite = inviteFor(data, body?.token, 'recover');
    const user = findUser(data, invite.userId);
    if (!user) fail('This link has expired or was already used.', 'INVITE_INVALID', 410);
    requireLocalSignIn(data);
    const methods = secondFactorMethods(data, user).filter(method => method !== 'email');
    let options = null;
    if (methods.includes('passkey')) {
      options = await passkeys.authenticationOptions(user.passkeys);
      pending.set('recover:' + invite.tokenHash, { kind: 'recover-passkey', challenge: options.challenge, expiresAt: now() + 5 * MINUTE });
    }
    return { username: user.username, methods, passkeyOptions: options };
  }

  async function finishRecovery(req, res, body) {
    const data = store.read();
    const invite = inviteFor(data, body?.token, 'recover');
    const user = findUser(data, invite.userId);
    if (!user || user.disabled) fail('This link has expired or was already used.', 'INVITE_INVALID', 410);
    requireLocalSignIn(data);
    const keys = ['ip:' + clientIp(req), 'user:' + user.username];
    throttle.check(keys);
    const problem = passwordProblem(body?.password);
    if (problem) fail(problem, 'WEAK_PASSWORD');
    if (body?.method === 'email') fail('Use your authenticator app, passkey or a backup code.', 'INVALID_METHOD');
    const entry = body?.method === 'passkey' ? pending.get('recover:' + invite.tokenHash) : {};
    if (body?.method === 'passkey' && (!entry || entry.expiresAt <= now())) fail('Start again from the link.', 'FLOW_EXPIRED', 410);
    let apply;
    try { apply = await checkSecondFactor(user, entry, body); } catch (error) { if (error.code === 'PASSKEY_INVALID') apply = null; else throw error; }
    if (!apply) { throttle.failure(keys); await audit('recovery-failed', { userId: user.id }, req); fail("That didn't work. Check it and try again.", 'SIGN_IN_FAILED', 401); }
    const passwordHash = await hashPassword(body.password);
    await store.mutate(draft => {
      apply(draft);
      const target = findUser(draft, user.id);
      target.password = passwordHash;
      draft.invites = draft.invites.filter(item => item.tokenHash !== invite.tokenHash);
    });
    pending.delete('recover:' + invite.tokenHash);
    await store.sessions.remove(item => item.userId === user.id);
    throttle.success(keys);
    await createSession(req, res, findUser(store.read(), user.id), { method: 'local' });
    await audit('password-reset', { userId: user.id, via: 'email' }, req);
    await notify(user, 'Your password was reset', 'Your password was reset using an emailed link. Other signed-in devices were signed out.');
    return { ok: true };
  }

  async function redeemRecovery(req, res, body) {
    const file = join(store.directory, RECOVERY_FILE);
    let request;
    try {
      const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { request = JSON.parse(await handle.readFile('utf8')); } finally { await handle.close(); }
    } catch { fail('This recovery link has expired or was already used. Run the recovery command again.', 'RECOVERY_INVALID', 410); }
    const keys = ['ip:' + clientIp(req)];
    throttle.check(keys);
    if (!request || typeof request.tokenHash !== 'string' || !(request.expiresAt > now()) || !safeEqual(request.tokenHash, tokenHash(String(body?.token ?? '')))) {
      throttle.failure(keys);
      fail('This recovery link has expired or was already used. Run the recovery command again.', 'RECOVERY_INVALID', 410);
    }
    await fs.unlink(file).catch(() => {});
    const user = await store.mutate(data => {
      const target = findUser(data, request.userId);
      if (!target) fail('That account no longer exists. Run the recovery command again.', 'RECOVERY_INVALID', 410);
      target.disabled = false;
      if (request.promote) target.role = 'admin';
      if (target.status !== 'active') target.status = 'active';
      return target;
    });
    await createSession(req, res, user, { method: 'local', recovery: true, remember: false });
    await audit('recovery-used', { userId: user.id, promoted: Boolean(request.promote) }, req);
    await notify(user, 'A recovery link was used', 'Someone used the command-line recovery link to sign in to your account.');
    return { ok: true };
  }

  function requireFresh(current) {
    if (!current.fresh()) throw new AuthError('Confirm it’s you to continue.', 'REAUTH_REQUIRED', 401);
  }
  function requireLocalAccount(current) {
    if (current.user.source !== 'local') fail('This account signs in through single sign-on and has no local factors.', 'NOT_LOCAL', 409);
  }
  function accountView(current) {
    const data = store.read();
    const user = findUser(data, current.user.id);
    const sessions = store.sessions.all().filter(item => item.userId === user.id).map(item => ({
      id: item.id.slice(0, 16), current: item.id === current.session.id, createdAt: item.createdAt, lastSeenAt: item.lastSeenAt,
      method: item.method, userAgent: item.userAgent, ip: item.ip,
    }));
    return {
      user: { ...publicUser(user, data), role: effectiveRole(data, user, current.session.method) }, policy: effectivePolicy(data, user), sessions,
      fresh: current.fresh(), recovery: Boolean(current.session.recovery), method: current.session.method,
      localSignIn: data.settings.localSignIn, oidc: oidc ? { name: oidc.name } : null, email: Boolean(mailer),
      groups: data.groups.filter(group => userGroupIds(data, user).includes(group.id)).map(group => ({ id: group.id, name: group.name, kind: group.kind })),
      pendingLink: oidc ? linkView(current) : null,
      claimReady: Boolean(pending.get('claim:' + current.session.id)?.expiresAt > now()),
    };
  }
  async function changeUser(current, change, event) {
    await store.mutate(data => {
      const user = findUser(data, current.user.id);
      change(user, data);
      if (user.source === 'local' && !hasCompleteLocalFactors(user)) fail('Keep a passkey, or a password with an authenticator app, so you can still sign in.', 'FACTOR_REQUIRED');
    });
    if (event) await audit(event, { userId: current.user.id }, current);
  }
  async function checkDefaultDashboard(id, allowed = () => true) {
    if (id === null) return null;
    const dashboards = await listDashboards();
    if (typeof id !== 'string' || !dashboards.some(entry => entry.id === id && !entry.archived) || !allowed(id)) fail('Choose one of the dashboards listed.', 'INVALID_DASHBOARD');
    return id;
  }
  const identityFields = body => ({
    ...(body?.displayName === undefined ? {} : { displayName: cleanText(body.displayName, 100, 'a display name') }),
    ...(body?.username === undefined ? {} : { username: normalizeUsername(body.username) }),
    ...(body?.email === undefined ? {} : { email: cleanEmail(body.email) }),
  });
  const loadedFields = loaded => Object.fromEntries(Object.entries(loaded ?? {}).map(([key, value]) => [key, key === 'username' ? String(value).trim().toLowerCase() : trimmed(value)]));
  function dropTheirs(mine, loaded, stored, fields) {
    const theirs = keepTheirs(mine, loadedFields(loaded), stored, fields.filter(key => mine[key] !== undefined));
    for (const key of theirs) delete mine[key];
    return theirs;
  }
  const account = {
    view: current => accountView(current),
    async defaultDashboard(current, body) {
      const id = await checkDefaultDashboard(body?.dashboardId ?? null, dashboardId => current.level(dashboardId) !== 'none');
      await changeUser(current, user => { user.defaultDashboardId = id; }, 'default-dashboard-changed');
      return accountView(await refreshed(current));
    },
    async profile(current, body) {
      const mine = identityFields(body);
      const loaded = loadedFields(body?.loaded);
      const changedElsewhere = new Set(keepTheirs(mine, loaded, current.user));
      const fromProvider = Boolean(current.user.displayNameFromProvider && current.user.oidc);
      const { displayName = current.user.displayName, username = current.user.username, email } = mine;
      if (fromProvider && displayName !== current.user.displayName) fail(`Your name follows your ${oidc?.name ?? 'single sign-on'} account. Change it there.`, 'NAME_FROM_PROVIDER', 409);
      const changing = email !== undefined && email !== (current.user.email ?? null);
      if (changing && current.user.emailFromProvider && current.user.oidc) fail(`Your email follows your ${oidc?.name ?? 'single sign-on'} account. Change it there.`, 'EMAIL_FROM_PROVIDER', 409);
      if (changing || username !== current.user.username) requireFresh(current);
      if (!changing && username === current.user.username && displayName === current.user.displayName) return { ...accountView(current), changedElsewhere: [...changedElsewhere] };
      let before, oldEmail;
      await store.mutate(data => {
        const user = findUser(data, current.user.id);
        for (const key of keepTheirs(mine, loaded, user)) changedElsewhere.add(key);
        before = user.username;
        oldEmail = user.email ?? null;
        if (mine.username !== undefined && mine.username !== before && data.users.some(item => item.username === mine.username && item.id !== user.id)) fail('That username is taken.', 'USERNAME_TAKEN', 409);
        Object.assign(user, mine);
      });
      const renaming = mine.username !== undefined && mine.username !== before;
      await audit('profile-changed', { userId: current.user.id, ...(renaming ? { username: { from: before, to: username } } : {}) }, current);
      await notifyNewEmail(findUser(store.read(), current.user.id), oldEmail);
      if (renaming) await notify({ ...current.user, username }, 'Your username was changed', `Your Studio username was changed from "${before}" to "${username}". Use the new one to sign in.`);
      return { ...accountView(await refreshed(current)), changedElsewhere: [...changedElsewhere] };
    },
    async password(current, body) {
      requireLocalAccount(current);
      requireFresh(current);
      const problem = passwordProblem(body?.password);
      if (problem) fail(problem, 'WEAK_PASSWORD');
      const hash = await hashPassword(body.password);
      await changeUser(current, user => { user.password = hash; }, 'password-changed');
      await store.sessions.remove(item => item.userId === current.user.id && item.id !== current.session.id);
      await notify(current.user, 'Your password was changed', 'Your password was changed. Other signed-in devices were signed out.');
      return { ok: true };
    },
    async totpStart(current) {
      requireLocalAccount(current);
      requireFresh(current);
      const secret = randomBytes(20);
      const token = putPending({ kind: 'account-totp', userId: current.user.id, secret });
      return { token, secret: base32Encode(secret), uri: totpUri({ secret, account: current.user.username, issuer: siteName() }) };
    },
    async totpConfirm(current, body) {
      requireLocalAccount(current);
      requireFresh(current);
      const entry = takePending(body?.token, 'account-totp', { keep: true });
      if (entry.userId !== current.user.id) fail('Start again.', 'FLOW_EXPIRED', 410);
      const step = verifyTotp(entry.secret, String(body?.code ?? ''), { now: now() });
      if (step === null) fail("That code didn't match. Check the time on your phone and try the newest code.", 'TOTP_INVALID');
      pending.delete(tokenHash(body.token));
      const replaced = Boolean(findUser(store.read(), current.user.id)?.totp);
      await changeUser(current, user => { user.totp = { secret: sealSecret(entry.secret, config.key), lastStep: step, createdAt: now() }; }, replaced ? 'totp-replaced' : 'totp-added');
      await notify(current.user, replaced ? 'Authenticator app replaced' : 'Authenticator app added', replaced ? 'The authenticator app on your account was replaced. Codes from the old one no longer work.' : 'An authenticator app was set up for your account.');
      return accountView(await refreshed(current));
    },
    async totpRemove(current) {
      requireFresh(current);
      await changeUser(current, user => { user.totp = null; }, 'totp-removed');
      await notify(current.user, 'Authenticator app removed', 'The authenticator app was removed from your account.');
      return accountView(await refreshed(current));
    },
    async passkeyOptions(current) {
      requireLocalAccount(current);
      requireFresh(current);
      const user = findUser(store.read(), current.user.id);
      if (!user.webauthnUserId) await store.mutate(data => { findUser(data, user.id).webauthnUserId = randomBytes(32).toString('base64url'); });
      const fresh = findUser(store.read(), current.user.id);
      const options = await passkeys.registrationOptions(fresh);
      const token = putPending({ kind: 'account-passkey', userId: fresh.id, challenge: options.challenge }, 5 * MINUTE);
      return { token, options };
    },
    async passkeyVerify(current, body) {
      requireLocalAccount(current);
      requireFresh(current);
      const entry = takePending(body?.token, 'account-passkey');
      if (entry.userId !== current.user.id) fail('Start again.', 'FLOW_EXPIRED', 410);
      const credential = await passkeys.verifyRegistration(body?.response, entry.challenge);
      const name = cleanText(body?.name ?? 'Passkey', 60, 'a passkey name');
      await changeUser(current, (user, data) => {
        if (data.users.some(item => (item.passkeys ?? []).some(passkey => passkey.id === credential.id))) fail('That passkey is already registered.', 'PASSKEY_EXISTS', 409);
        if ((user.passkeys ?? []).length >= 20) fail('You can register up to 20 passkeys.', 'PASSKEY_LIMIT');
        user.passkeys = [...(user.passkeys ?? []), { ...credential, name, createdAt: now(), lastUsedAt: null }];
      }, 'passkey-added');
      await notify(current.user, 'Passkey added', `A passkey named "${name}" was added to your account.`);
      return accountView(await refreshed(current));
    },
    async passkeyRename(current, body) {
      const name = cleanText(body?.name, 60, 'a passkey name');
      await changeUser(current, user => { const passkey = (user.passkeys ?? []).find(item => item.id === body?.id); if (!passkey) fail('That passkey no longer exists.', 'NOT_FOUND', 404); passkey.name = name; });
      return accountView(await refreshed(current));
    },
    async passkeyRemove(current, body) {
      requireFresh(current);
      await changeUser(current, user => {
        const before = (user.passkeys ?? []).length;
        user.passkeys = (user.passkeys ?? []).filter(item => item.id !== body?.id);
        if (user.passkeys.length === before) fail('That passkey no longer exists.', 'NOT_FOUND', 404);
      }, 'passkey-removed');
      await notify(current.user, 'Passkey removed', 'A passkey was removed from your account.');
      return accountView(await refreshed(current));
    },
    async backupCodes(current) {
      requireLocalAccount(current);
      requireFresh(current);
      const backup = newBackupCodes();
      await changeUser(current, user => { user.backupCodes = backup.stored; }, 'backup-codes-regenerated');
      await notify(current.user, 'New backup codes', 'New backup codes were generated. The old ones no longer work.');
      return { backupCodes: backup.codes };
    },
    async unlink(current) {
      requireFresh(current);
      if (current.user.source !== 'local' || !current.user.oidc) fail('There is no linked identity to remove.', 'NOT_LINKED', 409);
      await store.mutate(data => { Object.assign(findUser(data, current.user.id), { oidc: null, oidcGroups: [], providerAdmin: false, emailFromProvider: false, displayNameFromProvider: false }); guardAdmins(data); });
      await store.sessions.remove(item => item.userId === current.user.id && item.method === 'oidc' && item.id !== current.session.id);
      await audit('identity-unlinked', { userId: current.user.id }, current);
      await notify(current.user, 'Single sign-on unlinked', `Your ${oidc?.name ?? 'single sign-on'} account was unlinked. It can no longer sign in to Studio as you.`);
      if (current.session.method === 'oidc') await store.sessions.remove(item => item.id === current.session.id);
      return accountView({ ...current, session: { ...current.session, method: 'local' }, user: findUser(store.read(), current.user.id) });
    },
    linkConfirm: (req, res, current) => confirmLink(req, res, current),
    linkCancel(current) {
      pending.delete('link:' + current.session.id);
      pending.delete('claim:' + current.session.id);
      return accountView(current);
    },
    async revokeSessions(current, body) {
      const target = body?.id;
      const removed = await store.sessions.remove(item => item.userId === current.user.id && item.id !== current.session.id && (target === 'others' || (String(target).length >= 16 && item.id.startsWith(String(target)))));
      await audit('sessions-revoked', { userId: current.user.id, count: removed }, current);
      return accountView(current);
    },
  };
  async function refreshed(current) {
    const data = store.read();
    const user = findUser(data, current.user.id);
    return { ...current, user };
  }

  function requireAdmin(current, { fresh = true } = {}) {
    if (current?.user.role !== 'admin') fail('Only administrators can do this.', 'FORBIDDEN', 403);
    if (fresh) requireFresh(current);
  }
  function guardAdmins(data, way = 'Make someone else an administrator first.') {
    if (!activeAdmins(data).length && activeAdmins(store.read()).length) fail(`Studio needs at least one active administrator. ${way}`, 'LAST_ADMIN', 409);
  }
  function inviteLink(token) { return new URL(`/studio/auth/enroll#${token}`, config.origin).href; }
  async function issueInvite(data, user, createdBy) {
    const token = randomToken();
    data.invites = data.invites.filter(item => !(item.userId === user.id && item.purpose === 'enroll'));
    data.invites.push({ tokenHash: tokenHash(token), userId: user.id, purpose: 'enroll', expiresAt: now() + INVITE_HOURS * 60 * MINUTE, createdAt: now(), createdBy });
    return token;
  }
  async function sendInvite(user, link, { reset = false } = {}) {
    if (!mailer || !user.email) return { sent: false };
    return sendMail(reset ? 'Sign-in reset' : 'Invitation', user, user.email, mailMessages(siteName())[reset ? 'reset' : 'invite']({ name: user.displayName || user.username, link, hours: INVITE_HOURS }));
  }
  function policyFields(body) {
    const minutes = (value, label, min, max, range, empty) => {
      if (value === null) return null;
      if (!Number.isInteger(value) || value < min || value > max) fail(`${label} must be ${range}, or left empty for ${empty}.`, 'INVALID_POLICY');
      return value;
    };
    const stepUp = body?.stepUpMinutes;
    if (!Number.isInteger(stepUp) || stepUp < 5 || stepUp > 60) fail('Confirm it’s you after must be 5 to 60 minutes.', 'INVALID_POLICY');
    const max = body?.maxSessions;
    if (max !== null && (!Number.isInteger(max) || max < 1 || max > 50)) fail('Devices at once must be 1 to 50, or left empty for no limit.', 'INVALID_POLICY');
    return {
      name: cleanText(body?.name, 60, 'a session policy name'),
      idleMinutes: minutes(body?.idleMinutes ?? null, 'Idle sign-out', 5, 90 * 24 * 60, '5 minutes to 90 days', 'never'),
      absoluteMinutes: minutes(body?.absoluteMinutes ?? null, 'Maximum session', 60, 365 * 24 * 60, '1 hour to 365 days', 'no limit'),
      persistent: body?.persistent === true,
      stepUpMinutes: stepUp,
      maxSessions: max,
    };
  }
  const admin = {
    async overview(current) {
      requireAdmin(current, { fresh: false });
      const data = store.read();
      const dashboards = await listDashboards();
      const sessions = store.sessions.all();
      return {
        users: data.users.map(user => ({ ...publicUser(user, data), sessionCount: sessions.filter(item => item.userId === user.id).length, lastSeenAt: Math.max(0, ...sessions.filter(item => item.userId === user.id).map(item => item.lastSeenAt)) || null, invitePending: data.invites.some(item => item.userId === user.id && item.purpose === 'enroll') })),
        groups: data.groups.map(group => ({ ...group, memberCount: data.users.filter(user => userGroupIds(data, user).includes(group.id)).length })),
        policies: data.policies,
        settings: data.settings,
        grants: data.grants,
        dashboards: dashboards.map(entry => ({ id: entry.id, name: entry.name, slug: entry.slug, archived: entry.archived })),
        oidc: oidc ? { name: oidc.name, redirectUri: oidc.redirectUri, backchannelLogoutUri: new URL('/studio/auth/oidc/backchannel-logout', config.origin).href, refreshMinutes: oidc.refreshMinutes, lastSignIn: lastProviderSignIn } : null,
        deploymentNameDefault: config.deploymentName,
        email: Boolean(mailer), keyConfigured: Boolean(config.key), fresh: current.fresh(), currentUserId: current.user.id, method: current.session.method,
        canDisableLocal: canDisableLocal(data, current),
        proxy: { trustedConfigured: Boolean(config.trustedProxies), untrusted: untrustedProxy && now() - untrustedProxy.at < 24 * 60 * MINUTE ? untrustedProxy.address : null },
        deployment: { adminGroups: Boolean(deploymentGroups('adminGroups')), allowedGroups: Boolean(deploymentGroups('allowedGroups')), adminSeed: Boolean(config.adminSeed) },
      };
    },
    async invite(current, body) {
      requireAdmin(current);
      const username = normalizeUsername(body?.username);
      const displayName = cleanText(body?.displayName ?? username, 100, 'a display name');
      const email = cleanEmail(body?.email);
      const role = body?.role === 'admin' ? 'admin' : 'member';
      let token, user;
      await store.mutate(async data => {
        if (data.users.some(item => item.username === username)) fail('That username is taken.', 'USERNAME_TAKEN', 409);
        user = { id: randomUUID(), username, displayName, email, role, status: 'invited', disabled: false, source: 'local', createdAt: now(), groupIds: [], oidcGroups: [], policyId: null, oidc: null, webauthnUserId: randomBytes(32).toString('base64url'), password: null, totp: null, passkeys: [], backupCodes: [] };
        data.users.push(user);
        token = await issueInvite(data, user, current.user.id);
      });
      const link = inviteLink(token);
      const mail = body?.sendEmail === true ? await sendInvite(user, link) : null;
      const emailed = Boolean(mail?.sent), emailError = mail && !mail.sent ? (mail.reason ?? 'not sent') : undefined;
      await audit('user-invited', { userId: user.id, by: current.user.id, role }, current);
      return { user: publicUser(user), link, emailed, emailError, expiresInHours: INVITE_HOURS };
    },
    async update(current, body) {
      requireAdmin(current);
      const { id, loaded, ...sent } = body ?? {};
      const mine = { ...sent, ...identityFields(sent) };
      if (mine.defaultDashboardId !== undefined) await checkDefaultDashboard(mine.defaultDashboardId);
      let renamed = null, changedElsewhere = [], oldEmail;
      await store.mutate(data => {
        const user = findUser(data, id);
        if (!user) fail('That user no longer exists.', 'NOT_FOUND', 404);
        changedElsewhere = dropTheirs(mine, loaded, { ...user, groupIds: user.groupIds ?? [] }, USER_FIELDS);
        if (mine.displayName !== undefined) {
          const { displayName } = mine;
          if (displayName !== user.displayName && user.displayNameFromProvider && user.oidc) fail(`This account's name follows ${oidc?.name ?? 'the identity provider'}.`, 'NAME_FROM_PROVIDER', 409);
          user.displayName = displayName;
        }
        if (mine.username !== undefined) {
          const { username } = mine;
          if (data.users.some(item => item.username === username && item.id !== user.id)) fail('That username is taken.', 'USERNAME_TAKEN', 409);
          if (username !== user.username) renamed = { from: user.username, user };
          user.username = username;
        }
        if (mine.email !== undefined) {
          const { email } = mine;
          oldEmail = user.email ?? null;
          if (email !== (user.email ?? null) && user.emailFromProvider && user.oidc) fail(`This account's email follows ${oidc?.name ?? 'the identity provider'}.`, 'EMAIL_FROM_PROVIDER', 409);
          user.email = email;
        }
        if (mine.role !== undefined) {
          if (!['admin', 'member'].includes(mine.role)) fail('Choose Administrator or Member.', 'INVALID_ROLE');
          if (user.source === 'oidc' && data.settings.oidc.adminGroups.length && mine.role !== user.role) fail(`${oidc?.name ?? 'The identity provider'} groups decide this account's role.`, 'ROLE_FROM_PROVIDER', 409);
          user.role = mine.role;
        }
        if (mine.disabled !== undefined) user.disabled = mine.disabled === true;
        if (mine.groupIds !== undefined) {
          const local = new Set(data.groups.filter(group => group.kind === 'local').map(group => group.id));
          if (!Array.isArray(mine.groupIds) || mine.groupIds.some(id => !local.has(id))) fail('Choose existing local groups.', 'INVALID_GROUP');
          user.groupIds = [...new Set(mine.groupIds)];
        }
        if (mine.policyId !== undefined) {
          if (mine.policyId !== null && !data.policies.some(policy => policy.id === mine.policyId)) fail('Choose an existing session policy.', 'INVALID_POLICY');
          user.policyId = mine.policyId;
        }
        if (mine.defaultDashboardId !== undefined) user.defaultDashboardId = mine.defaultDashboardId;
        guardAdmins(data);
      });
      const ended = mine.disabled === true ? await store.sessions.remove(item => item.userId === id) : 0;
      const fields = Object.keys(mine).filter(key => USER_FIELDS.includes(key) || key === 'disabled');
      if (Object.keys(mine).length || !changedElsewhere.length) await audit('user-updated', { userId: id, by: current.user.id, fields }, current);
      for (let index = 0; index < ended; index++) await audit('session-ended', { userId: id, by: current.user.id, reason: 'disabled' }, current);
      if (oldEmail !== undefined) await notifyNewEmail(findUser(store.read(), id), oldEmail);
      if (renamed) await notifyEmailChange(renamed.user, oldEmail, 'Your username was changed', `An administrator changed your Studio username from "${renamed.from}" to "${renamed.user.username}". Use the new one to sign in.`);
      return { ...await admin.overview(current), changedElsewhere };
    },
    async reset(current, body) {
      requireAdmin(current);
      if (body?.id === current.user.id) fail("You can't reset your own sign-in.", 'SELF_RESET', 409);
      let token, user, reset;
      await store.mutate(async data => {
        user = findUser(data, body?.id);
        if (!user) fail('That user no longer exists.', 'NOT_FOUND', 404);
        if (user.source !== 'local') fail('This account signs in through single sign-on and has no local factors.', 'NOT_LOCAL', 409);
        reset = user.status !== 'invited' || Boolean(user.signInReset);
        Object.assign(user, reset ? { signInReset: true } : {}, { password: null, totp: null, passkeys: [], backupCodes: [], status: 'invited', oidc: null, oidcGroups: [], providerAdmin: false, emailFromProvider: false, displayNameFromProvider: false });
        guardAdmins(data);
        token = await issueInvite(data, user, current.user.id);
      });
      await store.sessions.remove(item => item.userId === user.id);
      const link = inviteLink(token);
      const mail = body?.sendEmail === true ? await sendInvite(user, link, { reset }) : null;
      const emailed = Boolean(mail?.sent), emailError = mail && !mail.sent ? (mail.reason ?? 'not sent') : undefined;
      await audit('user-reset', { userId: user.id, by: current.user.id }, current);
      return { link, emailed, emailError, expiresInHours: INVITE_HOURS };
    },
    async unlink(current, body) {
      requireAdmin(current);
      let user;
      await store.mutate(data => {
        user = findUser(data, body?.id);
        if (!user) fail('That user no longer exists.', 'NOT_FOUND', 404);
        if (user.source !== 'local' || !user.oidc) fail('This account has no linked identity to remove.', 'NOT_LINKED', 409);
        Object.assign(user, { oidc: null, oidcGroups: [], providerAdmin: false, emailFromProvider: false, displayNameFromProvider: false });
        guardAdmins(data);
      });
      await store.sessions.remove(item => item.userId === user.id && item.method === 'oidc' && item.id !== current.session.id);
      await audit('identity-unlinked', { userId: user.id, by: current.user.id }, current);
      await notify(user, 'Single sign-on unlinked', `An administrator unlinked your ${oidc?.name ?? 'single sign-on'} account. It can no longer sign in to Studio as you.`);
      if (user.id === current.user.id && current.session.method === 'oidc') await store.sessions.remove(item => item.id === current.session.id);
      return admin.overview(current);
    },
    async remove(current, body) {
      requireAdmin(current);
      if (body?.id === current.user.id) fail("You can't delete your own account.", 'SELF_DELETE', 409);
      let removed = null, names = [];
      await store.mutate(data => {
        const before = data.users.length;
        removed = data.users.find(user => user.id === body?.id) ?? null;
        data.users = data.users.filter(user => user.id !== body?.id);
        const taken = new Set(data.users.flatMap(user => [user.username, user.displayName]).filter(Boolean));
        names = [removed?.username, removed?.displayName].filter(name => name && !taken.has(name));
        if (data.users.length === before) fail('That user no longer exists.', 'NOT_FOUND', 404);
        data.invites = data.invites.filter(item => item.userId !== body.id);
        for (const id of Object.keys(data.grants)) data.grants[id] = data.grants[id].filter(grant => grant.subject !== 'user:' + body.id);
        guardAdmins(data);
      });
      await store.sessions.remove(item => item.userId === body.id);
      await onUserRemoved(body.id, { names });
      await audit('user-deleted', { userId: body.id, username: removed.username, by: current.user.id }, current);
      return admin.overview(current);
    },
    async revokeUserSessions(current, body) {
      requireAdmin(current);
      const removed = await store.sessions.remove(item => item.userId === body?.userId && item.id !== current.session.id);
      await audit('sessions-revoked', { userId: body?.userId, by: current.user.id, count: removed }, current);
      return admin.overview(current);
    },
    async group(current, body) {
      requireAdmin(current);
      const { action, id, loaded, ...mine } = body ?? {};
      if (action === 'update' && mine.defaultDashboardId !== undefined) await checkDefaultDashboard(mine.defaultDashboardId);
      let changedElsewhere = [], name;
      await store.mutate(data => {
        if (body?.action === 'create') {
          if (data.groups.length >= MAX_GROUPS) fail(`Studio holds up to ${MAX_GROUPS} groups.`, 'GROUP_LIMIT', 409);
          if (body.kind === 'idp') {
            if (!oidc) fail('Single sign-on is not configured.', 'OIDC_NOT_CONFIGURED', 409);
            const idpName = cleanText(body.name, 200, 'the group name exactly as the provider sends it');
            if (data.groups.some(group => group.kind === 'idp' && group.name === idpName)) fail('That provider group is already listed.', 'GROUP_EXISTS', 409);
            data.groups.push({ id: randomUUID(), kind: 'idp', name: idpName, policyId: null });
            name = idpName;
            return;
          }
          name = cleanText(body.name, 60, 'a group name');
          if (data.groups.some(group => group.kind === 'local' && group.name.toLowerCase() === name.toLowerCase())) fail('A group with that name exists.', 'GROUP_EXISTS', 409);
          data.groups.push({ id: randomUUID(), kind: 'local', name, policyId: null });
          return;
        }
        if (body?.action === 'reorder') {
          const ids = body.ids;
          if (!Array.isArray(ids) || ids.length !== data.groups.length || new Set(ids).size !== ids.length || ids.some(id => !data.groups.some(group => group.id === id))) fail('The group list changed. Reload it and try again.', 'GROUPS_CHANGED', 409);
          changedElsewhere = keepTheirs({ groups: ids.join() }, { groups: loaded?.join?.() }, { groups: data.groups.map(group => group.id).join() });
          if (!changedElsewhere.length) data.groups = ids.map(id => data.groups.find(group => group.id === id));
          return;
        }
        const group = data.groups.find(item => item.id === body?.id);
        if (!group) fail('That group no longer exists.', 'NOT_FOUND', 404);
        name = group.name;
        if (body.action === 'update') {
          if (mine.name !== undefined) {
            if (group.kind === 'idp') fail('Provider groups are named by the identity provider.', 'GROUP_READ_ONLY', 409);
            mine.name = cleanText(mine.name, 60, 'a group name');
            if (data.groups.some(item => item.id !== group.id && item.kind === 'local' && item.name.toLowerCase() === mine.name.toLowerCase())) fail('A group with that name exists.', 'GROUP_EXISTS', 409);
          }
          changedElsewhere = dropTheirs(mine, loaded, group, GROUP_FIELDS);
          if (mine.name !== undefined) group.name = mine.name;
          if (mine.policyId !== undefined) {
            if (mine.policyId !== null && !data.policies.some(policy => policy.id === mine.policyId)) fail('Choose an existing session policy.', 'INVALID_POLICY');
            group.policyId = mine.policyId;
          }
          if (mine.defaultDashboardId !== undefined) group.defaultDashboardId = mine.defaultDashboardId;
          name = group.name;
        } else if (body.action === 'move') {
          if (!['up', 'down'].includes(body.direction)) fail('Move the group up or down.', 'INVALID_ACTION');
          const index = data.groups.indexOf(group), target = index + (body.direction === 'up' ? -1 : 1);
          if (target < 0 || target >= data.groups.length) return;
          const order = data.groups.map(item => item.id), moved = [...order];
          [moved[index], moved[target]] = [moved[target], moved[index]];
          changedElsewhere = keepTheirs({ groups: moved.join() }, { groups: loaded?.join?.() }, { groups: order.join() });
          if (!changedElsewhere.length) [data.groups[index], data.groups[target]] = [data.groups[target], data.groups[index]];
        } else if (body.action === 'delete') {
          data.groups = data.groups.filter(item => item.id !== group.id);
          for (const user of data.users) user.groupIds = (user.groupIds ?? []).filter(id => id !== group.id);
          for (const id of Object.keys(data.grants)) data.grants[id] = data.grants[id].filter(grant => grant.subject !== 'group:' + group.id);
        } else fail('Choose a group action.', 'INVALID_ACTION');
      });
      const ordering = action === 'move' || action === 'reorder';
      if ((Object.keys(mine).length && !ordering) || !changedElsewhere.length) await audit('group-changed', { action, groupId: id, by: current.user.id, ...(ordering ? {} : { name }), ...(action === 'update' ? { fields: Object.keys(mine).filter(key => GROUP_FIELDS.includes(key)) } : {}) }, current);
      return { ...await admin.overview(current), changedElsewhere };
    },
    async policy(current, body) {
      requireAdmin(current);
      const { action, id, loaded, ...mine } = body ?? {};
      let changedElsewhere = [], name, known = [];
      await store.mutate(data => {
        if (body?.action === 'create') { const made = { id: randomUUID(), ...policyFields(body) }; data.policies.push(made); name = made.name; return; }
        const policy = data.policies.find(item => item.id === body?.id);
        if (!policy) fail('That session policy no longer exists.', 'NOT_FOUND', 404);
        name = policy.name;
        if (body.action === 'update') {
          const next = policyFields({ maxSessions: null, ...policy, ...mine });
          known = Object.keys(next);
          changedElsewhere = dropTheirs(next, loaded, policy, Object.keys(next));
          for (const key of changedElsewhere) delete mine[key];
          Object.assign(policy, next);
          name = policy.name;
        }
        else if (body.action === 'delete') {
          if (policy.id === 'default') fail('The default session policy cannot be deleted.', 'DEFAULT_POLICY', 409);
          data.policies = data.policies.filter(item => item.id !== policy.id);
          for (const user of data.users) if (user.policyId === policy.id) user.policyId = null;
          for (const group of data.groups) if (group.policyId === policy.id) group.policyId = null;
        } else fail('Choose a session policy action.', 'INVALID_ACTION');
      });
      if (Object.keys(mine).length || !changedElsewhere.length) await audit('policy-changed', { action, policyId: id, by: current.user.id, name, ...(action === 'update' ? { fields: Object.keys(mine).filter(key => known.includes(key)) } : {}) }, current);
      return { ...await admin.overview(current), changedElsewhere };
    },
    async settings(current, body) {
      requireAdmin(current);
      let changed = [], changedElsewhere = [];
      await store.mutate(data => {
        const next = structuredClone(data.settings);
        if (body?.emailCode !== undefined) next.emailCode = body.emailCode === true;
        if (body?.deploymentName !== undefined) {
          const name = typeof body.deploymentName === 'string' ? body.deploymentName.trim() : null;
          if (name && (name.length > 60 || /[\u0000-\u001f\u007f<>]/.test(name))) fail('Use a plain name of up to 60 characters, without < or >.', 'INVALID_SETTINGS');
          next.deploymentName = name || null;
        }
        if (body?.oidc !== undefined) {
          if (!body.oidc || typeof body.oidc !== 'object' || Array.isArray(body.oidc)) fail('Send the single sign-on settings.', 'INVALID_SETTINGS');
          const names = (value, label) => {
            if (!Array.isArray(value) || value.length > 50 || value.some(name => typeof name !== 'string' || !name.trim() || name.length > 200)) fail(`List ${label} as group names.`, 'INVALID_SETTINGS');
            return [...new Set(value.map(name => name.trim()))];
          };
          const pick = (key, label) => {
            const locked = deploymentGroups(key);
            if (!locked) return body.oidc[key] === undefined ? next.oidc[key] : names(body.oidc[key] ?? [], label);
            if (body.oidc[key] !== undefined && !sameNames(names(body.oidc[key], label), locked)) fail(`The ${label} are set by the deployment (${key === 'adminGroups' ? 'STUDIO_OIDC_ADMIN_GROUPS' : 'STUDIO_OIDC_ALLOWED_GROUPS'}). Change them there.`, 'SETTING_FROM_DEPLOYMENT', 409);
            return locked;
          };
          next.oidc = { adminGroups: pick('adminGroups', 'administrator groups'), allowedGroups: pick('allowedGroups', 'allowed groups'), autoCreate: body.oidc.autoCreate === undefined ? next.oidc.autoCreate : body.oidc.autoCreate !== false };
          changedElsewhere = keepTheirs(next.oidc, body.loaded?.oidc, data.settings.oidc);
          for (const name of [...next.oidc.adminGroups, ...next.oidc.allowedGroups]) ensureIdpGroup(data, name);
        }
        if (body?.localSignIn !== undefined) next.localSignIn = body.localSignIn !== false;
        changedElsewhere.push(...keepTheirs(next, { ...body?.loaded, deploymentName: trimmed(body?.loaded?.deploymentName) }, data.settings, ['deploymentName', 'emailCode', 'localSignIn']));
        if (body?.localSignIn === false) {
          if (!next.localSignIn && !canDisableLocal({ ...data, settings: next }, current)) {
            fail(`Before turning off local sign-in, sign in through ${oidc?.name ?? 'single sign-on'} as an administrator whose provider group is listed under administrator groups.`, 'LOCAL_SIGN_IN_REQUIRED', 409);
          }
        }
        if (body?.oidc !== undefined) {
          const after = { ...data, settings: next };
          const before = data.settings.oidc;
          const key = ['adminGroups', 'allowedGroups'].find(item => next.oidc[item].length && !sameNames(next.oidc[item], before[item]));
          const way = !key ? undefined : before[key].length
            ? 'Add the new group beside the old one, sign in again as a member of it, then remove the old one.'
            : 'Add that group under Groups, sign in once as a member of it, then list it here. Or make someone with a local account an administrator first.';
          guardAdmins({ ...after, users: data.users.map(user => {
            if (!user.oidc) return user;
            const applied = applyProviderGroups(after, user, user.oidcGroups ?? []);
            return applied.allowed ? applied.user : { ...user, oidc: null };
          }) }, way);
          storeProviderRoles(after);
        }
        changed = Object.keys(next).filter(key => JSON.stringify(next[key] ?? null) !== JSON.stringify(data.settings[key] ?? null));
        data.settings = next;
      });
      if (changed.length) await audit('settings-changed', { by: current.user.id, fields: changed }, current);
      return { ...await admin.overview(current), changedElsewhere };
    },
    async grants(current, body) {
      requireAdmin(current);
      const dashboards = await listDashboards();
      if (!dashboards.some(entry => entry.id === body?.dashboardId)) fail('That dashboard no longer exists.', 'NOT_FOUND', 404);
      const list = grants => Array.isArray(grants) ? grants.map(grant => JSON.stringify([grant?.subject, grant?.level, Boolean(grant?.monitoring), Boolean(grant?.logs)])) : grants;
      let changedElsewhere;
      await store.mutate(data => {
        changedElsewhere = keepTheirs({ grants: list(body.grants) }, { grants: list(body.loaded) }, { grants: list(data.grants[body.dashboardId] ?? []) });
        if (changedElsewhere.length) return;
        if (!validGrantList(body.grants, data)) fail(`Share with existing users or groups, at ${GRANT_LEVELS.join(' or ')} level, once each.`, 'INVALID_GRANTS');
        data.grants[body.dashboardId] = body.grants.map(grant => ({ subject: grant.subject, level: grant.level, ...(grant.monitoring ? { monitoring: true } : {}), ...(grant.logs ? { logs: true } : {}) }));
      });
      if (!changedElsewhere.length) await audit('access-changed', { dashboardId: body.dashboardId, name: dashboards.find(entry => entry.id === body.dashboardId).name, by: current.user.id, count: body.grants.length }, current);
      return { grants: store.read().grants[body.dashboardId] ?? [], changedElsewhere };
    },
    async audit(current) { requireAdmin(current, { fresh: false }); return { events: await store.readAudit(500) }; },
  };

  function canDisableLocal(data, current) {
    if (!oidc || current.session.method !== 'oidc') return false;
    const user = findUser(data, current.user.id);
    return Boolean(user && data.settings.oidc.adminGroups.some(name => (user.oidcGroups ?? []).includes(name)));
  }

  function audience(dashboardId) {
    const data = store.read();
    const groups = [], people = [];
    for (const grant of data.grants[dashboardId] ?? []) {
      const [kind, id] = grant.subject.split(':');
      if (kind === 'group') { const group = data.groups.find(item => item.id === id); if (group) groups.push(group.name); }
      else { const user = data.users.find(item => item.id === id && !item.disabled); if (user) people.push(user.displayName || user.username); }
    }
    return { groups: groups.sort(), people: people.sort() };
  }

  async function copyGrants(fromId, toId) {
    await store.mutate(data => { data.grants[toId] = structuredClone(data.grants[fromId] ?? []); });
  }

  async function forgetDashboard(id) {
    await store.mutate(data => {
      delete data.grants[id];
      for (const user of data.users) if (user.defaultDashboardId === id) delete user.defaultDashboardId;
      for (const group of data.groups) if (group.defaultDashboardId === id) delete group.defaultDashboardId;
    });
  }

  function linkTarget(current) {
    if (!current) fail('Sign in first.', 'AUTH_REQUIRED', 401);
    if (current.user.source === 'local') {
      if (current.user.oidc) fail('Your account is already linked. Unlink it first to link another.', 'ALREADY_LINKED', 409);
      if (current.session.method !== 'local' || now() - current.session.authAt > LINK_MINUTES * MINUTE) fail('Confirm it’s you to continue.', 'REAUTH_REQUIRED', 401);
      return current.user.id;
    }
    const claim = pending.get('claim:' + current.session.id);
    if (!claim || claim.expiresAt <= now()) fail('Sign in to your local account first, then link again.', 'CLAIM_REQUIRED', 409);
    return claim.localUserId;
  }

  async function oidcStart(res, { intent = 'signin', next = '/', current } = {}) {
    if (!oidc) fail('Single sign-on is not configured.', 'OIDC_NOT_CONFIGURED', 404);
    const localUserId = intent === 'link' ? linkTarget(current) : undefined;
    const flow = await oidc.start({ fresh: intent === 'link' || intent === 'reauth' });
    const id = randomToken();
    pending.set('oidc:' + tokenHash(id), { kind: 'oidc', ...flow, intent, next: safeNext(next), sessionId: current?.session.id, userId: current?.user.id, localUserId, createdAt: now(), expiresAt: now() + PENDING_TTL });
    appendCookie(res, cookie(config.flowCookieName, id, { maxAge: 600 }));
    return flow.url;
  }

  function oidcNext(req) {
    const flow = pending.get('oidc:' + tokenHash(String(readCookie(req, config.flowCookieName) ?? '')));
    return flow?.intent === 'signin' && flow.next !== '/' ? flow.next : undefined;
  }

  async function oidcCallback(req, res, current) {
    const id = readCookie(req, config.flowCookieName);
    appendCookie(res, cookie(config.flowCookieName, '', { maxAge: 0 }));
    const key = 'oidc:' + tokenHash(String(id ?? ''));
    const flow = pending.get(key);
    pending.delete(key);
    if (!flow || flow.expiresAt <= now()) fail('This sign-in took too long or was started in another browser. Try again.', 'FLOW_EXPIRED', 410);
    const finished = await oidc.finish(new URL(req.url, config.origin), flow);
    const result = { ...finished, name: providerName(finished.name) };
    let data = store.read();
    const findLinked = draft => draft.users.find(user => user.oidc && user.oidc.issuer === result.issuer && user.oidc.subject === result.subject);
    if (flow.intent === 'link') {
      if (!current || current.session.id !== flow.sessionId) fail('Start linking again from your account page.', 'FLOW_EXPIRED', 410);
      const plan = linkPlan(data, current, flow.localUserId, result);
      pending.set('link:' + current.session.id, {
        kind: 'link', ...plan, groups: result.groups, providerUsername: result.username ?? null, displayName: result.name ?? null, email: result.email ?? null, emailUnverified: Boolean(result.emailUnverified),
        oidcState: providerSessionState(result), expiresAt: now() + LINK_MINUTES * MINUTE,
      });
      pending.delete('claim:' + current.session.id);
      await audit('link-provider-verified', { userId: plan.localUserId, by: current.user.id, merge: plan.mergeUserId }, req);
      return '/studio/account?link=confirm';
    }
    let user = findLinked(data);
    if (!user && !canAutoCreate(data.settings.oidc, result.groups)) {
      await audit('sign-in-failed', { step: 'oidc', reason: data.settings.oidc.autoCreate ? 'no-group' : 'no-account' }, req);
      fail('There is no Studio account for you yet. Ask an administrator to invite you or add you to an allowed group.', 'NO_ACCOUNT', 403);
    }
    const draftUser = user ?? { role: 'member', source: 'oidc' };
    const outcome = applyProviderGroups(data, draftUser, result.groups);
    if (!outcome.allowed) {
      await audit('sign-in-failed', { step: 'oidc', reason: 'group', userId: user?.id }, req);
      fail(`Your ${oidc.name} account isn't in a group allowed to use this Studio.`, 'GROUP_NOT_ALLOWED', 403);
    }
    if (user && (user.disabled || user.status !== 'active')) { await audit('sign-in-failed', { step: 'oidc', reason: 'disabled', userId: user.id }, req); fail('This account is disabled.', 'ACCOUNT_DISABLED', 403); }
    if (flow.intent === 'reauth') {
      if (!current || current.session.id !== flow.sessionId || !user || user.id !== current.user.id) fail('Confirm with the same account you are signed in with.', 'REAUTH_MISMATCH', 403);
    }
    let emailChange = null;
    user = await store.mutate(draft => {
      ensureConfiguredGroups(draft, result.groups);
      let target = findLinked(draft);
      if (!target) {
        let username = normalizeCandidate(result.username ?? result.email ?? 'user');
        const base = username;
        for (let index = 2; draft.users.some(item => item.username === username); index++) username = (base.slice(0, 58) + '-' + index);
        target = { id: randomUUID(), username, displayName: result.name ?? username, email: result.email ?? null, role: 'member', status: 'active', disabled: false, source: 'oidc', createdAt: now(), groupIds: [], oidcGroups: [], policyId: null, oidc: { issuer: result.issuer, subject: result.subject }, password: null, totp: null, passkeys: [], backupCodes: [], webauthnUserId: randomBytes(32).toString('base64url') };
        draft.users.push(target);
      }
      const applied = applyProviderGroups(draft, target, result.groups).user;
      target.oidcGroups = applied.oidcGroups;
      target.providerAdmin = applied.providerAdmin;
      if (result.name) { target.displayName = result.name; target.displayNameFromProvider = true; }
      if (result.email) {
        if (result.email !== target.email) emailChange = { from: target.email ?? null };
        target.email = result.email;
        target.emailFromProvider = true;
      }
      return target;
    });
    lastProviderSignIn = { at: now(), refreshToken: Boolean(result.refreshToken), emailUnverified: Boolean(result.emailUnverified) };
    if (emailChange && user.source === 'local') await notifyEmailChange(user, emailChange.from, 'Your email address was updated', `Your email address in Studio was updated to match your ${oidc.name} account.`);
    const oidcState = providerSessionState(result);
    if (flow.intent === 'reauth') {
      await refreshSession(res, current.session, { method: 'oidc', oidc: oidcState });
      await audit('reauthenticated', { userId: user.id, method: 'oidc' }, req);
      return flow.next;
    }
    await createSession(req, res, user, { method: 'oidc', oidcState, authAt: Math.min(now(), result.authTime) });
    await audit('signed-in', { userId: user.id, method: 'oidc' }, req);
    return flow.next;
  }

  function providerSessionState(result) {
    return {
      refresh: result.refreshToken ? sealSecret(Buffer.from(result.refreshToken), config.key) : null,
      idToken: result.idToken ? sealSecret(Buffer.from(result.idToken), config.key) : null,
      sid: result.sid ?? null, subject: result.subject, nextCheckAt: now() + oidc.refreshMinutes * MINUTE,
    };
  }

  function linkPlan(data, current, localUserId, identity) {
    const local = findUser(data, localUserId);
    if (!local || local.source !== 'local' || local.disabled || local.status !== 'active') fail('That local account can no longer be linked. Start again.', 'FLOW_EXPIRED', 410);
    const fromProvider = current.user.source === 'oidc';
    if (fromProvider && (current.user.oidc?.issuer !== identity.issuer || current.user.oidc?.subject !== identity.subject)) {
      fail(`Sign in to ${oidc.name} as the account you are using Studio with now.`, 'LINK_MISMATCH', 409);
    }
    if (!fromProvider && current.user.id !== local.id) fail('Start linking again from your account page.', 'FLOW_EXPIRED', 410);
    if (local.oidc) fail('That local account is already linked. Unlink it first.', 'ALREADY_LINKED', 409);
    const holder = data.users.find(user => user.oidc && user.oidc.issuer === identity.issuer && user.oidc.subject === identity.subject);
    if (holder && holder.source !== 'oidc') fail('That identity is already linked to another Studio account.', 'IDENTITY_IN_USE', 409);
    if (holder?.disabled) fail(`That ${oidc.name} account belongs to a disabled Studio account. Ask an administrator.`, 'LINK_TARGET_DISABLED', 403);
    if (!applyProviderGroups(data, local, identity.groups ?? []).allowed) fail(`Your ${oidc.name} account isn't in a group allowed to use this Studio.`, 'GROUP_NOT_ALLOWED', 403);
    return { localUserId: local.id, identity: { issuer: identity.issuer, subject: identity.subject }, fromProvider, mergeUserId: holder?.id ?? null };
  }

  function pendingLink(current) {
    const entry = pending.get('link:' + current.session.id);
    if (!entry || entry.expiresAt <= now()) return null;
    return entry;
  }
  function linkView(current) {
    const entry = pendingLink(current);
    if (!entry) return null;
    const data = store.read();
    const local = findUser(data, entry.localUserId);
    const merge = entry.mergeUserId ? findUser(data, entry.mergeUserId) : null;
    if (!local) return null;
    return {
      local: { username: local.username, displayName: local.displayName, email: local.email ?? null },
      provider: { name: oidc.name, username: entry.providerUsername, displayName: entry.displayName, email: entry.email, emailUnverified: entry.emailUnverified },
      merge: merge ? { username: merge.username, displayName: merge.displayName, shares: Object.values(data.grants).filter(list => list.some(grant => grant.subject === 'user:' + merge.id)).length, losesAdmin: merge.role === 'admin' && local.role !== 'admin' } : null,
      fromProvider: entry.fromProvider, expiresAt: entry.expiresAt,
    };
  }

  async function confirmLink(req, res, current) {
    const key = 'link:' + current.session.id;
    const entry = pendingLink(current);
    pending.delete(key);
    if (!entry) fail('This link request expired. Start again from your account page.', 'FLOW_EXPIRED', 410);
    let oldEmail = null, oldName = null, merged = null;
    const local = await store.mutate(draft => {
      const plan = linkPlan(draft, current, entry.localUserId, { ...entry.identity, groups: entry.groups });
      if (plan.mergeUserId !== entry.mergeUserId) fail('Something changed while you were confirming. Start again.', 'FLOW_EXPIRED', 410);
      const target = findUser(draft, plan.localUserId);
      if (plan.mergeUserId) {
        merged = findUser(draft, plan.mergeUserId);
        for (const id of Object.keys(draft.grants)) {
          const list = draft.grants[id];
          const from = list.find(grant => grant.subject === 'user:' + merged.id);
          if (!from) continue;
          const to = list.find(grant => grant.subject === 'user:' + target.id);
          if (to) { if (rank(from.level) > rank(to.level)) to.level = from.level; if (from.monitoring) to.monitoring = true; if (from.logs) to.logs = true; }
          else list.push({ subject: 'user:' + target.id, level: from.level, ...(from.monitoring ? { monitoring: true } : {}), ...(from.logs ? { logs: true } : {}) });
          draft.grants[id] = list.filter(grant => grant.subject !== 'user:' + merged.id);
        }
        target.groupIds = [...new Set([...(target.groupIds ?? []), ...(merged.groupIds ?? [])])];
        if (!target.policyId && merged.policyId) target.policyId = merged.policyId;
        draft.users = draft.users.filter(user => user.id !== merged.id);
        draft.invites = draft.invites.filter(item => item.userId !== merged.id);
      }
      Object.assign(target, applyProviderGroups(draft, target, entry.groups).user, { oidc: { ...entry.identity } });
      ensureConfiguredGroups(draft, entry.groups);
      if (entry.displayName) { oldName = target.displayName; target.displayName = entry.displayName; target.displayNameFromProvider = true; }
      if (entry.email) {
        oldEmail = target.email ?? null;
        target.email = entry.email;
        target.emailFromProvider = true;
      }
      guardAdmins(draft);
      return target;
    });
    const keep = entry.fromProvider ? null : current.session.id;
    await store.sessions.remove(item => (item.userId === local.id || item.userId === merged?.id) && item.id !== keep);
    if (entry.fromProvider) {
      await createSession(req, res, local, { method: 'oidc', oidcState: entry.oidcState });
    }
    await audit('identity-linked', { userId: local.id, by: current.user.id, merged: merged?.id ?? null, emailChanged: Boolean(entry.email && entry.email !== oldEmail) }, req);
    const who = entry.providerUsername ? ` (${entry.providerUsername})` : '';
    await notifyEmailChange(local, oldEmail, 'Single sign-on linked', `Your ${oidc.name} account${who} was linked to your Studio account "${local.username}". It can now sign in to Studio as you.${merged ? ` Its separate Studio account "${merged.username}" was merged into yours.` : ''}${oldName && oldName !== local.displayName ? ` Your name in Studio changed from "${oldName}" to "${local.displayName}".` : ''} Other signed-in devices were signed out.`);
    return { ok: true };
  }

  async function backchannelLogout(body) {
    if (!oidc) fail('Single sign-on is not configured.', 'OIDC_NOT_CONFIGURED', 404);
    let claims;
    try { claims = await oidc.verifyLogoutToken(String(body?.logout_token ?? '')); }
    catch { fail('Invalid logout token.', 'INVALID_LOGOUT_TOKEN', 400); }
    const data = store.read();
    const userId = claims.subject
      ? data.users.find(item => item.oidc && item.oidc.issuer === claims.issuer && item.oidc.subject === claims.subject)?.id
      : store.sessions.all().find(item => item.method === 'oidc' && item.oidc?.sid === claims.sid)?.userId;
    const removed = await store.sessions.remove(item => item.method === 'oidc' && (claims.sid ? item.oidc?.sid === claims.sid : item.userId === userId));
    await audit('provider-logout', { userId, count: removed });
    return { ok: true };
  }

  function normalizeCandidate(value) {
    const cleaned = String(value).toLowerCase().replace(/[^a-z0-9._@-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64);
    return USERNAME.test(cleaned) ? cleaned : 'user';
  }

  function safeNext(next) {
    const value = typeof next === 'string' ? next : '/';
    if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f]/.test(value) || value.startsWith('/studio/auth/')) return '/';
    return value.slice(0, 2000);
  }

  function state(current) {
    const data = store.ready ? store.read() : null;
    return {
      ready: store.ready,
      setupRequired: data ? data.users.length === 0 && !config.adminSeed : false,
      setupInProgress: Boolean(setupClaim && setupClaim.expiresAt > now() && pending.has(setupClaim.key)),
      localSignIn: data?.settings.localSignIn ?? true,
      oidc: oidc ? { name: oidc.name } : null,
      recoveryEmail: Boolean(mailer),
      signedIn: Boolean(current),
      user: current ? { displayName: current.user.displayName, username: current.user.username, role: current.user.role } : null,
    };
  }

  return {
    config, store, initialize, close: async () => { await Promise.allSettled([...background]); return store.close(); },
    get ready() { return store.ready; },
    setupRequired: () => store.ready && store.read().users.length === 0 && !config.adminSeed,
    principal, expireSessions, requireFresh, clientIp, audit, state, safeNext, readCookie, clearSessionCookie,
    passwordStep, secondFactorStep, secondFactorPasskeyOptions, sendEmailCode, passkeyOptions, passkeyStep, signOut,
    settled: () => Promise.all([...background]),
    startSetup, resumeSetup, inviteDetails, startInvite, enrollTotpStart, enrollTotpConfirm, enrollPasskeyOptions, enrollPasskeyVerify, finishEnrollment,
    requestRecovery, recoveryDetails, finishRecovery, redeemRecovery,
    account, admin, copyGrants, forgetDashboard, audience, siteName, oidcStart, oidcNext, oidcCallback, backchannelLogout,
    dashboardLevel: (current, id) => current ? current.level(id) : 'none',
    hasOidc: Boolean(oidc), hasMail: Boolean(mailer),
  };
}

export { AuthError, DEFAULT_POLICY };
