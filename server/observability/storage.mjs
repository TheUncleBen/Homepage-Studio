import fs from 'node:fs';
import { constants } from 'node:fs';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDamaged, openDatabase } from './sqlite.mjs';
import { MAIN_SCHEMA, SCHEMA_STEPS, SCHEMA_VERSION, SEGMENT_SCHEMA } from './schema.mjs';
import { searchText } from './model.mjs';

const SEGMENT_MAX_BYTES = 256 * 1024 * 1024;

export function localDay(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}
const periodOf = (stream, ts) => (stream === 'audit' ? localDay(ts).slice(0, 6) : localDay(ts));

export function selfTest(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Object.assign(new Error('Not a directory'), { code: 'OBSERVABILITY_STORAGE_UNSAFE' });
  for (const name of fs.readdirSync(dir)) if (name.startsWith('.probe-')) fs.unlinkSync(join(dir, name));
  const probe = join(dir, `.probe-${randomUUID()}`);
  const moved = probe + '.moved';
  const fd = fs.openSync(probe, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { fs.writeSync(fd, 'observability storage check\n'); fs.fsyncSync(fd); } catch (error) { fs.unlinkSync(probe); throw error; } finally { fs.closeSync(fd); }
  fs.renameSync(probe, moved);
  const back = fs.readFileSync(moved, 'utf8');
  fs.unlinkSync(moved);
  if (back !== 'observability storage check\n') throw Object.assign(new Error('Read back failed'), { code: 'OBSERVABILITY_STORAGE_UNSAFE' });
}

function fileSize(path) {
  let total = 0;
  for (const suffix of ['', '-wal', '-shm', '-journal']) { try { total += fs.statSync(path + suffix).size; } catch {} }
  return total;
}

function removeDatabaseFiles(path) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) { try { fs.unlinkSync(path + suffix); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}

function setAside(dir, prefix = 'set-aside-') {
  const aside = join(dir, `${prefix}${Date.now()}`);
  fs.mkdirSync(aside, { mode: 0o700 });
  for (const name of fs.readdirSync(dir)) if (!name.startsWith('set-aside-') && !name.startsWith('.')) fs.renameSync(join(dir, name), join(aside, name));
  return basename(aside);
}

function openWith(file, journal, schema) {
  const db = openDatabase(file, { journal });
  try { db.exec(schema); return db; } catch (error) { throw Object.assign(error, { close: db.close }); }
}

function openChecked(dir, file, journal) {
  let db;
  try {
    db = openWith(file, journal, MAIN_SCHEMA);
    const { quick_check: found } = db.get('PRAGMA quick_check(1)');
    if (found === 'ok') return db;
    throw Object.assign(new Error(found), { errcode: 11 });
  } catch (error) {
    const damaged = isDamaged(error);
    let aside;
    try { if (damaged) aside = setAside(dir); } finally { (db ?? error).close?.(); }
    if (!damaged) throw error;
    return openWith(file, journal, `${MAIN_SCHEMA}INSERT INTO meta (key, value) VALUES ('damaged', '${aside}');`);
  }
}

export function openMain(dir, { journal = 'WAL' } = {}) {
  const file = join(dir, 'main.db');
  let db;
  try {
    db = openChecked(dir, file, journal);
    const version = db.get("SELECT value FROM meta WHERE key = 'schema'")?.value;
    if (version && Number(version) < SCHEMA_VERSION) {
      db.exec('BEGIN');
      try {
        for (let step = Number(version) + 1; step <= SCHEMA_VERSION; step++) if (SCHEMA_STEPS[step]) db.exec(SCHEMA_STEPS[step]);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    } else if (version && Number(version) !== SCHEMA_VERSION) {
      db.close();
      setAside(dir, 'set-aside-newer-');
      db = openWith(file, journal, MAIN_SCHEMA);
    }
    db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)", String(SCHEMA_VERSION));
    return db;
  } catch (error) { error.close?.(); db?.close(); throw error; }
}

function createStream(dir, main, stream, journal) {
  const folder = join(dir, stream);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  let current = null, gone = 0;
  const insertSql = 'INSERT INTO event (id, ts, received, severity, category, source_type, source_id, scope, resource, panel, event_type, error_class, message, fields, actor, correlation, fingerprint, restricted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
  function forget(seq) {
    for (const table of ['segment', 'event_repeat', 'event_repeat_time']) main.run(`DELETE FROM ${table} WHERE stream = ? AND seq = ?`, stream, seq);
  }
  function setFileAside(seq, file, db) {
    if (current?.seq === seq) { db = current.db; current = null; }
    try {
      main.transaction(() => {
        const noted = main.get("SELECT value FROM meta WHERE key = 'damaged'")?.value;
        const aside = noted && fs.existsSync(join(dir, noted)) ? noted : `set-aside-${Date.now()}`;
        let target = join(dir, aside, stream);
        if (fs.existsSync(join(target, file))) target += `-${Date.now()}`;
        const span = main.get('SELECT first_ts, last_ts FROM segment WHERE stream = ? AND seq = ?', stream, seq);
        let spans = [];
        try { if (aside === noted) spans = JSON.parse(main.get("SELECT value FROM meta WHERE key = 'damaged-log-spans'")?.value ?? '[]'); } catch {}
        if (span?.first_ts != null) main.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('damaged-log-spans', ?)", JSON.stringify([...(Array.isArray(spans) ? spans : []), [span.first_ts, span.last_ts]]));
        forget(seq);
        main.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('damaged', ?)", aside);
        main.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('damaged-log', ?)", aside);
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
        for (const suffix of ['', '-wal', '-shm', '-journal']) if (fs.existsSync(join(folder, file + suffix))) fs.renameSync(join(folder, file + suffix), join(target, file + suffix));
      });
      gone = Math.max(gone, seq);
    } finally { db?.close?.(); }
  }
  function open(day) {
    const last = main.get('SELECT seq, file, day, closed FROM segment WHERE stream = ? ORDER BY seq DESC LIMIT 1', stream);
    if (last && !last.closed && last.day === day && fs.existsSync(join(folder, last.file)) && fileSize(join(folder, last.file)) < SEGMENT_MAX_BYTES) {
      try { return { seq: last.seq, day, db: openWith(join(folder, last.file), journal, SEGMENT_SCHEMA), path: join(folder, last.file) }; }
      catch (error) {
        if (!isDamaged(error)) { error.close?.(); throw error; }
        setFileAside(last.seq, last.file, error);
        return open(day);
      }
    }
    if (last && !last.closed) main.run('UPDATE segment SET closed = 1 WHERE stream = ? AND seq = ?', stream, last.seq);
    const seq = Math.max(last?.seq ?? 0, gone) + 1;
    const file = `${String(seq).padStart(6, '0')}.db`;
    let db;
    try {
      db = openWith(join(folder, file), journal, SEGMENT_SCHEMA);
      db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('stream', ?)", stream);
      main.run('INSERT INTO segment (stream, seq, file, day) VALUES (?, ?, ?, ?)', stream, seq, file, day);
    } catch (error) { (db ?? error).close?.(); throw error; }
    return { seq, day, db, path: join(folder, file) };
  }
  function ensure(ts) {
    const day = periodOf(stream, ts);
    if (current && current.day >= day && fileSize(current.path) < SEGMENT_MAX_BYTES) return current;
    if (current) { current.db.close(); main.run('UPDATE segment SET closed = 1, bytes = ? WHERE stream = ? AND seq = ?', fileSize(current.path), stream, current.seq); }
    current = { ...open(current && current.day > day ? current.day : day), first: Infinity, last: -Infinity, unsaved: 0 };
    return current;
  }
  return {
    write(events) {
      if (!events.length) return null;
      let segment = ensure(events[0].received);
      const insert = ({ db }) => db.transaction(() => {
        for (const event of events) {
          const result = db.run(insertSql, event.id, event.ts, event.received, event.severity, event.category, event.source_type, event.source_id, event.scope, event.resource, event.panel, event.event_type, event.error_class, event.message, JSON.stringify(event.fields ?? {}), event.actor, event.correlation, event.fingerprint, event.sensitivity === 'restricted' ? 1 : 0);
          db.run('INSERT INTO event_fts (rowid, text) VALUES (?, ?)', result.lastInsertRowid, searchText(event));
        }
      });
      try { insert(segment); } catch (error) {
        if (!isDamaged(error)) throw error;
        current = null;
        setFileAside(segment.seq, basename(segment.path), segment.db);
        segment = ensure(events[0].received);
        insert(segment);
      }
      for (const event of events) { segment.first = Math.min(segment.first, event.ts); segment.last = Math.max(segment.last, event.ts); }
      segment.unsaved += events.length;
      try { main.run('UPDATE segment SET first_ts = MIN(COALESCE(first_ts, ?), ?), last_ts = MAX(COALESCE(last_ts, ?), ?), events = events + ? WHERE stream = ? AND seq = ?', segment.first, segment.first, segment.last, segment.last, segment.unsaved, stream, segment.seq); segment.unsaved = 0; } catch {}
      return { stream, seq: segment.seq };
    },
    refreshSize() {
      if (current) main.run('UPDATE segment SET bytes = ? WHERE stream = ? AND seq = ?', fileSize(current.path), stream, current.seq);
    },
    get currentSeq() { return current?.seq ?? null; },
    remove(seq) {
      if (current?.seq === seq) return false;
      const row = main.get('SELECT file FROM segment WHERE stream = ? AND seq = ?', stream, seq);
      if (row) removeDatabaseFiles(join(folder, row.file));
      forget(seq);
      return true;
    },
    setAside(seq) {
      const row = main.get('SELECT file FROM segment WHERE stream = ? AND seq = ?', stream, seq);
      if (row) setFileAside(seq, row.file);
    },
    mergeStep(seq) {
      const row = main.get('SELECT file FROM segment WHERE stream = ? AND seq = ? AND closed = 1', stream, seq);
      if (!row) return;
      let db;
      try {
        db = openDatabase(join(folder, row.file), { journal });
        db.run("INSERT INTO event_fts (event_fts, rank) VALUES ('merge', 64)");
      } catch (error) {
        if (!isDamaged(error)) throw error;
        setFileAside(seq, row.file, db ?? error);
      } finally { db?.close(); }
    },
    forgetNames(names, replacement) {
      if (!names.length) return 0;
      const escaped = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}_.-])(?:${escaped.join('|')})(?![\\p{L}\\p{N}_.-])`, 'gu');
      let changed = 0;
      for (const row of main.all('SELECT seq, file FROM segment WHERE stream = ? ORDER BY seq', stream)) {
        const own = current?.seq === row.seq;
        if (!own && !fs.existsSync(join(folder, row.file))) continue;
        let db;
        try {
          db = own ? current.db : openDatabase(join(folder, row.file), { journal });
          const rows = db.all(`SELECT rid, message, event_type, error_class, resource, fields, actor FROM event WHERE actor IN (${names.map(() => '?').join(', ')})`, ...names);
          if (!rows.length) continue;
          db.transaction(() => {
            for (const event of rows) {
              const before = { ...event, fields: JSON.parse(event.fields || '{}') };
              const after = { ...before, message: event.message.replace(pattern, replacement), actor: replacement };
              db.run("INSERT INTO event_fts (event_fts, rowid, text) VALUES ('delete', ?, ?)", event.rid, searchText(before));
              db.run('UPDATE event SET message = ?, actor = ? WHERE rid = ?', after.message, after.actor, event.rid);
              db.run('INSERT INTO event_fts (rowid, text) VALUES (?, ?)', event.rid, searchText(after));
            }
          });
          changed += rows.length;
        } catch (error) {
          if (!isDamaged(error)) throw error;
          setFileAside(row.seq, row.file, db ?? error);
        } finally { if (!own) db?.close(); }
      }
      return changed;
    },
    close() { if (current) { current.db.close(); main.run('UPDATE segment SET bytes = ? WHERE stream = ? AND seq = ?', fileSize(current.path), stream, current.seq); current = null; } },
  };
}

export function createStorage({ dir, journal = 'WAL' }) {
  const main = openMain(dir, { journal });
  let streams;
  try { streams = { logs: createStream(dir, main, 'logs', journal), audit: createStream(dir, main, 'audit', journal) }; } catch (error) { main.close(); throw error; }
  return {
    dir, main, streams,
    journalMode: main.journalMode(),
    usage() {
      const segments = main.all('SELECT stream, seq, file, day, first_ts, last_ts, events, bytes, closed FROM segment ORDER BY stream, seq');
      for (const stream of Object.values(streams)) stream.refreshSize();
      let total = fileSize(join(dir, 'main.db'));
      const byStream = { logs: 0, audit: 0 };
      for (const segment of segments) {
        const size = fileSize(join(dir, segment.stream, segment.file));
        segment.bytes = size;
        byStream[segment.stream] = (byStream[segment.stream] ?? 0) + size;
        total += size;
      }
      return { total, main: fileSize(join(dir, 'main.db')), logs: byStream.logs, audit: byStream.audit, segments };
    },
    retain({ logDays, auditDays, budgetBytes, now = Date.now() }) {
      const removed = [];
      const loggedAside = main.get("SELECT value FROM meta WHERE key = 'damaged-log'")?.value;
      if (!loggedAside || !fs.existsSync(join(dir, loggedAside))) main.run("DELETE FROM meta WHERE key = 'damaged-log-spans'");
      const newest = main.get('SELECT MAX(last_ts) AS t FROM segment')?.t ?? now;
      for (const [name, days] of [['logs', logDays], ['audit', auditDays]]) {
        const cutoff = now - days * 86400e3;
        for (const row of main.all('SELECT seq, last_ts FROM segment WHERE stream = ? AND closed = 1 AND last_ts IS NOT NULL AND last_ts < ? AND last_ts < ? ORDER BY seq', name, cutoff, newest)) {
          if (streams[name].remove(row.seq)) removed.push({ stream: name, seq: row.seq, reason: 'age' });
        }
      }
      let { total } = this.usage();
      while (total > budgetBytes) {
        const oldest = main.get("SELECT seq FROM segment WHERE stream = 'logs' AND closed = 1 ORDER BY seq LIMIT 1");
        if (!oldest || !streams.logs.remove(oldest.seq)) break;
        removed.push({ stream: 'logs', seq: oldest.seq, reason: 'budget' });
        total = this.usage().total;
      }
      return removed;
    },
    close() { for (const stream of Object.values(streams)) stream.close(); try { main.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {} main.close(); },
  };
}
