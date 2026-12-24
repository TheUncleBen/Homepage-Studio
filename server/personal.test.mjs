import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as personal from './personal.mjs';
import { createPersonalStore, PreferenceError, validatePreferences, PREFERENCE_CHOICES } from './personal.mjs';

test('preferences store only what differs from the default and refuse anything else', () => {
  assert.deepEqual(validatePreferences({ searchEngine: 'google', motion: 'reduced', clock: 'dashboard' }), { motion: 'reduced' });
  assert.deepEqual(validatePreferences({ searchEngine: 'custom', searchUrl: 'https://search.example.com/?q=%s' }), { searchEngine: 'custom', searchUrl: 'https://search.example.com/?q=%s' });
  assert.deepEqual(validatePreferences({ searchEngine: 'bing', searchUrl: 'https://search.example.com/?q=%s' }), { searchEngine: 'bing', searchUrl: 'https://search.example.com/?q=%s' });
  for (const bad of [null, [], { searchEngine: 'yahoo' }, { unknown: true }, { searchEngine: 'custom' }, { searchUrl: 'https://search.example.com/' }, { searchUrl: 'ftp://example.com/%s' }, { searchUrl: 'https://user:pw@example.com/%s' }, { suggestionsUrl: 'https://example.com/?q=%s' }])
    assert.throws(() => validatePreferences(bad), PreferenceError);
});

test('each person has their own folder, and a damaged preferences file means the defaults', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-personal-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createPersonalStore({ stateRoot: root });
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  assert.deepEqual(await store.forUser(id).preferences.read(), {});
  assert.deepEqual(await store.forUser(id).preferences.write({ mode: 'light' }), { mode: 'light' });
  assert.deepEqual(await store.forUser(id).preferences.read(), { mode: 'light' });
  await fs.writeFile(path.join(root, 'people', id, 'preferences.json'), '{not json');
  assert.deepEqual(await store.forUser(id).preferences.read(), {});
  assert.throws(() => store.forUser('../../etc'), { code: 'AUTH_REQUIRED' });
  await store.removeUser(id);
  await assert.rejects(fs.stat(path.join(root, 'people', id)), { code: 'ENOENT' });
});

test('search engines are listed once, in the app, and the account page offers suggestions for the same engines', async () => {
  assert.equal('SEARCH_ENGINES' in personal, false);
  const read = file => fs.readFile(new URL(file, import.meta.url), 'utf8');
  const table = (await read('../homepage/src/components/studio/preferences.js')).match(/export const SEARCH_ENGINES = Object\.freeze\(\{([\s\S]*?)\n\}\);/)[1];
  const engines = [...table.matchAll(/^\s+(\w+): \{(.*)\},$/gm)];
  assert.deepEqual([...engines.map(([, id]) => id), 'custom'], PREFERENCE_CHOICES.searchEngine);
  const suggesting = engines.filter(([, , body]) => /suggestions:/.test(body)).map(([, id]) => id);
  const accountPage = (await read('./auth/ui/app.js')).match(/const SUGGESTS = new Set\((\[[^\]]*\])\)/)[1];
  assert.deepEqual(JSON.parse(accountPage.replaceAll("'", '"')), suggesting);
});
