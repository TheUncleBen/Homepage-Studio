import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIGHT_VARIANTS } from '../homepage/src/components/studio/icon-variants.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const folder = path.join(root, 'homepage/public/studio-icons');
const index = JSON.parse(await readFile(path.join(folder, 'index.json'), 'utf8'));

function longSide(bytes) {
  const kind = bytes.toString('latin1', 12, 16);
  if (kind === 'VP8X') return Math.max(bytes.readUIntLE(24, 3), bytes.readUIntLE(27, 3)) + 1;
  if (kind === 'VP8L') { const size = bytes.readUInt32LE(21); return Math.max(size & 0x3fff, (size >>> 14) & 0x3fff) + 1; }
  assert.equal(kind, 'VP8 ');
  return Math.max(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
}

test('every logo in the index and every light version is packaged with the app, at most 128 pixels on its long side', async () => {
  const wanted = [...new Set([...index.icons.map(([name]) => name), ...Object.values(LIGHT_VARIANTS)])].sort();
  const files = (await readdir(path.join(folder, 'webp'))).sort();
  assert.ok(wanted.length > 2000);
  assert.deepEqual(files, wanted.map(name => `${name}.webp`).sort());
  const large = [];
  for (const file of files) if (longSide(await readFile(path.join(folder, 'webp', file))) > 128) large.push(file);
  assert.deepEqual(large, []);
});

test('the logo index comes from the Dashboard Icons commit the generator pins', async () => {
  const generator = await readFile(path.join(root, 'scripts/icons/build-icon-index.py'), 'utf8');
  assert.match(index.commit, /^[a-f0-9]{40}$/);
  assert.equal(generator.match(/^ICONS_COMMIT = "([^"]+)"$/m)[1], index.commit);
});
