import fs from 'node:fs/promises';
import { join, resolve, dirname, sep, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { DATA_VERSION, backupDataVersion, dropUnfinishedUpgrade } from './upgrade.mjs';
import { ICON_CACHE_DIR } from './icon-files.mjs';
import { SIGN_IN_MARKER } from './dashboard-paths.mjs';

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
export const BACKUP_DIR = 'studio-backups';
export const RESTORE_MARKER = 'studio-restore.json';
export const BACKUP_FORMAT = 'homepage-studio-backup';
export const MAX_BACKUP_BYTES = 256 * 1024 * 1024;
const tooLarge = () => new BackupError(`Studio's files are too large for a backup in the app (at most ${MAX_BACKUP_BYTES / (1024 * 1024)} MiB). Back up the volumes instead, as docs/OPERATIONS.md describes.`, 'BACKUP_TOO_LARGE', 413);
const MAX_BACKUP_FILES = 20000;
const MAX_BACKUP_PASSES = 20;
const NAME = /^studio-backup-\d{8}-\d{6}(?:-(?:uploaded|before-restore|before-upgrade))?(?:-\d+)?\.json\.gz$/;
export const STUDIO_PATHS = Object.freeze([
  { volume: 'config', path: 'logs', restore: 'keep' },
  { volume: 'config', path: SIGN_IN_MARKER, restore: 'keep' },
  { volume: 'state', path: BACKUP_DIR, restore: 'keep' },
  { volume: 'state', path: RESTORE_MARKER, restore: 'remove' },
  { volume: 'state', path: 'auth/sessions.json', restore: 'remove' },
  { volume: 'state', path: 'auth/sessions.json.damaged-', prefix: true, restore: 'keep' },
  { volume: 'state', path: 'auth/recovery.json', restore: 'remove' },
  { volume: 'state', path: 'observability', restore: 'keep' },
  { volume: 'state', path: ICON_CACHE_DIR, restore: 'keep', upload: 'drop' },
  { volume: 'state', path: 'auth/audit.jsonl', backup: true, restore: 'keep' },
  { volume: 'state', path: 'auth/audit.1.jsonl', backup: true, restore: 'keep' },
]);
const pathEntry = (volume, path) => typeof path === 'string' ? STUDIO_PATHS.find(entry => entry.volume === volume && (entry.prefix ? path.startsWith(entry.path) : path === entry.path || path.startsWith(entry.path + '/'))) : undefined;
const leftOut = (volume, path) => { const entry = pathEntry(volume, path); return Boolean(entry && !entry.backup); };
const base = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export class BackupError extends Error {
  constructor(message, code = 'INVALID_BACKUP', status = 400) {
    super(message); this.name = 'BackupError'; this.code = code; this.status = status;
  }
}

const stamp = (date = new Date()) => date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
export const validBackupName = name => typeof name === 'string' && NAME.test(name);

async function walk(root, volume, prefix = '') {
  const out = [];
  let entries;
  try { entries = await fs.readdir(join(root, prefix), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return out; throw error; }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (leftOut(volume, path) || entry.name.endsWith('.tmp')) continue;
    if (entry.isDirectory()) out.push(...await walk(root, volume, path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

function safePath(path) {
  if (typeof path !== 'string' || !path || path.length > 1024 || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').every(segment => segment && segment !== '.' && segment !== '..') && posix.normalize(path) === path;
}

async function writeRequest(stateRoot, request) {
  const temporary = join(stateRoot, `${RESTORE_MARKER}.${process.pid}.tmp`);
  await fs.writeFile(temporary, JSON.stringify(request), { mode: 0o600 });
  await fs.rename(temporary, join(stateRoot, RESTORE_MARKER));
}

export function createBackupStore({ configRoot, stateRoot, buildRevision = 'unreleased' }) {
  const directory = join(stateRoot, BACKUP_DIR);
  const fileOf = name => {
    if (!validBackupName(name)) throw new BackupError('There is no backup with that name.', 'BACKUP_NOT_FOUND', 404);
    return join(directory, name);
  };
  async function freeName(kind) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const first = `studio-backup-${stamp()}${kind ? '-' + kind : ''}`;
    for (let index = 0; index < 100; index++) {
      const name = `${first}${index ? '-' + index : ''}.json.gz`;
      try { await fs.access(join(directory, name)); } catch { return name; }
    }
    throw new BackupError('Too many backups were made this second. Try again.', 'BACKUP_BUSY', 409);
  }
  async function write(name, bytes) {
    const temporary = join(directory, `${name}.${process.pid}.tmp`);
    await fs.writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, join(directory, name));
  }
  async function archive() {
    let read = new Map();
    for (let pass = 0, settled = false; !settled; pass++) {
      if (pass === MAX_BACKUP_PASSES) throw new BackupError('Studio’s files kept changing while the backup was made. Try again.', 'BACKUP_BUSY', 409);
      const last = read;
      read = await readFiles(last);
      settled = read.size === last.size && [...read].every(([key, file]) => last.get(key) === file);
    }
    const files = [...read.values()].map(({ version, bytes, ...file }) => file);
    const bytes = await gzip(Buffer.from(JSON.stringify({ format: BACKUP_FORMAT, version: 1, createdAt: new Date().toISOString(), buildRevision, files })));
    if (bytes.length > MAX_BACKUP_BYTES) throw tooLarge();
    return bytes;
  }
  async function readFiles(last) {
    const files = new Map();
    let total = 0;
    for (const [volume, root] of [['config', configRoot], ['state', stateRoot]]) {
      for (const path of await walk(root, volume)) {
        const full = join(root, path);
        let file = last.get(`${volume}/${path}`);
        try {
          const stat = await fs.stat(full, { bigint: true });
          const version = `${stat.size} ${stat.mtimeNs} ${stat.ctimeNs}`;
          if (file?.version !== version) {
            const data = await fs.readFile(full);
            file = { volume, path, mode: Number(stat.mode) & 0o777, data: data.toString('base64'), version, bytes: data.length };
          }
        } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        total += file.bytes;
        if (total > MAX_BACKUP_BYTES) throw tooLarge();
        files.set(`${volume}/${path}`, file);
      }
    }
    return files;
  }
  return {
    directory,
    async list() {
      let names;
      try { names = (await fs.readdir(directory)).filter(validBackupName); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const items = await Promise.all(names.map(async name => {
        const stat = await fs.stat(join(directory, name));
        return { name, bytes: stat.size, createdAt: stat.mtime.toISOString(), kind: name.includes('-before-restore') ? 'before-restore' : name.includes('-before-upgrade') ? 'before-upgrade' : name.includes('-uploaded') ? 'uploaded' : 'created' };
      }));
      return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
    },
    async create(kind) {
      const bytes = await archive();
      const name = await freeName(kind);
      await write(name, bytes);
      return { name, bytes: bytes.length };
    },
    async read(name) {
      try { return await fs.readFile(fileOf(name)); }
      catch (error) { if (error.code === 'ENOENT') throw new BackupError('There is no backup with that name.', 'BACKUP_NOT_FOUND', 404); throw error; }
    },
    async upload(bytes) {
      checkDataVersion(await parseBackup(bytes));
      const name = await freeName('uploaded');
      await write(name, bytes);
      return { name, bytes: bytes.length };
    },
    async remove(name) {
      try { await fs.unlink(fileOf(name)); }
      catch (error) { if (error.code === 'ENOENT') throw new BackupError('There is no backup with that name.', 'BACKUP_NOT_FOUND', 404); throw error; }
    },
    async stageRestore(name, by) {
      checkDataVersion(await parseBackup(await this.read(name)));
      await writeRequest(stateRoot, { name, requestedAt: new Date().toISOString(), ...(by ? { by } : {}) });
      return { name };
    },
  };
}

export async function parseBackup(bytes, { whole = true } = {}) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new BackupError('Choose a Studio backup file.');
  if (bytes.length > MAX_BACKUP_BYTES) throw new BackupError(`A backup can be at most ${MAX_BACKUP_BYTES / (1024 * 1024)} MiB.`, 'BACKUP_TOO_LARGE', 413);
  let value;
  try { value = JSON.parse((await gunzip(bytes, { maxOutputLength: 4 * MAX_BACKUP_BYTES })).toString('utf8')); }
  catch { throw new BackupError('This file is not a Studio backup.'); }
  if (value?.format !== BACKUP_FORMAT) throw new BackupError('This file is not a Studio backup.');
  if (value.version !== 1) throw new BackupError('This backup was made by a newer version of Studio.', 'BACKUP_VERSION');
  if (!Array.isArray(value.files) || value.files.length > MAX_BACKUP_FILES) throw new BackupError('This backup is damaged.');
  value.files = value.files.filter(file => pathEntry(file?.volume, file?.path)?.upload !== 'drop');
  const seen = new Set();
  for (const file of value.files) {
    const key = `${file?.volume}/${file?.path}`;
    if (!['config', 'state'].includes(file?.volume) || !safePath(file.path) || typeof file.data !== 'string' || seen.has(key)) throw new BackupError('This backup is damaged.');
    if (leftOut(file.volume, file.path)) throw new BackupError('This backup is damaged.');
    seen.add(key);
  }
  if (whole && !seen.has('config/studio-dashboards.json')) throw new BackupError('This backup has no dashboard list, so it is not a whole deployment.');
  return value;
}

function checkDataVersion(backup) {
  if (!Number.isSafeInteger(backupDataVersion(backup))) throw new BackupError('This backup is damaged: its data version is unreadable.');
  if (backupDataVersion(backup) > DATA_VERSION) throw new BackupError('This backup was made by a newer version of Studio. Deploy that version, or a later one, to restore it.', 'BACKUP_VERSION');
}

async function clear(root, volume, kept, prefix = '') {
  let entries;
  try { entries = await fs.readdir(join(root, prefix), { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (kept(volume, path)) continue;
    if (entry.isDirectory() && STUDIO_PATHS.some(item => item.volume === volume && item.path.startsWith(path + '/') && kept(volume, item.path))) {
      await clear(root, volume, kept, path);
      await fs.rmdir(join(root, path)).catch(error => { if (error.code !== 'ENOTEMPTY') throw error; });
    } else await fs.rm(join(root, path), { recursive: true, force: true });
  }
}

async function writeFiles(roots, files) {
  for (const file of files) {
    const target = resolve(roots[file.volume], ...file.path.split('/'));
    if (!target.startsWith(resolve(roots[file.volume]) + sep)) throw new BackupError('This backup is damaged.');
    await fs.mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, Buffer.from(file.data, 'base64'), { mode: 0o600 });
    await fs.chmod(target, 0o600);
  }
}

function archivedFrom(backup, restoredAt) {
  const file = backup.files.find(item => item.volume === 'config' && item.path === 'studio-dashboards.json');
  let list;
  try { list = JSON.parse(Buffer.from(file.data, 'base64').toString('utf8')); } catch { return; }
  const archived = Array.isArray(list?.dashboards) ? list.dashboards.filter(entry => entry?.archived === true) : [];
  if (!archived.length) return;
  for (const entry of archived) entry.archivedAt = restoredAt;
  file.data = Buffer.from(JSON.stringify(list, null, 2) + '\n').toString('base64');
}

const REPLACING = 'replacing.json';
async function hasActivity({ configRoot, stateRoot }) {
  const roots = { config: configRoot, state: stateRoot };
  return (await Promise.all(STUDIO_PATHS.filter(entry => entry.backup).map(entry => fs.lstat(join(roots[entry.volume], entry.path)).then(stat => stat.isFile(), () => false)))).some(Boolean);
}
async function replaceVolumes({ configRoot, stateRoot }, name, backup, restoredAt, by, activity) {
  const directory = join(stateRoot, BACKUP_DIR);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const note = join(directory, REPLACING);
  await fs.writeFile(`${note}.${process.pid}.tmp`, JSON.stringify({ name, activity, ...(restoredAt ? { restoredAt } : {}), ...(by ? { by } : {}) }), { mode: 0o600 });
  await fs.rename(`${note}.${process.pid}.tmp`, note);
  await fs.rm(join(stateRoot, RESTORE_MARKER), { force: true });
  if (restoredAt) archivedFrom(backup, restoredAt);
  const roots = { config: configRoot, state: stateRoot };
  const kept = (volume, path) => { const entry = pathEntry(volume, path); return entry?.restore === 'keep' && (!entry.backup || activity); };
  await clear(configRoot, 'config', kept); await clear(stateRoot, 'state', kept);
  await writeFiles(roots, backup.files.filter(file => !kept(file.volume, file.path)));
  await fs.rm(note, { force: true });
}

export async function restoreBackupFiles({ configRoot, stateRoot, name, restoredAt, by, activity }) {
  const store = createBackupStore({ configRoot, stateRoot });
  await replaceVolumes({ configRoot, stateRoot }, name, await parseBackup(await store.read(name), { whole: !/-before-(?:upgrade|restore)/.test(name) }), restoredAt, by, activity ?? await hasActivity({ configRoot, stateRoot }));
}

export async function finishInterruptedRestore({ configRoot, stateRoot, log = console }) {
  let name, restoredAt, by, activity;
  try { ({ name, restoredAt, by, activity } = JSON.parse(await fs.readFile(join(stateRoot, BACKUP_DIR, REPLACING), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new BackupError(`An interrupted restore can't be finished: its note in ${BACKUP_DIR}/ is damaged.`, 'RESTORE_INTERRUPTED', 503); }
  try { await restoreBackupFiles({ configRoot, stateRoot, name, restoredAt, by, activity }); }
  catch (error) { throw new BackupError(`An interrupted restore of ${name} couldn't be finished (${error.code || error.message}).`, 'RESTORE_INTERRUPTED', 503); }
  if (restoredAt) await dropUnfinishedUpgrade({ configRoot, stateRoot });
  log.log(`Studio restore: finished putting back ${name}, which a previous start was interrupted while restoring.`);
  return restoredAt ? { restored: name, by: by ?? null } : null;
}

export async function applyPendingRestore({ configRoot, stateRoot, buildRevision, log = console }) {
  const finished = await finishInterruptedRestore({ configRoot, stateRoot, log });
  const marker = join(stateRoot, RESTORE_MARKER);
  let request;
  try { request = JSON.parse(await fs.readFile(marker, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return finished; await fs.rm(marker, { force: true }); log.error('Studio restore: the staged restore could not be read, so nothing was restored.'); return null; }
  const drop = () => fs.rm(marker, { force: true });
  if (request?.attempted) await drop();
  else await writeRequest(stateRoot, { ...request, attempted: true }).catch(drop);
  const store = createBackupStore({ configRoot, stateRoot, buildRevision });
  let backup;
  try { backup = await parseBackup(await store.read(request.name)); checkDataVersion(backup); }
  catch (error) { await drop(); log.error(`Studio restore: ${request.name} was not restored: ${error.message}`); return null; }
  let before;
  try { before = await store.create('before-restore'); }
  catch (error) { await drop(); log.error(`Studio restore: ${request.name} was not restored: what is there now couldn't be saved first (${error.message})`); return null; }
  const activity = await hasActivity({ configRoot, stateRoot });
  try {
    await replaceVolumes({ configRoot, stateRoot }, request.name, backup, new Date().toISOString(), request.by, activity);
  } catch (error) {
    await drop();
    log.error(`Studio restore: ${request.name} could not be written (${error.code || error.message}); putting back ${before.name}.`);
    await restoreBackupFiles({ configRoot, stateRoot, name: before.name, activity });
    return { restored: null, before: before.name };
  }
  await dropUnfinishedUpgrade({ configRoot, stateRoot });
  log.log(`Studio restore: restored ${request.name}. What was there before is kept as ${before.name}.`);
  return { restored: request.name, before: before.name, by: request.by ?? null };
}

export function studioRoots(env = process.env) {
  return { configRoot: resolve(env.HOMEPAGE_CONFIG_DIR || join(base, 'config')), stateRoot: resolve(env.STUDIO_STATE_DIR || join(base, 'state')) };
}

export async function run(argv, env = process.env, out = console) {
  const [command, name] = argv;
  const store = createBackupStore({ ...studioRoots(env), buildRevision: env.STUDIO_BUILD_REVISION });
  const size = bytes => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (command === 'list') {
    const items = await store.list();
    if (!items.length) out.log('No backups yet. Create one with "create", or in Administration → Backups.');
    for (const item of items) out.log([item.name, item.createdAt, size(item.bytes)].join('\t'));
    return;
  }
  if (command === 'create') {
    const made = await store.create();
    out.log(`Created ${made.name} (${size(made.bytes)}) in ${store.directory}.`);
    return;
  }
  if (command === 'restore' && name) {
    await store.stageRestore(name);
    out.log(`${name} is checked and will be restored when Studio next starts. Restart it now, for example:\n\n  docker service update --force homepage_studio      (Swarm)\n  docker compose restart studio                     (Compose)\n\nWhat is there now is saved as a "before restore" backup first. Everyone signs in again afterwards.`);
    return;
  }
  out.error('Usage:\n  node server/backups.mjs list\n  node server/backups.mjs create\n  node server/backups.mjs restore <name>');
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(1); });
}
