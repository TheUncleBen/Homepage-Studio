import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMain } from './storage.mjs';
import { createHostSampler, createMetrics } from './metrics.mjs';

const LAB = '11111111-1111-4111-8111-111111111111';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-'));
  const db = openMain(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.parse('2026-11-02T10:00:00Z');
  return { db, now, metrics: createMetrics({ db, now: () => now }) };
}

test('the list of series holds only the dashboards asked for, and Studio\'s own only without a limit', t => {
  const { metrics } = setup(t);
  for (const scope of ['default', LAB, 'studio']) metrics.record(scope, 'monitor:a', 'response_ms', 5);
  const scopes = wanted => metrics.list(wanted).map(series => series.scope).sort();
  assert.deepEqual(scopes(['default']), ['default']);
  assert.deepEqual(scopes([]), []);
  assert.deepEqual(scopes(null), [LAB, 'default', 'studio'].sort());
});

test('a chart gets about 300 points at most, fine ones up to 48 hours and 15-minute ones beyond, and its gaps stay empty', t => {
  const { db, metrics, now } = setup(t);
  const MINUTE = 60e3, HOUR = 60 * MINUTE;
  const gap = ts => ts > now - 12 * HOUR && ts < now - 6 * HOUR;
  db.transaction(() => { for (let ts = now - 7 * 24 * HOUR; ts <= now; ts += ts < now - 24 * HOUR ? 5 * MINUTE : MINUTE) if (!gap(ts)) metrics.record('default', 'host', 'cpu', (ts / MINUTE) % 7, {}, ts); });
  const read = range => metrics.read({ scope: 'default', resource: 'host', name: 'cpu', range }).points;
  const recorded = new Set(db.all('SELECT ts FROM metric_point').map(row => row.ts));
  const steps = new Set(db.all('SELECT ts FROM metric_15m').map(row => row.ts));
  assert.ok(recorded.size > 1800 && steps.size > 600);
  assert.ok([...recorded].filter(ts => ts >= now - 24 * HOUR).length > 1000);
  const day = read('24h'), week = read('7d');
  assert.deepEqual([day[0].length, week[0].length], [2, 4]);
  for (const [points, source] of [[day, recorded], [week, steps]]) {
    assert.ok(points.length > 100 && points.length <= 301, `${points.length} points`);
    assert.ok(points.every(([ts, value]) => source.has(ts) && value !== null));
    assert.equal(points.filter(([ts]) => ts > now - 11.5 * HOUR && ts < now - 6.5 * HOUR).length, 0);
  }
});

test('memory comes from the container\'s own limit when it has one, else from the host', t => {
  const files = {};
  t.mock.method(fs, 'readFileSync', file => { if (file in files) return files[file]; throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
  t.mock.method(os, 'totalmem', () => 8000);
  t.mock.method(os, 'freemem', () => 2000);
  const memory = max => {
    files['/sys/fs/cgroup/memory.current'] = '250\n';
    if (max === null) delete files['/sys/fs/cgroup/memory.max']; else files['/sys/fs/cgroup/memory.max'] = max;
    const sample = createHostSampler({ stateRoot: tmpdir() })();
    return [sample.memory, sample.memoryPercent];
  };
  assert.deepEqual(memory('1000\n'), [250, 25]);
  assert.deepEqual(memory('max\n'), [6000, 75]);
  assert.deepEqual(memory(null), [6000, 75]);
});
