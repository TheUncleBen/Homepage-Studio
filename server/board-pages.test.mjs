// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createConfigStore } from './config.mjs';
import { BoardError, emptyBoard, reconcileBoard, validateBoardChange, validatePages, validateStoredBoard } from './board.mjs';

const source = (id, kind = 'service') => ({ id, kind, title: id });
const base = (panels, extra = {}) => ({ version: 3, columns: 24, pages: [{ id: 'home', name: 'Home' }, { id: 'media', name: 'Media', icon: 'mdi-movie' }], panels, stacks: [], ...extra });

test('a fresh board has one page and no tab bar is needed', () => {
  assert.deepEqual(emptyBoard().pages, [{ id: 'home', name: 'Home' }]);
  assert.deepEqual(validateStoredBoard(null).pages, [{ id: 'home', name: 'Home' }]);
});

test('pages need unique identities and names, 1 to 40 characters, at most 20', () => {
  assert.throws(() => validatePages([]), BoardError);
  assert.throws(() => validatePages([{ id: 'a', name: 'X' }, { id: 'a', name: 'Y' }]), /unique identity/);
  assert.throws(() => validatePages([{ id: 'a', name: 'Media' }, { id: 'b', name: ' media ' }]), /must differ/);
  assert.throws(() => validatePages([{ id: 'a', name: 'x'.repeat(41) }]), /1 to 40/);
  assert.throws(() => validatePages([{ id: 'Bad id', name: 'X' }]), /unique identity/);
  assert.throws(() => validatePages(Array.from({ length: 21 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }))), /1 to 20/);
  assert.throws(() => validatePages([{ id: 'a', name: 'X', icon: 'a b' }]), /icon/);
  assert.equal(validatePages([{ id: 'a', name: 'X', icon: '/studio/api/images/' + 'c'.repeat(24) }])[0].icon, '/studio/api/images/' + 'c'.repeat(24));
  assert.throws(() => validatePages([{ id: 'a', name: 'X', icon: '/etc/passwd' }]), /icon/);
  assert.deepEqual(validatePages([{ id: 'a', name: ' Media ', background: { source: 'builtin', id: 'dunes' } }]), [{ id: 'a', name: 'Media', background: { source: 'builtin', id: 'dunes' } }]);
});

test('widgets keep their page, look and behaviour; invalid values are refused', () => {
  const board = validateStoredBoard(base([{ ...source('a'), pageId: 'media', rect: { x: 0, y: 0, w: 8, h: 6 }, look: { fill: 'solid', colour: '#FFCC00' }, behaviour: { target: 'same' } }]));
  assert.equal(board.panels[0].pageId, 'media');
  assert.deepEqual(board.panels[0].look, { fill: 'solid', colour: '#ffcc00' });
  assert.throws(() => validateStoredBoard(base([{ ...source('a'), pageId: 'nowhere', rect: { x: 0, y: 0, w: 8, h: 6 } }])), /page that does not exist/);
  assert.throws(() => validateStoredBoard(base([{ ...source('a'), rect: { x: 0, y: 0, w: 8, h: 6 }, look: { fill: 'url(x)' } }])), /offered choices/);
  assert.throws(() => validateStoredBoard(base([{ ...source('a'), rect: { x: 0, y: 0, w: 8, h: 6 }, behaviour: { onclick: 'x' } }])), /Unknown/);
});

test('overlap is checked per page, and stacked widgets follow their stack\'s page', () => {
  const panels = [{ ...source('a'), pageId: 'home', rect: { x: 0, y: 0, w: 8, h: 6 } }, { ...source('b'), pageId: 'media', rect: { x: 0, y: 0, w: 8, h: 6 } }];
  assert.equal(validateBoardChange(base(panels), [source('a'), source('b')]).panels.length, 2);
  assert.throws(() => validateBoardChange(base(panels.map(p => ({ ...p, pageId: 'home' }))), [source('a'), source('b')]), /overlap/);
  const stacked = validateStoredBoard(base([...panels, { ...source('c'), pageId: 'home', rect: { x: 8, y: 0, w: 8, h: 6 } }], { stacks: [{ id: 's', panelIds: ['b', 'c'], rect: { x: 16, y: 0, w: 8, h: 6 }, pageId: 'media' }] }));
  assert.deepEqual(stacked.panels.map(p => p.pageId), ['home', 'media', 'media']);
});

test('new content lands on the requested page in its first free spot', () => {
  const previous = base([{ ...source('a'), pageId: 'media', rect: { x: 0, y: 0, w: 8, h: 6 } }]);
  const onMedia = reconcileBoard([source('a'), source('n')], previous, { pageId: 'media' });
  assert.deepEqual(onMedia.panels.find(p => p.id === 'n'), { ...source('n'), pageId: 'media', rect: { x: 8, y: 0, w: 6, h: 2 } });
  const onHome = reconcileBoard([source('a'), source('n')], previous);
  assert.deepEqual(onHome.panels.find(p => p.id === 'n').rect, { x: 0, y: 0, w: 6, h: 2 });
  assert.equal(reconcileBoard([source('a'), source('n')], previous, { pageId: 'gone' }).panels[1].pageId, 'home');
});

test('saved looks are named, unique, look-only, and kept through reconcile and saves', () => {
  const looks = [{ id: 'night', name: ' Night ', look: { fill: 'solid', colour: '#336699', corners: 'round' } }];
  const board = validateStoredBoard(base([{ ...source('a'), rect: { x: 0, y: 0, w: 8, h: 6 } }], { looks }));
  assert.deepEqual(board.looks, [{ id: 'night', name: 'Night', look: { fill: 'solid', colour: '#336699', corners: 'round' } }]);
  assert.equal('looks' in validateStoredBoard(base([])), false);
  assert.throws(() => validateStoredBoard(base([], { looks: [...looks, { id: 'b', name: 'night', look: { edge: 'none' } }] })), /already a saved look/);
  assert.throws(() => validateStoredBoard(base([], { looks: [{ id: 'b', name: 'Empty', look: {} }] })), /needs look settings/);
  assert.throws(() => validateStoredBoard(base([], { looks: [{ id: 'b', name: 'V', look: { values: [] } }] })), /no widget values/);
  assert.throws(() => validateStoredBoard(base([], { looks: [{ id: 'b', name: 'Bad', look: { fill: 'neon' } }] })), /offered choices/);
  assert.throws(() => validateStoredBoard(base([], { looks: Array.from({ length: 31 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, look: { edge: 'none' } })) })), /at most 30/);
  assert.deepEqual(reconcileBoard([source('a')], board).looks, board.looks);
  assert.deepEqual(validateBoardChange(board, [source('a')]).looks, board.looks);
});

async function pageStore(t, icon) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-page-icons-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const options = { configDir: path.join(root, 'config'), stateDir: path.join(root, 'state') };
  const store = createConfigStore(options);
  const first = await store.initialize();
  await store.save({ revision: first.revision, servicesYaml: '- Lab:\n    - App:\n        href: https://app.example.com\n        widget:\n          type: plex\n          url: https://app.example.com\n' });
  const file = path.join(options.stateDir, 'state.json');
  const state = JSON.parse(await fs.readFile(file, 'utf8'));
  state.board.pages = [{ id: 'home', name: 'Home' }, { id: 'media', name: 'Media', ...(icon ? { icon } : {}) }];
  await fs.writeFile(file, JSON.stringify(state));
  return store;
}
const withIcon = (board, id, icon) => ({ ...board, pages: board.pages.map((page) => (page.id === id ? { ...page, icon } : page)) });
const REFUSED = { code: 'INVALID_BOARD', message: 'A page icon is a built-in or an uploaded image, not an outside address.' };

test('a page icon is never newly set to an outside address, whichever save carries it', async (t) => {
  const store = await pageStore(t);
  let current = await store.load();
  for (const icon of ['https://tracker.example.com/pixel.png', 'http://tracker.example.com/pixel.png', 'HTTPS://tracker.example.com/pixel.png']) {
    await assert.rejects(store.saveBoard({ revision: current.revision, board: withIcon(current.board, 'media', icon) }), REFUSED);
  }
  const outside = withIcon(current.board, 'media', 'https://tracker.example.com/pixel.png');
  await assert.rejects(store.mutateServiceWidget({ revision: current.revision, action: 'update', id: current.serviceWidgets[0].id, config: { key: 'k' }, board: outside }), REFUSED);
  assert.equal((await store.load()).revision, current.revision);
  for (const icon of ['jellyfin.webp', '/studio/api/images/' + 'c'.repeat(24)]) {
    current = await store.saveBoard({ revision: current.revision, board: withIcon(current.board, 'media', icon) });
    assert.equal(current.board.pages[1].icon, icon);
  }
});

test('an outside page icon stored earlier stays through other saves, and only its own page may keep it', async (t) => {
  const icon = 'https://icons.example.com/media.png';
  const store = await pageStore(t, icon);
  let current = await store.load();
  assert.equal(current.board.pages[1].icon, icon);
  current = await store.saveBoard({ revision: current.revision, board: { ...current.board, pages: current.board.pages.map((page) => (page.id === 'media' ? { ...page, name: 'Films' } : page)) } });
  assert.deepEqual(current.board.pages[1], { id: 'media', name: 'Films', icon });
  await assert.rejects(store.saveBoard({ revision: current.revision, board: withIcon(current.board, 'media', icon + '/changed') }), REFUSED);
  await assert.rejects(store.saveBoard({ revision: current.revision, board: withIcon(current.board, 'home', icon) }), REFUSED);
  const copied = await store.duplicatePage({ revision: current.revision, pageId: 'media' });
  assert.equal(copied.board.pages[2].icon, icon);
  const later = await store.saveBoard({ revision: copied.revision, board: copied.board });
  assert.equal(later.board.pages[2].icon, icon);
  const imported = await store.importArchive({ revision: later.revision, archive: await store.exportCurrent() });
  assert.equal(imported.board.pages[1].icon, icon);
});

test('Duplicate page keeps the whole word "copy" within 40 characters, for every name length', async (t) => {
  const store = await pageStore(t);
  let current = await store.load();
  for (let length = 30; length <= 40; length += 1) {
    const name = 'Garden and greenhouse sensors, east side'.padEnd(length, 'x').slice(0, length);
    current = await store.saveBoard({ revision: current.revision, board: { ...current.board, pages: [{ id: 'home', name: 'Home' }, { id: 'media', name }] } });
    const once = await store.duplicatePage({ revision: current.revision, pageId: 'media' });
    const twice = await store.duplicatePage({ revision: once.revision, pageId: 'media' });
    const [first, second] = [once.board.pages[2].name, twice.board.pages[2].name];
    assert.match(first, / copy$/, `${length} characters`);
    assert.match(second, / copy 2$/, `${length} characters`);
    for (const copy of [first, second]) assert.ok(copy.length <= 40 && name.startsWith(copy.replace(/ copy( 2)?$/, '')), copy);
    current = await store.saveBoard({ revision: twice.revision, board: { ...twice.board, pages: [{ id: 'home', name: 'Home' }, { id: 'media', name }], panels: twice.board.panels.filter((panel) => panel.pageId === 'home' || panel.pageId === 'media') } });
  }
});
