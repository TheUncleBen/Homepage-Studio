import { normalizeEvent } from './model.mjs';

const RATE = 200;
const BURST = 1000;
const QUEUE_MAX = 10000;
const REPEAT_GAP_MS = 30000;
export const GROUP_MAX_MS = 5 * 60000;
const DEDUPE_MAX = 20000;
const PERSONAL_KEYS = ['ip', 'username', 'user_id'];

export function createIngest({ storage, redactor, batchMs = 2000, batchMax = 500, now = () => Date.now(), onDropped = () => {} }) {
  const buckets = new Map();
  const recent = new Map();
  let queue = [];
  let personal = [];
  let dropped = 0, reported = 0, droppedSince = now(), written = 0, writeFailures = 0, lastFailure = null;
  let timer = null;
  const redact = (text, limit) => redactor.text(text, limit);

  function allow(key) {
    const t = now();
    let bucket = buckets.get(key);
    if (!bucket) { bucket = { tokens: BURST, at: t }; buckets.set(key, bucket); }
    bucket.tokens = Math.min(BURST, bucket.tokens + (Math.max(0, t - bucket.at) / 1000) * RATE);
    bucket.at = t;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  function enqueue(event) {
    if (queue.length >= QUEUE_MAX) {
      let worst = -1;
      for (let i = 0; i < queue.length; i++) if (queue[i].sensitivity !== 'restricted' && (worst < 0 || queue[i].severity > queue[worst].severity)) worst = i;
      if (worst < 0 || (event.sensitivity !== 'restricted' && queue[worst].severity <= event.severity)) { dropped++; return false; }
      queue.splice(worst, 1);
      dropped++;
    }
    queue.push(event);
    if (queue.length >= batchMax) flush();
    return true;
  }

  function add(input) {
    const event = normalizeEvent(input, { redact, now: now() });
    if (!event) return null;
    const sourceKey = `${event.source_type}:${event.source_id}`;
    if (event.sensitivity !== 'restricted' && event.severity > 4 && !allow(sourceKey)) { dropped++; return null; }
    if (event.sensitivity === 'restricted') {
      const personal = {};
      for (const key of PERSONAL_KEYS) if (key in event.fields) { personal[key] = event.fields[key]; delete event.fields[key]; }
      if (Object.keys(personal).length) event.personal = personal;
    }
    const dedupeKey = JSON.stringify([event.message, event.severity, event.event_type, sourceKey, event.resource, event.panel, event.scope]);
    const seen = recent.get(dedupeKey);
    if (seen && event.sensitivity !== 'restricted' && event.ts >= seen.event.ts && event.ts - seen.last < REPEAT_GAP_MS && event.ts - seen.event.ts < GROUP_MAX_MS) {
      seen.count++; seen.last = Math.max(seen.last, event.ts); seen.seen = event.received; seen.dirty = true;
      const second = Math.floor(event.ts / 1000), at = seen.times.get(second);
      seen.times.set(second, { first: Math.min(at?.first ?? event.ts, event.ts), last: Math.max(at?.last ?? event.ts, event.ts), n: (at?.n ?? 0) + 1 });
      return seen.event;
    }
    if (seen?.dirty) recent.set(seen, seen);
    if (event.sensitivity !== 'restricted' && (recent.size < DEDUPE_MAX || seen)) recent.set(dedupeKey, { event, first: event.received, seen: event.received, count: 1, last: event.ts, times: new Map(), dirty: false });
    enqueue(event);
    return event;
  }

  function flush() {
    const batch = queue;
    queue = [];
    if (batch.length) {
      const groups = { logs: [], audit: [] };
      for (const event of batch) groups[event.sensitivity === 'restricted' ? 'audit' : 'logs'].push(event);
      for (const [stream, events] of Object.entries(groups)) {
        if (!events.length) continue;
        let attempt = 0;
        for (;;) {
          try {
            const where = storage.streams[stream].write(events);
            for (const event of events) event.where = where;
            personal.push(...events.filter(event => event.personal));
            written += events.length;
            break;
          } catch (error) {
            if (++attempt >= 3) { writeFailures++; lastFailure = error; dropped += events.length; break; }
          }
        }
      }
    }
    const t = now();
    try {
      storage.main.transaction(() => {
        for (const event of personal) storage.main.run('INSERT OR REPLACE INTO personal (id, ts, user_id, ip, username) VALUES (?, ?, ?, ?, ?)', event.id, event.ts, event.personal.user_id ?? null, event.personal.ip ?? null, event.personal.username ?? null);
        for (const { event, count, last, times, dirty } of recent.values()) {
          if (!dirty || !event.where) continue;
          const { stream, seq } = event.where;
          storage.main.run('INSERT OR REPLACE INTO event_repeat (id, stream, seq, repeat, last_ts) VALUES (?, ?, ?, ?, ?)', event.id, stream, seq, count, last);
          for (const [second, at] of times) storage.main.run('INSERT INTO event_repeat_time (stream, seq, second, id, first, last, n) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (stream, seq, second, id) DO UPDATE SET first = MIN(first, excluded.first), last = MAX(last, excluded.last), n = n + excluded.n', stream, seq, second, event.id, at.first, at.last, at.n);
        }
      });
      personal = [];
      for (const entry of recent.values()) { entry.dirty = false; entry.times.clear(); }
    } catch {}
    for (const [key, entry] of recent) if (!entry.event.where || (!entry.dirty && (t - entry.seen >= REPEAT_GAP_MS || t - entry.first >= GROUP_MAX_MS))) recent.delete(key);
    if (dropped > reported && t - droppedSince >= 60000) {
      const count = dropped - reported;
      reported = dropped; droppedSince = t;
      onDropped(count);
    }
  }

  return {
    add,
    flush,
    leftOut(count) { dropped += count; },
    start() { timer ??= setInterval(flush, batchMs); timer.unref?.(); },
    setBatch(ms) { if (ms === batchMs) return; batchMs = ms; if (timer) { clearInterval(timer); timer = null; this.start(); } },
    stop() { if (timer) clearInterval(timer); timer = null; flush(); },
    stats: () => ({ queued: queue.length, dropped, written, writeFailures, lastFailure, groups: recent.size }),
  };
}
