// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createImageLibrary, imageUsage, MAX_IMAGE_BYTES, MAX_LIBRARY_BYTES } from './image-library.mjs';
import { MAX_IMPORT_BYTES } from './config.mjs';
import { requiredLevel } from './auth/access.mjs';

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const dataUrl = (bytes, type = 'image/png') => `data:${type};base64,${bytes.toString('base64')}`;

test('the image library stores logos and backgrounds apart, by content, and reads back only valid files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-images-'));
  const library = createImageLibrary({ stateDir: root });
  assert.deepEqual(await library.list(), []);
  const logo = await library.add({ kind: 'logo', name: '../../etc/passwd\u0000.png', image: dataUrl(png) });
  assert.equal(logo.kind, 'logo');
  assert.equal(logo.name, 'passwd.png');
  assert.match(logo.id, /^[a-f0-9]{24}$/);
  // The same picture again is the same entry; as a background it is another.
  assert.equal((await library.add({ kind: 'logo', name: 'again.png', image: dataUrl(png) })).id, logo.id);
  const background = await library.add({ kind: 'background', name: 'sky.png', image: dataUrl(png) });
  assert.notEqual(background.id, logo.id);
  assert.equal((await library.list()).length, 2);
  const read = await library.read(logo.id);
  assert.equal(read.type, 'image/png');
  assert.ok(read.bytes.equals(png));
  assert.equal(await library.read('not-an-id'), null);
  // A file swapped for something else on disk is not served.
  await fs.writeFile(path.join(root, 'images', logo.id + '.png'), '<html>');
  assert.equal(await library.read(logo.id), null);
  await library.remove(background.id);
  assert.equal((await library.list()).length, 1);
  await assert.rejects(library.remove(background.id), { code: 'IMAGE_NOT_FOUND' });
});

test('the image library refuses other kinds, other types, unsafe SVG and oversized files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-images-'));
  const library = createImageLibrary({ stateDir: root });
  await assert.rejects(library.add({ kind: 'icon', image: dataUrl(png) }), { code: 'INVALID_IMAGE' });
  await assert.rejects(library.add({ kind: 'logo', image: 'https://example.com/a.png' }), { code: 'INVALID_IMAGE' });
  await assert.rejects(library.add({ kind: 'logo', image: dataUrl(Buffer.from('GIF89a....')) }), { code: 'INVALID_IMAGE' });
  await assert.rejects(library.add({ kind: 'logo', image: dataUrl(Buffer.from('<svg><script>alert(1)</script></svg>'), 'image/svg+xml') }), { code: 'INVALID_IMAGE' });
  await assert.rejects(library.add({ kind: 'background', image: dataUrl(Buffer.from('<svg><image href="https://example.com/x.png"/></svg>'), 'image/svg+xml') }), { code: 'INVALID_IMAGE' });
  const big = Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES.logo)]);
  await assert.rejects(library.add({ kind: 'logo', image: dataUrl(big) }), { code: 'IMAGE_TOO_LARGE' });
  assert.ok((await library.add({ kind: 'background', image: dataUrl(big) })).id, 'a background may be larger than a logo');
});

test('image usage lists every widget, page, default and file that uses an image', () => {
  const id = 'a'.repeat(24);
  const ref = { source: 'library', id };
  const usedIn = imageUsage(id, {
    board: { panels: [{ id: 'p', title: 'Jellyfin', look: { background: ref } }, { id: 'q', look: {} }], pages: [{ id: 'm', name: 'Media', background: ref }, { id: 'n', name: 'Films', icon: `/studio/api/images/${id}` }], looks: [{ id: 'l', name: 'Night', look: { fill: 'picture', background: ref } }] },
    settings: { studioTheme: { card: { background: ref }, pageBackground: ref } },
    files: { 'services.yaml': `icon: /studio/api/images/${id}`, 'bookmarks.yaml': '' },
  });
  assert.deepEqual(usedIn.map(place => place.name), ['Jellyfin', 'Saved look “Night”', 'Media', 'Films icon', 'Card background', 'Page background', 'services.yaml']);
  assert.deepEqual(imageUsage('b'.repeat(24), { board: {}, settings: {} }), []);
});

test('viewers load uploaded images; arranging adds and removes them; anything else stays admin-only', () => {
  assert.equal(requiredLevel('GET', '/studio/api/images/' + 'a'.repeat(24)).level, 'view');
  assert.equal(requiredLevel('GET', '/studio/api/images/../state.json').level, 'admin');
  assert.equal(requiredLevel('GET', '/studio/api/images').level, 'arrange');
  assert.equal(requiredLevel('POST', '/studio/api/images').level, 'arrange');
  assert.equal(requiredLevel('POST', '/studio/api/images/delete').level, 'arrange');
  assert.equal(requiredLevel('POST', '/studio/api/images/' + 'a'.repeat(24)).level, 'admin');
});

test('a library keeps at most MAX_LIBRARY_BYTES of images in all', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-images-'));
  const library = createImageLibrary({ stateDir: root });
  const first = await library.add({ kind: 'logo', name: 'one.png', image: dataUrl(png) });
  // Stand in for a nearly full library without writing 60 MiB.
  const index = path.join(root, 'images', (await fs.readdir(path.join(root, 'images'))).find((name) => name.endsWith('.json')));
  await fs.writeFile(index, JSON.stringify([{ ...first, size: MAX_LIBRARY_BYTES }]));
  const other = Buffer.concat([png, Buffer.from([0])]);
  await assert.rejects(library.add({ kind: 'background', name: 'two.png', image: dataUrl(other) }), { code: 'IMAGE_LIMIT' });
});

test('an image whose bytes could not be written is never listed', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-images-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const library = createImageLibrary({ stateDir: root });
  const kept = await library.add({ kind: 'logo', name: 'kept.png', image: dataUrl(png) });
  const rename = fs.rename;
  t.mock.method(fs, 'rename', (from, to) => (to.endsWith('.png') ? Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })) : rename(from, to)));
  await assert.rejects(library.add({ kind: 'background', name: 'lost.png', image: dataUrl(png) }), { code: 'ENOSPC' });
  assert.deepEqual((await library.list()).map(entry => entry.id), [kept.id]);
});

test('a full image library and all nine configuration files at their limit fit in one dashboard import', () => {
  const FILE_LIMIT = 2 * 1024 * 1024;
  assert.ok(Math.ceil(MAX_LIBRARY_BYTES / 3) * 4 + 9 * FILE_LIMIT < MAX_IMPORT_BYTES);
});
