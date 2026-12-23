import childProcess from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

const record = name => appendFileSync(process.env.STUDIO_OUTSIDE_CALLS_LOG, `${name}\n`);
const refuse = (owner, group, names) => {
  for (const name of names) owner[name] = () => { record(`${group}.${name}`); throw new Error(`${group}.${name} is refused in this test.`); };
};

record('started');
refuse(childProcess, 'child_process', ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
refuse(childProcess.ChildProcess.prototype, 'ChildProcess', ['spawn']);
refuse(net, 'net', ['connect', 'createConnection', 'createServer']);
refuse(net.Socket.prototype, 'Socket', ['connect']);
refuse(tls, 'tls', ['connect']);
refuse(http, 'http', ['request', 'get']);
refuse(https, 'https', ['request', 'get']);
refuse(http2, 'http2', ['connect']);
refuse(dgram, 'dgram', ['createSocket']);
refuse(dns, 'dns', ['lookup', 'resolve']);
refuse(globalThis, 'global', ['fetch', 'WebSocket']);
syncBuiltinESMExports();
