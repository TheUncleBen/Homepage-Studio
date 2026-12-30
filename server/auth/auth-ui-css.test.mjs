import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCENT_PRESETS, appearanceTokens, BASES, contrastRatio } from '../../homepage/src/components/studio/appearance.mjs';
import { studioThemeCss } from '../platform.mjs';
import { studioCss } from '../../homepage/src/test-utils/studio-css.mjs';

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
const dashboards = rules(studioCss().replace(/\/\*[\s\S]*?\*\//g, ''));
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
  same('.top-bar', '.studio-topbar', ['min-height', 'display', 'align-items', 'gap', 'padding', 'border-bottom', 'background']);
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

test('neighbouring rows that open something keep a separator, also under the pointer', () => {
  has('.nav-row', { border: '0' });
  has('.group-body > * + .nav-row', { 'border-top': '1px solid var(--line)' });
  for (const kind of ['.nav-row', '.row-item']) assert.ok(app.some(rule => rule.set['border-top'] === '1px solid var(--line)' && rule.selector.includes('.group-body > div > :is(') && rule.selector.includes(kind)), `${kind} rows redrawn inside a group`);
  for (const hover of ['.nav-row:hover', '.action-row:hover:not(:disabled)']) assert.equal(style(hover).border, undefined, hover);
});

const channels = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const blend = (top, share, under) => '#' + channels(top).map((channel, at) => Math.round(channel * share + channels(under)[at] * (1 - share)).toString(16).padStart(2, '0')).join('');
const lightLooks = Object.keys(BASES).flatMap(base => [...ACCENT_PRESETS.map(preset => preset.color), '#000000', '#ffffff', '#ffff00', '#00ff00'].map(accent => [`${base} ${accent}`, appearanceTokens({ studioTheme: { mode: 'light', base, accent } }).tokens]));

test('accent text on a row under the pointer reads at 4.5:1 in light mode, and dark mode keeps its colour', () => {
  for (const [row, tinted, texts] of [['.action-row', '.action-row:hover:not(:disabled)', ['.action-row:hover']], ['.add-row', '.add-row:hover', ['.add-row:hover', '.add-row:hover select']]]) {
    const tint = /^color-mix\(in srgb, var\(--accent\) (\d+)%, transparent\)$/.exec(style(tinted).background);
    assert.equal(style(row).color, 'var(--accent)');
    for (const text of texts) {
      const [, light = 'var(--accent)', dark = 'var(--accent)'] = /^light-dark\((.+), (var\(--accent\))\)$/.exec(style(text).color ?? '') ?? [];
      const share = Number(/^color-mix\(in srgb, var\(--accent\) (\d+)%, var\(--text\)\)$/.exec(light)?.[1] ?? 100);
      assert.equal(dark, 'var(--accent)');
      for (const [name, tokens] of lightLooks) for (const card of [tokens.surface, tokens.raised]) {
        const ratio = contrastRatio(blend(tokens.accent, share / 100, tokens.text), blend(tokens.accent, tint[1] / 100, card));
        assert.ok(ratio >= 4.5, `${text} on ${name}: ${ratio.toFixed(2)}`);
      }
    }
  }
  assert.ok(app.findIndex(rule => rule.selector === '.action-row.danger') > app.findIndex(rule => listed(rule, '.action-row:hover')), 'a red row stays red under the pointer');
});

test('status text on Studio pages reads at 4.5:1 in light mode', () => {
  const sheet = studioThemeCss({ mode: 'light', accent: '#b299be', base: 'graphite' });
  const own = app.filter(rule => rule.selector === ':root').at(-1).set;
  const served = Object.fromEntries([...sheet.matchAll(/(--[\w-]+):(#[\da-f]{6});/g)].map(match => match.slice(1)));
  for (const colours of [own, served]) for (const kind of ['ok', 'warn', 'danger']) {
    const token = name => colours[`--${name}`];
    for (const [name, tokens] of lightLooks) for (const behind of [token(`${kind}-bg`), tokens.bg, tokens.surface, tokens.raised, tokens['accent-soft'], blend(tokens.accent, 0.07, tokens.raised)]) {
      const ratio = contrastRatio(token(`${kind}-text`), behind);
      assert.ok(ratio >= 4.5, `${kind} on ${behind} (${name}): ${ratio.toFixed(2)}`);
    }
  }
});

test('the old dashboard cards and people table are gone from the pages and the style sheet', () => {
  const sources = ['./ui/app.js', './ui/ops.js', './ui/app.css', './routes.mjs'].map(read).join('\n');
  assert.equal(sources.match(/dashboard-grid|dashboard-card|people-table/), null);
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

test('dialog actions, row titles and details, and group titles wrap and are never cut', () => {
  for (const selector of ['.dialog-actions > button', '.nav-title > span:first-child', '.nav-text > small', '.group-head h2']) {
    has(selector, { 'white-space': 'normal', 'overflow-wrap': 'anywhere' });
    for (const { set } of app.filter(rule => listed(rule, selector))) assert.deepEqual([set.overflow, set['text-overflow'], set['white-space'] === 'nowrap'], [undefined, undefined, false], selector);
  }
  has('.dialog-actions > button', { 'font-size': '0.9375rem', 'padding-inline': '10px' }, PHONE);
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

const EDGED_FIELD = '.row-control :is(input:not([type="checkbox"]):not([type="radio"]):not([type="color"]), select)';
const ADDRESS = '.row-control .address-input';
const EDGES = [[EDGED_FIELD, 'box-shadow'], [ADDRESS, 'box-shadow'], ['.pill', 'box-shadow'], ['.pill.accent:hover:not(:disabled)', 'box-shadow'], ['.primary', 'border-color'], ['.switch[aria-checked="true"]', 'box-shadow'], ['.check input[type="checkbox"]:checked', 'box-shadow']];
const served = look => Object.fromEntries([...studioThemeCss(look).matchAll(/--((?:ok|warn)-bg):(#[\da-f]{6});/g)].map(match => match.slice(1)));
const edgeLooks = accents => {
  const own = Object.fromEntries(Object.entries(app.find(rule => rule.selector === ':root').set).map(([name, value]) => [name.slice(2), value]));
  const ownLight = { ...own, ...Object.fromEntries(Object.entries(app.filter(rule => rule.selector === ':root').at(-1).set).map(([name, value]) => [name.slice(2), value])) };
  return [...Object.keys(BASES).flatMap(base => accents.flatMap(accent => [true, false].map(dark => [`${base} ${accent} ${dark ? 'dark' : 'light'}`, dark, { ...appearanceTokens({ studioTheme: { mode: dark ? 'dark' : 'light', base, accent } }, dark).tokens, ...served({ mode: dark ? 'dark' : 'light', base, accent }) }]))), ['own dark', true, own], ['own light', false, ownLight]];
};
const edgeColour = (value, dark, tokens) => {
  const pair = /^light-dark\(((?:[^,()]|\([^()]*\))+), (.+)\)$/.exec(value);
  const picked = pair ? pair[dark ? 2 : 1] : value;
  const lighter = /^color-mix\(in srgb, var\(--([\w-]+)\), (#[\da-f]{6}) (\d+)%\)$/.exec(picked);
  if (lighter) return blend(lighter[2], lighter[3] / 100, tokens[lighter[1]]);
  const [, first, second] = /^var\(--([\w-]+)(?:, var\(--([\w-]+)\))?\)$/.exec(picked) ?? [];
  const colour = picked === 'transparent' ? null : tokens[first] ?? tokens[second];
  return colour === 'transparent' ? null : colour;
};
const PRESETS = ACCENT_PRESETS.map(preset => preset.color);
const edgesReadOn = (background, accents = PRESETS, edges = EDGES, modes = [true, false]) => {
  for (const [selector, property] of edges) {
    const value = (background === 'raised' && style(`:where(dialog) ${selector}`)[property]) || style(selector)[property];
    assert.ok(value, `${selector} sets ${property}`);
    const edge = property === 'box-shadow' ? /^inset 0 0 0 1px (.+)$/.exec(value)?.[1] : value;
    assert.ok(edge, `${selector} draws a 1 px edge inside: ${value}`);
    for (const [name, dark, tokens] of edgeLooks(accents).filter(([, dark]) => modes.includes(dark))) {
      const behind = tokens[background];
      const fill = [EDGED_FIELD, ADDRESS, '.notice .pill'].includes(selector) ? null : edgeColour(selector === '.pill' ? 'var(--raised)' : 'var(--accent-solid)', dark, tokens);
      const drawn = edgeColour(edge, dark, tokens);
      const ratio = Math.max(drawn ? contrastRatio(drawn, behind) : 0, fill ? contrastRatio(fill, behind) : 0);
      assert.ok(ratio >= 3, `${selector} on ${behind} (${name}): ${ratio.toFixed(2)}`);
    }
  }
};

test('a select in a settings row keeps its arrow and the room for it', () => {
  assert.equal(style(EDGED_FIELD).background, undefined);
  assert.equal(style(EDGED_FIELD)['background-color'], 'transparent');
  assert.match(style('.row-control select')['background'], /url\(/);
  assert.equal(style('.row-item .row-main .row-control select:not([multiple])')['padding-right'], '22px');
});

test('a dashboard address draws one box round its prefix and its field', () => {
  has(ADDRESS, { 'border-radius': '8px', 'box-shadow': style(EDGED_FIELD)['box-shadow'] });
  has('.row-item .row-main .row-control .address-input input', { 'box-shadow': 'none' });
});

test('fields, pills, the main button and switched-on switches have an edge at 3:1 on Studio pages', () => edgesReadOn('surface'));

test('pills in coloured notices have an edge at 3:1 in dark mode', () => {
  for (const background of ['warn-bg', 'ok-bg', 'danger-bg']) edgesReadOn(background, PRESETS, [['.notice .pill', 'box-shadow']], [true]);
});

test('in light mode the main button, switched-on switches and the accent pill under the pointer draw no edge of their own with a preset accent', () => {
  for (const selector of ['.switch[aria-checked="true"]', '.check input[type="checkbox"]:checked', '.pill.accent:hover:not(:disabled)']) assert.equal(style(selector)['box-shadow'], 'inset 0 0 0 1px light-dark(var(--accent-edge), var(--line-strong))', selector);
  assert.equal(style('.primary')['border-color'], 'light-dark(var(--accent-edge), var(--line-strong))');
  assert.equal(app.find(rule => rule.selector === ':root').set['--accent-edge'], 'transparent');
  for (const base of Object.keys(BASES)) for (const accent of PRESETS) assert.equal(appearanceTokens({ studioTheme: { mode: 'light', base, accent } }, false).tokens['accent-edge'], 'transparent', `${base} ${accent}`);
});

test('the same edges read at 3:1 with a typed accent colour', () => edgesReadOn('surface', ['#000000', '#ffffff', '#ffff00', '#00ff00']));

test('the same edges read at 3:1 inside dialogs', () => edgesReadOn('raised'));
