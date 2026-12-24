import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import * as syslog from './syslog.mjs';
import { createSyslogServer, parseSyslog } from './syslog.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

test('RFC 5424 and RFC 3164 messages parse', () => {
  const modern = parseSyslog('<34>1 2026-11-06T10:00:00Z nas backup 12 - - Backup failed');
  assert.equal(modern.severity, 2);
  assert.equal(modern.facility, 4);
  assert.equal(modern.host, 'nas');
  assert.equal(modern.app, 'backup');
  assert.equal(modern.message, 'Backup failed');
  const legacy = parseSyslog('<13>Nov  6 10:00:00 router dnsmasq[42]: query refused');
  assert.equal(legacy.severity, 5);
  assert.equal(legacy.host, 'router');
  assert.equal(legacy.app, 'dnsmasq');
  assert.equal(legacy.message, 'query refused');
});

for (const allowed of [true, false]) {
  test(`a sender that is ${allowed ? '' : 'not '}listed ${allowed ? 'is read' : 'is dropped at once, over TCP and UDP'}`, async t => {
    const port = await freePort();
    const messages = [], refused = [];
    const server = createSyslogServer({ port, allow: address => allowed && address === '127.0.0.1', onRefused: address => refused.push(address), onMessage: (parsed, address) => messages.push({ ...parsed, address }) });
    t.after(() => server.close());
    await wait(100);

    const socket = net.connect(port, '127.0.0.1');
    const closed = new Promise(resolve => socket.on('close', resolve));
    socket.on('error', () => {});
    await new Promise(resolve => socket.on('connect', resolve));
    socket.write('<11>1 - host app - - - over tcp\n');
    if (allowed) { await wait(100); socket.end(); }
    await closed;

    const client = dgram.createSocket('udp4');
    await new Promise(resolve => client.send('<11>1 - host app - - - over udp', port, '127.0.0.1', resolve));
    client.close();
    await wait(150);

    if (allowed) {
      assert.deepEqual(messages.map(item => [item.message, item.address]).sort(), [['over tcp', '127.0.0.1'], ['over udp', '127.0.0.1']]);
      assert.deepEqual(refused, []);
    } else {
      assert.deepEqual(messages, []);
      assert.deepEqual(refused, ['127.0.0.1', '127.0.0.1']);
    }
  });
}

test('an address has one spelling, however it was typed', () => {
  for (const [typed, same] of [['2001:DB8:0:0:0:0:0:1', '2001:db8::1'], ['2001:db8::1', '2001:db8::1'], ['::ffff:192.0.2.5', '192.0.2.5'], ['::FFFF:c000:205', '192.0.2.5'], ['192.0.2.5', '192.0.2.5'], ['FE80:0::1%eth0', 'fe80::1%eth0'], ['::1', '::1']]) assert.equal(syslog.canonicalAddress(typed), same);
});

function fakeSockets(t, unsupported) {
  const made = [];
  t.mock.method(dgram, 'createSocket', options => {
    const { type = options, ...rest } = typeof options === 'object' ? options : {};
    const socket = Object.assign(new EventEmitter(), { type, ...rest, bind(port, address) { socket.bound = [port, address]; process.nextTick(() => (type === unsupported ? socket.emit('error', Object.assign(new Error('address family not supported'), { code: 'EAFNOSUPPORT' })) : socket.emit('listening'))); }, close(done) { socket.closed = true; done?.(); } });
    made.push(socket);
    return socket;
  });
  return made;
}

test('one UDP socket hears both IPv4 and IPv6 senders', async t => {
  const made = fakeSockets(t);
  const messages = [];
  const server = createSyslogServer({ port: 5514, tcp: false, onMessage: (parsed, address) => messages.push([parsed.message, address]) });
  await wait(10);
  assert.deepEqual(made.map(({ type, ipv6Only, bound }) => ({ type, ipv6Only, bound })), [{ type: 'udp6', ipv6Only: false, bound: [5514, '::'] }]);
  made[0].emit('message', Buffer.from('<11>1 - h a - - - four'), { address: '::ffff:192.0.2.5' });
  made[0].emit('message', Buffer.from('<11>1 - h a - - - six'), { address: '2001:db8::1' });
  assert.deepEqual(messages, [['four', '192.0.2.5'], ['six', '2001:db8::1']]);
  await server.close();
  assert.equal(made[0].closed, true);
});

test('a host without IPv6 still hears IPv4 senders', async t => {
  const made = fakeSockets(t, 'udp6');
  const messages = [], errors = [];
  const server = createSyslogServer({ port: 5514, tcp: false, onMessage: parsed => messages.push(parsed.message), onError: error => errors.push(error) });
  await wait(10);
  assert.deepEqual(made.map(({ type, bound, closed }) => [type, bound, Boolean(closed)]), [['udp6', [5514, '::'], true], ['udp4', [5514, '0.0.0.0'], false]]);
  made[1].emit('message', Buffer.from('<11>1 - h a - - - four'), { address: '192.0.2.5' });
  assert.deepEqual([messages, errors], [['four'], []]);
  await server.close();
});

test('a message over 16 KB is counted as too large, over UDP and both kinds of TCP framing', async t => {
  const port = await freePort();
  const messages = [], large = [];
  const server = createSyslogServer({ port, host: '127.0.0.1', allow: () => true, onTooLarge: address => large.push(address), onMessage: parsed => messages.push(parsed.message) });
  t.after(() => server.close());
  await wait(100);
  const udp = dgram.createSocket('udp4');
  t.after(() => udp.close());
  const big = 'x'.repeat(20000);
  for (const text of ['<11>short one', `<11>${big}`]) await new Promise(resolve => udp.send(text, port, '127.0.0.1', resolve));
  for (const payload of [`20005 <11>${big}`, `<11>${big}${big}`]) {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => {});
    const closed = new Promise(resolve => socket.on('close', resolve));
    socket.end(payload);
    await closed;
  }
  await wait(200);
  assert.deepEqual(messages, ['short one']);
  assert.deepEqual(large, ['127.0.0.1', '127.0.0.1', '127.0.0.1']);
});
