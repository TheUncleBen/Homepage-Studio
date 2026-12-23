import childProcess from 'node:child_process';
import cluster from 'node:cluster';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import inspector from 'node:inspector';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';
import workerThreads from 'node:worker_threads';

const record = name => appendFileSync(process.env.STUDIO_OUTSIDE_CALLS_LOG, `${name}\n`);
const refuse = (owner, group, names) => {
  for (const name of names) owner[name] = function () { record(`${group}.${name}`); throw new Error(`${group}.${name} is refused in this test.`); };
};

record('started');
refuse(childProcess, 'child_process', ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
refuse(process, 'process', ['binding', 'execve', 'dlopen']);
refuse(inspector, 'inspector', ['open']);
refuse(childProcess.ChildProcess.prototype, 'ChildProcess', ['spawn']);
refuse(net, 'net', ['connect', 'createConnection', 'createServer']);
refuse(workerThreads, 'worker_threads', ['Worker']);
refuse(cluster, 'cluster', ['fork']);
refuse(net.Socket.prototype, 'Socket', ['connect']);
refuse(net.Server.prototype, 'Server', ['listen']);
refuse(tls, 'tls', ['connect']);
refuse(http, 'http', ['request', 'get']);
refuse(https, 'https', ['request', 'get']);
refuse(http2, 'http2', ['connect']);
refuse(dgram, 'dgram', ['createSocket']);
const dnsRequests = Object.keys(dns).filter(name => /^(?:lookup|resolve|reverse)/i.test(name));
refuse(dns.promises, 'dns.promises', dnsRequests);
refuse(dns, 'dns', dnsRequests);
refuse(globalThis, 'global', ['fetch', 'WebSocket']);
syncBuiltinESMExports();
