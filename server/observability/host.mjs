import { Worker } from 'node:worker_threads';
import { createPort } from './rpc.mjs';

const ENGINE = new URL('./engine.mjs', import.meta.url);
const BACKOFF = [1000, 2000, 5000, 15000, 30000, 60000];

export function createEngineHost({ dir, stateRoot, smtp = null, siteName = 'Homepage Studio', publicOrigin = null, journal = 'WAL', signIn = false, ...rest }) {
  return createWorkerHost({ entry: ENGINE, name: 'monitoring engine', workerData: { dir, stateRoot, smtp, siteName, publicOrigin, journal, signIn }, ...rest });
}

export function createQueryHost({ dir, ...rest }) {
  return createWorkerHost({ entry: new URL('./query-worker.mjs', import.meta.url), name: 'log search', workerData: { dir }, resourceLimits: { maxOldGenerationSizeMb: 192 }, ...rest });
}

export function createWorkerHost({ entry, name, workerData, extraCaFile = null, onLog = () => {}, handlers = {}, resourceLimits = { maxOldGenerationSizeMb: 256 } }) {
  let worker = null, port = null, caughtUp = false, failures = 0, stopped = false, restartTimer = null, ready = null;
  const replay = new Map();
  const queued = [];
  let notKept = 0;

  function start() {
    if (stopped) return;
    const env = { ...process.env };
    const file = typeof extraCaFile === 'function' ? extraCaFile() : extraCaFile;
    if (file) env.NODE_EXTRA_CA_CERTS = file;
    worker = new Worker(entry, { workerData, resourceLimits, env, stdout: false, stderr: false });
    const current = worker;
    port = createPort(worker, handlers);
    caughtUp = false;
    const own = port;
    const startedAt = Date.now();
    ready = (async () => {
      for (const [method, params] of replay.values()) {
        if (port !== own) return;
        await own.call(method, params, 30000).catch(() => {});
      }
      while (queued.length && port === own) { const [method, params] = queued.shift(); own.cast(method, params); }
      if (notKept && port === own) { own.cast('notKept', { count: notKept }); notKept = 0; }
      if (port === own) caughtUp = true;
    })().catch(() => {});
    current.on('error', error => onLog({ severity: 3, message: `The ${name} stopped: ${error.message}` }));
    current.on('exit', code => {
      if (worker !== current) return;
      port.abort();
      worker = null; port = null;
      if (stopped) return;
      if (Date.now() - startedAt > 120000) failures = 0;
      const wait = BACKOFF[Math.min(failures, BACKOFF.length - 1)];
      failures++;
      onLog({ severity: 3, message: `The ${name} exited (code ${code}); restarting in ${Math.round(wait / 1000)} s.` });
      restartTimer = setTimeout(start, wait);
      restartTimer.unref?.();
    });
  }

  const unavailable = () => Object.assign(new Error('Monitoring and logs are restarting. Try again in a moment.'), { code: 'OBSERVABILITY_UNAVAILABLE', status: 503 });

  return {
    start,
    get running() { return Boolean(worker); },
    forget(key) { replay.delete(key); },
    async call(method, params, timeoutMs) {
      if (!port) throw unavailable();
      await ready;
      if (!port) throw unavailable();
      return port.call(method, params, timeoutMs);
    },
    cast(method, params) {
      if (port && caughtUp) return port.cast(method, params);
      if (queued.length < 1000) queued.push([method, params]);
      else if (method === 'log') notKept += [].concat(params).length;
      else if (method === 'notKept') notKept += params.count;
    },
    async set(method, params, key = method) {
      replay.set(key, [method, params]);
      if (!port) return null;
      await ready;
      return port ? port.call(method, params, 30000) : null;
    },
    async restart() {
      if (!worker) return;
      const current = worker;
      failures = 0;
      worker = null; port?.abort(); port = null;
      await current.terminate().catch(() => {});
      start();
    },
    async stop() {
      stopped = true;
      clearTimeout(restartTimer);
      if (!worker) return;
      const current = worker;
      try { await port.call('stop', null, 10000); } catch {}
      await current.terminate().catch(() => {});
    },
  };
}
