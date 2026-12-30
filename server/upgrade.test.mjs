import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { upgradeData, dropUnfinishedUpgrade, readDataVersion, confirmDataVersion, CONFIRM_AFTER_MS, DATA_VERSION, DATA_MARKER, MIGRATIONS, UpgradeError } from './upgrade.mjs';
import { createBackupStore, parseBackup, applyPendingRestore, finishInterruptedRestore, RESTORE_MARKER } from './backups.mjs';

const quiet = { log() {}, error() {} };
async function roots() {
  const base = await fs.mkdtemp(join(os.tmpdir(), 'studio-upgrade-'));
  const configRoot = join(base, 'config'), stateRoot = join(base, 'state');
  await fs.mkdir(configRoot); await fs.mkdir(stateRoot);
  return { configRoot, stateRoot };
}
async function legacy() {
  const r = await roots();
  await fs.writeFile(join(r.configRoot, 'studio-dashboards.json'), '{"version":1}');
  await fs.writeFile(join(r.configRoot, 'services.yaml'), '- Group: []\n');
  await fs.writeFile(join(r.stateRoot, 'state.json'), '{"version":2}');
  return r;
}

test('a new deployment is stamped with the current version and gets no backup', async () => {
  const r = await roots();
  const result = await upgradeData({ ...r, buildRevision: 'abc', log: quiet });
  assert.equal(result.fresh, true);
  assert.equal((await readDataVersion(r.stateRoot)).version, DATA_VERSION);
  assert.deepEqual(await createBackupStore(r).list(), []);
});

test('data from before versioning is backed up, migrated in order and stamped', async () => {
  const r = await legacy();
  const ran = [];
  const migrations = [
    { to: 2, name: 'second', run: async () => ran.push(2) },
    { to: 1, name: 'first', run: async ({ configRoot }) => { ran.push(1); await fs.writeFile(join(configRoot, 'services.yaml'), 'migrated\n'); } },
  ];
  const result = await upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations, target: 2 });
  assert.deepEqual(ran, [1, 2]);
  assert.equal(result.from, 0);
  assert.equal((await readDataVersion(r.stateRoot)).version, 2);
  const backups = await createBackupStore(r).list();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].kind, 'before-upgrade');
  assert.equal(await fs.readFile(join(r.configRoot, 'services.yaml'), 'utf8'), 'migrated\n');
  await upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations, target: 2 });
  assert.deepEqual(ran, [1, 2]);
  assert.equal((await createBackupStore(r).list()).length, 1);
});

test('a failed migration puts the data back exactly and leaves the old version', async () => {
  const r = await legacy();
  const migrations = [{ to: 1, name: 'breaks', run: async ({ configRoot }) => { await fs.writeFile(join(configRoot, 'services.yaml'), 'half-done\n'); throw new Error('boom'); } }];
  await assert.rejects(upgradeData({ ...r, log: quiet, migrations, target: 1 }), e => e instanceof UpgradeError && e.code === 'UPGRADE_FAILED');
  assert.equal(await fs.readFile(join(r.configRoot, 'services.yaml'), 'utf8'), '- Group: []\n');
  assert.equal(await readDataVersion(r.stateRoot), null);
});

test('the before-upgrade backup of a folder without a dashboard list is put back after a failed step and after a Swarm rollback', async () => {
  const bare = async () => { const r = await roots(); await fs.writeFile(join(r.configRoot, 'services.yaml'), '- Group: []\n'); return r; };
  const failed = await bare();
  const breaks = [{ to: 1, name: 'breaks', run: async ({ configRoot }) => { await fs.writeFile(join(configRoot, 'services.yaml'), 'half-done\n'); throw new Error('boom'); } }];
  await assert.rejects(upgradeData({ ...failed, log: quiet, migrations: breaks, target: 1 }), e => e instanceof UpgradeError && e.code === 'UPGRADE_FAILED');
  assert.equal(await fs.readFile(join(failed.configRoot, 'services.yaml'), 'utf8'), '- Group: []\n');
  assert.equal(await readDataVersion(failed.stateRoot), null);
  const rolled = await bare();
  const one = { to: 1, name: 'one', run: async () => {} };
  await upgradeData({ ...rolled, log: quiet, migrations: [one, { to: 2, name: 'two', run: async ({ configRoot }) => fs.writeFile(join(configRoot, 'services.yaml'), 'v2\n') }], target: 2 });
  assert.equal((await readDataVersion(rolled.stateRoot)).confirmed, false);
  const back = await upgradeData({ ...rolled, log: quiet, migrations: [one], target: 1 });
  assert.equal(back.to, 1);
  assert.equal(await fs.readFile(join(rolled.configRoot, 'services.yaml'), 'utf8'), '- Group: []\n');
});

test('data from a newer Studio is refused and left untouched', async () => {
  const r = await legacy();
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: DATA_VERSION + 5 }));
  await assert.rejects(upgradeData({ ...r, log: quiet }), e => e.code === 'DATA_TOO_NEW');
  assert.equal(JSON.parse(await fs.readFile(join(r.stateRoot, DATA_MARKER), 'utf8')).version, DATA_VERSION + 5);
});

test('a damaged version record stops the start instead of guessing', async () => {
  const r = await legacy();
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), 'not json');
  await assert.rejects(upgradeData({ ...r, log: quiet }), e => e.code === 'DATA_VERSION_INVALID');
});

test('only the newest three upgrade backups are kept', async () => {
  const r = await legacy();
  const store = createBackupStore(r);
  for (let target = 1; target <= 5; target++) {
    await upgradeData({ ...r, log: quiet, migrations: [{ to: target, name: 'step', run: async () => {} }], target });
    await new Promise(resolve => setTimeout(resolve, 1050));
  }
  const kept = (await store.list()).filter(item => item.kind === 'before-upgrade');
  assert.equal(kept.length, 3);
});

const walkFiles = ['services.yaml', 'widgets.yaml'];
async function walkVolume() {
  const r = await legacy();
  await fs.writeFile(join(r.configRoot, 'widgets.yaml'), '- original: true\n');
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: 1, build: 'old' }));
  return r;
}
const contents = async r => Promise.all(walkFiles.map(file => fs.readFile(join(r.configRoot, file), 'utf8')));
const original = ['- Group: []\n', '- original: true\n'];
function walkSteps(cut) {
  let at = 0;
  const point = () => (at++ === cut ? new Promise(() => {}) : null);
  const step = to => async ({ configRoot }) => {
    for (const file of walkFiles) {
      const stop = point(); if (stop) { walkSteps.cut?.(); return stop; }
      await fs.writeFile(join(configRoot, file), `v${to} ${file}\n`);
    }
    const stop = point(); if (stop) { walkSteps.cut?.(); return stop; }
  };
  return [{ to: 2, name: 'two', run: step(2) }, { to: 3, name: 'three', run: step(3) }];
}
const KILL_POINTS = 6;
async function cutOffAt(r, cut, buildRevision = 'new') {
  await new Promise((resolve, reject) => {
    walkSteps.cut = resolve;
    upgradeData({ ...r, buildRevision, log: quiet, migrations: walkSteps(cut), target: 3 }).then(() => reject(new Error(`kill point ${cut} was never reached`)), reject);
  });
  walkSteps.cut = null;
}
const beforeUpgrade = async r => (await createBackupStore(r).list()).filter(item => item.kind === 'before-upgrade');

test('an upgrade cut off at any point leaves one before-upgrade backup, and every later start finds the data from before it', async t => {
  for (let cut = 0; cut < KILL_POINTS; cut++) {
    await t.test(`cut off at point ${cut}`, async () => {
      const retried = await walkVolume();
      await cutOffAt(retried, cut);
      await upgradeData({ ...retried, buildRevision: 'new', log: quiet, migrations: walkSteps(-1), target: 3 });
      assert.deepEqual(await contents(retried), ['v3 services.yaml\n', 'v3 widgets.yaml\n'], 'the same image finishes the upgrade');
      assert.equal((await beforeUpgrade(retried)).length, 1, 'one upgrade owns one backup');
      await upgradeData({ ...retried, buildRevision: 'old', log: quiet, migrations: [], target: 1 });
      assert.deepEqual(await contents(retried), original, 'a roll-back after the finished retry');

      const failed = await walkVolume();
      await cutOffAt(failed, cut);
      const breaks = [{ to: 2, name: 'breaks', run: async () => { throw new Error('boom'); } }];
      await assert.rejects(upgradeData({ ...failed, buildRevision: 'new', log: quiet, migrations: breaks, target: 3 }), e => e.code === 'UPGRADE_FAILED');
      assert.deepEqual(await contents(failed), original, 'a retry whose step fails');
      assert.equal((await readDataVersion(failed.stateRoot)).upgrade, undefined);

      const older = await walkVolume();
      await cutOffAt(older, cut);
      await upgradeData({ ...older, buildRevision: 'old', log: quiet, migrations: [], target: 1 });
      assert.deepEqual(await contents(older), original, 'an older image started right after the cut-off');
      assert.equal((await readDataVersion(older.stateRoot)).upgrade, undefined);

      const between = await walkVolume();
      await cutOffAt(between, cut);
      await upgradeData({ ...between, buildRevision: 'one-step', log: quiet, migrations: walkSteps(-1).slice(0, 1), target: 2 });
      assert.deepEqual(await contents(between), ['v2 services.yaml\n', 'v2 widgets.yaml\n'], 'an image that knows only the first step starts from the data before the cut-off');
    });
  }
});

test('work done under an image that does not know the upgrade record survives a later roll-back', async () => {
  const r = await walkVolume();
  await cutOffAt(r, 3);
  const record = await readDataVersion(r.stateRoot);
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ ...record, build: 'released-older' }));
  await fs.writeFile(join(r.configRoot, 'bookmarks.yaml'), 'older work\n');
  await new Promise(resolve => setTimeout(resolve, 1050));
  await upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations: walkSteps(-1), target: 3 });
  await upgradeData({ ...r, buildRevision: 'released-older', log: quiet, migrations: walkSteps(-1).slice(0, 1), target: 2 });
  assert.equal(await fs.readFile(join(r.configRoot, 'bookmarks.yaml'), 'utf8'), 'older work\n');
});

test('cut-offs and failed retries never leave more than three before-upgrade backups', async () => {
  const r = await walkVolume();
  for (const cut of [0, 2, 4, 5, 1]) { await cutOffAt(r, cut); await new Promise(resolve => setTimeout(resolve, 1050)); }
  assert.equal((await beforeUpgrade(r)).length, 1);
  await upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations: walkSteps(-1), target: 3 });
  await confirmDataVersion(r.stateRoot);
  for (let target = 4; target <= 7; target++) {
    await new Promise(resolve => setTimeout(resolve, 1050));
    await upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations: [{ to: target, name: 'step', run: async () => {} }], target });
  }
  assert.equal((await beforeUpgrade(r)).length, 3);
});

async function cutOffLegacy(r, buildRevision, to = 1) {
  await new Promise((resolve, reject) => {
    const steps = [{ to, name: 'one', run: async ({ configRoot }) => { await fs.writeFile(join(configRoot, 'services.yaml'), 'half\n'); resolve(); return new Promise(() => {}); } }];
    upgradeData({ ...r, buildRevision, log: quiet, migrations: steps, target: to }).catch(reject);
  });
  await new Promise(resolve => setTimeout(resolve, 1050));
}

test('work done after a cut-off under an image that does not read the version record is kept as a before-restore backup', async t => {
  for (const [name, build, versioned] of [['an image from before versioning', 'new', false], ['builds without a build revision', undefined, true]]) {
    await t.test(name, async () => {
      const r = await legacy();
      if (versioned) await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: 1, build: 'unreleased' }));
      const to = versioned ? 2 : 1;
      await cutOffLegacy(r, build, to);
      await fs.writeFile(join(r.configRoot, 'bookmarks.yaml'), 'work done meanwhile\n');
      const logged = [];
      await upgradeData({ ...r, buildRevision: build, log: { log: line => logged.push(line), error() {} }, migrations: [{ to, name: 'one', run: async () => {} }], target: to });
      assert.equal(await fs.readFile(join(r.configRoot, 'services.yaml'), 'utf8'), '- Group: []\n');
      const store = createBackupStore(r);
      const kept = (await store.list()).filter(item => item.kind === 'before-restore');
      assert.equal(kept.length, 1);
      const files = (await parseBackup(await store.read(kept[0].name))).files;
      assert.equal(Buffer.from(files.find(file => file.path === 'bookmarks.yaml').data, 'base64').toString(), 'work done meanwhile\n');
      assert.ok(logged.some(line => line.includes(kept[0].name)));
    });
  }
});

test('the kept before-restore backup brings the work back when it is restored under the new image', async () => {
  const r = await legacy();
  await cutOffLegacy(r, 'new');
  await fs.writeFile(join(r.configRoot, 'bookmarks.yaml'), 'work done meanwhile\n');
  const migrations = [{ to: 1, name: 'one', run: async () => {} }];
  await upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations, target: 1 });
  const store = createBackupStore(r);
  const [kept] = (await store.list()).filter(item => item.kind === 'before-restore');
  await fs.writeFile(join(r.stateRoot, RESTORE_MARKER), JSON.stringify({ name: kept.name }));
  await applyPendingRestore({ ...r, buildRevision: 'new', log: quiet });
  await upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations, target: 1 });
  assert.equal(await fs.readFile(join(r.configRoot, 'bookmarks.yaml'), 'utf8'), 'work done meanwhile\n');
  const record = await readDataVersion(r.stateRoot);
  assert.equal(record.version, 1);
  assert.equal(record.upgrade, undefined);
});

test('a restored cut-off record is dropped only for steps this image runs, and restarts from the version before that upgrade', async () => {
  const r = await legacy();
  const store = createBackupStore(r);
  const { name } = await store.create('before-upgrade');
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: 1, build: 'new', upgrade: { backup: name, build: 'new' } }));
  assert.equal(await dropUnfinishedUpgrade(r), true);
  const record = await readDataVersion(r.stateRoot);
  assert.equal(record.version, 0);
  assert.equal(record.upgrade, undefined);
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: DATA_VERSION, build: 'newer', upgrade: { backup: name, build: 'newer' } }));
  assert.equal(await dropUnfinishedUpgrade(r), false);
  assert.ok((await readDataVersion(r.stateRoot)).upgrade);
});

test('a restored cut-off record whose backup cannot be read is still dropped, and says so in the log', async t => {
  const r = await legacy();
  const errors = [];
  t.mock.method(console, 'error', line => errors.push(line));
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: 1, build: 'new', upgrade: { backup: 'gone.tar.gz', build: 'new' } }));
  assert.equal(await dropUnfinishedUpgrade(r), true);
  const record = await readDataVersion(r.stateRoot);
  assert.equal(record.version, 1);
  assert.equal(record.upgrade, undefined);
  assert.deepEqual(errors, ["studio-upgrade: the before-upgrade backup gone.tar.gz can't be read, so the upgrade steps start again from version 1."]);
});

test('a cut-off is not undone when what is there cannot be saved first', async () => {
  const r = await legacy();
  await cutOffLegacy(r, 'new');
  await fs.writeFile(join(r.configRoot, 'bookmarks.yaml'), 'work done meanwhile\n');
  const write = fs.writeFile;
  fs.writeFile = async (path, ...rest) => {
    if (String(path).includes('before-restore')) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    return write(path, ...rest);
  };
  try {
    await assert.rejects(upgradeData({ ...r, buildRevision: 'new', log: quiet, migrations: [{ to: 1, name: 'one', run: async () => {} }], target: 1 }), e => e.code === 'UPGRADE_BACKUP_FAILED');
  } finally { fs.writeFile = write; }
  assert.equal(await fs.readFile(join(r.configRoot, 'services.yaml'), 'utf8'), 'half\n');
  assert.equal(await fs.readFile(join(r.configRoot, 'bookmarks.yaml'), 'utf8'), 'work done meanwhile\n');
  assert.ok((await readDataVersion(r.stateRoot)).upgrade);
});

test('a versioned cut-off undone by a built image makes no before-restore backup', async () => {
  const r = await walkVolume();
  await cutOffAt(r, 1);
  await upgradeData({ ...r, buildRevision: 'old', log: quiet, migrations: [], target: 1 });
  assert.deepEqual((await createBackupStore(r).list()).filter(item => item.kind === 'before-restore'), []);
});

test('a cut-off upgrade whose backup cannot be read says so in the log', async () => {
  const r = await walkVolume();
  await cutOffAt(r, 1);
  const store = createBackupStore(r);
  for (const item of await beforeUpgrade(r)) await store.remove(item.name);
  const errors = [];
  await upgradeData({ ...r, buildRevision: 'old', log: { log() {}, error: line => errors.push(line) }, migrations: [], target: 1 });
  assert.match(errors.join('\n'), /an upgrade was cut off and its backup .* can't be read/);
});

test('cut-offs undone by an older image never leave more than three before-upgrade backups', async () => {
  const r = await walkVolume();
  for (let round = 0; round < 5; round++) {
    await cutOffAt(r, 1);
    await upgradeData({ ...r, buildRevision: 'old', log: quiet, migrations: [], target: 1 });
    await new Promise(resolve => setTimeout(resolve, 1050));
  }
  assert.ok((await beforeUpgrade(r)).length <= 3);
});

test('a step that keeps failing leaves at most three upgrade backups', async () => {
  const r = await legacy();
  const migrations = [{ to: 1, name: 'breaks', run: async () => { throw new Error('boom'); } }];
  for (let i = 0; i < 5; i++) {
    await assert.rejects(upgradeData({ ...r, log: quiet, migrations, target: 1 }), e => e.code === 'UPGRADE_FAILED');
    await new Promise(resolve => setTimeout(resolve, 1050));
  }
  assert.equal((await createBackupStore(r).list()).filter(item => item.kind === 'before-upgrade').length, 3);
});

test('a rollback cut off half-way is finished at the next start, never taken for a new deployment', async () => {
  const r = await legacy();
  const store = createBackupStore(r);
  const { name } = await store.create('before-upgrade');
  await fs.writeFile(join(store.directory, 'replacing.json'), JSON.stringify({ name }));
  for (const file of ['studio-dashboards.json', 'services.yaml']) await fs.rm(join(r.configRoot, file));
  await fs.rm(join(r.stateRoot, 'state.json'));
  await finishInterruptedRestore({ ...r, log: quiet });
  assert.equal(await fs.readFile(join(r.configRoot, 'services.yaml'), 'utf8'), '- Group: []\n');
  await assert.rejects(fs.access(join(store.directory, 'replacing.json')));
  const result = await upgradeData({ ...r, log: quiet, migrations: [{ to: 1, name: 'n', run: async () => {} }], target: 1 });
  assert.notEqual(result.fresh, true);
});

test('an unconfirmed upgrade rolled back by Swarm is put back by the older image; a confirmed one is refused', async () => {
  const r = await legacy();
  await upgradeData({ ...r, log: quiet, migrations: [{ to: 1, name: 'one', run: async () => {} }], target: 1 });
  await confirmDataVersion(r.stateRoot);
  await upgradeData({ ...r, log: quiet, migrations: [{ to: 2, name: 'two', run: async ({ configRoot }) => fs.writeFile(join(configRoot, 'services.yaml'), 'v2\n') }], target: 2 });
  assert.equal((await readDataVersion(r.stateRoot)).confirmed, false);
  const back = await upgradeData({ ...r, log: quiet, migrations: [{ to: 1, name: 'one', run: async () => {} }], target: 1 });
  assert.equal(back.to, 1);
  assert.equal(await fs.readFile(join(r.configRoot, 'services.yaml'), 'utf8'), '- Group: []\n');
  await upgradeData({ ...r, log: quiet, migrations: [{ to: 2, name: 'two', run: async () => {} }], target: 2 });
  assert.equal(await confirmDataVersion(r.stateRoot), true);
  await assert.rejects(upgradeData({ ...r, log: quiet, target: 1 }), e => e.code === 'DATA_TOO_NEW');
});

test('a backup whose data version is unreadable is refused before it is staged', async () => {
  const r = await legacy();
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: '1' }));
  const store = createBackupStore(r);
  const { name } = await store.create();
  await assert.rejects(store.stageRestore(name), /data version is unreadable/);
});

test('a backup of newer data is refused when uploaded, staged or applied, and nothing is replaced', async () => {
  const r = await legacy();
  const store = createBackupStore(r);
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: DATA_VERSION + 1 }));
  const { name } = await store.create();
  await fs.writeFile(join(r.stateRoot, DATA_MARKER), JSON.stringify({ version: DATA_VERSION }));
  await fs.writeFile(join(r.configRoot, 'services.yaml'), 'current\n');
  await fs.writeFile(join(r.stateRoot, RESTORE_MARKER), JSON.stringify({ name }));
  const errors = [];
  assert.equal(await applyPendingRestore({ ...r, log: { log() {}, error: message => errors.push(message) } }), null);
  assert.match(errors[0], /was not restored: This backup was made by a newer version of Studio/);
  assert.equal(await fs.readFile(join(r.configRoot, 'services.yaml'), 'utf8'), 'current\n');
  assert.equal((await readDataVersion(r.stateRoot)).version, DATA_VERSION);
  await assert.rejects(store.stageRestore(name), { code: 'BACKUP_VERSION' });
  await assert.rejects(store.upload(await store.read(name)), { code: 'BACKUP_VERSION' });
  assert.deepEqual((await store.list()).map(item => item.name), [name], 'the refused upload is not kept');
});

test('every migration gives the same files when it is cut off and run again, and uses no network or renderer', async t => {
  const oldState = { version: 2, infoWidgets: [], serviceWidgets: [], bookmarks: [], board: { version: 3, columns: 24, pages: [{ id: 'home', name: 'Home' }], stacks: [], looks: [{ id: 'mine', name: 'Mine', look: { layout: 'hero' } }], panels: [{ id: 'w', kind: 'serviceWidget', title: 'W', rect: { x: 0, y: 0, w: 6, h: 4 }, look: { fill: 'tint' } }] } };
  const settings = '{ title: Home, studioTheme: { card: { layout: quiet } } }\n';
  const library = JSON.stringify({ version: 1, entries: [{ id: 'a', name: 'L', kind: 'look', look: { layout: 'quiet' } }] });
  const volumes = async () => {
    const r = await roots();
    for (const child of ['', 'dashboards/0c7ad1f0-0000-4000-8000-000000000001']) {
      const config = join(r.configRoot, child), state = join(r.stateRoot, child);
      await fs.mkdir(config, { recursive: true }); await fs.mkdir(join(state, 'backups'), { recursive: true });
      await fs.writeFile(join(config, 'settings.yaml'), settings);
      await fs.writeFile(join(config, 'services.yaml'), '[ { Lab: [ { App: { href: "http://app.example.test" } } ] } ]\n');
      await fs.writeFile(join(state, 'state.json'), JSON.stringify(oldState));
      await fs.writeFile(join(state, 'studio-library.json'), library);
      await fs.writeFile(join(state, 'backups', 'backup-1.json'), JSON.stringify({ version: 1, before: { 'settings.yaml': settings, 'state.json': JSON.stringify(oldState) } }));
    }
    await fs.writeFile(join(r.stateRoot, 'studio-shared-library.json'), library);
    return r;
  };
  const contents = async r => {
    const out = {};
    for (const [volume, root] of Object.entries(r)) {
      for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || entry.name.endsWith('.tmp')) continue;
        const file = join(entry.parentPath, entry.name);
        out[volume + file.slice(root.length)] = await fs.readFile(file, 'utf8');
      }
    }
    return out;
  };
  const outside = [];
  const refuse = name => () => { outside.push(name); throw new Error(name + ' is not available to a migration'); };
  t.mock.method(globalThis, 'fetch', refuse('fetch'));
  t.mock.method(net.Socket.prototype, 'connect', refuse('connect'));
  t.mock.method(childProcess, 'spawn', refuse('spawn'));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.deepEqual(MIGRATIONS.map(step => step.to), Array.from({ length: DATA_VERSION }, (_, index) => index + 1));
  const rename = fs.rename;
  for (const step of MIGRATIONS) {
    const clean = await volumes();
    const untouched = await contents(clean);
    let writes = 0;
    const counting = t.mock.method(fs, 'rename', (...args) => { writes += 1; return rename(...args); });
    await step.run({ ...clean, log: quiet });
    counting.mock.restore();
    const expected = await contents(clean);
    assert.notDeepEqual(expected, untouched, step.name);
    await step.run({ ...clean, log: quiet });
    assert.deepEqual(await contents(clean), expected, step.name);
    for (let stopAt = 1; stopAt <= writes; stopAt += 1) {
      const cut = await volumes();
      let seen = 0;
      const failing = t.mock.method(fs, 'rename', (...args) => { seen += 1; if (seen === stopAt) throw new Error('stopped'); return rename(...args); });
      await assert.rejects(step.run({ ...cut, log: quiet }), /stopped/);
      failing.mock.restore();
      await step.run({ ...cut, log: quiet });
      assert.deepEqual(await contents(cut), expected, `${step.name}, cut off at write ${stopAt}`);
    }
  }
  assert.deepEqual(outside, []);
});

test('an upgrade is confirmed only after Docker Swarm has stopped watching the update', () => {
  assert.ok(CONFIRM_AFTER_MS > 180 * 1000);
});
