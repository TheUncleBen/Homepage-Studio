import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const dryRun = pathToFileURL(path.join(root, 'test/acceptance/dry-run.mjs')).href;
const enabled = {
  PATH: process.env.PATH, STUDIO_TEST_CONTAINERS: '1', STUDIO_PORTAINER_TESTS: '1', STUDIO_BROWSER_TESTS: '1', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted',
  STUDIO_IMAGE: 'homepage-studio-ci:application', STUDIO_EXPECTED_REVISION: 'a'.repeat(40),
};

async function rehearse(t, script, overrides = {}) {
  const temp = await mkdtemp(path.join(tmpdir(), 'studio-dry-run-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const log = path.join(temp, 'log');
  const env = { ...enabled, STUDIO_DRY_RUN_TEMP: temp, STUDIO_DRY_RUN_LOG: log, ...overrides };
  const result = await execute(process.execPath, ['--import', dryRun, `scripts/${script}`], { cwd: root, env, timeout: 60000, maxBuffer: 8 * 1024 * 1024 }).catch(error => error);
  const text = await readFile(log, 'utf8').catch(() => '');
  const events = text.split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { code: result.code ?? 0, stderr: result.stderr, events, docker: events.filter(item => item.event === 'docker').map(item => item.args) };
}

const position = (events, matches) => events.findIndex(matches);
const command = (...words) => item => item.event === 'docker' && words.every(word => item.args.includes(word));

test('container acceptance refuses missing opt-ins, self-hosted runners and an existing Swarm before it changes anything', async t => {
  for (const change of [{ STUDIO_TEST_CONTAINERS: '' }, { GITHUB_ACTIONS: '' }, { RUNNER_ENVIRONMENT: '' }, { RUNNER_ENVIRONMENT: 'self-hosted' }]) {
    const run = await rehearse(t, 'container-acceptance.mjs', change);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /requires an explicitly enabled, disposable GitHub-hosted runner/);
    assert.deepEqual(run.events, []);
  }
  const swarm = await rehearse(t, 'container-acceptance.mjs', { STUDIO_DRY_RUN_SWARM: 'active' });
  assert.equal(swarm.code, 1);
  assert.match(swarm.stderr, /Refuse to use or alter an existing Swarm/);
  assert.deepEqual(swarm.docker, [['info', '--format', '{{.Swarm.LocalNodeState}}']]);
});

test('container acceptance finds the controller by its command line, not as the first process', async t => {
  const run = await rehearse(t, 'container-acceptance.mjs');
  assert.equal(run.code, 0, run.stderr);
  const found = run.events.filter(item => item.event === 'controller');
  const probes = run.events.filter(item => item.event === 'probe');
  assert.ok(probes.length > 0);
  assert.equal(found.length, probes.length);
  assert.deepEqual([...new Set([...found.map(item => item.pid), ...probes.map(item => item.parentPid)])], [7]);
});

for (const script of ['container-acceptance.mjs', 'portainer-acceptance.mjs']) {
  test(`${script} gives the application user read access to the secrets folder and its files`, async t => {
    const run = await rehearse(t, script);
    assert.equal(run.code, 0, run.stderr);
    const seen = run.events.filter(item => item.secrets).map(item => item.secrets);
    assert.ok(seen.length > 0);
    for (const secrets of seen) assert.deepEqual(secrets, { folder: '755', files: ['444', '444', '444', '444'] });
  });
}

test('backup retention is measured on the running volume after the browser suite, over 26 saves and with no readiness call between them', async t => {
  const run = await rehearse(t, 'container-acceptance.mjs');
  assert.equal(run.code, 0, run.stderr);
  const browser = run.events.findLastIndex(item => item.event === 'command' && item.args.includes('browser/visibility/hidden-document.mjs'));
  const saves = run.events.flatMap((item, index) => item.save ? [index] : []);
  const files = position(run.events, item => item.event === 'docker' && item.args.at(-1).includes('/app/state/backups'));
  assert.equal(saves.length, 26);
  assert.ok(browser > 0 && browser < saves[0] && saves.at(-1) < files);
  const phase = run.events.slice(browser + 1, files + 2);
  assert.deepEqual(phase.filter(item => !item.save).map(item => item.route ?? item.args[0]), ['/dashboard/studio/api/backups', 'compose', '/dashboard/studio/api/backups']);
  assert.ok(run.docker.every(args => !args.includes('--no-healthcheck')));
});

test('the real document visibility check runs under its own display', async t => {
  const run = await rehearse(t, 'container-acceptance.mjs');
  const visibility = run.events.find(item => item.event === 'command' && item.args.includes('browser/visibility/hidden-document.mjs'));
  assert.equal(visibility.command, 'xvfb-run');
});

test('each browser suite ends by its own limit, a minute before container acceptance would stop it', async t => {
  registerHooks({
    resolve: (specifier, context, next) => specifier === '@playwright/test'
      ? { url: 'data:text/javascript,export const defineConfig = value => value;', shortCircuit: true }
      : next(specifier, context),
  });
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { STUDIO_BROWSER_ORIGIN: 'http://127.0.0.1:9', STUDIO_DISPOSABLE_BROWSER_TEST: '1' });
  const run = await rehearse(t, 'container-acceptance.mjs');
  assert.equal(run.code, 0, run.stderr);
  for (const [name, minutes] of [['playwright.config.mjs', 15], ['sign-in.config.mjs', 10]]) {
    const { default: config } = await import(`../browser/${name}`);
    const suite = run.events.find(item => item.event === 'command' && item.args.includes(`browser/${name}`));
    assert.deepEqual([name, config.globalTimeout, suite.timeout], [name, minutes * 60000, (minutes + 1) * 60000]);
  }
});

test('container acceptance removes the stack volumes only after its last stopped task container is gone', async t => {
  const run = await rehearse(t, 'container-acceptance.mjs');
  assert.equal(run.code, 0, run.stderr);
  const removed = position(run.events, command('stack', 'rm'));
  const volumes = position(run.events, command('volume', 'rm'));
  const waits = run.events.slice(removed + 1, volumes);
  assert.ok(removed > 0 && volumes > removed);
  assert.equal(waits.length, 2);
  for (const wait of waits) {
    assert.deepEqual(wait.args.slice(0, 4), ['ps', '--all', '--quiet', '--filter']);
    assert.match(wait.args[4], /^label=com\.docker\.stack\.namespace=studio-acceptance-/);
  }
});

test('the Portainer relay passes bytes unchanged to Studio on the proxy network, and on Swarm to the task address', async t => {
  const run = await rehearse(t, 'portainer-acceptance.mjs');
  assert.equal(run.code, 0, run.stderr);
  const relays = run.docker.filter(args => args[0] === 'run' && args.some(item => item.startsWith('RELAY_TARGET=')));
  assert.equal(relays.length, 2);
  const value = (args, name) => args[args.indexOf(name) + 1];
  const [compose, swarm] = relays;
  assert.equal(value(compose, '--env'), 'RELAY_TARGET=homepage_studio');
  assert.match(value(swarm, '--env'), /^RELAY_TARGET=tasks\.studio-portainer-\d+-swarm_studio$/);
  for (const relay of relays) {
    assert.equal(value(relay, '--network'), `${value(relay, '--name').replace(/-relay$/, '')}-proxy`);
    assert.equal(value(relay, '--publish'), '127.0.0.1:17779:17779');
  }

  const connections = [];
  const socket = () => Object.assign(new EventEmitter(), { piped: [], pipe(target) { this.piped.push(target); return target; }, destroy() {} });
  const client = socket();
  const upstream = socket();
  vm.runInNewContext(compose.at(-1), {
    process: { env: { RELAY_TARGET: 'studio-address' } },
    require: () => ({
      connect: (port, host) => { connections.push([host, port]); return upstream; },
      createServer: accept => { accept(client); return { listen: port => connections.push(['listen', port]) }; },
    }),
  });
  assert.deepEqual(connections, [['studio-address', 3000], ['listen', 17779]]);
  assert.deepEqual([client.piped, upstream.piped], [[upstream], [client]]);
});

test('the Portainer redeploy points at a second local repository with the same bytes and pulls it again', async t => {
  const run = await rehearse(t, 'portainer-acceptance.mjs');
  assert.equal(run.code, 0, run.stderr);
  const image = item => item.body.Env.find(entry => entry.name === 'STUDIO_IMAGE').value;
  const created = run.events.filter(item => item.event === 'portainer' && item.route.startsWith('/stacks/create/'));
  const updated = run.events.filter(item => item.event === 'portainer' && item.method === 'PUT');
  assert.deepEqual([created.length, updated.length], [2, 2]);
  for (const [index, update] of updated.entries()) {
    assert.equal(update.body.RepullImageAndRedeploy, true);
    const [first, firstDigest] = image(created[index]).split('@');
    const [second, secondDigest] = image(update).split('@');
    assert.deepEqual([first, second], ['127.0.0.1:15000/studio-application', '127.0.0.1:15000/studio-application-replacement']);
    assert.equal(firstDigest, secondDigest);
  }
});

test('Portainer acceptance pushes images only to its own loopback registry', async t => {
  const run = await rehearse(t, 'portainer-acceptance.mjs', { STUDIO_IMAGE: 'registry.example.test/studio:application' });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.docker.filter(args => args.includes('push')), [
    ['push', '127.0.0.1:15000/studio-application:source'],
    ['push', '127.0.0.1:15000/studio-application-replacement:source'],
  ]);
});

test('Portainer acceptance waits until a created stack is deployed before it uses the dashboard', async t => {
  const run = await rehearse(t, 'portainer-acceptance.mjs');
  assert.equal(run.code, 0, run.stderr);
  const order = run.events.flatMap(item => {
    if (item.event === 'portainer' && item.route.startsWith('/stacks/create/')) return ['created'];
    if (item.event === 'stack') return [item.Status === 1 ? 'deployed' : 'deploying'];
    if (item.event === 'portainer' && item.method === 'PUT') return ['updated'];
    return item.step === 'freshAndEdit' ? ['used'] : [];
  });
  const one = ['created', 'deploying', 'deployed', 'used', 'updated', 'deploying', 'deployed'];
  assert.deepEqual(order, [...one, ...one]);
});
