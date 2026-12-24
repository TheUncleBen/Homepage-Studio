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
  if (recorded && recorded.version > target && recorded.confirmed === false && typeof recorded.backup === 'string') {
    const store = createBackupStore({ configRoot, stateRoot, buildRevision });
    let version = NaN;
    try { version = backupDataVersion(await parseBackup(await store.read(recorded.backup), { whole: false })); } catch { }
    if (version <= target) {
      await restoreBackupFiles({ configRoot, stateRoot, name: recorded.backup });
      log.log(`Studio upgrade: a newer version's upgrade was rolled back; put back ${recorded.backup}.`);
      recorded = await readDataVersion(stateRoot);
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
    if (recorded.build !== (buildRevision ?? 'unreleased') || recorded.first) {
      const { version, build, updatedAt, first, ...kept } = recorded;
      await writeDataVersion(stateRoot, target, buildRevision, kept);
    }
    return { from, to: target };
  }
  const steps = migrations.filter(step => step.to > from && step.to <= target).sort((a, b) => a.to - b.to);
  const store = createBackupStore({ configRoot, stateRoot, buildRevision });
  let backup, first;
  try {
    backup = await store.create('before-upgrade');
    first = recorded?.first ?? backup.name;
    const { version, build, updatedAt, ...kept } = recorded ?? {};
    await writeDataVersion(stateRoot, from, build ?? buildRevision, { ...kept, first });
  } catch (error) { throw new UpgradeError(`The data couldn't be saved before upgrading, so nothing was changed (${error.message}). Free space in the state volume; if Studio's files are over the backup limit, see docs/UPGRADING.md.`, 'UPGRADE_BACKUP_FAILED'); }
  log.log(`Studio upgrade: data version ${from} → ${target}. What was there before is kept as ${backup.name}.`);
  let step;
  try {
    for (step of steps) {
      await step.run({ configRoot, stateRoot, log });
      await writeDataVersion(stateRoot, step.to, buildRevision, { confirmed: false, backup: backup.name, ...(step === steps.at(-1) ? {} : { first }) });
      log.log(`Studio upgrade: ${step.to}. ${step.name}: done.`);
    }
  } catch (error) {
    log.error(`Studio upgrade: step ${step.to} (${step.name}) failed: ${error.message}. Putting back ${backup.name}.`);
    try { await restoreBackupFiles({ configRoot, stateRoot, name: backup.name }); }
    catch (restoreError) {
      throw new UpgradeError(`The upgrade to data version ${step.to} failed, and putting back ${backup.name} failed too (${restoreError.code || restoreError.message}). The next start tries again to put it back.`, 'UPGRADE_ROLLBACK_FAILED');
    } finally {
      await pruneUpgradeBackups(store, first).catch(() => {});
    }
    throw new UpgradeError(`The upgrade to data version ${step.to} failed and the data was put back as it was. Deploy the previous image, and report this log.`, 'UPGRADE_FAILED');
  }
  await pruneUpgradeBackups(store, first).catch(() => {});
  return { from, to: target, backup: backup.name };
}

async function pruneUpgradeBackups(store, first) {
  const automatic = (await store.list()).filter(item => item.kind === 'before-upgrade');
  for (const item of automatic.slice(KEEP_UPGRADE_BACKUPS)) if (item.name !== first) await store.remove(item.name);
}
