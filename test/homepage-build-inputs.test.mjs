// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFile(path.join(root, file), 'utf8');

const FIXED = [
  { name: 'ip-address', fixed: '10.7.4', advisories: 'GHSA-rxp7-6hxx-x8q5', through: '@kubernetes/client-node > socks' },
  { name: 'undici', fixed: '8.12.2', advisories: 'GHSA-xjj6-f33q-929c, GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472', through: '@kubernetes/client-node and jsdom' },
  { name: 'fast-xml-parser', fixed: '5.12.1', advisories: 'GHSA-474x-hrwr-fgx4, GHSA-7cfw-w2rf-f3jc', through: 'gamedig' },
  { name: 'protobufjs', fixed: '7.6.6', advisories: 'GHSA-vr58-973w-rrxh, GHSA-85hq-9rm8-3w8q', through: 'dockerode' },
  { name: 'semver', selector: 'semver@>=6.0.0 <6.3.2', fixed: '6.3.2', advisories: 'GHSA-rfgr-cjwv-66j6', through: 'next > styled-jsx > @babel/core' },
  { name: 'es-toolkit', fixed: '1.53.1', advisories: 'GHSA-mc5p-3gj7-h877', through: 'recharts' },
  { name: '@grpc/grpc-js', fixed: '1.14.6', advisories: 'GHSA-f596-whhp-79r4', through: 'dockerode' },
];

const atLeast = (version, floor) => {
  const [have, need] = [version, floor].map(text => text.split('.').map(Number));
  const index = have.findIndex((part, i) => part !== need[i]);
  return index < 0 || have[index] > need[index];
};

for (const { name, selector = name, fixed, advisories, through } of FIXED) {
  test(`${name} (reached through ${through}) never installs below ${fixed}, which fixes ${advisories}`, async () => {
    const [workspace, lock] = (await Promise.all([read('homepage/pnpm-workspace.yaml'), read('homepage/pnpm-lock.yaml')])).map(text => parse(text));
    const range = /^[~^]?(\d+\.\d+\.\d+)$/.exec(workspace.overrides[selector] ?? '');
    assert.ok(range, `${selector} needs an override with a lowest version`);
    assert.ok(atLeast(range[1], fixed), `${selector}: ${range[0]}`);
    const versions = Object.keys(lock.packages).filter(key => key.startsWith(`${name}@`)).map(key => key.slice(name.length + 1));
    assert.ok(versions.length > 0);
    for (const version of versions) assert.ok(atLeast(version, fixed), `${name}@${version}`);
  });
}

test('the controller image has the shared error classes, which load on their own', async t => {
  const file = 'homepage/src/utils/studio/error-classes.mjs';
  assert.ok((await read('Dockerfile')).split('\n').includes(`COPY ${file} ./${file}`));
  const alone = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-error-classes-'));
  t.after(() => fs.rm(alone, { recursive: true, force: true }));
  const source = await read(file);
  await fs.writeFile(path.join(alone, 'error-classes.mjs'), source);
  assert.doesNotMatch(source, /^\s*(?:import\b|export\b[^;]*\bfrom\b)/m);
  const { classifyError } = await import(pathToFileURL(path.join(alone, 'error-classes.mjs')).href);
  assert.equal(classifyError({ status: 401 }), 'auth');
});
