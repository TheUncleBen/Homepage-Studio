import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLogoStore } from './dashboard-logo.mjs';

const image = byte => 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, byte]).toString('base64');

test('a logo whose image could not be written is never named as the current one', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-logo-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createLogoStore({ stateDir: root });
  const rename = fs.rename;
  const failing = () => t.mock.method(fs, 'rename', (from, to) => (path.basename(to) === 'studio-logo' ? Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })) : rename(from, to)));
  let broken = failing();
  await assert.rejects(store.save(image(1)), { code: 'ENOSPC' });
  assert.equal(await store.info(), null);
  broken.mock.restore();
  const saved = await store.save(image(1));
  broken = failing();
  await assert.rejects(store.save(image(2)), { code: 'ENOSPC' });
  assert.deepEqual(await store.info(), saved);
  assert.equal((await store.read()).version, saved.version);
});
