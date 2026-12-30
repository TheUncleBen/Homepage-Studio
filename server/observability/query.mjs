import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GROUP_MAX_MS } from './ingest.mjs';
import { isDamaged, openDatabase } from './sqlite.mjs';
import { STUDIO_SCOPE } from './model.mjs';

const SEVERITY_WORDS = { __proto__: null, critical: 2, crit: 2, error: 3, err: 3, errors: 3, warning: 4, warn: 4, warnings: 4, notice: 5, info: 6, debug: 7 };
const FIELD_ALIASES = { __proto__: null, sev: 'severity', severity: 'severity', level: 'severity', source: 'source', src: 'source', resource: 'resource', res: 'resource', type: 'type', event: 'type', class: 'class', error: 'class', dashboard: 'dashboard', scope: 'dashboard', category: 'category', cat: 'category', group: 'group', panel: 'panel', id: 'id', actor: 'actor' };
export const MAX_QUERY = 1000;

export function parseQuery(text) {
  const terms = [];
  const input = String(text ?? '').slice(0, MAX_QUERY);
  const pattern = /(-)?(?:([a-z]+):)?(?:"((?:[^"\\]|\\.)*)"|(\S+))/gi;
  let match;
  while ((match = pattern.exec(input))) {
    const [, negate, rawField, quoted, bare] = match;
    const value = (quoted ?? bare ?? '').replace(/\\(.)/g, '$1');
    const field = rawField ? FIELD_ALIASES[rawField.toLowerCase()] : null;
    if (rawField && !field) { terms.push({ kind: 'text', negate: Boolean(negate), value: `${rawField}:${value}`, phrase: quoted !== undefined }); continue; }
    if (!value) continue;
    if (field) terms.push({ kind: 'field', field, negate: Boolean(negate), value });
    else terms.push({ kind: 'text', negate: Boolean(negate), value, phrase: quoted !== undefined });
  }
  return terms;
}

export function unknownDashboard(text, dashboards) {
  return parseQuery(text).find(term => term.kind === 'field' && term.field === 'dashboard' && term.value !== STUDIO_SCOPE && !dashboards.some(entry => entry.id === term.value || String(entry.name ?? '').toLowerCase() === term.value.toLowerCase()))?.value ?? null;
}

export function queryProblem(text) {
  const input = String(text ?? '');
  if ((input.replace(/\\./g, '').match(/"/g) ?? []).length % 2) return 'A quote is left open: close it with another ".';
  for (const [, name, raw] of input.matchAll(/(?:^|\s)-?([a-z]+):("[^"]*"|\S+)/gi)) {
    const field = FIELD_ALIASES[name.toLowerCase()];
    const value = raw.replace(/^"|"$/g, '');
    if (!field && !raw.startsWith('//')) return `“${name}:” isn’t a filter. Try severity:, source:, resource:, type:, class:, dashboard:, panel: or actor:.`;
    if (field === 'severity' && !(value.toLowerCase() in SEVERITY_WORDS) && !/^[0-7]$/.test(value)) return 'Levels are critical, error, warning, notice, info or debug (or 0 to 7).';
  }
  return '';
}

const ftsString = value => `"${value.replace(/"/g, '""')}"`;
function ftsTerm(term) {
  const words = term.value.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  if (!words.length) return null;
  if (term.phrase) return ftsString(words.join(' '));
  return words.map(word => `${ftsString(word)}*`).join(' AND ');
}

export function buildFilter(terms, { from, to, scopes, restricted, dashboards = [] }) {
  const where = ['e.ts >= ?', 'e.ts <= ?'];
  const args = [from, to];
  if (Array.isArray(scopes)) {
    if (!scopes.length) where.push('0');
    else { where.push(`e.scope IN (${scopes.map(() => '?').join(', ')})`); args.push(...scopes); }
  }
  if (!restricted) where.push('e.restricted = 0');
  const positive = [], negative = [];
  for (const term of terms) {
    if (term.kind === 'text') {
      const fts = ftsTerm(term);
      if (fts) (term.negate ? negative : positive).push(fts);
      continue;
    }
    const not = term.negate ? 'NOT ' : '';
    const value = term.value;
    switch (term.field) {
      case 'severity': {
        const level = SEVERITY_WORDS[value.toLowerCase()] ?? (/^[0-7]$/.test(value) ? Number(value) : null);
        if (level === null) { where.push('0'); break; }
        where.push(`${not}(e.severity <= ?)`); args.push(level); break;
      }
      case 'source': where.push(`${not}(e.source_type = ? OR e.source_id = ?)`); args.push(value.toLowerCase(), value); break;
      case 'resource': where.push(`${not}(e.resource = ? COLLATE NOCASE)`); args.push(value); break;
      case 'type':
        if (value.endsWith('*')) { where.push(`${not}(e.event_type LIKE ? ESCAPE '\\')`); args.push(value.slice(0, -1).replace(/[\\%_]/g, '\\$&') + '%'); }
        else { where.push(`${not}(e.event_type = ?)`); args.push(value); }
        break;
      case 'class': where.push(`${not}(e.error_class = ?)`); args.push(value.toLowerCase()); break;
      case 'dashboard': {
        const ids = [...new Set([value, ...dashboards.filter(entry => String(entry.name ?? '').toLowerCase() === value.toLowerCase()).map(entry => entry.id)])];
        where.push(`${not}(e.scope IN (${ids.map(() => '?').join(', ')}))`); args.push(...ids); break;
      }
      case 'category': where.push(`${not}(e.category = ?)`); args.push(value.toLowerCase()); break;
      case 'group': where.push(`${not}(e.fingerprint = ?)`); args.push(value); break;
      case 'panel': where.push(`${not}(e.panel = ?)`); args.push(value); break;
      case 'id': where.push(`${not}(e.id = ?)`); args.push(value); break;
      case 'actor': where.push(`${not}(e.actor = ?)`); args.push(value); break;
      default: break;
    }
  }
  if (positive.length) { where.push('e.rid IN (SELECT rowid FROM event_fts WHERE event_fts MATCH ?)'); args.push(positive.join(' AND ')); }
  for (const fts of negative) { where.push('e.rid NOT IN (SELECT rowid FROM event_fts WHERE event_fts MATCH ?)'); args.push(fts); }
  return { sql: where.join(' AND '), args };
}

const COLUMNS = 'e.id, e.ts, e.received, e.severity, e.category, e.source_type, e.source_id, e.scope, e.resource, e.panel, e.event_type, e.error_class, e.message, e.fields, e.actor, e.correlation, e.fingerprint, e.restricted';

function rowToEvent(row, where) {
  let fields = {};
  try { fields = JSON.parse(row.fields); } catch {}
  return { ...row, fields, restricted: Boolean(row.restricted), stream: where.stream, seq: where.seq };
}

export function createQueryRunner({ dir, onDamaged = () => {} }) {
  let main = null, mainFile = null;
  const segments = new Map();
  function close() { for (const db of segments.values()) db.close(); segments.clear(); main?.close(); main = null; }
  function mainDb() {
    const path = join(dir, 'main.db');
    const file = statSync(path, { throwIfNoEntry: false })?.ino;
    if (file !== mainFile) { close(); mainFile = file; }
    main ??= openDatabase(path, { readOnly: true });
    return main;
  }
  function segmentDb(stream, file) {
    const path = join(dir, stream, file);
    let db = segments.get(path);
    if (!db) { db = openDatabase(path, { readOnly: true }); segments.set(path, db); }
    return db;
  }
  function readSegment({ stream, seq, file }, read) {
    let db;
    try { db = segmentDb(stream, file); return read(db); }
    catch (error) {
      if (!isDamaged(error)) { if (db) throw error; return undefined; }
      (db ?? error).close?.();
      segments.delete(join(dir, stream, file));
      try { onDamaged({ stream, seq }); } catch {}
      return null;
    }
  }
  function listSegments(from, to) {
    const live = new Set(mainDb().all('SELECT stream, file FROM segment').map(row => join(dir, row.stream, row.file)));
    for (const [path, db] of segments) if (!live.has(path)) { db.close(); segments.delete(path); }
    return mainDb().all('SELECT stream, seq, file, first_ts, last_ts FROM segment WHERE last_ts IS NOT NULL AND last_ts >= ? AND first_ts <= ? ORDER BY last_ts DESC', from, to);
  }
  function damagedOver(from, to) {
    const folder = mainDb().get("SELECT value FROM meta WHERE key = 'damaged-log'")?.value;
    if (!folder || !existsSync(join(dir, folder))) return false;
    try {
      const spans = JSON.parse(mainDb().get("SELECT value FROM meta WHERE key = 'damaged-log-spans'")?.value ?? '[]');
      return Array.isArray(spans) && spans.some(([first, last]) => last >= from && first <= to);
    } catch { return false; }
  }
  function withRepeats(events) {
    if (!events.length) return events;
    const rows = mainDb().all(`SELECT id, repeat, last_ts FROM event_repeat WHERE id IN (${events.map(() => '?').join(', ')})`, ...events.map(event => event.id));
    const map = new Map(rows.map(row => [row.id, row]));
    for (const event of events) { const r = map.get(event.id); event.repeat = r?.repeat ?? 1; if (r) event.last_ts = r.last_ts; }
    return events;
  }
  function withPersonal(events) {
    const restricted = events.filter(event => event.restricted);
    if (!restricted.length) return events;
    const rows = mainDb().all(`SELECT id, user_id, ip, username FROM personal WHERE id IN (${restricted.map(() => '?').join(', ')})`, ...restricted.map(event => event.id));
    const map = new Map(rows.map(row => [row.id, row]));
    for (const event of restricted) { const p = map.get(event.id); event.personal = p ? { user_id: p.user_id, ip: p.ip, username: p.username } : null; }
    return events;
  }
  function repeatsIn(segment, from, to, each = false) {
    const { stream, seq } = segment;
    return mainDb().get(`SELECT json_group_array(json_array(id, began, first, last, n)) AS list FROM (
      SELECT id, 0 AS began, MIN(first) AS first, MAX(last) AS last, SUM(n) AS n FROM event_repeat_time WHERE stream = ? AND seq = ? AND second BETWEEN ? AND ? AND first >= ? AND last <= ? GROUP BY id${each ? ', second' : ''}
      UNION ALL SELECT r.id, ?, NULL, r.last_ts, r.repeat - 1 FROM event_repeat r WHERE r.stream = ? AND r.seq = ? AND r.last_ts BETWEEN ? AND ?
        AND NOT EXISTS (SELECT 1 FROM event_repeat_time t WHERE t.stream = r.stream AND t.seq = r.seq AND t.second = r.last_ts / 1000 AND t.id = r.id))`,
    stream, seq, Math.floor(from / 1000), Math.floor(to / 1000), from, to, from, stream, seq, from, to).list;
  }
  function counted(segment, columns, tail, { from, to, filter, each }) {
    const repeats = repeatsIn(segment, from, to, each);
    return readSegment(segment, db => db.all(`WITH e AS MATERIALIZED (SELECT e.fingerprint AS f, e.severity, e.id, e.ts FROM event e WHERE ${filter.sql}),
      hit AS (SELECT f, severity, id, ts AS first, ts AS last, 1 AS n FROM e WHERE ts >= ?
        UNION ALL SELECT e.f, e.severity, e.id, COALESCE(r.value ->> 2, e.ts), r.value ->> 3, r.value ->> 4 FROM json_each(?) r CROSS JOIN e ON e.id = r.value ->> 0 AND e.ts >= r.value ->> 1)
      SELECT ${columns} FROM hit ${tail}`, ...filter.args, from, repeats));
  }
  function entriesIn(segment, filter, from, to) {
    return {
      sql: `${filter.sql} AND (e.ts >= ? OR e.id IN (SELECT value ->> 0 FROM json_each(?) WHERE value ->> 1 = 0))`,
      args: [...filter.args, from, segment.first_ts < from ? repeatsIn(segment, from, Math.min(to, from + GROUP_MAX_MS)) : '[]'],
    };
  }
  function deadlineFor(ms) { const end = Date.now() + ms; return () => Date.now() > end; }

  return {
    search({ query = '', from, to, scopes, restricted = false, dashboards, limit = 200, before = null, budgetMs = 10000, noted = true }) {
      const terms = parseQuery(query);
      const filter = buildFilter(terms, { from: from - GROUP_MAX_MS, to, scopes, restricted, dashboards });
      const late = deadlineFor(budgetMs);
      let results = [];
      let partial = false, damaged = false;
      for (const segment of listSegments(from - GROUP_MAX_MS, to)) {
        if (results.length > limit && segment.last_ts < results[limit - 1].ts) break;
        if (late()) { partial = true; break; }
        const shown = entriesIn(segment, filter, from, to);
        const cursor = before ? ' AND (e.ts < ? OR (e.ts = ? AND e.id < ?))' : '';
        const rows = readSegment(segment, db => db.all(`SELECT ${COLUMNS} FROM event e WHERE ${shown.sql}${cursor} ORDER BY e.ts DESC, e.id DESC LIMIT ?`, ...shown.args, ...(before ? [before.ts, before.ts, before.id] : []), limit + 1));
        if (!rows) { damaged ||= rows === null; continue; }
        results.push(...rows.map(row => rowToEvent(row, segment)));
        results.sort((a, b) => b.ts - a.ts || (a.id < b.id ? 1 : -1));
        if (results.length > limit) results = results.slice(0, limit + 1);
      }
      damaged ||= noted && damagedOver(from - GROUP_MAX_MS, to);
      partial ||= damaged;
      const more = results.length > limit;
      const events = withPersonal(withRepeats(results.slice(0, limit)));
      return { events, next: more || partial ? (events.length ? { ts: events.at(-1).ts, id: events.at(-1).id } : null) : null, partial, damaged, terms: terms.length };
    },
    facets({ query = '', from, to, scopes, restricted = false, dashboards, budgetMs = 8000 }) {
      const filter = buildFilter(parseQuery(query), { from: from - GROUP_MAX_MS, to, scopes, restricted, dashboards });
      const late = deadlineFor(budgetMs);
      const columns = ['severity', 'source_type', 'resource', 'event_type', 'error_class', 'scope'];
      const out = Object.fromEntries(columns.map(column => [column, new Map()]));
      let total = 0, partial = false, damaged = false;
      for (const segment of listSegments(from - GROUP_MAX_MS, to)) {
        if (late()) { partial = true; break; }
        const shown = entriesIn(segment, filter, from, to);
        const found = readSegment(segment, db => ({
          values: columns.map(column => db.all(`SELECT e.${column} AS v, COUNT(*) AS n FROM event e WHERE ${shown.sql} GROUP BY e.${column} ORDER BY n DESC LIMIT 25`, ...shown.args)),
          count: db.get(`SELECT COUNT(*) AS n FROM event e WHERE ${shown.sql}`, ...shown.args).n,
        }));
        if (!found) { damaged ||= found === null; continue; }
        for (const [index, column] of columns.entries()) {
          for (const row of found.values[index]) {
            if (row.v === null) continue;
            out[column].set(row.v, (out[column].get(row.v) ?? 0) + row.n);
          }
        }
        total += found.count;
      }
      damaged ||= damagedOver(from - GROUP_MAX_MS, to);
      const top = map => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value, count]) => ({ value, count }));
      return { total, partial: partial || damaged, damaged, facets: Object.fromEntries(columns.map(column => [column, top(out[column])])) };
    },
    histogram({ query = '', from, to, scopes, restricted = false, dashboards, buckets = 60, budgetMs = 8000 }) {
      const filter = buildFilter(parseQuery(query), { from: from - GROUP_MAX_MS, to, scopes, restricted, dashboards });
      const step = Math.max(1000, Math.ceil((to - from) / buckets));
      const late = deadlineFor(budgetMs);
      const counts = new Map();
      let partial = false, damaged = false;
      for (const segment of listSegments(from - GROUP_MAX_MS, to)) {
        if (late()) { partial = true; break; }
        const shown = entriesIn(segment, filter, from, to);
        const rows = readSegment(segment, db => db.all(`SELECT MAX(e.ts - ?, 0) / ? AS b, MIN(e.severity) AS worst, COUNT(*) AS n, SUM(e.severity <= 3) AS errors, SUM(e.severity = 4) AS warnings FROM event e WHERE ${shown.sql} GROUP BY b`, from, step, ...shown.args));
        if (!rows) { damaged ||= rows === null; continue; }
        for (const row of rows) {
          const index = Math.floor(row.b);
          const prior = counts.get(index) ?? { n: 0, errors: 0, warnings: 0 };
          counts.set(index, { n: prior.n + row.n, errors: prior.errors + row.errors, warnings: prior.warnings + row.warnings });
        }
      }
      damaged ||= damagedOver(from - GROUP_MAX_MS, to);
      const bars = [];
      for (let i = 0; i * step < to - from; i++) bars.push({ start: from + i * step, ...(counts.get(i) ?? { n: 0, errors: 0, warnings: 0 }) });
      return { step, bars, partial: partial || damaged, damaged };
    },
    context({ id, stream, seq, scopes, restricted = false, span = 50 }) {
      const segment = mainDb().get('SELECT stream, seq, file FROM segment WHERE stream = ? AND seq = ?', stream, seq);
      if (!segment) return null;
      const rows = readSegment(segment, db => {
        const pivot = db.get(`SELECT ${COLUMNS} FROM event e WHERE e.id = ?`, id);
        if (!pivot) return null;
        const visible = filter => buildFilter([], { from: 0, to: Number.MAX_SAFE_INTEGER, scopes, restricted }).sql + filter;
        const base = buildFilter([], { from: 0, to: Number.MAX_SAFE_INTEGER, scopes, restricted });
        if (!db.get(`SELECT 1 AS ok FROM event e WHERE ${base.sql} AND e.id = ?`, ...base.args, id)) return null;
        const before = db.all(`SELECT ${COLUMNS} FROM event e WHERE ${visible(' AND e.source_id = ? AND (e.ts < ? OR (e.ts = ? AND e.id < ?))')} ORDER BY e.ts DESC, e.id DESC LIMIT ?`, ...base.args, pivot.source_id, pivot.ts, pivot.ts, pivot.id, span);
        const after = db.all(`SELECT ${COLUMNS} FROM event e WHERE ${visible(' AND e.source_id = ? AND (e.ts > ? OR (e.ts = ? AND e.id > ?))')} ORDER BY e.ts ASC, e.id ASC LIMIT ?`, ...base.args, pivot.source_id, pivot.ts, pivot.ts, pivot.id, span);
        return [...after.reverse(), pivot, ...before];
      });
      if (!rows) return null;
      const events = rows.map(row => rowToEvent(row, segment));
      return { pivot: id, events: withPersonal(withRepeats(events)) };
    },
    groups({ query = '', from, to, scopes, restricted = false, dashboards, budgetMs = 8000 }) {
      const filter = buildFilter(parseQuery(query), { from: from - GROUP_MAX_MS, to, scopes, restricted, dashboards });
      const late = deadlineFor(budgetMs);
      const groups = new Map();
      let partial = false, damaged = false;
      for (const segment of listSegments(from - GROUP_MAX_MS, to)) {
        if (late()) { partial = true; break; }
        const rows = counted(segment, 'f, SUM(n) AS n, MIN(first) AS first, MAX(last) AS last, MIN(severity) AS severity, MAX(id) AS sample', 'GROUP BY f ORDER BY SUM(n) DESC LIMIT 200', { from, to, filter });
        if (!rows) { damaged ||= rows === null; continue; }
        for (const row of rows) {
          const prior = groups.get(row.f);
          if (!prior) groups.set(row.f, { fingerprint: row.f, count: row.n, first: row.first, last: row.last, severity: row.severity, sample: row.sample, stream: segment.stream, seq: segment.seq });
          else { prior.count += row.n; prior.first = Math.min(prior.first, row.first); if (row.last > prior.last) { prior.last = row.last; prior.sample = row.sample; prior.stream = segment.stream; prior.seq = segment.seq; } prior.severity = Math.min(prior.severity, row.severity); }
        }
      }
      const list = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 100);
      for (const group of list) {
        const segment = mainDb().get('SELECT stream, seq, file FROM segment WHERE stream = ? AND seq = ?', group.stream, group.seq);
        if (!segment) continue;
        const row = readSegment(segment, db => db.get(`SELECT ${COLUMNS} FROM event e WHERE e.id = ?`, group.sample) ?? undefined);
        damaged ||= row === null;
        if (row) group.event = rowToEvent(row, segment);
      }
      withRepeats(list.map(group => group.event).filter(Boolean));
      damaged ||= damagedOver(from - GROUP_MAX_MS, to);
      return { groups: list, partial: partial || damaged, damaged };
    },
    count({ query = '', from, to, scopes, restricted = false, dashboards, budgetMs = 5000 }) {
      const filter = buildFilter(parseQuery(query), { from: from - GROUP_MAX_MS, to, scopes, restricted, dashboards });
      const late = deadlineFor(budgetMs);
      let total = 0;
      for (const segment of listSegments(from - GROUP_MAX_MS, to)) {
        if (late()) break;
        total += counted(segment, 'SUM(n) AS n', '', { from, to, filter })?.[0].n ?? 0;
      }
      return total;
    },
    busiest({ query = '', from, to, span, scopes, restricted = false, dashboards, budgetMs = 5000 }) {
      const filter = buildFilter(parseQuery(query), { from: from - GROUP_MAX_MS, to, scopes, restricted, dashboards });
      const late = deadlineFor(budgetMs);
      const times = [];
      for (const segment of listSegments(from - GROUP_MAX_MS, to)) {
        if (late()) break;
        for (const row of counted(segment, 'first, last, n', '', { from, to, filter, each: true }) ?? []) times.push(row);
      }
      const short = times.filter(({ first, last }) => last - first <= span).sort((a, b) => a.first - b.first);
      let most = 0, sum = 0, end = 0;
      for (const { first, n } of short) {
        while (end < short.length && short[end].last <= first + span) sum += short[end++].n;
        most = Math.max(most, sum);
        sum -= n;
      }
      return most;
    },
    oldest() {
      const row = mainDb().get('SELECT MIN(first_ts) AS t FROM segment');
      return row?.t ?? null;
    },
    close,
  };
}
