import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAuthStore, MAX_SESSIONS } from './store.mjs';

async function setup(t, { sessions } = {}) {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-auth-store-'));
  const folder = path.join(stateRoot, 'auth');
  if (sessions) {
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'sessions.json'), JSON.stringify({ version: 1, sessions }));
  }
  const store = createAuthStore({ stateRoot });
  await store.initialize();
  t.after(async () => { await store.close(); await fs.rm(stateRoot, { recursive: true, force: true }); });
  const saved = async () => JSON.parse(await fs.readFile(path.join(folder, 'sessions.json'), 'utf8')).sessions;
  return { store, folder, saved };
}

test('sign-in files are replaced whole, so a reader that has one open keeps a complete copy', async t => {
  const { store, folder } = await setup(t);
  await store.sessions.put({ id: 'first', userId: 'u', lastSeenAt: 1 });
  for (const [name, change] of [
    ['auth.json', () => store.mutate(data => { data.settings.deploymentName = 'Changed'; })],
    ['sessions.json', () => store.sessions.put({ id: 'second', userId: 'u', lastSeenAt: 2 })],
  ]) {
    const file = path.join(folder, name);
    const before = await fs.readFile(file, 'utf8');
    const reader = await fs.open(file, 'r');
    try {
      await change();
      assert.equal(await reader.readFile('utf8'), before, name);
    } finally { await reader.close(); }
    assert.notEqual(await fs.readFile(file, 'utf8'), before, name);
  }
  assert.deepEqual((await fs.readdir(folder)).filter(name => name.endsWith('.tmp')), []);
});

test('changing what a read returned does not change the stored sign-in data', async t => {
  const { store } = await setup(t);
  const data = store.read();
  data.settings.localSignIn = false;
  data.users.push({ id: 'intruder' });
  assert.equal(store.read().settings.localSignIn, true);
  assert.deepEqual(store.read().users, []);
});

test('sessions are on disk once created or removed, while last-seen updates wait for the minute flush', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, saved } = await setup(t);
  await store.sessions.put({ id: 'a', userId: 'u', lastSeenAt: 1 });
  await store.sessions.put({ id: 'b', userId: 'u', lastSeenAt: 1 });
  assert.deepEqual((await saved()).map(item => item.id), ['a', 'b']);
  await store.sessions.remove(item => item.id === 'b');
  assert.deepEqual((await saved()).map(item => item.id), ['a']);

  const queued = () => store.sessions.remove(() => false);
  store.sessions.touch('a', { lastSeenAt: 2 });
  assert.equal(store.sessions.get('a').lastSeenAt, 2);
  t.mock.timers.tick(59999);
  await queued();
  assert.equal((await saved())[0].lastSeenAt, 1);
  t.mock.timers.tick(1);
  await queued();
  assert.equal((await saved())[0].lastSeenAt, 2);

  store.sessions.touch('a', { lastSeenAt: 3 });
  await store.close();
  assert.equal((await saved())[0].lastSeenAt, 3);
});

test('when the session list is full, a new sign-in replaces the session unused for longest', async t => {
  const sessions = Array.from({ length: MAX_SESSIONS }, (_, index) => ({ id: 's' + index, userId: 'u', lastSeenAt: 1000 + index }));
  sessions[1234].lastSeenAt = 1;
  const { store } = await setup(t, { sessions });
  await store.sessions.put({ id: 'new', userId: 'u', lastSeenAt: 9999 });
  assert.equal(store.sessions.all().length, MAX_SESSIONS);
  assert.ok(store.sessions.get('new'));
  assert.equal(store.sessions.get('s1234'), null);
  assert.ok(store.sessions.get('s0'));
});

test('every audit event is printed as one studio-auth line for log tools', async t => {
  const { store } = await setup(t);
  const log = t.mock.method(console, 'log', () => {});
  await store.audit({ type: 'sign-in-failed', username: 'a\nb', ip: '198.51.100.7' });
  assert.equal(log.mock.callCount(), 1);
  const [prefix, line] = log.mock.calls[0].arguments;
  assert.equal(prefix, 'studio-auth');
  assert.doesNotMatch(line, /\n/);
  const { at, ...event } = JSON.parse(line);
  assert.ok(Date.parse(at));
  assert.deepEqual(event, { type: 'sign-in-failed', username: 'a\nb', ip: '198.51.100.7' });
});

test('a damaged session list is set aside and sign-in starts with no sessions, keeping the accounts', async t => {
  for (const damaged of ['{{', JSON.stringify({ version: 2, sessions: [] }), JSON.stringify({ version: 1, sessions: {} }), ...[[null], ['x'], [7], [{}], [{ id: 'kept', userId: 'u' }, null]].map(sessions => JSON.stringify({ version: 1, sessions }))]) {
    const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-auth-store-'));
    t.after(() => fs.rm(stateRoot, { recursive: true, force: true }));
    const folder = path.join(stateRoot, 'auth');
    const first = createAuthStore({ stateRoot });
    await first.initialize();
    await first.mutate(data => { data.settings.deploymentName = 'Kept'; });
    await first.close();
    const accounts = await fs.readFile(path.join(folder, 'auth.json'), 'utf8');
    await fs.writeFile(path.join(folder, 'sessions.json'), damaged);
    const store = createAuthStore({ stateRoot });
    t.after(() => store.close());
    await store.initialize();
    assert.equal(store.ready, true, damaged);
    assert.deepEqual(store.sessions.all(), [], damaged);
    assert.equal(store.read().settings.deploymentName, 'Kept', damaged);
    assert.equal(await fs.readFile(path.join(folder, 'auth.json'), 'utf8'), accounts, damaged);
    const aside = (await fs.readdir(folder)).filter(name => name.startsWith('sessions.json.damaged-'));
    assert.equal(aside.length, 1, damaged);
    assert.equal(await fs.readFile(path.join(folder, aside[0]), 'utf8'), damaged);
    await store.sessions.put({ id: 'new', userId: 'u', lastSeenAt: 1 });
    assert.deepEqual(store.sessions.all().map(session => session.id), ['new']);
  }
});
