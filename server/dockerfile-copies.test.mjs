import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('the image copies every homepage module the server imports', async () => {
  const dockerfile = await readFile(join(root, 'Dockerfile'), 'utf8');
  const copied = new Set([...dockerfile.matchAll(/^COPY (homepage\/src\/\S+\.mjs) /gm)].map(match => match[1]));
  const files = [];
  for (const name of await readdir(join(root, 'server'), { recursive: true })) {
    if (name.endsWith('.mjs') && !name.endsWith('.test.mjs') && !name.startsWith('fixtures/')) files.push(join(root, 'server', name));
  }
  const needed = new Set();
  const visit = async file => {
    const source = await readFile(file, 'utf8');
    for (const [, spec] of source.matchAll(/from ['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(file), spec);
      const path = relative(root, target);
      if (!path.startsWith('homepage/') || needed.has(path)) continue;
      needed.add(path);
      await visit(target);
    }
  };
  for (const file of files) await visit(file);
  assert.ok(needed.size > 0);
  for (const path of needed) assert.ok(copied.has(path), `Dockerfile must COPY ${path}`);
});

test('the image copies every homepage file the server reads', async () => {
  const dockerfile = await readFile(join(root, 'Dockerfile'), 'utf8');
  const copied = new Set([...dockerfile.matchAll(/^COPY (homepage\/\S+) \.\/(\S+)$/gm)].filter(match => match[1] === match[2]).map(match => match[1]));
  const needed = new Set();
  for (const name of await readdir(join(root, 'server'), { recursive: true })) {
    if (!name.endsWith('.mjs') || name.endsWith('.test.mjs') || name.startsWith('fixtures/')) continue;
    const file = join(root, 'server', name);
    const source = await readFile(file, 'utf8');
    if (!/const here = dirname\(fileURLToPath\(import\.meta\.url\)\)/.test(source)) continue;
    for (const [, parts] of source.matchAll(/join\(here((?:, '[^']+')+)\)/g)) {
      const path = relative(root, resolve(dirname(file), ...[...parts.matchAll(/'([^']+)'/g)].map(part => part[1])));
      if (path.startsWith('homepage/')) needed.add(path);
    }
  }
  assert.ok(needed.has('homepage/src/styles/studio-ui.css'));
  for (const path of needed) assert.ok(copied.has(path), `Dockerfile must COPY ${path}`);
});
