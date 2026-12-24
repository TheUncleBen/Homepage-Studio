import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createConfigStore } from './config.mjs';
import { createBackupStore, applyPendingRestore, parseBackup, restoreBackupFiles, run, RESTORE_MARKER, MAX_BACKUP_BYTES } from './backups.mjs';
import { upgradeData } from './upgrade.mjs';
import { createDashboardRegistry } from './dashboards.mjs';
import { DASHBOARD_REGISTRY_FILE, DASHBOARD_REGISTRY_MARKER } from './dashboard-paths.mjs';
import { createAuthStore } from './auth/store.mjs';

async function deployment(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-backups-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const configRoot = path.join(root, 'config'), stateRoot = path.join(root, 'state');
  const files = {
    'config/studio-dashboards.json': '{"dashboards":[]}',
    'config/services.yaml': '- Media: []\n',
    'config/dashboards/abc/settings.yaml': 'title: Kitchen\n',
    'config/logs/homepage.log': 'log line\n',
    'state/board.json': '{"panels":[]}',
    'state/auth/auth.json': '{"users":[]}',
    'state/auth/sessions.json': '{"version":1,"sessions":[]}',
    'state/auth/recovery.json': '{}',
    'state/backups/backup-1.json': '{}',
    'state/half-written.json.tmp': 'x',
  };
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text);
  }
  return { root, configRoot, stateRoot };
}
const quiet = { log() {}, error() {} };
const gzipJson = value => zlib.gzipSync(Buffer.from(JSON.stringify(value)));

test('a backup holds both volumes except sessions, the recovery link, logs, temporary files and the backups themselves', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const made = await store.create();
  assert.match(made.name, /^studio-backup-\d{8}-\d{6}\.json\.gz$/);
  const second = await store.create();
  assert.notEqual(second.name, made.name, 'two backups in one second get different names');
  const backup = await parseBackup(await store.read(made.name));
  assert.deepEqual(backup.files.map(file => `${file.volume}/${file.path}`).sort(), [
    'config/dashboards/abc/settings.yaml', 'config/services.yaml', 'config/studio-dashboards.json',
    'state/auth/auth.json', 'state/backups/backup-1.json', 'state/board.json',
  ]);
  assert.equal((await fs.stat(path.join(store.directory, made.name))).mode & 0o777, 0o600);
  const listed = await store.list();
  assert.deepEqual(listed.map(item => item.name).sort(), [made.name, second.name].sort());
  assert.ok(listed.every(item => item.kind === 'created' && item.bytes > 0));
  await store.remove(made.name);
  assert.equal((await store.list()).length, 1);
  for (const name of ['../config/services.yaml', 'studio-backup-x.json.gz', '/etc/passwd']) await assert.rejects(store.read(name), { code: 'BACKUP_NOT_FOUND' }, name);
});

test('icons Studio downloaded stay out of backups and stay where they are in a restore, also with a backup that holds some', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const kept = path.join(stateRoot, 'icon-cache/mdi/new.svg');
  await fs.mkdir(path.dirname(kept), { recursive: true });
  await fs.writeFile(kept, 'kept');
  const named = path.join(configRoot, 'icon-cache/own.yaml');
  await fs.mkdir(path.dirname(named));
  await fs.writeFile(named, 'own');
  const store = createBackupStore({ configRoot, stateRoot });
  const made = await store.create();
  const backup = JSON.parse(zlib.gunzipSync(await store.read(made.name)));
  assert.deepEqual(backup.files.filter(file => file.path.includes('icon-cache')).map(file => `${file.volume}/${file.path}`), ['config/icon-cache/own.yaml']);
  backup.files.push({ volume: 'state', path: 'icon-cache/mdi/new.svg', data: Buffer.from('from a backup').toString('base64') }, { volume: 'state', path: 'icon-cache/mdi/more.svg', data: '' }, { volume: 'state', path: 'icon-cache', data: '' });
  const uploaded = await store.upload(gzipJson(backup));
  await store.stageRestore(uploaded.name);
  assert.equal((await applyPendingRestore({ configRoot, stateRoot, log: quiet })).restored, uploaded.name);
  assert.equal(await fs.readFile(kept, 'utf8'), 'kept');
  assert.deepEqual(await fs.readdir(path.dirname(kept)), ['new.svg']);
  assert.equal(await fs.readFile(named, 'utf8').catch(() => null), 'own');
  assert.equal(await fs.readFile(path.join(stateRoot, 'board.json'), 'utf8'), '{"panels":[]}');
});

test('a file removed while a backup is being made is left out, and any other read error still stops it', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const removed = path.join(stateRoot, 'transaction.json');
  await fs.writeFile(removed, '{}');
  const readFile = fs.readFile;
  t.mock.method(fs, 'readFile', async (file, ...rest) => {
    if (file === removed) await fs.rm(removed, { force: true });
    return readFile(file, ...rest);
  });
  const backup = await parseBackup(await store.read((await store.create()).name));
  assert.deepEqual(backup.files.map(file => `${file.volume}/${file.path}`).sort(), [
    'config/dashboards/abc/settings.yaml', 'config/services.yaml', 'config/studio-dashboards.json',
    'state/auth/auth.json', 'state/backups/backup-1.json', 'state/board.json',
  ]);
  fs.readFile.mock.mockImplementation(async () => { throw Object.assign(new Error('unreadable'), { code: 'EIO' }); });
  await assert.rejects(store.create(), { code: 'EIO' });
});

test('a backup made during a save holds every file from the same moment', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const config = createConfigStore({ configDir: configRoot, stateDir: stateRoot });
  const services = names => `- Links:\n${names.map(name => `    - ${name}:\n        href: https://${name.toLowerCase()}.example.com\n`).join('')}`;
  const first = await config.initialize();
  const saved = await config.save({ revision: first.revision, servicesYaml: services(['One']) });
  const readFile = fs.readFile, statePath = path.join(stateRoot, 'state.json');
  let interrupted = false;
  t.mock.method(fs, 'readFile', async (file, ...rest) => {
    if (file === statePath && !interrupted) {
      interrupted = true;
      await config.save({ revision: saved.revision, servicesYaml: services(['One', 'Two']) });
    }
    return readFile(file, ...rest);
  });
  const backup = await parseBackup(await store.read((await store.create()).name));
  assert.ok(interrupted);
  const text = name => Buffer.from(backup.files.find(file => `${file.volume}/${file.path}` === name).data, 'base64').toString();
  assert.deepEqual(JSON.parse(text('state/state.json')).board.panels.map(panel => panel.title), ['One', 'Two']);
  assert.equal(text('config/services.yaml'), services(['One', 'Two']));
});

test('a backup is refused rather than mixed when files never stop changing', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const readFile = fs.readFile, busy = path.join(stateRoot, 'board.json');
  let writes = 0;
  t.mock.method(fs, 'readFile', async (file, ...rest) => {
    const data = await readFile(file, ...rest);
    if (file === busy) await fs.writeFile(busy, 'x'.repeat(++writes));
    return data;
  });
  await assert.rejects(store.create(), { code: 'BACKUP_BUSY', status: 409 });
  assert.deepEqual(await store.list(), []);
});

test('a session list that sign-in set aside as damaged stays out of backups and uploads, and stays on disk', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  await fs.rm(path.join(stateRoot, 'auth/auth.json'));
  await fs.writeFile(path.join(stateRoot, 'auth/sessions.json'), JSON.stringify({ version: 1, sessions: { id: 'kept-out', userId: 'u' } }));
  const error = console.error;
  console.error = () => {};
  const auth = createAuthStore({ stateRoot });
  try { await auth.initialize(); } finally { console.error = error; }
  t.after(() => auth.close());
  const aside = (await fs.readdir(path.join(stateRoot, 'auth'))).filter(name => name.startsWith('sessions.json.damaged-'));
  assert.equal(aside.length, 1);
  const store = createBackupStore({ configRoot, stateRoot });
  const made = await store.create();
  const paths = (await parseBackup(await store.read(made.name))).files.map(file => `${file.volume}/${file.path}`);
  assert.ok(paths.includes('state/auth/auth.json'));
  assert.deepEqual(paths.filter(file => file.includes('sessions.json')), []);
  assert.doesNotMatch(zlib.gunzipSync(await store.read(made.name)).toString('utf8'), /kept-out/);
  assert.equal((await fs.readdir(path.join(stateRoot, 'auth'))).filter(name => name === aside[0]).length, 1, 'the set-aside file stays where it is');
  const holding = { format: 'homepage-studio-backup', version: 1, files: [{ volume: 'config', path: 'studio-dashboards.json', data: '' }, { volume: 'state', path: `auth/${aside[0]}`, data: '' }] };
  await assert.rejects(store.upload(gzipJson(holding)), { name: 'BackupError' });
});

const putBack = {
  'a restore with Activity on disk': ({ configRoot, stateRoot }, name) => restoreBackupFiles({ configRoot, stateRoot, name }),
  'a restore without Activity on disk': ({ configRoot, stateRoot }, name) => restoreBackupFiles({ configRoot, stateRoot, name }),
  'the roll-back of a failed upgrade': async ({ configRoot, stateRoot }) => {
    const breaks = [{ to: 1, name: 'breaks', run: async () => { throw new Error('step broke'); } }];
    await assert.rejects(upgradeData({ configRoot, stateRoot, log: quiet, migrations: breaks, target: 1 }), { code: 'UPGRADE_FAILED' });
  },
};
for (const [how, restore] of Object.entries(putBack)) {
  test(`${how} keeps a session list that sign-in set aside as damaged`, async t => {
    const roots = await deployment(t);
    const aside = path.join(roots.stateRoot, 'auth/sessions.json.damaged-1766570000000');
    await fs.writeFile(aside, '{"version":1,"sessions":{"id":"kept"}}');
    const made = await createBackupStore(roots).create();
    if (!how.includes('without')) await fs.writeFile(path.join(roots.stateRoot, 'auth/audit.jsonl'), '{"type":"line"}\n');
    await restore(roots, made.name);
    assert.equal(await fs.readFile(aside, 'utf8'), '{"version":1,"sessions":{"id":"kept"}}');
    assert.equal(await fs.readFile(path.join(roots.stateRoot, 'auth/auth.json'), 'utf8'), '{"users":[]}');
    await assert.rejects(fs.access(path.join(roots.stateRoot, 'auth/sessions.json')));
  });
}

test('every path the path table names is left out of backups, refused in uploads, and kept or removed by restores and roll-backs as the table says', async t => {
  const { STUDIO_PATHS } = await import('./backups.mjs');
  assert.ok(STUDIO_PATHS.some(entry => !entry.backup && entry.restore === 'keep') && STUDIO_PATHS.some(entry => entry.restore === 'remove') && STUDIO_PATHS.some(entry => entry.backup));
  const sample = entry => entry.prefix ? `${entry.path}walked` : entry.path;
  for (const [how, restore] of Object.entries(putBack)) {
    const roots = await deployment(t);
    for (const file of ['auth/sessions.json', 'auth/recovery.json']) await fs.rm(path.join(roots.stateRoot, file));
    const store = createBackupStore(roots);
    await store.create();
    const written = new Map();
    for (const entry of STUDIO_PATHS) {
      const file = path.join(roots[`${entry.volume}Root`], sample(entry));
      if (await fs.stat(file).then(() => true, () => false)) continue;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, `walked ${entry.path}`);
      written.set(entry, `walked ${entry.path}`);
    }
    const made = await store.create();
    const held = (await parseBackup(await store.read(made.name))).files.map(file => `${file.volume}/${file.path}`);
    for (const entry of STUDIO_PATHS) {
      assert.equal(held.includes(`${entry.volume}/${sample(entry)}`), Boolean(entry.backup), `${entry.volume}/${entry.path} in a backup`);
      const holding = { format: 'homepage-studio-backup', version: 1, files: [{ volume: 'config', path: 'studio-dashboards.json', data: '' }, { volume: entry.volume, path: sample(entry), data: '' }] };
      if (entry.backup) continue;
      if (entry.upload === 'drop') assert.deepEqual((await parseBackup(gzipJson(holding))).files.map(file => file.path), ['studio-dashboards.json'], `${entry.path} dropped from an upload`);
      else await assert.rejects(parseBackup(gzipJson(holding)), { name: 'BackupError' }, `${entry.path} refused in an upload`);
    }
    const activity = !how.includes('without');
    for (const entry of STUDIO_PATHS.filter(item => item.backup)) {
      if (activity) await fs.writeFile(path.join(roots[`${entry.volume}Root`], entry.path), `later ${entry.path}`);
      else await fs.rm(path.join(roots[`${entry.volume}Root`], entry.path));
    }
    await restore(roots, made.name);
    for (const entry of STUDIO_PATHS) {
      const file = path.join(roots[`${entry.volume}Root`], sample(entry));
      const now = await fs.readFile(file, 'utf8').catch(error => error.code === 'EISDIR' ? 'folder' : error.code);
      if (entry.backup) assert.equal(now, activity ? `later ${entry.path}` : `walked ${entry.path}`, `${how}: ${entry.path}`);
      else if (entry.restore === 'remove') assert.equal(now, 'ENOENT', `${how}: ${entry.path} removed`);
      else assert.equal(now, written.get(entry) ?? 'folder', `${how}: ${entry.path} kept`);
    }
  }
});

test('uploads and restores accept only whole Studio backups with safe paths', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const valid = { format: 'homepage-studio-backup', version: 1, files: [{ volume: 'config', path: 'studio-dashboards.json', data: '' }] };
  for (const [bad, why] of [
    [Buffer.from('not gzip'), 'not gzip'],
    [gzipJson({ ...valid, format: 'other' }), 'other format'],
    [gzipJson({ ...valid, version: 2 }), 'newer version'],
    [gzipJson({ ...valid, files: [] }), 'no dashboard list'],
    [gzipJson({ ...valid, files: [...valid.files, { volume: 'config', path: '../escape', data: '' }] }), 'parent path'],
    [gzipJson({ ...valid, files: [...valid.files, { volume: 'config', path: '/etc/passwd', data: '' }] }), 'absolute path'],
    [gzipJson({ ...valid, files: [...valid.files, { volume: 'config', path: 'a//b', data: '' }] }), 'empty segment'],
    [gzipJson({ ...valid, files: [...valid.files, { volume: 'other', path: 'x', data: '' }] }), 'unknown volume'],
    [gzipJson({ ...valid, files: [...valid.files, { volume: 'state', path: 'studio-backups/x', data: '' }] }), 'backups folder'],
    [gzipJson({ ...valid, files: [...valid.files, { volume: 'state', path: 'auth/sessions.json', data: '' }] }), 'sessions'],
    [gzipJson({ ...valid, files: [...valid.files, { volume: 'config', path: 'logs/homepage.log', data: '' }] }), 'logs'],
    [gzipJson({ ...valid, files: [...valid.files, valid.files[0]] }), 'duplicate'],
  ]) await assert.rejects(store.upload(bad), { name: 'BackupError' }, why);
  assert.deepEqual(await store.list(), [], 'nothing refused is kept');
  const uploaded = await store.upload(gzipJson(valid));
  assert.match(uploaded.name, /-uploaded\.json\.gz$/);
  assert.equal((await store.list())[0].kind, 'uploaded');
});

test('a staged restore replaces both volumes at the next start, keeps what was there, logs and backups, and signs everyone out', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const made = await store.create();
  await fs.writeFile(path.join(configRoot, 'services.yaml'), 'changed\n');
  await fs.writeFile(path.join(stateRoot, 'new.json'), '{}');
  await fs.writeFile(path.join(stateRoot, 'auth/sessions.json'), '{"version":1,"sessions":[{"id":"later"}]}');
  assert.equal(await applyPendingRestore({ configRoot, stateRoot, log: quiet }), null, 'nothing staged, nothing done');
  await store.stageRestore(made.name);
  const result = await applyPendingRestore({ configRoot, stateRoot, log: quiet });
  assert.equal(result.restored, made.name);
  assert.equal(await fs.readFile(path.join(configRoot, 'services.yaml'), 'utf8'), '- Media: []\n');
  assert.equal(await fs.readFile(path.join(configRoot, 'dashboards/abc/settings.yaml'), 'utf8'), 'title: Kitchen\n');
  await assert.rejects(fs.access(path.join(stateRoot, 'new.json')));
  await assert.rejects(fs.access(path.join(stateRoot, 'auth/sessions.json')));
  await assert.rejects(fs.access(path.join(stateRoot, RESTORE_MARKER)));
  assert.equal(await fs.readFile(path.join(configRoot, 'logs/homepage.log'), 'utf8'), 'log line\n');
  const names = (await store.list()).map(item => item.name);
  assert.ok(names.includes(made.name) && names.includes(result.before), 'both backups are kept');
  const before = await parseBackup(await store.read(result.before));
  assert.equal(Buffer.from(before.files.find(file => file.path === 'services.yaml').data, 'base64').toString(), 'changed\n');
  assert.equal(await applyPendingRestore({ configRoot, stateRoot, log: quiet }), null, 'a restore applies once');
});

test('a restore keeps Activity as it is, names who asked for it, and brings the backup\'s Activity only to a volume without one', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const lines = count => Array.from({ length: count }, (_, index) => `{"type":"line-${index}"}\n`).join('');
  const activity = path.join(stateRoot, 'auth/audit.jsonl'), rotated = path.join(stateRoot, 'auth/audit.1.jsonl');
  await fs.writeFile(rotated, 'older\n');
  await fs.writeFile(activity, lines(3));
  const made = await store.create();
  await fs.writeFile(activity, lines(5));
  const by = { id: 'u-ben', username: 'ben', ip: '192.0.2.10' };
  await store.stageRestore(made.name, by);
  const result = await applyPendingRestore({ configRoot, stateRoot, log: quiet });
  assert.deepEqual([result.restored, result.by], [made.name, by]);
  assert.equal(await fs.readFile(activity, 'utf8'), lines(5));
  assert.equal(await fs.readFile(rotated, 'utf8'), 'older\n');
  await assert.rejects(fs.access(path.join(stateRoot, 'auth/sessions.json')));
  assert.equal(await fs.readFile(path.join(stateRoot, 'auth/auth.json'), 'utf8'), '{"users":[]}');
  await fs.writeFile(activity, lines(6));
  await restoreBackupFiles({ configRoot, stateRoot, name: result.before });
  assert.equal(await fs.readFile(activity, 'utf8'), lines(6), 'putting back the state before the restore keeps Activity too');
  await fs.rm(path.join(stateRoot, 'auth'), { recursive: true });
  await store.stageRestore(made.name);
  assert.equal((await applyPendingRestore({ configRoot, stateRoot, log: quiet })).by, null);
  assert.equal(await fs.readFile(activity, 'utf8'), lines(3));
  assert.equal(await fs.readFile(rotated, 'utf8'), 'older\n');
});

test('a restore cut off and finished at the next start still says who asked for it, and a roll-back cut off says nothing', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const made = await store.create();
  const by = { id: 'u-ben', username: 'ben', ip: '192.0.2.10' };
  const notes = [];
  const rename = fs.rename;
  fs.rename = async (from, to) => { if (path.basename(to) === 'replacing.json') notes.push(await fs.readFile(from, 'utf8')); return rename(from, to); };
  await store.stageRestore(made.name, by);
  try { await restoreBackupFiles({ configRoot, stateRoot, name: (await applyPendingRestore({ configRoot, stateRoot, log: quiet })).before }); }
  finally { fs.rename = rename; }
  const [restore, rollBack] = notes;
  await fs.writeFile(path.join(store.directory, 'replacing.json'), restore);
  assert.deepEqual(await applyPendingRestore({ configRoot, stateRoot, log: quiet }), { restored: made.name, by });
  await fs.writeFile(path.join(store.directory, 'replacing.json'), rollBack);
  assert.equal(await applyPendingRestore({ configRoot, stateRoot, log: quiet }), null);
});

test('a restored archived dashboard counts its retention from the restore, also when the restore was cut off', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-backups-archive-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const roots = { configRoot: path.join(root, 'config'), stateRoot: path.join(root, 'state') };
  await fs.mkdir(roots.configRoot); await fs.mkdir(roots.stateRoot);
  const old = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  const archivedId = '11111111-1111-4111-8111-111111111111', activeId = '22222222-2222-4222-8222-222222222222';
  const list = { version: 1, revision: '00000000-0000-4000-8000-000000000001', dashboards: [
    { id: 'default', name: 'Main dashboard', slug: 'home', archived: false },
    { id: archivedId, name: 'Old garden', slug: 'garden', archived: true, archivedAt: old },
    { id: activeId, name: 'Kitchen', slug: 'kitchen', archived: false },
  ] };
  await fs.writeFile(path.join(roots.configRoot, DASHBOARD_REGISTRY_FILE), JSON.stringify(list, null, 2) + '\n');
  await fs.writeFile(path.join(roots.configRoot, DASHBOARD_REGISTRY_MARKER), '');
  const store = createBackupStore(roots);
  const made = await store.create();
  const surviving = async () => {
    const removed = [];
    const registry = createDashboardRegistry({ configRoot: roots.configRoot, prepareDashboard: async () => {}, removeDashboard: async entry => removed.push(entry.id) });
    await registry.initialize();
    const result = await registry.mutate({ action: 'expire', revision: (await registry.read()).revision });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(removed, []);
    return (await registry.read()).dashboards;
  };
  const started = Date.now();
  let note;
  const rename = fs.rename;
  fs.rename = async (from, to) => { if (path.basename(to) === 'replacing.json') note = await fs.readFile(from, 'utf8'); return rename(from, to); };
  await store.stageRestore(made.name);
  try { assert.equal((await applyPendingRestore({ ...roots, log: quiet })).restored, made.name); }
  finally { fs.rename = rename; }
  let dashboards = await surviving();
  const restoredAt = dashboards.find(entry => entry.id === archivedId).archivedAt;
  assert.ok(Date.parse(restoredAt) >= started, restoredAt);
  assert.deepEqual(dashboards.find(entry => entry.id === activeId), list.dashboards[2]);
  assert.equal(JSON.parse(note).restoredAt, restoredAt);
  await fs.rm(path.join(roots.configRoot, DASHBOARD_REGISTRY_FILE));
  await fs.writeFile(path.join(store.directory, 'replacing.json'), note);
  assert.deepEqual(await applyPendingRestore({ ...roots, log: quiet }), { restored: made.name, by: null });
  dashboards = await surviving();
  assert.equal(dashboards.find(entry => entry.id === archivedId).archivedAt, restoredAt);
  const backup = await parseBackup(await store.read(made.name));
  assert.equal(JSON.parse(Buffer.from(backup.files.find(file => file.path === DASHBOARD_REGISTRY_FILE).data, 'base64').toString()).dashboards[1].archivedAt, old, 'the backup itself is unchanged');
});

test('whether Activity on disk is kept is decided once, also when the restore is cut off or put back', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const files = [path.join(stateRoot, 'auth/audit.1.jsonl'), path.join(stateRoot, 'auth/audit.jsonl')];
  const read = () => Promise.all(files.map(file => fs.readFile(file, 'utf8').catch(error => error.code)));
  await fs.writeFile(files[0], 'older\n'); await fs.writeFile(files[1], 'newest\n');
  const made = await store.create();
  for (const file of files) await fs.rm(file);
  const failing = async (match, work) => {
    const writeFile = fs.writeFile;
    let note;
    fs.writeFile = async (file, ...rest) => {
      if (match(String(file))) { note ??= await fs.readFile(path.join(store.directory, 'replacing.json'), 'utf8'); throw Object.assign(new Error('full'), { code: 'ENOSPC' }); }
      return writeFile(file, ...rest);
    };
    try { await work(); } finally { fs.writeFile = writeFile; }
    return note;
  };
  const note = await failing(file => file === files[1], async () => {
    await store.stageRestore(made.name);
    assert.equal((await applyPendingRestore({ configRoot, stateRoot, log: quiet })).restored, null);
  });
  assert.deepEqual(await read(), ['ENOENT', 'ENOENT'], 'putting back leaves no part of the backup\'s Activity');
  await fs.writeFile(files[0], 'older\n');
  await fs.writeFile(path.join(store.directory, 'replacing.json'), note);
  assert.equal((await applyPendingRestore({ configRoot, stateRoot, log: quiet })).restored, made.name);
  assert.deepEqual(await read(), ['older\n', 'newest\n']);
  const { activity, ...older } = JSON.parse(note);
  assert.equal(activity, false);
  await fs.rm(files[1]); await fs.writeFile(files[0], 'own\n');
  await fs.writeFile(path.join(store.directory, 'replacing.json'), JSON.stringify(older));
  await applyPendingRestore({ configRoot, stateRoot, log: quiet });
  assert.deepEqual(await read(), ['own\n', 'ENOENT'], 'a note from an older image decides from the disk');
});

test('a restore cut off before it replaced anything is tried once more at the next start, and never a third time', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const made = await store.create();
  const by = { id: 'u-ben', username: 'ben', ip: '192.0.2.10' };
  const services = path.join(configRoot, 'services.yaml'), marker = path.join(stateRoot, RESTORE_MARKER);
  const readFile = fs.readFile;
  t.after(() => { fs.readFile = readFile; });
  const cutOff = () => new Promise((resolve, reject) => {
    fs.readFile = async (file, ...rest) => { if (String(file).endsWith(made.name)) { resolve(); return new Promise(() => {}); } return readFile(file, ...rest); };
    applyPendingRestore({ configRoot, stateRoot, log: quiet }).then(result => reject(new Error('not cut off: ' + JSON.stringify(result))), reject);
  }).finally(() => { fs.readFile = readFile; });
  await store.stageRestore(made.name, by);
  await fs.writeFile(services, 'changed\n');
  await cutOff();
  const result = await applyPendingRestore({ configRoot, stateRoot, log: quiet });
  assert.deepEqual([result?.restored, result?.by], [made.name, by]);
  assert.equal(await fs.readFile(services, 'utf8'), '- Media: []\n');
  await assert.rejects(fs.access(marker));
  await fs.writeFile(services, 'changed\n');
  await store.stageRestore(made.name, by);
  await cutOff(); await cutOff();
  assert.equal(await applyPendingRestore({ configRoot, stateRoot, log: quiet }), null, 'a restore that stops Studio twice is given up');
  assert.equal(await fs.readFile(services, 'utf8'), 'changed\n');
});

test('a full disk that keeps the request from being marked leaves one try, and the start goes on', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  await store.stageRestore((await store.create()).name);
  const writeFile = fs.writeFile, errors = [];
  fs.writeFile = async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };
  try { assert.equal(await applyPendingRestore({ configRoot, stateRoot, log: { log() {}, error: message => errors.push(message) } }), null); }
  finally { fs.writeFile = writeFile; }
  assert.match(errors[0], /couldn't be saved first/);
  await assert.rejects(fs.access(path.join(stateRoot, RESTORE_MARKER)));
});

test('a restore that cannot be written puts back a volume that has no dashboard list', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const made = await store.create();
  await fs.rm(path.join(configRoot, 'studio-dashboards.json'));
  await fs.writeFile(path.join(configRoot, 'services.yaml'), 'plain folder\n');
  await store.stageRestore(made.name);
  const writeFile = fs.writeFile;
  let failed = false;
  fs.writeFile = async (file, ...rest) => { if (!failed && String(file).endsWith('board.json')) { failed = true; throw Object.assign(new Error('full'), { code: 'ENOSPC' }); } return writeFile(file, ...rest); };
  let result;
  try { result = await applyPendingRestore({ configRoot, stateRoot, log: quiet }); }
  finally { fs.writeFile = writeFile; }
  assert.equal(result.restored, null);
  assert.equal(await fs.readFile(path.join(configRoot, 'services.yaml'), 'utf8'), 'plain folder\n');
  await assert.rejects(fs.access(path.join(configRoot, 'studio-dashboards.json')));
  await assert.rejects(fs.access(path.join(stateRoot, RESTORE_MARKER)));
  await assert.rejects(store.stageRestore(result.before), { code: 'INVALID_BACKUP' });
});

test('a staged restore of a missing or damaged backup changes nothing', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  await fs.writeFile(path.join(stateRoot, RESTORE_MARKER), JSON.stringify({ name: 'studio-backup-20260101-000000.json.gz' }));
  const errors = [];
  assert.equal(await applyPendingRestore({ configRoot, stateRoot, log: { log() {}, error: message => errors.push(message) } }), null);
  assert.match(errors[0], /was not restored/);
  assert.equal(await fs.readFile(path.join(configRoot, 'services.yaml'), 'utf8'), '- Media: []\n');
  await assert.rejects(fs.access(path.join(stateRoot, RESTORE_MARKER)), 'the marker is cleared so the next start is normal');
});

test('restored files are always Studio\'s own to read and write, whatever mode the backup recorded', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const data = text => Buffer.from(text).toString('base64');
  const uploaded = await store.upload(gzipJson({ format: 'homepage-studio-backup', version: 1, files: [
    { volume: 'config', path: 'studio-dashboards.json', mode: 0o777, data: data('{"dashboards":[]}') },
    { volume: 'config', path: 'services.yaml', mode: 0, data: data('restored\n') },
  ] }));
  await store.stageRestore(uploaded.name);
  assert.equal((await applyPendingRestore({ configRoot, stateRoot, log: quiet })).restored, uploaded.name);
  for (const file of ['studio-dashboards.json', 'services.yaml']) assert.equal((await fs.stat(path.join(configRoot, file))).mode & 0o777, 0o600, file);
  assert.equal(await fs.readFile(path.join(configRoot, 'services.yaml'), 'utf8'), 'restored\n');
});

test('files too large for a backup in the app are refused before anything is written, and then a restore changes nothing', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const store = createBackupStore({ configRoot, stateRoot });
  const small = await store.create();
  await store.stageRestore(small.name);
  await fs.writeFile(path.join(configRoot, 'services.yaml'), 'changed\n');
  const large = path.join(configRoot, 'large.bin');
  await fs.writeFile(large, '');
  await fs.truncate(large, MAX_BACKUP_BYTES + 1);
  await assert.rejects(store.create(), { code: 'BACKUP_TOO_LARGE', status: 413 });
  assert.deepEqual((await store.list()).map(item => item.name), [small.name], 'nothing half made is kept');
  const errors = [];
  assert.equal(await applyPendingRestore({ configRoot, stateRoot, log: { log() {}, error: message => errors.push(message) } }), null);
  assert.match(errors[0], /couldn't be saved first/);
  assert.equal(await fs.readFile(path.join(configRoot, 'services.yaml'), 'utf8'), 'changed\n', 'what is there now is left as it is');
  await fs.access(large);
});

test('the command line lists, creates and stages a restore', async t => {
  const { configRoot, stateRoot } = await deployment(t);
  const env = { HOMEPAGE_CONFIG_DIR: configRoot, STUDIO_STATE_DIR: stateRoot };
  const lines = [];
  const out = { log: line => lines.push(line), error: line => lines.push(line) };
  await run(['list'], env, out);
  assert.match(lines.pop(), /No backups yet/);
  await run(['create'], env, out);
  const name = /Created (\S+)/.exec(lines.pop())[1];
  await run(['restore', name], env, out);
  assert.match(lines.pop(), /will be restored when Studio next starts/);
  assert.equal(JSON.parse(await fs.readFile(path.join(stateRoot, RESTORE_MARKER), 'utf8')).name, name);
});

test('a start first finishes a restore that was cut off', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-backups-order-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const roots = { configRoot: path.join(root, 'config'), stateRoot: path.join(root, 'state') };
  await fs.mkdir(roots.configRoot); await fs.mkdir(roots.stateRoot);
  const store = createBackupStore(roots);
  await fs.writeFile(path.join(roots.configRoot, 'studio-dashboards.json'), '{"version":1}');
  await fs.writeFile(path.join(roots.configRoot, 'services.yaml'), 'being restored\n');
  const { name } = await store.create();
  for (const file of await fs.readdir(roots.configRoot)) await fs.rm(path.join(roots.configRoot, file));
  const note = path.join(store.directory, 'replacing.json');
  await fs.writeFile(note, JSON.stringify({ name }));
  assert.equal(await applyPendingRestore({ ...roots, log: { log() {}, error() {} } }), null);
  assert.equal(await fs.readFile(path.join(roots.configRoot, 'services.yaml'), 'utf8'), 'being restored\n');
  await assert.rejects(fs.access(note), { code: 'ENOENT' });
});
