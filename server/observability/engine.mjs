import { parentPort, workerData } from 'node:worker_threads';
import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createPort } from './rpc.mjs';
import { createStorage, selfTest } from './storage.mjs';
import { openDatabase, hasFts5, sqliteVersion } from './sqlite.mjs';
import { MAIN_SCHEMA } from './schema.mjs';
import { createRedactor } from './redact.mjs';
import { createIngest } from './ingest.mjs';
import { createMonitoring, availability } from './monitors.mjs';
import { runDns, runHttp, runPing, runTcp, runTls } from './checks.mjs';
import { createNotifier } from './notify.mjs';
import { createDockerClient, checkContainer, statsSummary } from './docker.mjs';
import { createMetrics, createHostSampler } from './metrics.mjs';
import { canonicalAddress, createSyslogServer } from './syslog.mjs';
import { createQueryRunner, unknownDashboard } from './query.mjs';
import { cleanSettings, DEFAULT_SETTINGS } from './definitions.mjs';
import { STUDIO_SCOPE, plural, serverTimeZone } from './model.mjs';
import { DEFAULT_PLATFORM } from '../platform.mjs';

const config = workerData ?? {};
const dir = config.dir;
const health = { status: 'starting', storage: 'unknown', reason: null, journal: null, fts: null, sqlite: null };
let defs = { settings: structuredClone(DEFAULT_SETTINGS), monitors: [], maintenance: [], channels: [], views: [], sources: [], alerts: [], overrides: {} };
let definitionsLoaded = false;
let dashboards = new Map();
let dockerServers = {};
const removedScope = scope => dashboards.size > 0 && scope !== STUDIO_SCOPE && !dashboards.has(scope);
const boundRaw = new Map();
let ca;

let storage = null, db;
const REMOVED_PERSON = 'removed person';
const DISK_FULL = 'History and logs are paused: the disk is full. Monitoring keeps running.';
const diskFull = error => /\bfull\b|ENOSPC/.test(`${error.code} ${error.message}`);
function openHistory() {
  if (!hasFts5()) throw Object.assign(new Error('SQLite FTS5 is missing'), { code: 'OBSERVABILITY_FTS5_MISSING' });
  selfTest(dir);
  return createStorage({ dir, journal: config.journal ?? 'WAL' });
}
function historyOpened(opened) {
  storage = opened;
  health.storage = 'ok';
  health.journal = storage.journalMode;
  health.reason = health.journal.toLowerCase() === 'wal' ? null : 'The history folder does not support write-ahead logging; Studio uses a slower, safer mode.';
  health.fts = true;
}
function historyPaused(error) {
  health.storage = 'unavailable';
  health.reason = diskFull(error) ? DISK_FULL : `History and logs are paused: the history folder can't be used (${error.code ?? error.message}). Monitoring keeps running.`;
}
try {
  historyOpened(openHistory());
  db = storage.main;
} catch (error) {
  historyPaused(error);
  db = openDatabase(':memory:', { journal: 'DELETE' });
  db.exec(MAIN_SCHEMA);
}
try { health.sqlite = sqliteVersion(); } catch {}

const redactor = createRedactor();
function batchMs() {
  try { return cleanSettings({ batchSeconds: defs.settings.batchSeconds }, DEFAULT_SETTINGS).batchSeconds * 1000; }
  catch { return DEFAULT_SETTINGS.batchSeconds * 1000; }
}
const newIngest = () => createIngest({ storage, redactor, batchMs: batchMs(), onDropped: count => log({ source_type: 'studio', source_id: 'logs', category: 'application', severity: 4, event_type: 'logs.dropped', message: `${plural(count, 'log event')} ${count === 1 ? 'was' : 'were'} not kept in the last minute (rate limit, full queue or too large).`, fields: { count } }) });
let ingest = storage ? newIngest() : null;
let droppedWithoutStorage = 0;
function log(event) {
  if (ingest) return ingest.add(event);
  droppedWithoutStorage++;
  return null;
}
const setFileAside = ({ stream, seq }) => storage?.streams[stream].setAside(seq);
const newQueries = () => createQueryRunner({ dir, onDamaged: setFileAside });
let queries = storage ? newQueries() : null;

let metrics = createMetrics({ db, onEvent: log });
const notifier = createNotifier({ db, smtp: config.smtp ?? null, siteName: () => config.siteName ?? 'Homepage Studio', accent: async () => config.accent ?? DEFAULT_PLATFORM.accent, publicOrigin: config.publicOrigin ?? null, ca: () => ca, onEvent: log, mask: text => clean(text) });

const effective = monitor => {
  const override = defs.overrides?.[monitor.id];
  return override ? { ...monitor, notify: override.notify ?? monitor.notify, paused: override.paused ?? monitor.paused } : monitor;
};

async function runCheck(monitor) {
  const timeoutMs = monitor.timeout * 1000;
  const family = monitor.family ?? 'auto';
  switch (monitor.type) {
    case 'http': return runHttp(monitor.http, { timeoutMs, ca, family, mask: clean });
    case 'tcp': return runTcp(monitor.tcp, { timeoutMs, family });
    case 'ping': return runPing(monitor.ping, { timeoutMs, family });
    case 'dns': return runDns(monitor.dns, { timeoutMs });
    case 'tls': return runTls(monitor.tls, { timeoutMs, ca, family });
    case 'docker': {
      const server = dockerServers[monitor.id];
      if (!server) return { ok: false, cls: 'not-found', message: `No Docker server called ${monitor.docker.server} in this dashboard's docker.yaml` };
      const client = createDockerClient(server, { timeoutMs });
      const result = await checkContainer(client, monitor.docker);
      if (result.docker?.kind === 'container' && result.docker.status === 'running') {
        try {
          const stats = statsSummary(await client.stats(result.docker.id));
          for (const [name, value, meta] of [['cpu', stats.cpu, { label: 'CPU', unit: '%', format: 'percent' }], ['memory', stats.memory, { label: 'Memory', format: 'bytes' }], ['memory_percent', stats.memoryPercent, { label: 'Memory of limit', unit: '%', format: 'percent' }]]) metrics.record(monitor.scope, `container:${monitor.id}`, name, value, meta);
          result.docker.stats = stats;
        } catch {}
      }
      return result;
    }
    default: return { ok: false, cls: 'internal', message: 'Unknown monitor type' };
  }
}

const monitoring = createMonitoring({
  db,
  definitions: () => ({ ...defs, monitors: defs.monitors.map(effective) }),
  loaded: () => definitionsLoaded,
  runCheck: async monitor => {
    const result = await runCheck(monitor);
    for (const part of [result, result.warning]) if (part?.message) part.message = clean(part.message);
    if (result.answer) result.answer = result.answer.map(clean);
    return result;
  },
  onEvent: log,
  onTransition: change => {
    notifyTransition({ ...change, monitor: effective(change.monitor) });
  },
  onResult: (monitor, result) => {
    if (result?.docker) docker.track(monitor, result.docker);
    certificateWarning(effective(monitor), result);
    if (Number.isFinite(result?.ms) && result.ok) metrics.record(monitor.scope, `monitor:${monitor.id}`, 'response_ms', result.ms, { label: 'Response time', unit: 'ms', format: 'duration' });
  },
});

const dashboardName = scope => (scope === STUDIO_SCOPE ? 'Studio' : dashboards.get(scope)?.name ?? 'a dashboard');
const timeText = ts => `${new Date(ts).toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })} (${serverTimeZone()})`;
function message(monitor, kind, result, opened = null) {
  const titles = { down: `${monitor.name} is down`, up: `${monitor.name} is up again`, certificate: `${monitor.name}: certificate expires soon`, reminder: `${monitor.name} is still down` };
  const lines = [];
  if (kind === 'down' || kind === 'reminder') lines.push(result?.message ?? 'No answer');
  if (kind === 'up' && opened !== null) lines.push(`Down for ${plural(Math.max(1, Math.round((Date.now() - opened) / 60000)), 'minute')}`);
  if (kind === 'certificate') lines.push(result?.warning?.message ?? 'The certificate expires soon');
  lines.push(`Dashboard: ${dashboardName(monitor.scope)}`);
  lines.push(`At ${timeText(Date.now())}`);
  return { title: titles[kind], text: lines.join('\n'), urgent: kind === 'down' || kind === 'reminder', scope: monitor.scope, topic: kind === 'certificate' ? null : monitor.id, path: `/studio/operations#monitor/${encodeURIComponent(monitor.id)}`, data: { monitor: monitor.name, state: kind === 'certificate' ? 'warning' : kind === 'up' ? 'up' : 'down', dashboard: dashboardName(monitor.scope), at: new Date().toISOString() } };
}
const noticeFailed = (notice, names) => `${notice} notice could not be sent to ${names}`;
function channelsFor(monitor) { return (monitor.notify?.channels ?? []).map(id => defs.channels.find(channel => channel.id === id)).filter(Boolean); }
const recovering = new Map();
function recovered({ monitor, previous, since, state, incident }) {
  if (previous === 'maintenance') {
    const told = db.get('SELECT id FROM incident WHERE monitor_id = ? AND closed = ? AND notified IS NOT NULL', monitor.id, since);
    if (told) recovering.set(monitor.id, told);
  }
  const waiting = recovering.get(monitor.id);
  if (state === 'up' || state === 'down') recovering.delete(monitor.id);
  if (state !== 'up') return null;
  if (previous !== 'down') return waiting ?? null;
  return { id: incident?.id, opened: db.get('SELECT opened FROM incident WHERE id = ?', incident?.id ?? null)?.opened ?? incident?.opened };
}
function notifyTransition(change) {
  const { monitor, state, result, keep } = change;
  const recovery = recovered(change);
  const channels = channelsFor(monitor);
  if (!channels.length) return;
  let kind = null;
  if (state === 'down' && monitor.notify.down !== false) kind = 'down';
  if (recovery && monitor.notify.up !== false) kind = 'up';
  if (!kind) return;
  const body = message(monitor, kind, result, recovery?.opened);
  const failed = new Set();
  const incident = recovery?.id ?? change.incident?.id;
  const ts = Date.now();
  const notice = kind === 'down' ? 'Down' : 'Recovery';
  const lines = () => {
    const names = sent => channels.filter(channel => failed.has(channel) !== sent).map(channel => channel.name).join(', ');
    for (const text of [names(true) && `${notice} notice sent to ${names(true)}`, names(false) && noticeFailed(notice, names(false))].filter(Boolean)) monitoring.incidentEvent(incident, 'notified', text, null, ts);
  };
  const settled = channel => sent => {
    if (sent || !incident) return;
    failed.add(channel);
    try { db.transaction(() => { if (db.run("DELETE FROM incident_event WHERE incident_id = ? AND ts = ? AND kind = 'notified'", incident, ts).changes) lines(); }); } catch {}
  };
  for (const channel of channels) notifier.deliver(channel, body, { settled: settled(channel) });
  if (incident) {
    if (kind === 'down') reminded.set(incident, ts);
    keep(() => {
      db.run('UPDATE incident SET notified = ? WHERE id = ?', ts, incident);
      lines();
    });
  }
}
const certNotified = new Map();
function certificateWarning(monitor, result) {
  if (!result?.warning || result.warning.cls !== 'tls-expired' || monitor.notify?.certificate === false) return;
  const last = certNotified.get(monitor.id) ?? Number(db.get('SELECT last_fired FROM alert_state WHERE rule_id = ?', 'cert:' + monitor.id)?.last_fired ?? 0);
  if (Date.now() - last < 86400e3) return;
  certNotified.set(monitor.id, Date.now());
  try { db.run('INSERT OR REPLACE INTO alert_state (rule_id, last_fired) VALUES (?, ?)', 'cert:' + monitor.id, Date.now()); } catch {}
  log({ source_type: 'monitor', source_id: monitor.id, scope: monitor.scope, resource: monitor.name, category: 'monitoring', severity: 4, event_type: 'monitor.certificate', error_class: 'tls-expired', message: `${monitor.name}: ${result.warning.message}` });
  for (const channel of channelsFor(monitor)) notifier.deliver(channel, message(monitor, 'certificate', result));
}
const reminded = new Map();
function reminders() {
  for (const [id, state] of monitoring.states()) {
    if (state.state !== 'down' || !state.incident_id) continue;
    const incident = db.get('SELECT * FROM incident WHERE id = ?', state.incident_id) ?? { id: state.incident_id, opened: state.since };
    const monitor = monitoring.byId(id);
    if (!monitor || incident.closed || incident.ack_at) continue;
    const m = effective(monitor);
    const every = m.notify?.resendMinutes ?? 0;
    if (!every || Date.now() - Math.max(incident.notified ?? incident.opened, reminded.get(incident.id) ?? 0) < every * 60e3) continue;
    const body = message(m, 'reminder', { message: clean(state.last_message) });
    reminded.set(incident.id, Date.now());
    for (const channel of channelsFor(m)) notifier.deliver(channel, body);
    try { db.run('UPDATE incident SET notified = ? WHERE id = ?', Date.now(), incident.id); } catch {}
  }
}

const docker = (() => {
  const followers = new Map();
  const eventStreams = new Map();
  const known = new Map();
  const serverKey = server => JSON.stringify([server.socket ?? null, server.host ?? null, server.port ?? null]);
  function saveCursor(entry) {
    if (!entry.cursor) return;
    entry.saved = Date.now();
    try { db.run('INSERT OR REPLACE INTO docker_cursor (endpoint, container, since) VALUES (?, ?, ?)', ...entry.cursor); } catch {}
    entry.cursor = null;
  }
  function track(monitor, info) {
    if (info.kind !== 'container' || !info.id) return;
    const set = known.get(info.id) ?? new Set();
    set.add(monitor.id);
    known.set(info.id, set);
  }
  async function sync() {
    const wanted = new Map();
    const servers = new Map();
    for (const monitor of defs.monitors.filter(item => item.type === 'docker')) {
      const server = dockerServers[monitor.id];
      if (!server) continue;
      servers.set(serverKey(server), server);
      if (monitor.docker.collectLogs && !monitor.paused) wanted.set(`${monitor.id}`, { monitor, server });
    }
    for (const [key, follower] of followers) if (!wanted.has(key)) { follower.res?.destroy(); followers.delete(key); }
    for (const [key, { monitor, server }] of wanted) if (!followers.has(key)) follow(key, monitor, server);
    for (const [key, res] of eventStreams) if (!servers.has(key)) { res?.destroy(); eventStreams.delete(key); }
    for (const [key, server] of servers) if (!eventStreams.has(key)) watchEvents(key, server);
  }
  async function follow(key, monitor, server) {
    const entry = { res: null, monitorId: monitor.id };
    followers.set(key, entry);
    try {
      const client = createDockerClient(server);
      const found = await client.containers({ name: [monitor.docker.container] });
      const container = found.find(item => item.Names?.some(name => name.replace(/^\//, '') === monitor.docker.container));
      if (!container) { followers.delete(key); return; }
      const cursorKey = serverKey(server);
      const since = db.get('SELECT since FROM docker_cursor WHERE endpoint = ? AND container = ?', cursorKey, container.Id)?.since;
      entry.res = await client.logs(container.Id, line => {
        if (since && line.ts <= since) return;
        log({ source_type: 'docker', source_id: container.Id.slice(0, 12), scope: monitor.scope, resource: monitor.name, category: 'infrastructure', severity: line.stream === 'stderr' ? (/\b(error|fatal|panic|exception)\b/i.test(line.line) ? 3 : 5) : (/\b(error|fatal|panic)\b/i.test(line.line) ? 3 : /\bwarn(ing)?\b/i.test(line.line) ? 4 : 6), event_type: 'container.log', ts: line.ts, message: line.line, fields: { container: monitor.docker.container, stream: line.stream } });
        entry.cursor = [cursorKey, container.Id, line.ts];
        if (Date.now() - (entry.saved ?? 0) > 5000) saveCursor(entry);
      }, { since, follow: true, tty: Boolean(container.Labels?.tty) });
      entry.res.on('close', () => { saveCursor(entry); if (followers.get(key) === entry) { followers.delete(key); setTimeout(() => sync().catch(() => {}), 30000).unref?.(); } });
    } catch (error) {
      followers.delete(key);
      log({ source_type: 'docker', source_id: 'logs', scope: monitor.scope, resource: monitor.name, category: 'infrastructure', severity: 4, event_type: 'container.logs-unavailable', message: `Container logs for ${monitor.docker.container} aren't available: ${error.message}` });
      setTimeout(() => sync().catch(() => {}), 60000).unref?.();
    }
  }
  async function watchEvents(key, server) {
    eventStreams.set(key, null);
    try {
      const res = await createDockerClient(server).events(event => {
        const action = String(event.Action ?? event.status ?? '').split(':')[0];
        if (!['start', 'stop', 'die', 'restart', 'kill', 'oom', 'health_status', 'pause', 'unpause'].includes(action)) return;
        const id = event.id ?? event.Actor?.ID;
        const name = event.Actor?.Attributes?.name ?? id?.slice(0, 12);
        const monitors = [...(known.get(id) ?? [])].map(mid => monitoring.byId(mid)).filter(Boolean);
        const severity = action === 'oom' || (action === 'die' && event.Actor?.Attributes?.exitCode && event.Actor.Attributes.exitCode !== '0') ? 3 : action === 'health_status' && /unhealthy/.test(event.Action) ? 4 : 5;
        const text = `${name}: ${action === 'health_status' ? event.Action.replace('health_status: ', 'health ') : action}${event.Actor?.Attributes?.exitCode ? ` (exit code ${event.Actor.Attributes.exitCode})` : ''}`;
        const ts = event.timeNano ? Math.floor(Number(event.timeNano) / 1e6) : Date.now();
        log({ source_type: 'docker', source_id: 'events', category: 'infrastructure', severity, event_type: `container.${action}`, resource: name, message: text, ts, fields: { container: name } });
        for (const monitor of monitors) {
          log({ source_type: 'docker', source_id: id?.slice(0, 12) ?? 'events', scope: monitor.scope, resource: monitor.name, category: 'infrastructure', severity, event_type: `container.${action}`, message: text, ts, fields: { container: name } });
          if (['die', 'stop', 'oom', 'start', 'restart'].includes(action) || /unhealthy|healthy/.test(event.Action)) monitoring.checkNow(monitor.id);
        }
      });
      eventStreams.set(key, res);
      res.on('close', () => { if (eventStreams.get(key) === res) { eventStreams.delete(key); setTimeout(() => sync().catch(() => {}), 30000).unref?.(); } });
    } catch {
      eventStreams.delete(key);
      setTimeout(() => sync().catch(() => {}), 60000).unref?.();
    }
  }
  return { sync, track, close() { for (const f of followers.values()) { saveCursor(f); f.res?.destroy(); } for (const r of eventStreams.values()) r?.destroy(); followers.clear(); eventStreams.clear(); } };
})();

let syslog = null, syslogConfig = null;
async function syncSyslog() {
  const wanted = config.signIn && defs.settings.syslog?.enabled && defs.sources.some(source => source.kind === 'syslog') ? defs.settings.syslog : null;
  const key = wanted ? JSON.stringify(wanted) : null;
  if (key === syslogConfig) return;
  if (syslog) { await syslog.close().catch(() => {}); syslog = null; }
  syslogConfig = key;
  if (!wanted) { health.syslog = null; return; }
  try {
    const senderOf = address => defs.sources.find(item => item.kind === 'syslog' && !removedScope(item.scope) && canonicalAddress(item.address) === address);
    syslog = createSyslogServer({ port: wanted.port, udp: wanted.udp, tcp: wanted.tcp, allow: address => Boolean(senderOf(address)), onRefused: () => { unknownSenders++; }, onTooLarge: () => handlers.notKept({ count: 1 }), onError: error => { health.syslog = `Syslog can't listen on port ${wanted.port}: ${error.code ?? error.message}`; log({ source_type: 'syslog', source_id: 'listener', category: 'application', severity: 3, event_type: 'syslog.listen-failed', message: health.syslog }); }, onMessage: (parsed, address) => {
      const source = senderOf(address);
      if (!source) { unknownSenders++; return; }
      log({ source_type: 'syslog', source_id: source.id, scope: source.scope, resource: source.resource || source.name, category: 'infrastructure', severity: parsed.severity, ts: parsed.ts, event_type: 'syslog.message', message: parsed.message, fields: { host: parsed.host, app: parsed.app, facility: parsed.facility } });
    } });
    health.syslog = null;
  } catch (error) { health.syslog = `Syslog couldn't start: ${error.message}`; }
}
let unknownSenders = 0;

const alerted = new Map();
const evaluated = new Map();
function evaluateAlerts() {
  if (!queries || !defs.alerts.length) return;
  ingest.flush();
  for (const rule of defs.alerts) {
    const last = Math.max(alerted.get(rule.id) ?? 0, Number(db.get('SELECT last_fired FROM alert_state WHERE rule_id = ?', rule.id)?.last_fired ?? 0));
    const before = evaluated.get(rule.id);
    evaluated.delete(rule.id);
    if (Date.now() - last < rule.quietMinutes * 60e3) continue;
    const to = Date.now(), span = rule.minutes * 60e3, search = { query: rule.query, to, scopes: null, restricted: true, dashboards: [...dashboards.values()] };
    let count = 0;
    try {
      count = queries.count({ ...search, from: to - span });
      if (count < rule.threshold && before < to && queries.count({ ...search, from: before - span }) >= rule.threshold) count = queries.busiest({ ...search, from: before - span, span });
    } catch { continue; }
    if (count < rule.threshold) { evaluated.set(rule.id, to); continue; }
    alerted.set(rule.id, to);
    try { db.run('INSERT OR REPLACE INTO alert_state (rule_id, last_fired) VALUES (?, ?)', rule.id, to); } catch {}
    log({ source_type: 'studio', source_id: 'alerts', category: 'monitoring', severity: 4, event_type: 'alert.fired', resource: rule.name, message: `Log alert “${rule.name}”: ${plural(count, 'matching event')} in ${plural(rule.minutes, 'minute')}` });
    for (const channel of rule.channels.map(id => defs.channels.find(item => item.id === id)).filter(Boolean)) notifier.deliver(channel, { title: `Log alert: ${rule.name}`, text: `${plural(count, 'event')} matched “${rule.query}” within ${plural(rule.minutes, 'minute')}.`, urgent: true, path: `/studio/operations#logs?q=${encodeURIComponent(rule.query)}`, data: { alert: rule.name, count } });
  }
}

const hostSample = createHostSampler({ stateRoot: config.stateRoot ?? dir });
let mainMetrics = {};
function selfMetrics() {
  const stats = ingest?.stats() ?? { queued: 0, dropped: droppedWithoutStorage, written: 0 };
  const values = { queue: stats.queued, written: stats.written, running_checks: monitoring.running, ...mainMetrics };
  for (const [name, value] of Object.entries(values)) metrics.record(STUDIO_SCOPE, 'studio', name, value, { label: name.replace(/_/g, ' ') });
}
function hostMetrics() {
  const sample = hostSample();
  const meta = { cpu: { label: 'CPU', unit: '%', format: 'percent' }, memory: { label: 'Memory', format: 'bytes' }, memoryPercent: { label: 'Memory used', unit: '%', format: 'percent' }, diskFree: { label: 'Free disk', format: 'bytes' }, diskPercent: { label: 'Disk used', unit: '%', format: 'percent' } };
  for (const [name, value] of Object.entries(sample)) metrics.record(STUDIO_SCOPE, 'host', name.replace(/[A-Z]/g, c => '_' + c.toLowerCase()), value, meta[name]);
}
const HISTORY_COPY = ['monitor_state', 'incident', 'incident_event', 'check_result', 'delivery', 'alert_state', 'docker_cursor'].map(table => `INSERT OR REPLACE INTO saved.${table} SELECT * FROM main.${table};`).join('\n')
  + ['check_hour', 'check_day'].map(table => `INSERT INTO saved.${table} SELECT * FROM main.${table} WHERE true ON CONFLICT (monitor_id, start) DO UPDATE SET ${['up', 'down', 'maint', 'unknown', 'ms_sum', 'ms_n'].map(column => `${column} = ${column} + excluded.${column}`).join(', ')},
    ms_min = MIN(COALESCE(ms_min, excluded.ms_min), COALESCE(excluded.ms_min, ms_min)), ms_max = MAX(COALESCE(ms_max, excluded.ms_max), COALESCE(excluded.ms_max, ms_max));`).join('\n');
function resumeHistory() {
  if (storage) return;
  let opened;
  try {
    opened = openHistory();
    db.run('ATTACH ? AS saved', join(dir, 'main.db'));
    try { db.transaction(() => db.exec(HISTORY_COPY)); } finally { db.exec('DETACH saved'); }
  } catch (error) { opened?.close(); historyPaused(error); return; }
  const { close } = db;
  Object.assign(db, opened.main);
  close();
  historyOpened(opened);
  metrics = createMetrics({ db, onEvent: log });
  ingest = newIngest();
  ingest.leftOut(droppedWithoutStorage);
  ingest.start();
  queries = newQueries();
  monitoring.closeOrphans();
}
let unsaved = null, failuresSeen = 0;
function checkSaving() {
  const { writeFailures = 0, lastFailure } = ingest?.stats() ?? {};
  let problem = writeFailures > failuresSeen ? lastFailure : null;
  failuresSeen = writeFailures;
  try { selfMetrics(); if (unsaved) selfTest(dir); } catch (error) { problem ??= error; }
  unsaved = problem;
}
const unsavedReason = () => (diskFull(unsaved) ? DISK_FULL : `History and logs can't be saved (${unsaved.errstr ?? unsaved.code ?? unsaved.message}). Monitoring keeps running.`);
let storageWarnedAt = 0;
function retention() {
  if (!storage) return;
  const s = defs.settings;
  try {
    ingest?.flush();
    const removed = storage.retain({ logDays: s.logDays, auditDays: s.auditDays, budgetBytes: s.budgetMB * 1024 * 1024 });
    if (removed.length) log({ source_type: 'studio', source_id: 'logs', category: 'application', severity: 5, event_type: 'logs.retention', message: `Removed ${removed.length} old log file${removed.length === 1 ? '' : 's'} (${[...new Set(removed.map(item => item.reason === 'age' ? 'past the keep time' : 'over the disk budget'))].join(', ')})` });
    metrics.prune(s.metricDays);
    db.run('DELETE FROM personal WHERE ts < ?', Date.now() - 30 * 86400e3);
    db.run('DELETE FROM delivery WHERE ts < ?', Date.now() - 30 * 86400e3);
    const usage = storage.usage();
    if (usage.total > s.budgetMB * 1024 * 1024 * 0.8 && Date.now() - storageWarnedAt > 86400e3) {
      storageWarnedAt = Date.now();
      log({ source_type: 'studio', source_id: 'logs', category: 'application', severity: 4, event_type: 'logs.budget', message: `Monitoring and logs use ${Math.round(usage.total / 1048576)} MB of the ${s.budgetMB} MB budget.` });
    }
    const closed = db.all("SELECT stream, seq FROM segment WHERE closed = 1 ORDER BY seq DESC LIMIT 3");
    for (const segment of closed) storage.streams[segment.stream].mergeStep(segment.seq);
  } catch (error) {
    log({ source_type: 'studio', source_id: 'logs', category: 'application', severity: 3, event_type: 'logs.retention-failed', message: `Clean-up of old logs failed: ${error.code ?? error.message}` });
  }
}

function monitorSummary(monitor, { withBars = false } = {}) {
  const state = monitoring.state(monitor.id);
  const out = { id: monitor.id, name: monitor.name, scope: monitor.scope, type: monitor.type, card: Boolean(monitor.card), panel: monitor.panel ?? null, tags: monitor.tags ?? [], paused: Boolean(effective(monitor).paused), interval: monitor.interval, target: targetText(monitor), state: state?.state ?? 'unknown', since: state?.since ?? null, lastCheck: state?.last_check ?? null, ms: state?.last_ms ?? null, code: state?.last_code ?? null, errorClass: state?.last_class ?? null, message: clean(state?.last_message ?? null), certExpires: state?.cert_expires ?? null, incident: state?.incident_id ?? null, warning: state?.details?.warning ?? null };
  if (withBars) {
    const since = Date.now() - 24 * 3600e3;
    const hours = db.all('SELECT start, up, down, maint, unknown FROM check_hour WHERE monitor_id = ? AND start >= ? ORDER BY start', monitor.id, since - 3600e3);
    out.day = availability(hours);
    out.bars = hours.map(row => ({ start: row.start, up: row.up, down: row.down, maint: row.maint }));
  }
  return out;
}
const clean = text => (text === null || text === undefined ? text : redactor.text(String(text)));
const cleanIncident = incident => ({ ...incident, cause: clean(incident.cause) });
function safeUrl(value) {
  try { const url = new URL(value); return `${url.protocol}//${url.host}${url.pathname}`; }
  catch { return clean(value); }
}
function targetText(monitor) {
  switch (monitor.type) {
    case 'http': return clean(safeUrl(monitor.http.url));
    case 'tcp': return `${monitor.tcp.host}:${monitor.tcp.port}`;
    case 'ping': return monitor.ping.host;
    case 'dns': return `${monitor.dns.name} (${monitor.dns.recordType})`;
    case 'tls': return `${monitor.tls.host}:${monitor.tls.port}`;
    case 'push': return 'Push URL';
    case 'docker': return `${monitor.docker.container} on ${monitor.docker.server}`;
    case 'group': return plural(monitor.group.members.length, 'monitor');
    default: return '';
  }
}
const visible = (scopes, scope) => !Array.isArray(scopes) || scopes.includes(scope);

const handlers = {
  definitions({ definitions, dashboards: list, docker: servers, siteName, accent }) {
    if (siteName) config.siteName = siteName;
    if (accent) config.accent = accent;
    defs = { ...defs, ...definitions, overrides: definitions.overrides ?? {} };
    definitionsLoaded = true;
    ingest?.setBatch(batchMs());
    if (list) dashboards = new Map(list.map(item => [item.id, item]));
    dockerServers = servers ?? {};
    if (list) for (const id of [...boundRaw.keys()]) if (!dashboards.has(id)) { boundRaw.delete(id); monitoring.dropDashboard(id); }
    for (const [id, list] of boundRaw) monitoring.setBound(id, list.map(effective));
    docker.sync().catch(() => {});
    syncSyslog().catch(() => {});
    return { ok: true };
  },
  secrets({ list }) { redactor.setSecrets(new Map(list)); return { count: redactor.secretCount }; },
  ca({ pem }) { ca = Array.isArray(pem) && pem.length ? [...pem] : undefined; return { ok: true }; },
  log(events) { for (const event of Array.isArray(events) ? events : [events]) log(event); },
  damaged: setFileAside,
  notKept({ count }) { if (ingest) ingest.leftOut(count); else droppedWithoutStorage += count; },
  mainMetrics(values) { mainMetrics = values ?? {}; },
  bound({ dashboardId, monitors }) { boundRaw.set(dashboardId, monitors); monitoring.setBound(dashboardId, monitors.map(effective)); return { count: monitors.length }; },
  dropDashboard({ id }) { boundRaw.delete(id); monitoring.dropDashboard(id); metrics.dropScope(id); return { ok: true }; },
  panelStatus({ dashboardId }) {
    const out = {};
    for (const monitor of monitoring.bound(dashboardId)) {
      const state = monitoring.state(monitor.id);
      if (!state) continue;
      out[monitor.panel] = { state: ['up', 'down', 'pending', 'maintenance', 'paused', 'unreachable'].includes(state.state) ? state.state : 'unknown', ms: state.last_ms ?? null, code: state.last_code ?? null, since: state.since, checked: state.last_check ?? null, errorClass: state.state === 'down' || state.state === 'pending' ? state.last_class : null, warning: state.details?.warning?.message ?? null };
    }
    return { panels: out };
  },
  monitors({ scopes }) {
    return { monitors: monitoring.monitors().filter(monitor => visible(scopes, monitor.scope)).map(monitor => monitorSummary(monitor, { withBars: true })) };
  },
  monitor({ id, scopes }) {
    const monitor = monitoring.byId(id);
    if (!monitor || !visible(scopes, monitor.scope)) return null;
    const history = monitoring.history(id);
    history.recent = history.recent.map(item => ({ ...item, message: clean(item.message) }));
    const incidents = db.all('SELECT * FROM incident WHERE monitor_id = ? ORDER BY opened DESC LIMIT 20', id).map(cleanIncident);
    return { monitor: monitorSummary(monitor), history, incidents, series: metrics.list([monitor.scope]).filter(series => series.resource === `monitor:${id}` || series.resource === `container:${id}`) };
  },
  overview({ scopes, admin }) {
    const list = monitoring.monitors().filter(monitor => visible(scopes, monitor.scope));
    const counts = { up: 0, down: 0, pending: 0, maintenance: 0, paused: 0, unreachable: 0, unknown: 0 };
    for (const monitor of list) { const s = effective(monitor).paused ? 'paused' : monitoring.state(monitor.id)?.state ?? 'unknown'; counts[s] = (counts[s] ?? 0) + 1; }
    const open = db.all('SELECT * FROM incident WHERE closed IS NULL ORDER BY opened DESC').filter(incident => visible(scopes, incident.scope));
    const attention = [];
    for (const monitor of list) {
      const state = monitoring.state(monitor.id);
      if (state?.cert_expires && state.cert_expires - Date.now() < 14 * 86400e3) attention.push({ kind: 'certificate', monitor: monitor.id, scope: monitor.scope, name: monitor.name, text: state.cert_expires < Date.now() ? 'Certificate has expired' : `Certificate expires in ${plural(Math.max(0, Math.floor((state.cert_expires - Date.now()) / 86400e3)), 'day')}` });
      else if (state?.details?.warning && state.state === 'up') attention.push({ kind: 'warning', monitor: monitor.id, scope: monitor.scope, name: monitor.name, text: state.details.warning.message });
    }
    if (admin) {
      if (dashboards.size) for (const alert of defs.alerts) if (unknownDashboard(alert.query, [...dashboards.values()]) !== null) attention.push({ kind: 'alert', name: alert.name, text: 'Its search names a dashboard that no longer exists' });
      for (const id of notifier.failing()) { const channel = defs.channels.find(item => item.id === id); if (channel) attention.push({ kind: 'channel', name: channel.name, text: 'Notifications are failing to send' }); }
      const { storage: saving, reason } = studioHealth();
      if (saving !== 'ok' || reason) attention.push({ kind: 'storage', name: 'Studio', text: reason });
      const loggedAside = storage && db.get("SELECT value FROM meta WHERE key = 'damaged-log'")?.value;
      if (storage && existsSync(dir)) for (const damaged of readdirSync(dir).filter(name => /^set-aside-\d+$/.test(name)).sort()) {
        const history = existsSync(join(dir, damaged, 'main.db'));
        if (history) attention.push({ kind: 'storage', name: 'Studio', text: `The history database was damaged. Studio kept it in ${basename(dir)}/${damaged} and started a new one. Delete that folder to clear this notice.` });
        if (!history || damaged === loggedAside) attention.push({ kind: 'storage', name: 'Studio', text: `A damaged log file was moved to ${basename(dir)}/${damaged}, and a new one was started. To clear this notice, delete that folder.` });
      }
      if (health.syslog) attention.push({ kind: 'syslog', name: 'Syslog', text: health.syslog });
    }
    return { counts, total: list.length, incidents: open.map(incident => ({ ...cleanIncident(incident), monitorState: monitoring.state(incident.monitor_id)?.state ?? null })), attention: attention.slice(0, 20), health: admin ? studioHealth() : undefined };
  },
  incidents({ scopes, open = false, limit = 100 }) {
    const where = [...(open ? ['closed IS NULL'] : []), ...(Array.isArray(scopes) ? [scopes.length ? `scope IN (${scopes.map(() => '?').join(', ')})` : '0'] : [])];
    const rows = db.all(`SELECT * FROM incident ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY opened DESC LIMIT ?`, ...(Array.isArray(scopes) ? scopes : []), Math.min(500, Math.max(1, limit)));
    return { incidents: rows.map(cleanIncident) };
  },
  incident({ id, scopes }) {
    const incident = db.get('SELECT * FROM incident WHERE id = ?', id);
    if (!incident || !visible(scopes, incident.scope)) return null;
    return { incident: cleanIncident(incident), timeline: db.all('SELECT ts, kind, text, actor FROM incident_event WHERE incident_id = ? ORDER BY ts, seq', id).map(item => ({ ...item, text: clean(item.text) })), monitor: monitoring.byId(incident.monitor_id) ? monitorSummary(monitoring.byId(incident.monitor_id)) : null };
  },
  ack({ id, actor, scopes }) {
    const incident = db.get('SELECT * FROM incident WHERE id = ?', id);
    if (!incident || !visible(scopes, incident.scope)) return null;
    if (incident.closed || incident.ack_at) return { incident };
    db.run('UPDATE incident SET ack_by = ?, ack_at = ? WHERE id = ?', actor, Date.now(), id);
    monitoring.incidentEvent(id, 'ack', `${actor} is looking into it`, actor);
    log({ source_type: 'monitor', source_id: incident.monitor_id, scope: incident.scope, resource: incident.name, category: 'monitoring', severity: 5, event_type: 'incident.acknowledged', actor, message: `${actor} acknowledged ${incident.name} being down`, correlation: id });
    return { incident: db.get('SELECT * FROM incident WHERE id = ?', id) };
  },
  note({ id, actor, text, scopes }) {
    const incident = db.get('SELECT * FROM incident WHERE id = ?', id);
    if (!incident || !visible(scopes, incident.scope)) return null;
    monitoring.incidentEvent(id, 'note', redactor.text(text, 1000), actor);
    return { ok: true };
  },
  async test({ monitor }) { return monitoring.runOnce({ ...monitor, timeout: Math.min(monitor.timeout ?? 10, 30) }); },
  checkNow({ id, scopes }) { const monitor = monitoring.byId(id); if (!monitor || !visible(scopes, monitor.scope)) return null; monitoring.checkNow(id); return { ok: true }; },
  push({ tokenHash, signal, body }) {
    const monitor = defs.monitors.find(item => item.type === 'push' && item.push.tokenHash === tokenHash);
    if (!monitor) return null;
    if (effective(monitor).paused) return { ok: true, paused: true };
    return monitoring.push(effective(monitor), signal, body ? redactor.text(body, 10240).slice(0, 1000) : null);
  },
  intake({ tokenHash, records, address }) {
    const source = defs.sources.find(item => item.kind === 'https' && !removedScope(item.scope) && item.tokenHash === tokenHash);
    if (!source) return null;
    let accepted = 0;
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      const stored = log({ ...record, source_type: 'ingest', source_id: source.id, scope: source.scope, resource: typeof record.resource === 'string' ? clean(record.resource).slice(0, 120) : source.resource || source.name, category: ['application', 'integration', 'infrastructure', 'monitoring'].includes(record.category) ? record.category : 'application', restricted: false, fields: { ...(record.fields ?? {}), sender: address } });
      if (stored) accepted++;
    }
    return { accepted, rejected: records.length - accepted };
  },
  async testChannel({ channel }) { return notifier.test(channel); },
  storage() {
    const usage = storage ? storage.usage() : null;
    return { health: studioHealth(), usage: usage ? { total: usage.total, main: usage.main, logs: usage.logs, audit: usage.audit, segments: usage.segments.length, oldest: usage.segments.find(segment => segment.first_ts)?.first_ts ?? null } : null, ingest: ingest?.stats() ?? null, emailReady: notifier.emailReady, unknownSyslogSenders: unknownSenders };
  },
  metrics(params) { return metrics.read(params); },
  metricList({ scopes }) { return { series: metrics.list(scopes) }; },
  async container({ id, scopes }) {
    const monitor = monitoring.byId(id);
    if (!monitor || monitor.type !== 'docker' || !visible(scopes, monitor.scope)) return null;
    const server = dockerServers[id];
    if (!server) return { monitor: monitorSummary(monitor), available: false, reason: `No Docker server called ${monitor.docker.server} in this dashboard's docker.yaml` };
    const result = await checkContainer(createDockerClient(server), monitor.docker);
    return { monitor: monitorSummary(monitor), available: !result.cls || result.cls !== 'permission', result, series: metrics.list([monitor.scope]).filter(series => series.resource === `container:${id}`) };
  },
  forgetUser({ userId, names = [] }) {
    ingest?.flush();
    db.run('UPDATE personal SET ip = NULL, username = NULL WHERE user_id = ?', userId);
    const wanted = [...new Set(names.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim()))];
    if (!wanted.length) return { ok: true, changed: 0 };
    const marks = wanted.map(() => '?').join(', ');
    db.run(`UPDATE incident SET ack_by = ? WHERE ack_by IN (${marks})`, REMOVED_PERSON, ...wanted);
    db.run(`UPDATE incident_event SET text = ? WHERE kind = 'ack' AND actor IN (${marks})`, `${REMOVED_PERSON} is looking into it`, ...wanted);
    db.run(`UPDATE incident_event SET actor = ? WHERE actor IN (${marks})`, REMOVED_PERSON, ...wanted);
    let changed = 0;
    if (storage) for (const stream of Object.values(storage.streams)) changed += stream.forgetNames(wanted, REMOVED_PERSON);
    return { ok: true, changed };
  },
  health: () => studioHealth(),
  async stop() { await shutdown(); setTimeout(() => process.exit(0), 50); return { ok: true }; },
};
function studioHealth() {
  const full = storage && unsaved;
  return { status: health.storage === 'ok' && !full && !health.syslog ? 'ok' : 'degraded', storage: full ? 'full' : health.storage, journal: health.journal, reason: full ? unsavedReason() : health.reason, syslog: health.syslog ?? null, sqlite: health.sqlite, monitors: monitoring.monitors().length, running: monitoring.running, queue: ingest?.stats().queued ?? 0, dropped: ingest?.stats().dropped ?? droppedWithoutStorage };
}
createPort(parentPort, handlers);

const loops = [];
const every = (ms, fn) => { const t = setInterval(() => { try { fn(); } catch {} }, ms); loops.push(t); };
monitoring.start();
ingest?.start();
every(15000, checkSaving);
every(5 * 60000, resumeHistory);
every(60000, hostMetrics);
every(60000, reminders);
every(60000, evaluateAlerts);
every(3600e3, retention);
setTimeout(retention, 60000).unref?.();
health.status = 'ok';
log({ source_type: 'studio', source_id: 'observability', category: 'application', severity: 6, event_type: 'observability.started', message: `Monitoring and logs started${health.storage === 'ok' ? '' : ' without history storage'}` });

let stopping = null;
async function shutdown() {
  stopping ??= (async () => {
    monitoring.stop();
    for (const t of loops) clearInterval(t);
    docker.close();
    if (syslog) await syslog.close().catch(() => {});
    try { ingest?.stop(); } catch {}
    try { queries?.close(); } catch {}
    try { storage ? storage.close() : db.close(); } catch {}
  })();
  return stopping;
}
