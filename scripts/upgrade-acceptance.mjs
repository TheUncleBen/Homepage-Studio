#!/usr/bin/env node
// In-place upgrade qualification (owner direction, 10 Nov 2026): a deployment of
// the previously delivered candidate is updated by changing only the image, on
// the same volumes, exactly as docs/UPGRADING.md tells operators to. Runs only in
// disposable GitHub-hosted CI VMs; the previous image is pulled anonymously.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDashboardFixture, eventually } from './acceptance-fixture.mjs';
import { DATA_VERSION, DATA_MARKER } from '../server/upgrade.mjs';

if (process.env.STUDIO_TEST_CONTAINERS !== '1' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Upgrade acceptance requires an explicitly enabled, disposable GitHub-hosted runner.');
}
if (!process.env.STUDIO_IMAGE || !/^[a-f0-9]{40}$/.test(process.env.STUDIO_EXPECTED_REVISION || '')) {
  throw new Error('Provide the locally built application image and the exact expected source commit.');
}

export async function readUpgradeBaseline(file = new URL('../test/acceptance/upgrade-from.json', import.meta.url)) {
  const baseline = JSON.parse(await readFile(file, 'utf8'));
  if (!/^ghcr\.io\/theuncleben\/homepage-studio@sha256:[a-f0-9]{64}$/.test(baseline.image || '') || !/^[a-f0-9]{40}$/.test(baseline.sourceCommit || '')) throw new Error('upgrade-from.json must name a digest-pinned previous candidate and its source commit.');
  return baseline;
}

const execute = promisify(execFile);
const baseline = await readUpgradeBaseline();
const identity = `studio-upgrade-${process.pid}`;
const port = 17779;
const origin = `http://localhost:${port}`;
const env = { ...process.env, STUDIO_AUTH: 'off', STUDIO_PUBLIC_ORIGIN: origin, STUDIO_TEST_PORT: String(port), STUDIO_NETWORK_NAME: `${identity}-proxy`, STUDIO_BACKUP_RETENTION: '25' };
const composeArgs = ['compose', '--project-name', identity, '--file', 'portainer-compose.yml', '--file', 'test/acceptance/compose-publish.yml'];
const secretValues = { studio_auth_key: randomBytes(48).toString('base64'), studio_oidc_client_secret: 'off', studio_smtp_password: 'off', studio_admin_password: 'off' };
let secretsDirectory;
let networkCreated = false;
let composeStarted = false;

async function docker(args, options = {}) {
  try {
    const result = await execute('docker', args, { env, timeout: 300000, maxBuffer: 8 * 1024 * 1024, ...options });
    return result.stdout.trim();
  } catch (error) {
    throw new Error(`Docker ${args.slice(0, 2).join(' ')} failed: ${(error.stderr || error.message).slice(-5000)}`);
  }
}

async function healthy() {
  await eventually(async () => {
    const id = await docker([...composeArgs, 'ps', '--quiet', 'studio']);
    assert.ok(id);
    assert.equal(await docker(['inspect', '--format', '{{.State.Health.Status}}', id]), 'healthy');
  }, 'Docker health');
}

async function marker() {
  return JSON.parse(await docker([...composeArgs, 'exec', '-T', 'studio', 'cat', `/app/state/${DATA_MARKER}`]));
}

try {
  secretsDirectory = await mkdtemp(path.join(tmpdir(), `${identity}-secrets-`));
  for (const [name, value] of Object.entries(secretValues)) await writeFile(path.join(secretsDirectory, name), value, { mode: 0o444 });
  await chmod(secretsDirectory, 0o755);
  env.STUDIO_SECRETS_DIR = secretsDirectory;
  await docker(['network', 'create', '--driver', 'bridge', env.STUDIO_NETWORK_NAME]);
  networkCreated = true;

  // 1. The previous candidate, from its public digest, on fresh volumes.
  await docker(['pull', baseline.image]);
  composeStarted = true;
  await docker([...composeArgs, 'up', '--detach', '--no-build', '--pull', 'never'], { env: { ...env, STUDIO_IMAGE: baseline.image } });
  await healthy();
  const before = createDashboardFixture({ origin, expectedRevision: baseline.sourceCommit });
  const record = await before.freshAndEdit();
  const dashboards = await before.multiDashboard();
  const previousMarker = await marker();
  console.log(`Previous candidate ${baseline.sourceCommit} running with data version ${previousMarker.version}.`);

  // 2. The update an operator makes: only the image changes; volumes stay.
  await docker([...composeArgs, 'up', '--detach', '--force-recreate', '--no-build', '--pull', 'never']);
  await healthy();
  const after = createDashboardFixture({ origin, expectedRevision: env.STUDIO_EXPECTED_REVISION });
  await after.assertPersisted(record);
  await after.assertDashboardsPersisted(dashboards);
  const upgraded = await marker();
  assert.equal(upgraded.version, DATA_VERSION, 'The data is at this image\'s data version after the update');
  if (previousMarker.version < DATA_VERSION) {
    assert.equal(typeof upgraded.backup, 'string', 'A data-version change keeps a before-upgrade backup');
    const backups = await docker([...composeArgs, 'exec', '-T', 'studio', 'ls', '/app/state/studio-backups']);
    assert.ok(backups.split('\n').includes(upgraded.backup), 'The before-upgrade backup exists on the volume');
  }
  // 3. A second restart on the new image changes nothing.
  await docker([...composeArgs, 'restart']);
  await healthy();
  await after.assertPersisted(record);
  console.log(`PASS: in-place update from ${baseline.sourceCommit} (data version ${previousMarker.version}) to ${env.STUDIO_EXPECTED_REVISION} (data version ${DATA_VERSION}) kept every dashboard, edit and snapshot.`);
} catch (error) {
  if (composeStarted) {
    try { console.error((await docker([...composeArgs, 'logs', '--no-color', '--tail', '120'])).slice(-14000)); } catch {}
  }
  throw error;
} finally {
  if (composeStarted) { try { await docker([...composeArgs, 'down', '--volumes', '--remove-orphans']); } catch (error) { console.error(error.message); } }
  if (networkCreated) { try { await docker(['network', 'rm', env.STUDIO_NETWORK_NAME]); } catch (error) { console.error(error.message); } }
  if (secretsDirectory) await rm(secretsDirectory, { recursive: true, force: true });
}
