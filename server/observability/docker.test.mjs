import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDockerClient, statsSummary } from './docker.mjs';

test('every request to a Docker server is a GET, so a read-only socket proxy is enough (owner decision D2)', async t => {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push([req.method, new URL(req.url, 'http://docker').pathname.replace('/v1.41', '')]); res.end('[]'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const client = createDockerClient({ host: '127.0.0.1', port: server.address().port });
  const calls = { ping: [], containers: [], inspect: ['c'], stats: ['c'], services: ['s'], tasks: ['s'], events: [() => {}], logs: ['c', () => {}] };
  assert.deepEqual(Object.keys(client).sort(), Object.keys(calls).sort());
  for (const [name, args] of Object.entries(calls)) { const answer = await client[name](...args); answer.resume?.(); }
  assert.deepEqual(seen, ['/version', '/containers/json', '/containers/c/json', '/containers/c/stats', '/services', '/tasks', '/events', '/containers/c/logs'].map(path => ['GET', path]));
});

test('CPU and memory are worked out as the Docker command line does', () => {
  const sample = {
    cpu_stats: { cpu_usage: { total_usage: 600, percpu_usage: [1, 2] }, system_cpu_usage: 11000, online_cpus: 4 },
    precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
    memory_stats: { usage: 1000, limit: 4000, stats: { inactive_file: 200, cache: 500 } },
    networks: { eth0: { rx_bytes: 1, tx_bytes: 2 }, eth1: { rx_bytes: 10, tx_bytes: 20 } },
  };
  assert.deepEqual(statsSummary(sample), { cpu: 20, memory: 800, memoryLimit: 4000, memoryPercent: 20, rx: 11, tx: 22 });
  assert.equal(statsSummary({ ...sample, memory_stats: { usage: 1000, limit: 4000, stats: { cache: 500 } } }).memory, 500);
  assert.equal(statsSummary({ ...sample, cpu_stats: { ...sample.cpu_stats, online_cpus: undefined } }).cpu, 10);
});
