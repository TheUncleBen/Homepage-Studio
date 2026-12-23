import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPlatformStore, DEFAULT_PLATFORM, studioThemeCss } from './platform.mjs';
import { logoType } from './dashboard-logo.mjs';

test('the platform default look starts at the defaults, saves with a revision and refuses stale or unsafe values', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-platform-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createPlatformStore({ configRoot: root });
  const initial = await store.read();
  assert.deepEqual(initial, { revision: null, ...DEFAULT_PLATFORM, css: '' });
  const saved = await store.update({ revision: null, mode: 'light', accent: '#81a8c8', base: 'slate', background: { source: 'builtin', id: 'dunes' }, css: '.x { color: red; }' });
  assert.equal(saved.mode, 'light');
  assert.equal(await store.readCss(), '.x { color: red; }');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'studio-platform.json'), 'utf8')), { revision: saved.revision, mode: 'light', accent: '#81a8c8', base: 'slate', background: { source: 'builtin', id: 'dunes' } });
  await assert.rejects(store.update({ revision: null, mode: 'dark', accent: '#000000', base: 'graphite', background: null, css: '' }), { code: 'PLATFORM_REVISION_CONFLICT' });
  for (const bad of [{ mode: 'neon' }, { accent: 'red' }, { background: 'https://images.example.test/sky.jpg' }, { background: { source: 'builtin', id: 'nope' } }, { background: { source: 'library', id: 'a'.repeat(24) } }, { background: { source: 'builtin', id: 'dunes', fit: 'tile' } }, { extra: true }, { base: 'neon' }, { base: undefined }, { css: 'x'.repeat(256 * 1024 + 1) }]) {
    await assert.rejects(store.update({ revision: saved.revision, mode: 'dark', accent: '#000000', base: 'graphite', background: null, css: '', ...bad }), { name: 'PlatformError' }, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal((await store.read()).revision, saved.revision, 'refused changes write nothing');
});

test('the Studio page theme follows the platform mode and accent, and Auto follows the device', () => {
  // New installs follow the device (owner choice, 2 Nov 2026).
  assert.equal(DEFAULT_PLATFORM.mode, 'system');
  assert.match(studioThemeCss(DEFAULT_PLATFORM), /@media \(prefers-color-scheme: light\)/);
  const dark = studioThemeCss({ ...DEFAULT_PLATFORM, mode: 'dark' });
  assert.match(dark, /^:root\{color-scheme:dark;--bg:#121314;/);
  assert.match(dark, new RegExp(`--accent:${DEFAULT_PLATFORM.accent};`));
  assert.match(dark, /--ok-text:#b8e0c6;/);
  assert.doesNotMatch(dark, /@media/);
  const light = studioThemeCss({ mode: 'light', accent: '#81a8c8' });
  assert.match(light, /^:root\{color-scheme:light;/);
  assert.match(light, /--ok-text:#1f5a37;/);
  const auto = studioThemeCss({ mode: 'system', accent: '#81a8c8' });
  assert.match(auto, /^:root\{color-scheme:dark;[^}]*\}\n@media \(prefers-color-scheme: light\)\{:root\{color-scheme:light;/);
});

test('logos are recognized by their bytes, and SVGs with scripts or outside references are refused', () => {
  assert.equal(logoType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(logoType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(logoType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(logoType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(#g)"/></svg>')), 'image/svg+xml');
  // Editor metadata under other prefixes (Inkscape, Sodipodi) stays allowed.
  assert.equal(logoType(Buffer.from('<svg xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"><inkscape:grid/><rect inkscape:label="tile"/></svg>')), 'image/svg+xml');
  assert.equal(logoType(Buffer.from('GIF89a')), null);
  assert.equal(logoType(Buffer.from('<html><svg></svg></html>')), null);
  assert.equal(logoType(Buffer.from('<!DOCTYPE svg [<!ENTITY x "y">]><svg/>')), null);
  for (const svg of ['<svg><script>alert(1)</script></svg>', '<svg onload="x()"></svg>', '<svg><image href="https://evil.test/x.png"/></svg>', '<svg><foreignObject/></svg>', '<svg><rect style="fill:url(https://evil.test/a)"/></svg>',
    // Namespace prefixes, XHTML content and stylesheet imports.
    '<svg xmlns:s="http://www.w3.org/2000/svg"><s:script>x()</s:script></svg>',
    '<svg xmlns:s="http://www.w3.org/2000/svg"><s:foreignObject width="1" height="1"/></svg>',
    '<svg><g xmlns:h="http://www.w3.org/1999/xhtml"><h:p>x</h:p></g></svg>',
    '<svg><rect s:onclick="x()"/></svg>',
    '<svg><style>@import "https://evil.test/x.css";</style><rect/></svg>']) {
    assert.throws(() => logoType(Buffer.from(svg)), { name: 'LogoError' }, svg);
  }
});

test('a platform look keeps its old revision when its CSS could not be written', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-platform-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createPlatformStore({ configRoot: root });
  const saved = await store.update({ revision: null, ...DEFAULT_PLATFORM, css: '.old {}' });
  const rename = fs.rename;
  t.mock.method(fs, 'rename', (from, to) => (to.endsWith('.css') ? Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })) : rename(from, to)));
  await assert.rejects(store.update({ revision: saved.revision, ...DEFAULT_PLATFORM, mode: 'light', css: '.new {}' }), { code: 'ENOSPC' });
  const after = await store.read();
  assert.equal(after.revision, saved.revision);
  assert.equal(after.mode, DEFAULT_PLATFORM.mode);
  assert.equal(after.css, '.old {}');
});
