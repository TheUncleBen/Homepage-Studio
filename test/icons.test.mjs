import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIGHT_VARIANTS } from '../homepage/src/components/studio/icon-variants.mjs';
import { describeFolder, downloadSelfhst } from '../scripts/icons/build-icon-sets.mjs';
import { ICON_SETS, isSafeSvg, isWebp, validIconName } from '../server/icon-files.mjs';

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

test('every included icon set is whole, as its manifest lists it, and holds plain icons only', async () => {
  const { sets } = JSON.parse(await readFile(path.join(folder, 'sets.json'), 'utf8'));
  const folders = (await readdir(folder, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name !== 'webp').map(entry => entry.name);
  assert.deepEqual(Object.keys(sets).sort(), folders.sort());
  for (const set of ['mdi', 'si']) assert.ok(sets[set]?.files > 3000, set);
  for (const [set, { files, bytes, sha256 }] of Object.entries(sets)) {
    assert.deepEqual(await describeFolder(path.join(folder, set)), { files, bytes, sha256 }, set);
    const { extension, limit } = ICON_SETS[set];
    const bad = [];
    for (const file of await readdir(path.join(folder, set))) {
      const content = await readFile(path.join(folder, set, file));
      if (path.extname(file) !== `.${extension}` || !validIconName(path.basename(file, `.${extension}`)) || content.length > limit || !(extension === 'svg' ? isSafeSvg : isWebp)(content)) bad.push(file);
    }
    assert.deepEqual(bad, [], set);
  }
});

test('the selfh.st set takes the WebP files with their light and dark versions, and stops at once when the source limits downloads', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-selfhst-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'sh'), cache = path.join(root, 'cache');
  await mkdir(target);
  const index = [{ Reference: 'one', WebP: 'Yes', Light: 'Yes', Dark: 'Yes' }, { Reference: 'two', WebP: 'Yes', Light: 'No', Dark: 'No' }, { Reference: 'three', WebP: 'No' }, { Reference: '../four', WebP: 'Yes' }, { Reference: 'five', WebP: 'Yes' }];
  let limited = true;
  const asked = [];
  const answer = async url => {
    const name = url.split('/').pop();
    asked.push(name);
    if (name === 'index.json') return Response.json(index);
    if (name === 'two.webp') return limited ? new Response('', { status: 429, headers: { 'retry-after': '90' } }) : new Response('RIFF0000WEBPtwo');
    return new Response(name === 'five.webp' ? '<html>' : 'RIFF0000WEBPxx');
  };
  const run = () => downloadSelfhst({ cache, target, fetch: answer, pause: async () => {} });
  await assert.rejects(run(), /limits downloads \(429\)\. Run this again after 90 seconds/);
  assert.equal(asked.filter(name => name === 'two.webp').length, 1);
  limited = false;
  assert.deepEqual(await run(), ['five']);
  assert.deepEqual((await readdir(target)).sort(), ['one-dark.webp', 'one-light.webp', 'one.webp', 'two.webp']);
  assert.equal(asked.filter(name => name === 'one.webp').length, 1, 'a finished file is not asked for again');
});

const OUTSIDE_HOSTS = [
  'jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'esm.sh', 'esm.run', 'skypack.dev', 'jspm.io', 'jspm.dev', 'bootstrapcdn.com', 'staticfile.org', 'bootcdn.net',
  'githubusercontent.com', 'github.io', 'githack.com', 'gitcdn.link', 'statically.io',
  'gstatic.com', 'fonts.googleapis.com', 'ajax.googleapis.com', 'fonts.bunny.net', 'typekit.net',
  'simpleicons.org', 'iconify.design', 'fontawesome.com', 'materialdesignicons.com', 'pictogrammers.com', 'dashboardicons.com', 'selfh.st', 'icons8.com', 'flaticon.com', 'iconfinder.com', 'icon.horse',
];
const outsideAddress = new RegExp(`(?:https?:)?//(?:[\\w-]+\\.)*(?:${OUTSIDE_HOSTS.map(host => host.replaceAll('.', '\\.')).join('|')})(?![\\w.-])`, 'i');

test('only the module that downloads icons holds an address of a public file or icon host', async () => {
  for (const host of OUTSIDE_HOSTS) for (const address of [`https://${host}/a.svg`, `HTTP://CDN.${host.toUpperCase()}/a.svg`, `//${host}`]) assert.match(address, outsideAddress);
  for (const address of ['https://example.com/unpkg.com', 'https://notunpkg.com/a', 'https://unpkg.com.example.com/a']) assert.doesNotMatch(address, outsideAddress);
  const found = [];
  for (const start of ['homepage/src', 'server']) {
    for (const entry of await readdir(path.join(root, start), { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (!entry.isFile() || /\.test\.\w+$/.test(entry.name)) continue;
      const content = await readFile(file, 'utf8');
      if (content.includes('jsdelivr') || outsideAddress.test(content)) found.push(path.relative(root, file));
    }
  }
  assert.deepEqual(found, ['server/icon-files.mjs']);
});
