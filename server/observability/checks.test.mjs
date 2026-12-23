import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import dgram from 'node:dgram';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDns, runPing, runTcp, runTls } from './checks.mjs';

const limit = { timeout: 5000 };
const timed = async run => { const start = Date.now(); const result = await run(); return { result, ms: Date.now() - start }; };

test('a TCP check that gets no answer fails as a timeout by its deadline and closes its socket', limit, async t => {
  const socket = new net.Socket();
  t.after(() => socket.destroy());
  t.mock.method(net, 'connect', () => socket);
  const { result, ms } = await timed(() => runTcp({ host: '192.0.2.1', port: 9 }, { timeoutMs: 150 }));
  assert.deepEqual([result.ok, result.cls], [false, 'timeout']);
  assert.ok(ms < 1500, `${ms} ms`);
  assert.equal(socket.destroyed, true);
});

test('a certificate check of a server that never speaks fails as a timeout by its deadline and closes its connection', limit, async t => {
  let closed;
  const gone = new Promise(resolve => { closed = resolve; });
  const sockets = [];
  const server = net.createServer(socket => { sockets.push(socket); socket.on('error', () => {}); socket.on('close', closed); socket.resume(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  const { result, ms } = await timed(() => runTls({ host: '127.0.0.1', port: server.address().port }, { timeoutMs: 150 }));
  assert.deepEqual([result.ok, result.cls], [false, 'timeout']);
  assert.ok(ms < 1500, `${ms} ms`);
  await gone;
});

test('a DNS check whose resolver never answers fails as a timeout by its deadline', limit, async t => {
  const silent = dgram.createSocket('udp4');
  let asked = 0;
  silent.on('message', () => { asked++; });
  await new Promise(resolve => silent.bind(0, '127.0.0.1', resolve));
  t.after(() => silent.close());
  const { result, ms } = await timed(() => runDns({ name: 'example.com', resolver: `127.0.0.1:${silent.address().port}` }, { timeoutMs: 300 }));
  assert.equal(asked, 1);
  assert.deepEqual([result.ok, result.cls], [false, 'timeout']);
  assert.ok(ms < 1500, `${ms} ms`);
});

test('a ping that never ends is stopped soon after its deadline and leaves no process behind', limit, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'checks-'));
  const command = join(dir, 'ping');
  const file = join(dir, 'pid');
  const pid = () => Number(readFileSync(file, 'utf8'));
  writeFileSync(command, `#!/bin/sh\necho $$ > '${file}'\nexec sleep 60\n`);
  chmodSync(command, 0o755);
  t.after(() => { try { process.kill(pid(), 'SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); });
  const { result, ms } = await timed(() => runPing({ host: '192.0.2.1' }, { timeoutMs: 300, command }));
  assert.deepEqual([result.ok, result.cls], [false, 'timeout']);
  assert.ok(ms < 2500, `${ms} ms`);
  assert.throws(() => process.kill(pid(), 0), { code: 'ESRCH' });
});
