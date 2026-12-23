import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const PHONE = '(max-width: 560px)';

function rules(css) {
  const found = [];
  let media = null, head = '';
  for (let at = 0; at < css.length; at++) {
    if (css[at] === '}') { media = null; head = ''; continue; }
    if (css[at] !== '{') { head += css[at]; continue; }
    const name = head.trim().replace(/\s+/g, ' ');
    head = '';
    if (name.startsWith('@media')) { media = name.slice(7); continue; }
    const end = css.indexOf('}', at);
    const body = css.slice(at + 1, end).split(/;(?![^(]*\))/).map(line => line.trim()).filter(Boolean);
    found.push({ media, selector: name, order: found.length, set: Object.fromEntries(body.map(line => { const colon = line.indexOf(':'); return [line.slice(0, colon).trim(), line.slice(colon + 1).trim().replace(/\s+/g, ' ')]; })) });
    at = end;
  }
  return found;
}
const app = rules(read('./ui/app.css'));
const dashboards = rules(read('../../homepage/src/styles/studio.css'));
const listed = (rule, selector) => rule.selector === selector || rule.selector.split(/, (?![^(]*\))/).includes(selector);
const style = (selector, media = null, sheet = app) => Object.assign({}, ...sheet.filter(rule => rule.media === media && listed(rule, selector)).map(rule => rule.set));
const has = (selector, expected, media = null) => {
  const set = style(selector, media);
  for (const [name, value] of Object.entries(expected)) assert.equal(set[name], value, `${selector} ${name}`);
};
const plain = value => value
  .replace(/var\(--studio-([\w-]+), var\([^)]*\)\)/g, 'var(--$1)').replace(/var\(--studio-/g, 'var(--')
  .replace(/([\d.]+)rem/g, (_, size) => `${Number(size) * 16}px`);
const same = (mine, theirs, names, media = null) => {
  const ours = style(mine, media), dashboard = style(theirs, media, dashboards);
  for (const name of names) {
    assert.ok(ours[name], `${mine} sets ${name}`);
    assert.equal(plain(ours[name]), plain(dashboard[name] ?? 'nothing'), `${mine} and ${theirs}: ${name}`);
  }
};

test('a row of actions is centred, its buttons share one width, and an odd last one is centred', () => {
  has('.actions', { display: 'grid', 'grid-auto-flow': 'column', 'grid-auto-columns': '1fr', width: 'fit-content', 'margin-inline': 'auto' });
  has('.actions', { 'grid-auto-flow': 'row', 'grid-template-columns': 'repeat(2, minmax(0, 1fr))' }, PHONE);
  has('.action-grid', { display: 'grid', 'grid-template-columns': 'repeat(2, minmax(0, 1fr))' });
  const centred = { 'grid-column': '1 / -1', 'justify-self': 'center', width: 'calc(50% - 5px)' };
  has('.action-grid > :last-child:nth-child(odd)', centred);
  has('.actions > :last-child:nth-child(odd):not(:only-child)', centred, PHONE);
});

test('the top bar has the same measures and colours on Studio pages and dashboards', () => {
  same('.top-bar', '.studio-topbar', ['height', 'display', 'align-items', 'gap', 'padding', 'border-bottom', 'background']);
  same('.top-bar', '.studio-topbar', ['padding'], '(max-width: 680px)');
  same('.top-brand .brand-logo', '.studio-brand-logo', ['width', 'height']);
  same('.switcher-button', '.studio-switcher-button', ['gap', 'min-height', 'padding', 'border-radius', 'color', 'font-weight', 'font-size']);
  same('.switcher-popover', '.studio-switcher-popover', ['top', 'min-width', 'max-width', 'max-height', 'padding', 'background', 'border', 'border-radius', 'box-shadow']);
  same('.switcher-popover > a', '.studio-switcher-popover > a', ['gap', 'min-height', 'padding', 'border-radius', 'color', 'font-size', 'font-weight']);
});

test('grouped lists have the same measures on Studio pages and in dashboard dialogs', () => {
  same('.group-head', '.studio-group-head', ['display', 'align-items', 'gap', 'min-height', 'padding']);
  same('.group-head h2', '.studio-group-head h3', ['color', 'font-size', 'font-weight', 'text-transform']);
  same('.group-body', '.studio-group-body', ['overflow', 'border-radius']);
  same('dialog .group-body', '.studio-group-body', ['background']);
  same('.group-body > * + *', '.studio-group-body > * + *', ['border-top']);
  same('.row-item', '.studio-row', ['padding']);
  same('.row-main', '.studio-row-main', ['display', 'align-items', 'gap', 'min-height']);
  same('.row-item.stacked .row-main', '.studio-row-stacked .studio-row-main', ['grid-template-columns', 'padding']);
  same('.info-button', '.studio-info-button', ['width', 'height', 'border-radius', 'background', 'color']);
});

test('an action row after another row keeps a separator although it has no border of its own', () => {
  has('.action-row', { border: '0' });
  has('.group-body > * + .action-row', { 'border-top': '1px solid var(--line)' });
});

test('Move up and Move down take no room beside a pointer until focus is in their row', () => {
  const pointer = '(hover: hover)';
  has('.reorder-buttons', { width: '0', overflow: 'hidden' }, pointer);
  has('.reorder-row:focus-within .reorder-buttons', { width: 'auto', overflow: 'visible' }, pointer);
  assert.equal(style('.reorder-buttons').width, undefined);
  assert.equal(style('.reorder-buttons').display, 'flex');
});

test('a message scrolled into view in a dialog stops above its sticky buttons', () => {
  has('.dialog-actions', { position: 'sticky' });
  const pixels = text => text.split(' ').map(parseFloat);
  const [top, , bottom] = pixels(style('.dialog-actions').padding);
  const rows = 2 * parseFloat(style('button')['min-height']) + parseFloat(style('.actions').gap);
  assert.ok(parseFloat(style('dialog .notice')['scroll-margin-bottom']) >= top + rows + bottom, 'clears two rows of buttons');
});

test('a two-word dialog action keeps to one line on a phone', () => {
  has('.dialog-actions > button', { 'white-space': 'nowrap', 'font-size': '0.9375rem', 'padding-inline': '10px' }, PHONE);
});

test('with three buttons on a phone the last one takes the whole second row', () => {
  const three = '.dialog-actions:has(> :not([hidden]) ~ :not([hidden]) ~ :not([hidden]))';
  has(three, { display: 'flex', 'flex-wrap': 'wrap' }, PHONE);
  has(`${three} > *`, { flex: '1 1 calc(50% - 5px)' }, PHONE);
  has('.actions', { gap: '10px' });
});

test('each monitor state’s shape is drawn differently', () => {
  has('.ops-shape', { background: 'currentColor' });
  has('.ops-circle', { 'border-radius': '50%' });
  has('.ops-triangle', { 'clip-path': 'polygon(50% 4%, 100% 96%, 0 96%)' });
  has('.ops-diamond', { transform: 'rotate(45deg) scale(0.82)', 'border-radius': '2px' });
  has('.ops-square', { transform: 'scale(0.85)', 'border-radius': '2px' });
  has('.ops-ring', { 'border-radius': '50%', background: 'transparent', 'box-shadow': 'inset 0 0 0 2px currentColor' });
});

test('on a phone a monitor’s or incident’s name shows once, as the section title', () => {
  const phone = '(max-width: 760px)';
  has('.ops-name', { display: 'none' }, phone);
  has('.admin-section-title', { display: 'block' }, phone);
  has('.admin-section-title', { display: 'none' });
  assert.equal(style('.ops-name').display, undefined);
});

test('no field’s text is under 16 px on a touch screen', () => {
  const touch = app.filter(rule => rule.media === '(hover: none) and (pointer: coarse)');
  const sized = touch.find(rule => rule.set['font-size']);
  assert.equal(sized.set['font-size'], 'max(16px, 1em) !important');
  assert.equal(sized.selector, 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], .code-input), select, textarea');
  assert.ok(parseFloat(style('input.code-input')['font-size']) * 16 >= 16);
});

test('a dialog that takes focus itself shows no outline', () => {
  has('dialog[tabindex="-1"]:focus', { outline: 'none' });
});
