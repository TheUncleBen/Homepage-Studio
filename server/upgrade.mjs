import fs from 'node:fs/promises';
import { join } from 'node:path';
import { createBackupStore, parseBackup, restoreBackupFiles } from './backups.mjs';
import { migrateLegacyLooks } from './migrations/legacy-looks.mjs';
import { migrateReadableYaml } from './migrations/readable-yaml.mjs';

export const DATA_VERSION = 2;
export const DATA_MARKER = 'studio-data.json';
const KEEP_UPGRADE_BACKUPS = 3;

export class UpgradeError extends Error {
  constructor(message, code) { super(message); this.name = 'UpgradeError'; this.code = code; }
}

export const MIGRATIONS = Object.freeze([
  { to: 1, name: 'Convert widget looks from before the block widgets', run: migrateLegacyLooks },
  { to: 2, name: 'Rewrite one-line YAML files as readable YAML', run: migrateReadableYaml },
]);

async function exists(path) {
  try { await fs.lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function readDataVersion(stateRoot) {
  let text;
  try { text = await fs.readFile(join(stateRoot, DATA_MARKER), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let value;
  try { value = JSON.parse(text); } catch { value = null; }
  if (!value || !Number.isSafeInteger(value.version) || value.version < 0) {
    throw new UpgradeError(`${DATA_MARKER} in the state volume is damaged, so Studio can't tell which version wrote the data.`, 'DATA_VERSION_INVALID');
  }
  return value;
}

async function writeDataVersion(stateRoot, version, buildRevision, extra = {}) {
  const file = join(stateRoot, DATA_MARKER);
  const temporary = `${file}.${process.pid}.tmp`;
  const handle = await fs.open(temporary, 'w', 0o600);
  try {
    await handle.writeFile(JSON.stringify({ version, build: buildRevision ?? 'unreleased', updatedAt: new Date().toISOString(), ...extra }) + '\n');
    await handle.sync();
  } finally { await handle.close(); }
  await fs.rename(temporary, file);
}

export function backupDataVersion(backup) {
  const entry = backup.files.find(file => file.volume === 'state' && file.path === DATA_MARKER);
  if (!entry) return 0;
  let version;
  try { version = JSON.parse(Buffer.from(entry.data, 'base64').toString('utf8'))?.version; } catch { return NaN; }
  return Number.isSafeInteger(version) && version >= 0 ? version : NaN;
}

export async function dropUnfinishedUpgrade({ configRoot, stateRoot }) {
  const recorded = await readDataVersion(stateRoot);
  if (!recorded?.upgrade || !(recorded.version < DATA_VERSION)) return false;
  let start = recorded.version;
  try { start = Math.min(start, backupDataVersion(await parseBackup(await createBackupStore({ configRoot, stateRoot }).read(recorded.upgrade.backup), { whole: false }))); } catch { console.error(`studio-upgrade: the before-upgrade backup ${recorded.upgrade.backup} can't be read, so the upgrade steps start again from version ${start}.`); }
  const { version, build, updatedAt, upgrade, ...kept } = recorded;
  await writeDataVersion(stateRoot, Number.isSafeInteger(start) ? start : version, build, kept);
  return true;
}

export const CONFIRM_AFTER_MS = 240 * 1000;
export async function confirmDataVersion(stateRoot) {
  const recorded = await readDataVersion(stateRoot);
  if (recorded?.confirmed !== false) return false;
  await writeDataVersion(stateRoot, recorded.version, recorded.build);
  return true;
}

export async function upgradeData({ configRoot, stateRoot, buildRevision, log = console, migrations = MIGRATIONS, target = DATA_VERSION }) {
  await fs.mkdir(stateRoot, { recursive: true, mode: 0o700 });
  let recorded = await readDataVersion(stateRoot);
  const unfinished = recorded?.upgrade?.build === recorded?.build && typeof recorded?.upgrade?.backup === 'string';
  const undo = unfinished ? recorded.upgrade.backup : recorded?.version > target && recorded.confirmed === false && typeof recorded.backup === 'string' ? recorded.backup : null;
  let reuse = null;
  if (undo) {
    const store = createBackupStore({ configRoot, stateRoot, buildRevision });
    let version = NaN;
    try { version = backupDataVersion(await parseBackup(await store.read(undo), { whole: false })); } catch { }
    if (unfinished && Number.isNaN(version)) log.error(`Studio upgrade: an upgrade was cut off and its backup ${undo} can't be read, so the data may be half-converted. Restore a backup of your own (docs/UPGRADING.md, Going back).`);
    if (version <= target) {
      if (unfinished && (version === 0 || recorded.build === 'unreleased')) {
        let kept;
        try { kept = await store.create('before-restore'); }
        catch (error) { throw new UpgradeError(`An upgrade that was cut off can't be undone, because what is there now couldn't be saved first (${error.message}). Free space in the state volume.`, 'UPGRADE_BACKUP_FAILED'); }
        log.log(`Studio upgrade: what was there is kept as ${kept.name}.`);
      }
      await restoreBackupFiles({ configRoot, stateRoot, name: undo });
      log.log(unfinished ? `Studio upgrade: an upgrade that was cut off was undone; put back ${undo}.` : `Studio upgrade: a newer version's upgrade was rolled back; put back ${undo}.`);
      recorded = await readDataVersion(stateRoot);
      reuse = undo;
    }
  }
  if (!recorded) {
    const used = await exists(join(configRoot, 'studio-dashboards.json')) || await exists(join(configRoot, 'services.yaml')) || await exists(join(stateRoot, 'state.json'));
    if (!used) { await writeDataVersion(stateRoot, target, buildRevision); return { from: target, to: target, fresh: true }; }
  }
  const from = recorded?.version ?? 0;
  if (from > target) {
    throw new UpgradeError(`The data was written by a newer Studio (data version ${from}; this image understands up to ${target}). Deploy the newer image again; to go back to this one, stage the "before upgrade" backup first (docs/UPGRADING.md, Going back).`, 'DATA_TOO_NEW');
  }
  if (from === target) {
    if (recorded.build !== (buildRevision ?? 'unreleased') || recorded.upgrade) {
      const { version, build, updatedAt, upgrade, ...kept } = recorded;
      await writeDataVersion(stateRoot, target, buildRevision, kept);
    }
    return { from, to: target };
  }
  const steps = migrations.filter(step => step.to > from && step.to <= target).sort((a, b) => a.to - b.to);
  const store = createBackupStore({ configRoot, stateRoot, buildRevision });
  let backup, upgrade;
  try {
    backup = reuse ? { name: reuse } : await store.create('before-upgrade');
    if (!reuse) await pruneUpgradeBackups(store, backup.name).catch(() => {});
    upgrade = { backup: backup.name, build: buildRevision ?? 'unreleased' };
    const { version, build, updatedAt, upgrade: stale, ...kept } = recorded ?? {};
    await writeDataVersion(stateRoot, from, buildRevision, { ...kept, upgrade });
  } catch (error) { throw new UpgradeError(`The data couldn't be saved before upgrading, so nothing was changed (${error.message}). Free space in the state volume; if Studio's files are over the backup limit, see docs/UPGRADING.md.`, 'UPGRADE_BACKUP_FAILED'); }
  log.log(`Studio upgrade: data version ${from} → ${target}. What was there before is kept as ${backup.name}.`);
  let step;
  try {
    for (step of steps) {
      await step.run({ configRoot, stateRoot, log });
      await writeDataVersion(stateRoot, step.to, buildRevision, { confirmed: false, backup: backup.name, ...(step === steps.at(-1) ? {} : { upgrade }) });
      log.log(`Studio upgrade: ${step.to}. ${step.name}: done.`);
    }
  } catch (error) {
    log.error(`Studio upgrade: step ${step.to} (${step.name}) failed: ${error.message}. Putting back ${backup.name}.`);
    try { await restoreBackupFiles({ configRoot, stateRoot, name: backup.name }); }
    catch (restoreError) {
      throw new UpgradeError(`The upgrade to data version ${step.to} failed, and putting back ${backup.name} failed too (${restoreError.code || restoreError.message}). The next start tries again to put it back.`, 'UPGRADE_ROLLBACK_FAILED');
    } finally {
      await pruneUpgradeBackups(store, backup.name).catch(() => {});
    }
    throw new UpgradeError(`The upgrade to data version ${step.to} failed and the data was put back as it was. Deploy the previous image, and report this log.`, 'UPGRADE_FAILED');
  }
  await pruneUpgradeBackups(store, backup.name).catch(() => {});
  return { from, to: target, backup: backup.name };
}

async function pruneUpgradeBackups(store, inUse) {
  const automatic = (await store.list()).filter(item => item.kind === 'before-upgrade' && item.name !== inUse);
  for (const item of automatic.slice(KEEP_UPGRADE_BACKUPS - 1)) await store.remove(item.name);
}
