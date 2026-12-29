import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { runtimeHost } from '../scripts/runtime-host.mjs';
import { UPSTREAM_COMMIT, checkHealth } from '../scripts/healthcheck.mjs';
import { artifactFingerprint, validateReleaseManifest, materializeRelease, bundleEnvExample, LATEST_IMAGE } from '../scripts/release-manifest.mjs';
import { IMAGE_REPOSITORIES } from '../scripts/candidate-manifest.mjs';
import { createStudioServer } from '../server/index.mjs';
import { addressMainDashboard } from '../server/fixtures/main-address.mjs';

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function directories(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-packaging-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  return { temp, configDir: path.join(temp, 'config'), stateDir: path.join(temp, 'state') };
}

async function endpoint(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('origin configuration derives the exact allowed host including the published port', () => {
  assert.deepEqual(runtimeHost('https://Dashboard.example.test:8443'), { allowedHosts: 'dashboard.example.test:8443', healthHost: 'dashboard.example.test:8443' });
  assert.deepEqual(runtimeHost(undefined, 'localhost:3000, dashboard.example.test:3000'), { allowedHosts: 'localhost:3000,dashboard.example.test:3000', healthHost: 'localhost:3000' });
  assert.equal(runtimeHost('http://[::1]:3000').healthHost, '[::1]:3000');
});

test('origins, host allowlists and wildcard defaults cannot silently disagree', () => {
  for (const origin of ['ftp://example.test', 'https://user:pass@example.test', 'https://example.test/subpath', 'https://example.test?token=fixture', 'https://example.test#fragment']) assert.throws(() => runtimeHost(origin));
  for (const hosts of ['', '*', 'example.test/*', 'user@example.test', 'example.test?anything', 'example.test#anything', 'example.test:99999']) assert.throws(() => runtimeHost(undefined, hosts));
  assert.throws(() => runtimeHost('https://dashboard.example.test', 'different.example.test'));
});

test('renderer health validates the protocol, upstream pin and exact build revision', async t => {
  let data = { protocolVersion: 1, upstreamCommit: UPSTREAM_COMMIT, buildRevision: 'fixture-build' };
  const url = await endpoint(t, (req, res) => {
    assert.equal(req.headers.host, 'dashboard.example.test:3000');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(data));
  });
  const options = { url, host: 'dashboard.example.test:3000', kind: 'renderer', buildRevision: 'fixture-build' };
  assert.equal((await checkHealth(options)).upstreamCommit, UPSTREAM_COMMIT);
  for (const wrong of [{ ...data, protocolVersion: 2 }, { ...data, upstreamCommit: 'different' }, { ...data, buildRevision: 'other-build' }, null, [], 'up']) {
    data = wrong;
    await assert.rejects(checkHealth(options));
  }
});

test('readiness accepts configuration-only readiness and rejects HTTP/JSON failures', async t => {
  let status = 200;
  let body = '{"status":"ready"}';
  const url = await endpoint(t, (_req, res) => { res.statusCode = status; res.end(body); });
  const options = { url, host: 'localhost', kind: 'configuration' };
  assert.equal((await checkHealth(options)).status, 'ready');
  status = 503;
  await assert.rejects(checkHealth(options), /not ready/);
  status = 200;
  body = 'up';
  await assert.rejects(checkHealth(options), /Invalid health response/);
  body = '{"status":"starting"}';
  await assert.rejects(checkHealth(options), /not ready/);
  await assert.rejects(checkHealth({ ...options, kind: 'unknown' }), /Invalid health protocol/);
});

test('the exact application health command is independent of a broken dashboard and rejects shared runtime damage', async t => {
  const dirs = await directories(t);
  let nativeRequests = 0;
  const upstream = await endpoint(t, (_req, res) => {
    nativeRequests += 1;
    res.statusCode = 503;
    res.end('{"status":"starting"}');
  });
  const host = 'dashboard.example.test:3000';
  const rendererDir = path.join(dirs.temp, 'runtime');
  await fs.mkdir(path.join(rendererDir, '.next/static'), { recursive: true });
  await fs.mkdir(path.join(rendererDir, 'public'));
  for (const name of ['server.js', '.next/BUILD_ID', '.next/build-manifest.json']) await fs.writeFile(path.join(rendererDir, name), '{}');
  const { server, initialization, shutdown } = createStudioServer({ ...dirs, rendererDir, upstream, allowedHosts: host, auth: 'off' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await initialization.catch(() => {});
    await shutdown({ graceMs: 0 }).catch(() => {});
  });
  await initialization;
  const port = server.address().port;
  const dockerfile = await fs.readFile(path.join(root, 'Dockerfile'), 'utf8');
  const command = JSON.parse(dockerfile.match(/^HEALTHCHECK[^\n]+ CMD (\[[^\n]+\])$/m)[1]);
  assert.equal(command[0], 'node');
  const options = {
    cwd: root, timeout: 5000,
    env: { ...process.env, PORT: String(port), STUDIO_PUBLIC_ORIGIN: `http://${host}`, STUDIO_AUTH: 'off', HOMEPAGE_ALLOWED_HOSTS: '', STUDIO_HEALTH_HOST: '' },
  };
  await execute(process.execPath, command.slice(1), options);
  assert.equal(nativeRequests, 0, 'Container health must not wait for the renderer it enables.');
  const readiness = await new Promise((resolve, reject) => {
    const request = http.get(`http://127.0.0.1:${port}/studio/ready`, { headers: { host } }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(body) }));
    });
    request.on('error', reject);
  });
  assert.equal(readiness.status, 503);
  assert.equal(readiness.body.code, 'HOMEPAGE_UNREACHABLE');
  await assert.rejects(execute(process.execPath, ['scripts/healthcheck.mjs', 'writer'], options), { code: 1 });
  assert.equal(nativeRequests, 2, 'Explicit aggregate readiness must still inspect native health.');
  await fs.writeFile(path.join(dirs.configDir, 'settings.yaml'), 'invalid: [\n');
  await execute(process.execPath, command.slice(1), options);
  await fs.unlink(path.join(rendererDir, '.next/BUILD_ID'));
  await assert.rejects(execute(process.execPath, command.slice(1), options), { code: 1 });
});

for (const [mode, auth, origin] of [
  ['off', 'off', 'http://dashboard.example.test:3000'],
  ['on', 'on', 'https://dashboard.example.test:3000'],
  ['on and locked until HTTPS is set up', 'on', 'http://dashboard.example.test:3000'],
  ['on by default', '', 'https://dashboard.example.test:3000'],
]) test(`every health check kind follows the application with sign-in ${mode}`, async t => {
  t.mock.method(console, 'error', () => {});
  const dirs = await directories(t);
  const host = 'dashboard.example.test:3000';
  let nativeRequests = 0;
  let nativeUp = true;
  const upstream = await endpoint(t, (_req, res) => {
    nativeRequests += 1;
    res.statusCode = nativeUp ? 200 : 503;
    res.end(JSON.stringify({ protocolVersion: 1, upstreamCommit: UPSTREAM_COMMIT, buildRevision: 'fixture-build' }));
  });
  const rendererDir = path.join(dirs.temp, 'runtime');
  await fs.mkdir(path.join(rendererDir, '.next/static'), { recursive: true });
  await fs.mkdir(path.join(rendererDir, 'public'));
  for (const name of ['server.js', '.next/BUILD_ID', '.next/build-manifest.json']) await fs.writeFile(path.join(rendererDir, name), '{}');
  const { server, initialization, shutdown } = createStudioServer({ ...dirs, rendererDir, upstream, publicOrigin: origin, allowedHosts: host, auth: auth || 'on', buildRevision: 'fixture-build', collectMs: 0, archiveSweepMs: 0 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await shutdown({ graceMs: 0 }).catch(() => {});
  });
  await initialization;
  const port = server.address().port;
  if (auth === 'off') await addressMainDashboard({ port, host, origin });
  const env = { ...process.env, PORT: String(port), STUDIO_PUBLIC_ORIGIN: origin, STUDIO_AUTH: auth, STUDIO_BUILD_REVISION: 'fixture-build', HOMEPAGE_ALLOWED_HOSTS: '', STUDIO_HEALTH_HOST: '' };
  const kinds = { application: [], renderer: ['/home'], writer: [], configuration: [] };
  const health = async () => Object.fromEntries(await Promise.all(Object.entries(kinds).map(async ([kind, rest]) => [kind, await execute(process.execPath, ['scripts/healthcheck.mjs', kind, ...rest], { cwd: root, timeout: 10000, env }).then(() => 'healthy', () => 'unhealthy')])));
  const healthy = { application: 'healthy', renderer: 'healthy', writer: 'healthy', configuration: 'healthy' };
  assert.deepEqual(await health(), healthy);
  await assert.rejects(execute(process.execPath, ['scripts/healthcheck.mjs', 'renderer'], { cwd: root, env }), { code: 1 });
  await assert.rejects(execute(process.execPath, ['scripts/healthcheck.mjs', 'unknown'], { cwd: root, env }), { code: 1 });
  if (auth === 'off') {
    nativeUp = false;
    assert.deepEqual(await health(), { ...healthy, renderer: 'unhealthy', writer: 'unhealthy' });
    await fs.writeFile(path.join(dirs.configDir, 'settings.yaml'), 'invalid: [\n');
    assert.equal((await health()).configuration, 'unhealthy');
  } else {
    assert.equal(nativeRequests, 0);
    await fs.unlink(path.join(rendererDir, '.next/BUILD_ID'));
    assert.deepEqual(await health(), { application: 'unhealthy', renderer: 'unhealthy', writer: 'unhealthy', configuration: 'unhealthy' });
  }
});

test('health checks bound unresponsive and oversized endpoints', async t => {
  const stalled = await endpoint(t, () => {});
  await assert.rejects(checkHealth({ url: stalled, host: 'localhost', kind: 'writer', timeoutMs: 30 }), /timed out/);
  const oversized = await endpoint(t, (_req, res) => res.end('x'.repeat(65537)));
  await assert.rejects(checkHealth({ url: oversized, host: 'localhost', kind: 'writer' }), /too large/);
});

const SECRETS = { STUDIO_AUTH_KEY: 'studio_auth_key', STUDIO_OIDC_CLIENT_SECRET: 'studio_oidc_client_secret', STUDIO_SMTP_PASSWORD: 'studio_smtp_password', STUDIO_ADMIN_PASSWORD: 'studio_admin_password' };

test('every deployment setting is in both templates, the example values and the deployment docs', async () => {
  const variables = text => new Set([...text.matchAll(/\$\{(STUDIO_[A-Z_]+)[:}]/g)].map(match => match[1]));
  const [compose, swarm] = await Promise.all(['portainer-compose.yml', 'portainer-swarm.yml'].map(file => fs.readFile(path.join(root, file), 'utf8')));
  const composeVariables = variables(compose);
  const swarmVariables = variables(swarm);
  composeVariables.add('STUDIO_NODE');
  swarmVariables.add('STUDIO_SECRETS_DIR');
  assert.deepEqual([...composeVariables].sort(), [...swarmVariables].sort());
  const example = await fs.readFile(path.join(root, 'portainer.env.example'), 'utf8');
  const exampleVariables = new Set([...example.matchAll(/^#? ?(STUDIO_[A-Z_]+)=/gm)].map(match => match[1]));
  assert.deepEqual([...exampleVariables].sort(), [...swarmVariables].sort());
  const authConfig = await fs.readFile(path.join(root, 'server/auth/config.mjs'), 'utf8');
  const secretNames = [...authConfig.matchAll(/secretValue\(env, '(STUDIO_[A-Z_]+)'/g)].map(match => match[1]);
  assert.deepEqual(secretNames.sort(), Object.keys(SECRETS).sort());
  const read = new Set([...authConfig.matchAll(/env\.(STUDIO_[A-Z_]+)/g)].map(match => match[1]).filter(name => !secretNames.some(secret => name === secret + '_FILE')));
  for (const name of read) assert.ok(swarmVariables.has(name), `${name} is read but not in the templates`);
  for (const name of secretNames) {
    assert.ok(!swarmVariables.has(name) && !swarmVariables.has(name + '_FILE'), `${name} must come from a Docker secret, not a stack variable`);
    assert.doesNotMatch(example, new RegExp(`^#? ?${name}(?:_FILE)?=`, 'm'), `${name} must not appear in the example values`);
  }
  const docs = (await Promise.all(['docs/DEPLOY.md', 'docs/AUTHENTICATION.md'].map(file => fs.readFile(path.join(root, file), 'utf8')))).join('\n');
  for (const name of swarmVariables) assert.ok(docs.includes('`' + name + '`'), `${name} is not documented`);
  for (const secret of Object.values(SECRETS)) assert.ok(docs.includes('`' + secret + '`'), `${secret} is not documented`);
  const bundled = await bundleEnvExample();
  assert.doesNotMatch(bundled, /^STUDIO_IMAGE=/m, 'a bundle runs its pinned digest unless the operator sets STUDIO_IMAGE');
  assert.match(bundled, /^# STUDIO_IMAGE=ghcr\.io\/theuncleben\/homepage-studio:latest$/m);
  assert.equal(bundled.replace(/^# --- Image -+\n(?:#.*\n)*/m, ''), example.replace(/^# --- Image -+\n(?:#.*\n)*STUDIO_IMAGE=.*\n/m, ''));
});

test('deployment templates publish one application and preserve bounded internal worker controls', async () => {
  for (const file of ['portainer-compose.yml', 'portainer-swarm.yml']) {
    const template = parse(await fs.readFile(path.join(root, file), 'utf8'));
    assert.deepEqual(Object.keys(template.services), ['studio']);
    const studio = template.services.studio;
    const volumes = ['${STUDIO_CONFIG_PATH:-config}:/app/config', '${STUDIO_STATE_PATH:-state}:/app/state'];
    if (file.includes('compose')) volumes.push('${STUDIO_SECRETS_DIR:?Set STUDIO_SECRETS_DIR to the absolute folder that holds the four secret files}:/run/secrets:ro');
    if (file.includes('swarm')) volumes.push({ type: 'tmpfs', target: '/tmp', tmpfs: { size: 268435456 } });
    assert.deepEqual(studio.volumes, volumes);
    assert.deepEqual(studio.tmpfs, file.includes('compose') ? ['/tmp:size=256m,mode=1777'] : undefined);
    assert.deepEqual(Object.keys(template.volumes), ['config', 'state']);
    assert.equal(studio.ports, undefined, `${file} must not publish a port`);
    assert.deepEqual(Object.keys(template.networks), ['proxy']);
    assert.deepEqual(template.networks.proxy, { external: true, name: '${STUDIO_NETWORK_NAME:-homepage-studio}' });
    if (file.includes('compose')) assert.deepEqual(studio.networks, { proxy: { aliases: ['homepage_studio'] } });
    else assert.deepEqual(studio.networks, ['proxy']);
    for (const [name, secret] of Object.entries(SECRETS)) {
      assert.equal(studio.environment[name], undefined, `${file} must not pass ${name} as a variable`);
      assert.equal(studio.environment[name + '_FILE'], `/run/secrets/${secret}`);
    }
    if (file.includes('swarm')) {
      assert.deepEqual(studio.secrets, Object.values(SECRETS));
      assert.deepEqual(template.secrets, Object.fromEntries(Object.values(SECRETS).map(secret => [secret, { external: true }])));
    } else {
      assert.equal(studio.secrets, undefined);
      assert.equal(template.secrets, undefined);
    }
    assert.equal(studio.stop_grace_period, '30s');
    for (const [key, value] of Object.entries({ STUDIO_RENDERER_MAX_WORKERS: 8, STUDIO_RENDERER_IDLE_SECONDS: 600, STUDIO_RENDERER_STARTUP_SECONDS: 30 })) {
      assert.equal(studio.environment[key], '${' + key + ':-' + value + '}');
    }
    assert.ok(!JSON.stringify(template).includes('docker.sock'));
    assert.equal(studio.environment.STUDIO_BACKUP_RETENTION, '${STUDIO_BACKUP_RETENTION:-25}');
    assert.equal(studio.depends_on, undefined);
    assert.equal(studio.init, true);
    assert.deepEqual(studio.cap_drop, ['ALL']);
    assert.equal(studio.cap_add, undefined);
    assert.equal(studio.privileged, undefined);
    assert.equal(studio.read_only, true);
    assert.equal(studio.environment.STUDIO_FRAME_ANCESTORS, '${STUDIO_FRAME_ANCESTORS:-}');
    if (file.includes('compose')) assert.deepEqual(studio.security_opt, ['no-new-privileges:true']);
    else assert.equal(studio.security_opt, undefined);
    if (file.includes('swarm')) {
      for (const service of Object.values(template.services)) {
        assert.equal(service.deploy.replicas, 1);
        assert.equal(service.deploy.update_config.order, 'stop-first');
        assert.equal(service.deploy.rollback_config.order, 'stop-first');
      }
    }
  }
});

test('automatic validation has no publication permission, registry login or image upload', async () => {
  const text = await fs.readFile(path.join(root, '.github/workflows/validate.yml'), 'utf8');
  const workflow = parse(text);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(workflow.jobs.qualify.strategy.matrix.include.map(item => item.arch).sort(), ['amd64', 'arm64']);
  assert.doesNotMatch(text, /docker\s+(?:push|login)\b|--push\b|push:\s*true|upload-artifact@|packages:\s*write|contents:\s*write|pull_request_target:/);
});

test('validation ends in one always-run result job that fails unless every other job succeeded', async () => {
  const workflow = parse(await fs.readFile(path.join(root, '.github/workflows/validate.yml'), 'utf8'));
  const result = workflow.jobs.result;
  assert.ok(result, 'validate.yml needs an aggregate result job for branch protection');
  assert.equal(result.name, 'Validation result');
  assert.equal(result.if, 'always()');
  assert.equal(result['continue-on-error'], undefined);
  assert.deepEqual(result.permissions, {});
  assert.deepEqual([...result.needs].sort(), Object.keys(workflow.jobs).filter(name => name !== 'result').sort());
  assert.equal(result.steps.length, 1);
  const [step] = result.steps;
  assert.equal(step.env.NEEDS, '${{ toJSON(needs) }}');
  assert.equal(step.uses, undefined);
  assert.match(step.run, /jq -e 'length > 0 and all\(\.\[\]; \.result == "success"\)'/);
});

function acceptedFixture() {
  const sourceCommit = 'a'.repeat(40);
  const value = {
    schemaVersion: 1, status: 'owner-approved', version: '2026.10.21', sourceCommit, upstreamCommit: UPSTREAM_COMMIT,
    images: {
      studio: { reference: `ghcr.io/theuncleben/homepage-studio@sha256:${'b'.repeat(64)}`, buildRevision: sourceCommit, platforms: ['linux/amd64', 'linux/arm64'] },
    },
    verification: { automated: 'passed', human: 'passed', reportSha256: 'd'.repeat(64), humanAcceptanceSha256: 'e'.repeat(64) },
    approval: { actor: 'TheUncleBen', approvedAt: '2026-10-21T03:00:00Z' },
  };
  value.approval.artifactSetSha256 = artifactFingerprint(value);
  return value;
}

test('release manifests bind the exact artifacts and the UTC approval date, with .N for later releases the same day', () => {
  const accepted = acceptedFixture();
  assert.equal(validateReleaseManifest(accepted).version, '2026.10.21');
  const second = structuredClone(accepted); second.version = '2026.10.21.1'; second.approval.artifactSetSha256 = artifactFingerprint(second);
  assert.equal(validateReleaseManifest(second).version, '2026.10.21.1');
  for (const modify of [
    value => { value.status = 'unapproved'; },
    value => { value.version = '2026.10.20'; },
    value => { value.version = '2026.02.30'; },
    value => { value.version = '2026.10.21.0'; },
    value => { value.version = '2026.10.21.01'; },
    value => { value.version = '2026.10.21-1'; },
    value => { value.images.studio.reference = 'ghcr.io/theuncleben/homepage-studio:latest'; },
    value => { value.images.studio.buildRevision = 'f'.repeat(40); },
    value => { value.images.studio.platforms.pop(); },
    value => { value.images.studio.reference = `ghcr.io/theuncleben/homepage-studio@sha256:${'f'.repeat(64)}`; },
    value => { value.verification.human = 'not_run'; },
    value => { value.approval.actor = 'someone-else'; },
    value => { value.approval.approvedAt = '2026-02-30T03:00:00Z'; },
  ]) {
    const invalid = structuredClone(accepted);
    modify(invalid);
    assert.throws(() => validateReleaseManifest(invalid));
  }
});

test('release materialization pins both templates by digest, lets STUDIO_IMAGE follow latest and refuses overwriting artifacts', async t => {
  const dirs = await directories(t);
  const output = path.join(dirs.temp, 'official-fixture');
  const accepted = acceptedFixture();
  await materializeRelease(accepted, output);
  for (const file of ['portainer-compose.yml', 'portainer-swarm.yml']) {
    const template = parse(await fs.readFile(path.join(output, file), 'utf8'));
    for (const name of ['studio']) assert.equal(template.services[name].image, `\${STUDIO_IMAGE:-${accepted.images[name].reference}}`);
  }
  const bundledExample = await fs.readFile(path.join(output, 'portainer.env.example'), 'utf8');
  assert.doesNotMatch(bundledExample, /^STUDIO_IMAGE=/m, 'unset by default: the pinned digest runs');
  assert.match(bundledExample, /^# STUDIO_IMAGE=ghcr\.io\/theuncleben\/homepage-studio:latest$/m);
  assert.equal(LATEST_IMAGE, `${IMAGE_REPOSITORIES.studio}:latest`);
  await assert.rejects(materializeRelease(accepted, output), /already exists/);
  const example = JSON.parse(await fs.readFile(path.join(root, 'release-manifest.example.json'), 'utf8'));
  assert.throws(() => validateReleaseManifest(example), /owner-approved/);
});

function dockerStages(text) {
  const stages = [];
  for (const line of text.replace(/\\\s*\n/g, ' ').split('\n')) {
    const from = line.match(/^FROM\s+\S+(?:\s+AS\s+(\S+))?\s*$/i);
    if (from) stages.push({ name: from[1] ?? null, lines: [] });
    else if (stages.length && line.trim() && !line.trim().startsWith('#')) stages.at(-1).lines.push(line.trim());
  }
  return stages;
}

test('controller tests and fixtures never enter the runtime image and nothing at runtime imports them', async () => {
  const stages = dockerStages(await fs.readFile(path.join(root, 'Dockerfile'), 'utf8'));
  const runtime = stages.at(-1);
  assert.equal(runtime.name, null, 'The final stage is the unnamed runtime image');
  const serverCopies = runtime.lines.filter(line => /^COPY\b.*\s\.\/server\/?$/.test(line));
  assert.equal(serverCopies.length, 1);
  const source = serverCopies[0].match(/--from=(\S+)/)?.[1];
  assert.ok(source, 'The runtime must not copy server/ straight from the build context');
  const stage = stages.find(item => item.name === source);
  assert.ok(stage.lines.includes('COPY server ./server'));
  const prune = stage.lines.find(line => line.startsWith('RUN '));
  assert.match(prune, /rm -rf server\/fixtures/);
  assert.match(prune, /find server -type f -name '\*\.test\.mjs' -delete/);
  for (const line of runtime.lines.filter(item => item.startsWith('COPY') && !item.includes('--from='))) {
    assert.doesNotMatch(line, /\s(?:server|test)\/?(?:\s|$)/, `runtime copies tests from the build context: ${line}`);
  }
  const shipped = (await fs.readdir(path.join(root, 'server'))).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs'));
  assert.ok(shipped.includes('index.mjs'));
  for (const name of shipped) {
    const text = await fs.readFile(path.join(root, 'server', name), 'utf8');
    for (const [, specifier] of text.matchAll(/(?:from|import\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = path.relative(root, path.resolve(root, 'server', specifier));
      assert.doesNotMatch(target, /\.test\.|(?:^|\/)fixtures(?:\/|$)/, `${name} imports ${specifier}`);
    }
  }
});

test('runtime application code is root-owned and only configuration and state are writable by UID 1000', async () => {
  const runtime = dockerStages(await fs.readFile(path.join(root, 'Dockerfile'), 'utf8')).at(-1).lines;
  for (const line of runtime.filter(item => item.startsWith('COPY'))) assert.doesNotMatch(line, /--chown/, `application code must stay root-owned: ${line}`);
  const chowns = runtime.filter(line => /\bchown\b/.test(line));
  assert.equal(chowns.length, 1);
  assert.match(chowns[0], /chown 1000:1000 \/app\/config \/app\/state(?:\s|$)/);
  assert.doesNotMatch(chowns[0], /chown\s+-R/);
  const user = runtime.indexOf('USER 1000:1000');
  assert.ok(user > runtime.indexOf(chowns[0]));
  const guard = runtime.slice(user).find(line => line.startsWith('RUN '));
  assert.ok(guard, 'the build must verify writability as the runtime user');
  assert.match(guard, /test -w \/app\/config && test -w \/app\/state/);
  assert.match(guard, /find \/app \\\( -path \/app\/config -o -path \/app\/state \\\) -prune -o -writable -print -quit/);
  const packages = runtime.find(line => line.includes('iputils-ping'));
  assert.match(packages, /cp "\$ping" "\$ping\.plain" && mv -f "\$ping\.plain" "\$ping" && chmod 0755 "\$ping"/);
  assert.match(packages, /find \/ -xdev -type f -perm \/6000 -exec chmod ug-s \{\} \+/);
  assert.match(packages, /test -z "\$\(find \/ -xdev -type f -perm \/6000 -print -quit\)"/);
});

test('runtime and Dockerfile pins agree with the reviewed source lock', async () => {
  const lock = JSON.parse(await fs.readFile(path.join(root, 'upstream.lock.json'), 'utf8'));
  assert.equal(lock.homepage.commit, UPSTREAM_COMMIT);
  for (const file of ['Dockerfile']) {
    const text = await fs.readFile(path.join(root, file), 'utf8');
    assert.ok(text.includes(`ARG NODE_IMAGE=${lock.nodeImage}`));
    assert.ok(text.includes('USER 1000:1000'));
  }
  const native = await fs.readFile(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(lock.pnpmVersion, /^\d+\.\d+\.\d+$/);
  assert.match(lock.pnpmIntegrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  const toolchainFiles = [...native.matchAll(/^COPY\s+(.+)\s+\/tmp\/studio-toolchain\/\s*$/gm)]
    .flatMap(([, files]) => files.trim().split(/\s+/));
  for (const file of ['upstream.lock.json', 'scripts/install-pinned-pnpm.mjs', 'scripts/compress-static-assets.mjs']) {
    assert.ok(toolchainFiles.includes(file), `native builder must receive ${file}`);
  }
  assert.ok(native.includes('node /tmp/studio-toolchain/install-pinned-pnpm.mjs /tmp/studio-toolchain/upstream.lock.json && pnpm install --frozen-lockfile'));
  assert.ok(native.includes('RUN node /tmp/studio-toolchain/compress-static-assets.mjs /build/homepage/.next/static'));
  assert.ok(native.includes('COPY homepage/ ./'));
  assert.ok(native.includes('homepage/src/utils/config/environment.mjs ./homepage/src/utils/config/environment.mjs'));
  assert.ok(native.includes('homepage/src/utils/config/yaml-parser.mjs ./homepage/src/utils/config/yaml-parser.mjs'));
  assert.ok(!native.includes('prepare-homepage'));
  assert.ok(!native.includes('apply-homepage-overlay'));
});

test('downloaded icons are kept on the state volume, the only place both templates leave writable for them', async () => {
  const { ICON_CACHE_DIR } = await import('../server/icon-files.mjs');
  const dockerfile = await fs.readFile(path.join(root, 'Dockerfile'), 'utf8');
  const stateRoot = /\bSTUDIO_STATE_DIR=(\S+)/.exec(dockerfile)[1];
  assert.equal(path.posix.relative(stateRoot, path.posix.join(stateRoot, ICON_CACHE_DIR)), 'icon-cache');
  for (const file of ['portainer-compose.yml', 'portainer-swarm.yml']) {
    const { studio } = parse(await fs.readFile(path.join(root, file), 'utf8')).services;
    assert.equal(studio.read_only, true, file);
    assert.equal(studio.environment.STUDIO_STATE_DIR, undefined, file);
    assert.ok(studio.volumes.some(volume => typeof volume === 'string' && volume.endsWith(`:${stateRoot}`)), file);
  }
});

test('the image and the source archive carry the icon sets with their licences and credits', async () => {
  const dockerfile = await fs.readFile(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /^COPY third-party \.\/third-party$/m);
  assert.match(dockerfile, /^COPY --from=native-builder \/build\/homepage\/public\/ \.\/homepage\/public\/$/m);
  const notice = await fs.readFile(path.join(root, 'third-party/NOTICE.txt'), 'utf8');
  const { sets } = JSON.parse(await fs.readFile(path.join(root, 'homepage/public/studio-icons/sets.json'), 'utf8'));
  assert.ok(notice.includes(`@mdi/svg ${sets.mdi.version} `) && notice.includes(`simple-icons ${sets.si.version} `) && notice.includes(`commit ${sets.sh?.version}`));
  for (const text of ['selfh.st/icons by selfh.st', 'https://github.com/selfhst/icons', 'https://creativecommons.org/licenses/by/4.0/']) assert.ok(notice.includes(text), text);
  const credit = /^selfh\.st icons:\n([\s\S]*?)\n\n/m.exec(notice)[1].replace(/\s+/g, ' ');
  assert.ok(credit.includes(`Change made: the icons are reduced to at most ${sets.sh.reduced.size} px`), credit);
  assert.doesNotMatch(credit, /unchanged/i);
  for (const file of ['mdi-LICENSE', 'Apache-2.0-LICENSE', 'simple-icons-LICENSE.md', 'simple-icons-DISCLAIMER.md', 'CC-BY-4.0-LICENSE']) {
    assert.ok(notice.includes(file), file);
    assert.ok((await fs.stat(path.join(root, 'third-party', file))).size > 500, file);
  }
});

test('the declared minimum Node version has everything the monitoring database uses', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.engines.node, '>=22.16');
});

test('the notices name the locked js-yaml and argparse versions of the controller and the native source', async () => {
  const notice = await fs.readFile(path.join(root, 'third-party/NOTICE.txt'), 'utf8');
  const { packages } = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  const native = parse(await fs.readFile(path.join(root, 'homepage/pnpm-lock.yaml'), 'utf8'));
  const nativeYaml = native.importers['.'].dependencies['js-yaml'].version;
  const nativeArgparse = native.snapshots[`js-yaml@${nativeYaml}`].dependencies.argparse;
  const section = notice.slice(notice.indexOf('Shared native YAML parser:'), notice.indexOf('Sign-in dependencies:'));
  assert.ok(section.includes(`native configuration reader (${nativeYaml})`), nativeYaml);
  assert.ok(section.includes(`(${packages['node_modules/js-yaml'].version})`));
  assert.ok(section.includes(`${packages['node_modules/argparse'].version} (${packages['node_modules/argparse'].license})`));
  assert.ok(section.includes(`${nativeArgparse} (`), nativeArgparse);
});

test('the native image build only installs, builds and compresses; its source gates run in CI', async () => {
  const stages = dockerStages(await fs.readFile(path.join(root, 'Dockerfile'), 'utf8'));
  const builder = stages.find(stage => stage.name === 'native-builder');
  const runs = builder.lines.filter(line => line.startsWith('RUN '));
  assert.equal(runs.length, 3);
  assert.match(runs[0], /^RUN node \/tmp\/studio-toolchain\/install-pinned-pnpm\.mjs \/tmp\/studio-toolchain\/upstream\.lock\.json && pnpm install --frozen-lockfile(?:\s|$)/);
  assert.match(runs[1], /\bpnpm run build$/);
  assert.equal(runs[2], 'RUN node /tmp/studio-toolchain/compress-static-assets.mjs /build/homepage/.next/static');
  for (const stage of stages) for (const line of stage.lines) {
    assert.doesNotMatch(line, /\bpnpm\s+(?:audit|lint|test)\b|\bvitest\b|node --test|native-redirect-security/, `image builds no longer run source gates: ${line}`);
  }
});

test('every outside action in the workflows is pinned to a full commit', async () => {
  const { outsideActions, unpinnedActions } = await import('../scripts/check-action-pins.mjs');
  const actions = await outsideActions();
  assert.ok(actions.some(item => item.reference.startsWith('actions/checkout@')));
  assert.deepEqual(unpinnedActions(actions), []);
});

test('every workflow checks its pinned actions against the advisories before its other work, with read access only', async () => {
  const directory = path.join(root, '.github/workflows');
  const jobs = { 'candidate-approved.yml': ['native-checks'], 'promote-approved.yml': ['review'], 'validate.yml': ['native-checks', 'qualify'] };
  assert.deepEqual((await fs.readdir(directory)).sort(), Object.keys(jobs));
  for (const [name, checking] of Object.entries(jobs)) for (const jobName of checking) {
    const workflow = parse(await fs.readFile(path.join(directory, name), 'utf8'));
    const job = workflow.jobs[jobName];
    const step = job.steps.find(item => item.run === 'node scripts/check-action-pins.mjs --advisories');
    assert.ok(step, `${name}: ${jobName} must check the pinned actions`);
    assert.deepEqual(step, { name: "Check the pinned actions against GitHub's security advisories", ...(jobName === 'native-checks' ? { if: '${{ !cancelled() }}' } : {}), env: { GITHUB_TOKEN: '${{ github.token }}' }, run: step.run });
    assert.deepEqual(job.permissions ?? workflow.permissions, { contents: 'read' });
    assert.equal(job['continue-on-error'], undefined);
    for (const [other, { needs }] of Object.entries(workflow.jobs)) if (!checking.includes(other)) assert.ok([needs].flat().includes(jobName) || [needs].flat().some(item => [workflow.jobs[item].needs].flat().includes(jobName)), `${name}: ${other} must wait for ${jobName}`);
  }
  const { review } = parse(await fs.readFile(path.join(directory, 'promote-approved.yml'), 'utf8')).jobs;
  assert.deepEqual(review.steps.slice(2).map(step => step.run), ['node scripts/check-action-pins.mjs --advisories', 'node scripts/prepare-promotion-inputs.mjs review-inputs']);
  const { qualify } = parse(await fs.readFile(path.join(directory, 'validate.yml'), 'utf8')).jobs;
  assert.equal(qualify.steps[2].run, 'node scripts/check-action-pins.mjs --advisories');
});

test('the update guide gives the lines each template uses for its read-only file system', async () => {
  const guide = await fs.readFile(path.join(root, 'docs/UPGRADING.md'), 'utf8');
  const section = guide.split('### The read-only file system\n')[1]?.split('\n### ')[0] || '';
  const [compose, swarm] = [...section.matchAll(/```yaml\n([\s\S]*?)```/g)].map(match => parse(match[1]).services.studio);
  const template = async name => parse(await fs.readFile(path.join(root, name), 'utf8')).services.studio;
  const { read_only, tmpfs } = await template('portainer-compose.yml');
  assert.deepEqual(compose, { read_only, tmpfs });
  const stack = await template('portainer-swarm.yml');
  assert.deepEqual(swarm, { volumes: stack.volumes.filter(item => item.type === 'tmpfs'), read_only: stack.read_only });
});

const NATIVE_GATES = [
  ['install', 'node scripts/install-pinned-pnpm.mjs upstream.lock.json\npnpm --dir homepage install --frozen-lockfile'],
  ['redirect', 'STUDIO_NATIVE_SOURCE=homepage node --test test/native-redirect-security.mjs'],
  ['audit', 'pnpm audit --prod'],
  ['lint', 'pnpm lint'],
  ['code-check', 'homepage/node_modules/.bin/eslint .'],
  ['action-pins', 'node scripts/check-action-pins.mjs --advisories'],
  ['unit', 'pnpm test'],
  ['cross-engine', 'npm ci --prefix browser --ignore-scripts\nnode --test test/cross-engine-selection.test.mjs'],
];
const CONTROLLER_GATES = ['npm ci --ignore-scripts', 'npm audit --omit=dev', 'npm test', 'node --test test/*.test.mjs', "python3 -m unittest discover -s test -p 'test_*.py'", 'node --test test/swarm-parser.mjs', 'python3 scripts/pack-candidate-source.py --source . --commit "$GITHUB_SHA" --check'];
const DELIVERY = "github.event_name == 'workflow_dispatch' || contains(github.event.head_commit.message, '[deliver-candidate]')";
const IMAGE_STEPS = [
  'docker buildx build --load --provenance=false --sbom=false --platform "$STUDIO_TARGET_PLATFORM" --build-arg STUDIO_BUILD_REVISION="$GITHUB_SHA" --tag homepage-studio-ci:application --file Dockerfile .',
  'npm ci --prefix browser --ignore-scripts\nnode browser/node_modules/@playwright/test/cli.js install --with-deps chromium firefox webkit',
  'node scripts/container-acceptance.mjs',
  'node scripts/upgrade-acceptance.mjs',
  'node scripts/portainer-acceptance.mjs',
  'node scripts/candidate-pipeline.mjs stage "$STUDIO_TARGET_PLATFORM"',
];
const STEP_CONDITIONS = [undefined, '${{ !cancelled() }}', "${{ !cancelled() && steps.build.outcome == 'success' }}", "${{ !cancelled() && steps.build.outcome == 'success' && steps.browsers.outcome == 'success' }}"];
const buildsImage = job => (job.steps || []).some(step => /\bdocker\s+(?:buildx\s+)?build\b/.test(step.run || ''));

test('every image-building workflow gates each architecture build on the required native source checks', async () => {
  const directory = path.join(root, '.github/workflows');
  const workflows = {};
  for (const name of (await fs.readdir(directory)).filter(file => file.endsWith('.yml'))) workflows[name] = parse(await fs.readFile(path.join(directory, name), 'utf8'));
  const building = Object.entries(workflows).filter(([, workflow]) => Object.values(workflow.jobs).some(buildsImage)).map(([name]) => name).sort();
  assert.deepEqual(building, ['candidate-approved.yml', 'validate.yml'], 'promotion must never rebuild images');
  for (const name of building) {
    const workflow = workflows[name];
    const checks = workflow.jobs['native-checks'];
    assert.ok(checks, `${name} needs a native-checks job`);
    assert.equal(checks['runs-on'], 'ubuntu-24.04');
    assert.equal(checks.needs, undefined);
    const steps = checks.steps;
    let previous = -1;
    for (const [gate, command] of NATIVE_GATES) {
      const index = steps.findIndex(step => step.run?.trim() === command);
      assert.ok(index > previous, `${name}: native-checks must run the ${gate} gate in order`);
      previous = index;
      if (['audit', 'lint', 'unit'].includes(gate)) assert.equal(steps[index]['working-directory'], 'homepage');
      if (gate === 'action-pins') {
        assert.deepEqual(steps[index].env, { GITHUB_TOKEN: '${{ github.token }}' });
        assert.deepEqual(checks.permissions ?? workflow.permissions, { contents: 'read' });
      }
      if (gate === 'cross-engine') assert.equal(steps[index].env.STUDIO_REQUIRE_PLAYWRIGHT_LIST, '1');
      if (gate !== 'install') assert.match(steps[index].if, /^\$\{\{ !cancelled\(\)(?: && steps\.install\.outcome == 'success')? \}\}$/, `${name}: the ${gate} gate must report even after another gate fails`);
    }
    for (const step of steps) if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/);
    const builders = Object.entries(workflow.jobs).filter(([, job]) => buildsImage(job));
    assert.equal(builders.length, 1);
    for (const [jobName, job] of builders) {
      if (name === 'validate.yml') {
        assert.equal(job.needs, undefined, `${name}: ${jobName} must run beside native-checks`);
        const { result } = workflow.jobs;
        assert.deepEqual(Object.keys(workflow.jobs), [jobName, 'native-checks', 'result']);
        assert.deepEqual([result.needs].flat().sort(), ['native-checks', jobName].sort());
        assert.equal(result.if, 'always()');
        assert.match(result.steps.at(-1).run, /all\(\.\[\]; \.result == "success"\)/);
      } else {
        assert.deepEqual([job.needs].flat(), ['native-checks'], `${name}: ${jobName} must need native-checks`);
        const commands = job.steps.map(step => step.run?.trim() || '');
        assert.deepEqual(commands.slice(commands.findIndex(run => /\bdocker\s+(?:buildx\s+)?build\b/.test(run)), commands.findIndex(run => /candidate-pipeline\.mjs stage\b/.test(run)) + 1), IMAGE_STEPS, `${name}: ${jobName} must run exactly these steps from the build to the stage step`);
        const publishing = job.steps.slice(job.steps.findLastIndex(step => /acceptance\.mjs/.test(step.run || '')) + 1);
        assert.ok(publishing.some(step => /candidate-pipeline\.mjs stage\b/.test(step.run || '')), `${name}: ${jobName} must stage the image only after every acceptance step`);
        for (const step of job.steps) assert.ok([...STEP_CONDITIONS, DELIVERY].includes(step.if), `${name}: ${step.name || step.uses} has a condition not on the list: ${step.if}`);
        for (const step of publishing) assert.equal(step.if, DELIVERY, `${name}: ${step.name || step.uses} must run only when every earlier step succeeded`);
        const later = Object.entries(workflow.jobs).filter(([, other]) => [other.needs].flat().includes(jobName));
        for (const [laterName, other] of later) for (const item of [other, ...other.steps]) assert.ok([undefined, DELIVERY].includes(item.if), `${name}: ${item.name || item.uses || laterName} must run only when every earlier step succeeded`);
      }
      const build = job.steps.find(step => /\bdocker\s+(?:buildx\s+)?build\b/.test(step.run || ''));
      assert.equal(build.if, '${{ !cancelled() }}', `${name}: ${jobName} must build even after the controller tests fail`);
      for (const step of job.steps.filter(step => /acceptance\.mjs/.test(step.run || ''))) assert.match(step.if, /^\$\{\{ !cancelled\(\) && steps\.build\.outcome == 'success'/, step.name);
      assert.equal(job.if, checks.if, `${name}: native-checks must run whenever ${jobName} can`);
      assert.deepEqual(job.strategy.matrix.include.map(item => item.arch).sort(), ['amd64', 'arm64']);
      const runs = job.steps.map(step => step.run || '').join('\n').split('\n').map(line => line.trim());
      for (const command of CONTROLLER_GATES) assert.ok(runs.includes(command), `${name}: ${jobName} must still run ${command}`);
    }
  }
});

test('no step or job of any workflow turns a failure into a success', async () => {
  const directory = path.join(root, '.github/workflows');
  for (const name of (await fs.readdir(directory)).filter(file => /\.ya?ml$/.test(file))) {
    const workflow = parse(await fs.readFile(path.join(directory, name), 'utf8'));
    assert.ok(!('defaults' in workflow), `${name} has defaults`);
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      assert.ok(!('continue-on-error' in job), `${name}: ${jobName} has continue-on-error`);
      assert.ok(!('defaults' in job), `${name}: ${jobName} has defaults`);
      for (const step of job.steps) {
        assert.ok(!('continue-on-error' in step), `${name}: ${jobName}: ${step.name || step.uses} has continue-on-error`);
        assert.ok(!('shell' in step), `${name}: ${jobName}: ${step.name || step.uses} sets its own shell`);
        assert.doesNotMatch(step.run || '', /\|\|\s*(?:true|:)|set \+e/, `${name}: ${jobName}: ${step.name || step.uses}`);
      }
    }
  }
});

test('every workflow job runs on a free standard GitHub runner', async () => {
  const directory = path.join(root, '.github/workflows');
  const free = ['ubuntu-24.04', 'ubuntu-24.04-arm'];
  for (const name of (await fs.readdir(directory)).filter(file => /\.ya?ml$/.test(file))) {
    for (const [jobName, job] of Object.entries(parse(await fs.readFile(path.join(directory, name), 'utf8')).jobs)) {
      const runners = job['runs-on'] === '${{ matrix.runner }}' ? [...(job.strategy?.matrix?.runner ?? []), ...(job.strategy?.matrix?.include ?? []).map(item => item.runner)] : [job['runs-on']];
      assert.ok(runners.length, `${name}: ${jobName} names no runner`);
      for (const runner of runners) assert.ok(free.includes(runner), `${name}: ${jobName} runs on ${JSON.stringify(runner)}`);
    }
  }
});

test('the runtime image refreshes perl-base past the version in the pinned Node base', async () => {
  const runtime = dockerStages(await fs.readFile(path.join(root, 'Dockerfile'), 'utf8')).at(-1).lines;
  const install = runtime.find(line => line.startsWith('RUN apt-get update && apt-get install '));
  assert.ok(install.split('&&')[1].trim().split(/\s+/).includes('perl-base'));
});

test('the container always starts the controller with native MCP writes switched off', async t => {
  const { temp } = await directories(t);
  await fs.writeFile(path.join(temp, 'node'), '#!/bin/sh\necho dashboard.example.test:3000\n', { mode: 0o755 });
  const environment = { PATH: `${temp}:${process.env.PATH}`, HOMEPAGE_MCP_ALLOW_WRITE: 'true' };
  const { stdout } = await execute('sh', [path.join(root, 'docker/studio-entrypoint.sh'), 'sh', '-c', 'printf "%s" "$HOMEPAGE_MCP_ALLOW_WRITE"'], { env: environment });
  assert.equal(stdout, 'false');
});

test('the Swarm parser checks read no Docker configuration of the user and cannot reach a daemon', async t => {
  const { temp } = await directories(t);
  const log = path.join(temp, 'calls');
  const cli = path.join(temp, 'docker');
  await fs.writeFile(cli, `#!/bin/sh\nprintf '%s|%s|%s\\n' "$DOCKER_CONFIG" "$DOCKER_HOST" "$(ls -A "$DOCKER_CONFIG")" >> "${log}"\nexit 3\n`, { mode: 0o755 });
  const { NODE_TEST_CONTEXT: _context, ...environment } = process.env;
  await assert.rejects(execute(process.execPath, ['--test-name-pattern', 'preserves required image', 'test/swarm-parser.mjs'], {
    cwd: root, timeout: 20000, env: { ...environment, STUDIO_DOCKER_CLI: cli, DOCKER_CONFIG: '/home/someone/.docker', DOCKER_HOST: 'tcp://127.0.0.1:2375' },
  }));
  const calls = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => line.split('|'));
  assert.equal(calls.length, 1);
  for (const [config, host, entries] of calls) {
    assert.ok(path.basename(config).startsWith('studio-swarm-parser-'));
    assert.equal(entries, '');
    assert.equal(host, `unix://${config}/no-daemon.sock`);
  }
});
