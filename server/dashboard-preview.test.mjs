import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { dashboardPreview, previewIcon } from './dashboard-preview.mjs';

test('preview icons resolve built-in logos to the offline copies and other sets to their CDN, and nothing else', () => {
  const cdn = 'https://cdn.jsdelivr.net';
  for (const value of ['sonarr.png', 'sonarr', 'sonarr.svg', 'sonarr.webp']) assert.deepEqual(previewIcon(value), { src: '/studio-icons/webp/sonarr.webp', mask: false }, value);
  assert.deepEqual(previewIcon('sh-immich.svg'), { src: `${cdn}/gh/selfhst/icons@main/svg/immich.svg`, mask: false });
  assert.deepEqual(previewIcon('mdi-home-#ff0000'), { src: `${cdn}/npm/@mdi/svg@latest/svg/home.svg`, mask: true });
  assert.deepEqual(previewIcon('si-github'), { src: `${cdn}/npm/simple-icons@latest/icons/github.svg`, mask: true });
  // Other sites and the dashboard's own files aren't loaded by the page.
  for (const value of ['https://example.test/x.png', 'http://example.test/x.png', '/icons/x.png', '', '  ', null, 3, {}]) assert.equal(previewIcon(value), null, String(value));
  // Nothing outside a plain file name reaches a URL.
  for (const value of ['a")b.png', '../x.png', 'a b.png', 'mdi-a"b', 'sh-a/b.png', 'x'.repeat(120) + '.png']) assert.equal(previewIcon(value), null, value);
});

test('a preview holds the first page\'s layout, the look and each tile name and icon, with stacks drawn once', () => {
  const state = {
    settingsConfig: { studioTheme: { accent: '#81a8c8' } },
    services: [{ id: 's1', name: 'Sonarr', config: { icon: 'sonarr.png' } }],
    bookmarks: [{ id: 'b1', name: 'Docs', config: { icon: 'https://example.test/docs.png' } }],
    board: {
      version: 3, columns: 24, pages: [{ id: 'home', name: 'Home' }, { id: 'media', name: 'Media' }],
      panels: [
        { id: 'm1', kind: 'bookmark', title: 'Elsewhere', pageId: 'media', rect: { x: 0, y: 0, w: 4, h: 2 } },
        { id: 's1', kind: 'service', title: 'Sonarr', nativeLocator: { serviceId: 's1' }, rect: { x: 4, y: 0, w: 4, h: 2 } },
        { id: 'b1', kind: 'bookmark', title: 'Docs', rect: { x: 0, y: 0, w: 4, h: 2 } },
        { id: 'i1', kind: 'informationWidget', title: 'Clock', rect: { x: 0, y: 3, w: 6, h: 2 } },
        { id: 'i2', kind: 'informationWidget', title: 'Greeting', rect: { x: 0, y: 3, w: 6, h: 2 } },
      ],
      stacks: [{ id: 'st', panelIds: ['i1', 'i2'], rect: { x: 0, y: 3, w: 6, h: 2 } }],
    },
  };
  const preview = dashboardPreview(state, { mode: 'light', accent: '#b299be', background: null });
  assert.equal(preview.mode, 'light', 'the platform mode applies when the dashboard sets none');
  assert.deepEqual(Object.keys(preview.tokens), ['light']);
  assert.match(preview.tokens.light.bg, /^#[0-9a-f]{6}$/);
  assert.equal(preview.columns, 24);
  assert.equal(preview.rows, 5);
  assert.deepEqual(preview.units.map(unit => [unit.title, unit.x, unit.y, unit.count, unit.icon?.src ?? null]), [
    ['Docs', 0, 0, 1, null],
    ['Sonarr', 4, 0, 1, '/studio-icons/webp/sonarr.webp'],
    ['Clock', 0, 3, 2, null],
  ]);
  const following = dashboardPreview({ ...state, settingsConfig: { studioTheme: { mode: 'system' } } }, null);
  assert.deepEqual(Object.keys(following.tokens).sort(), ['dark', 'light'], 'a dashboard that follows the device carries both');
  assert.deepEqual(dashboardPreview({ settingsConfig: {} }, null).units, []);
});

test('a tile name that looks like markup is carried and drawn as plain text', async () => {
  const title = '<img src=x onerror="alert(1)">';
  const model = dashboardPreview({ settingsConfig: {}, board: { columns: 24, pages: [{ id: 'home' }], stacks: [], panels: [{ id: 'a', kind: 'informationWidget', title, rect: { x: 0, y: 0, w: 4, h: 2 } }] } }, null);
  assert.equal(model.units[0].title, title);
  const script = await fs.readFile(new URL('./auth/ui/app.js', import.meta.url), 'utf8');
  const take = pattern => { const found = pattern.exec(script); assert.ok(found, String(pattern)); return found[0]; };
  const markup = [];
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.style = { properties: {}, setProperty(name, value) { this.properties[name] = value; } }; this.classList = { add() {} }; }
    append(...children) { this.children.push(...children); }
    setAttribute(name, value) { assert.ok(!name.startsWith('on') && name !== 'style', name); this[name] = value; }
    addEventListener() {}
    set innerHTML(value) { markup.push(value); }
    set outerHTML(value) { markup.push(value); }
    insertAdjacentHTML(_, value) { markup.push(value); }
  }
  const document = { createElement: tag => new Node(tag), createTextNode: text => Object.assign(new Node('#text'), { textContent: text }) };
  const drawPreview = new Function('document', 'Node', 'call', 'prefersLight', [
    take(/ {2}function h\(tag, attrs[\s\S]*?\n {2}\}/), take(/ {2}const plain = .*;/), take(/ {2}function setText\(.*\}/),
    take(/ {4}const PREVIEW_WIDTH = .*;/), take(/ {4}const previewRow = [\s\S]*?\n {4}\};/), take(/ {4}async function drawPreview\([\s\S]*?\n {4}\}/), 'return drawPreview;',
  ].join('\n'))(document, Node, async () => model, { matches: false });
  const holder = Object.assign(new Node('div'), { isConnected: true });
  await drawPreview(holder, { id: 'default', name: title });
  const texts = [], styles = [];
  const walk = node => { if (node.textContent !== undefined) texts.push(node.textContent); styles.push(node.style.properties); node.children.forEach(walk); };
  walk(holder);
  assert.deepEqual(texts, [title, title]);
  assert.deepEqual(markup, []);
  assert.ok(styles.some(properties => properties['--p-bg']));
});
