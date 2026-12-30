import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discoverEndpoints, startStudio } from './fixtures/two-editors.mjs';

const PNG = n => 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, 2, 3]).toString('base64');
const SVG = colour => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="${colour}"/></svg>`).toString('base64');
const PEMS = ['example-ca.pem', 'self-signed-localhost.pem'].map(name => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
const COLOURS = { one: '#111111', two: '#222222', three: '#333333', four: '#444444', five: '#555555' };
const NUMBER = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const DASH = '/home/studio/api/';
const STEP = {
  single: 'the second editor never saw the first editor’s value, so the save is refused or reported',
  survives: 'the first editor’s change survives the second save',
  sameField: 'both editors changed the same field, so the second save is refused or reported',
};
const ENGINES = [null, 'duckduckgo', 'bing', 'brave', 'startpage', 'kagi'];

function at(value, dotted) {
  let here = value;
  for (const part of dotted.match(/\[[^\]]+\]|[^.[\]]+/g)) {
    if (here === undefined || here === null) return undefined;
    const find = /^\[(\w+)=(.*)\]$/.exec(part);
    if (find) here = Array.isArray(here) ? here.find(item => String(item?.[find[1]]) === find[2]) : undefined;
    else if (part === 'length') here = here.length;
    else if (/^-\d+$/.test(part)) here = here.at(Number(part));
    else here = here[part];
  }
  return here;
}
function compare(expect, reread, label) {
  for (const [dotted, value] of Object.entries(expect)) assert.deepEqual(at(reread, dotted), value, `${label}: ${dotted}`);
}

const state = (f, cookie) => f.request(DASH + 'state', { cookie }).then(answer => answer.json);
const overview = (f, cookie) => f.request('/studio/auth/admin/overview', { cookie }).then(answer => answer.json);
const opsConfig = (f, cookie) => f.request('/studio/api/ops/config', { cookie }).then(answer => answer.json);
const registry = (f, cookie) => f.request('/studio/api/dashboards', { cookie }).then(answer => answer.json);
const ok = async (f, target, body, cookie) => { const answer = await f.post(target, body, cookie); assert.equal(answer.status, 200, `${target}: ${answer.text}`); return answer.json; };

const dashboardEdit = (endpoint, change, extra = {}) => ({ endpoint, load: state, read: state, refuse: 'REVISION_CONFLICT', change: (s, tag, f) => change(s, tag, f), ...extra });
const opsItem = (kind, make, edit) => ({
  endpoint: '/studio/api/ops/config', covers: `${kind}:save`, load: opsConfig, read: opsConfig,
  prepare: async f => { if (!f.ops?.[kind]) { f.ops ??= {}; f.ops[kind] = (await ok(f, '/studio/api/ops/config', { kind, action: 'save', item: await make(f) }, f.a)).item.id; } },
  change: (s, tag, f) => { const item = s[KIND_LISTS[kind]].find(entry => entry.id === f.ops[kind]); return { path: '/studio/api/ops/config', body: { kind, action: 'save', id: item.id, loaded: item, item: { ...item, name: `${kind} ${tag}` } }, expect: { [`${KIND_LISTS[kind]}.[id=${item.id}].name`]: `${kind} ${tag}` } }; },
  other: (s, tag, f) => { const item = s[KIND_LISTS[kind]].find(entry => entry.id === f.ops[kind]); const [field, value] = edit(item, tag); return { path: '/studio/api/ops/config', body: { kind, action: 'save', id: item.id, loaded: item, item: { ...item, [field]: value } }, expect: { [`${KIND_LISTS[kind]}.[id=${item.id}].${field}`]: value } }; },
  sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
});
const KIND_LISTS = { monitor: 'monitors', maintenance: 'maintenance', channel: 'channels', view: 'views', source: 'sources', alert: 'alerts' };

const SAVES = [
  dashboardEdit(DASH + 'save', (s, tag) => ({ path: DASH + 'save', body: { revision: s.revision, settingsYaml: `title: Raw ${tag}\n`, customCss: `.raw-${tag} { color: red; }\n`, customJs: `window.raw${tag} = 1;\n`, bookmarksYaml: `- Raw ${tag}:\n    - Docs:\n        - href: https://docs.example.test/${tag}\n` }, expect: { settingsYaml: `title: Raw ${tag}\n`, customCss: `.raw-${tag} { color: red; }\n`, customJs: `window.raw${tag} = 1;\n`, bookmarksYaml: `- Raw ${tag}:\n    - Docs:\n        - href: https://docs.example.test/${tag}\n` } }), { covers: 'raw files, custom CSS, custom JavaScript' }),
  dashboardEdit(DASH + 'board', (s, tag) => ({ path: DASH + 'board', body: { revision: s.revision, board: { ...s.board, pages: s.board.pages.map((page, index) => (index ? page : { ...page, name: `Page ${tag}` })), panels: s.board.panels.map((panel, index) => (index ? panel : { ...panel, rect: { ...panel.rect, h: NUMBER[tag] + 1 } })) } }, expect: { 'board.pages.0.name': `Page ${tag}`, 'board.panels.0.rect.h': NUMBER[tag] + 1 } }), { covers: 'layout, page names' }),
  dashboardEdit(DASH + 'service', (s, tag) => { const service = s.services.find(item => item.name.startsWith('Second')); return { path: DASH + 'service', body: { revision: s.revision, action: 'update', id: service.id, name: `Second ${tag}`, config: { description: `About ${tag}` } }, expect: { [`services.[id=${service.id}].name`]: `Second ${tag}`, [`services.[id=${service.id}].config.description`]: `About ${tag}` } }; }, { covers: 'update' }),
  dashboardEdit(DASH + 'service-widget', (s, tag) => { const widget = s.serviceWidgets[0]; return { path: DASH + 'service-widget', body: { revision: s.revision, action: 'update', id: widget.id, config: { url: `https://${tag}.example.test` } }, expect: { [`serviceWidgets.[id=${widget.id}].config.url`]: `https://${tag}.example.test`, [`serviceWidgets.[id=${widget.id}].config.type`]: 'pfsense' } }; }, { covers: 'update' }),
  dashboardEdit(DASH + 'info-widget', (s, tag) => ({ path: DASH + 'info-widget', body: { revision: s.revision, action: 'add', type: 'datetime', config: { text_size: tag === 'one' ? 'xl' : '4xl' } }, expect: { 'infoWidgets.length': s.infoWidgets.length + 1, 'infoWidgets.-1.type': 'datetime', 'infoWidgets.-1.config.text_size': tag === 'one' ? 'xl' : '4xl' } }), { covers: 'add' }),
  dashboardEdit(DASH + 'bookmark', (s, tag) => ({ path: DASH + 'bookmark', body: { revision: s.revision, action: 'add', group: 'Reading', name: `Docs ${tag}`, config: { href: `https://docs.example.test/${tag}` } }, expect: { [`bookmarks.[name=Docs ${tag}].config.href`]: `https://docs.example.test/${tag}` } }), { covers: 'add' }),
  dashboardEdit(DASH + 'settings', (s, tag) => ({ path: DASH + 'settings', body: { revision: s.revision, config: { title: `Title ${tag}` } }, expect: { 'settingsConfig.title': `Title ${tag}` } }), { covers: 'dashboard settings' }),
  dashboardEdit(DASH + 'appearance', (s, tag) => ({ path: DASH + 'appearance', body: { revision: s.revision, config: { theme: NUMBER[tag] % 2 ? 'light' : 'dark' } }, expect: { 'settingsConfig.theme': NUMBER[tag] % 2 ? 'light' : 'dark' } })),
  dashboardEdit(DASH + 'discovery-visibility', (s, tag) => ({ path: DASH + 'discovery-visibility', body: { revision: s.revision, id: s.discoveredSources[0].id, hidden: NUMBER[tag] % 2 === 1 }, expect: { hiddenDiscoveredIds: NUMBER[tag] % 2 === 1 ? [s.discoveredSources[0].id] : [] } })),
  dashboardEdit(DASH + 'page-duplicate', s => ({ path: DASH + 'page-duplicate', body: { revision: s.revision, pageId: s.board.pages[0].id }, expect: { 'board.pages.length': s.board.pages.length + 1, 'board.panels.length': s.board.panels.length + s.board.panels.filter(panel => panel.pageId === s.board.pages[0].id && !panel.nativeLocator?.discovered).length } })),
  dashboardEdit(DASH + 'page-delete', s => { const page = s.board.pages.at(-1); return { path: DASH + 'page-delete', body: { revision: s.revision, pageId: page.id }, expect: { 'board.pages.length': s.board.pages.length - 1, [`board.pages.[id=${page.id}]`]: undefined, [`board.panels.[pageId=${page.id}]`]: undefined } }; }, { prepare: async f => { for (let count = 0; count < 3; count += 1) { const s = await state(f, f.a); await ok(f, DASH + 'page-duplicate', { revision: s.revision, pageId: 'home' }, f.a); } } }),
  dashboardEdit(DASH + 'widgets-duplicate', s => { const panel = s.board.panels.find(item => !item.nativeLocator?.discovered); return { path: DASH + 'widgets-duplicate', body: { revision: s.revision, ids: [panel.id] }, expect: { 'board.panels.length': s.board.panels.length + 1, [`board.panels.-1.kind`]: panel.kind } }; }),
  dashboardEdit(DASH + 'widgets-delete', s => { const panel = s.board.panels.findLast(item => !item.nativeLocator?.discovered); return { path: DASH + 'widgets-delete', body: { revision: s.revision, ids: [panel.id] }, expect: { 'board.panels.length': s.board.panels.length - 1, [`board.panels.[id=${panel.id}]`]: undefined } }; }),
  dashboardEdit(DASH + 'undo', async (s, tag, f) => {
    const before = s.settingsConfig.title;
    const changed = await ok(f, DASH + 'settings', { revision: s.revision, editSession: `undo-${tag}`, config: { title: `Undo ${tag}` } }, f.a);
    return { path: DASH + 'undo', body: { revision: changed.revision, editSession: `undo-${tag}` }, expect: { 'settingsConfig.title': before } };
  }, {
    prepare: async f => { const s = await state(f, f.b); await ok(f, DASH + 'settings', { revision: s.revision, editSession: 'undo-bea', config: { title: 'Bea before undo' } }, f.b); },
    first: (s, tag) => ({ path: DASH + 'settings', body: { revision: s.revision, config: { title: `Before undo ${tag}` } }, expect: { 'settingsConfig.title': `Before undo ${tag}` } }),
    other: s => ({ path: DASH + 'undo', body: { revision: s.revision, editSession: 'undo-bea' } }),
    refuse: ['REVISION_CONFLICT', 'UNDO_UNAVAILABLE'],
  }),
  dashboardEdit(DASH + 'redo', async (s, tag, f) => {
    const changed = await ok(f, DASH + 'settings', { revision: s.revision, editSession: `redo-${tag}`, config: { title: `Redo ${tag}` } }, f.a);
    const undone = await ok(f, DASH + 'undo', { revision: changed.revision, editSession: `redo-${tag}` }, f.a);
    return { path: DASH + 'redo', body: { revision: undone.revision, editSession: `redo-${tag}` }, expect: { 'settingsConfig.title': `Redo ${tag}` } };
  }, {
    prepare: async f => { const s = await state(f, f.b); const changed = await ok(f, DASH + 'settings', { revision: s.revision, editSession: 'redo-bea', config: { title: 'Bea before redo' } }, f.b); await ok(f, DASH + 'undo', { revision: changed.revision, editSession: 'redo-bea' }, f.b); },
    first: (s, tag) => ({ path: DASH + 'settings', body: { revision: s.revision, config: { title: `Before redo ${tag}` } }, expect: { 'settingsConfig.title': `Before redo ${tag}` } }),
    other: s => ({ path: DASH + 'redo', body: { revision: s.revision, editSession: 'redo-bea' } }),
    refuse: ['REVISION_CONFLICT', 'UNDO_UNAVAILABLE'],
  }),
  dashboardEdit(DASH + 'restore', async (s, tag, f) => {
    const changed = await ok(f, DASH + 'settings', { revision: s.revision, config: { title: `Restore ${tag}` } }, f.a);
    const backups = (await f.request(DASH + 'backups', { cookie: f.a })).json;
    const newest = backups[0];
    return { path: DASH + 'restore', body: { revision: changed.revision, backupId: newest.id }, expect: { 'settingsConfig.title': s.settingsConfig.title } };
  }, { covers: 'snapshot restore', first: (s, tag) => ({ path: DASH + 'settings', body: { revision: s.revision, config: { title: `Before restore ${tag}` } }, expect: { 'settingsConfig.title': `Before restore ${tag}` } }), other: async (s, tag, f) => ({ path: DASH + 'restore', body: { revision: s.revision, backupId: (await f.request(DASH + 'backups', { cookie: f.b })).json[0].id } }) }),
  dashboardEdit(DASH + 'import', async (s, tag, f) => {
    const archive = (await f.request(DASH + 'export', { cookie: f.a })).json;
    return { path: DASH + 'import', body: { revision: s.revision, archive: { version: archive.version, createdAt: archive.createdAt, files: { ...archive.files, 'settings.yaml': `title: Imported ${tag}\n` } } }, expect: { settingsYaml: `title: Imported ${tag}\n`, servicesYaml: s.servicesYaml, customCss: s.customCss } };
  }, { covers: 'portable import' }),
  dashboardEdit(DASH + 'library/use', async (s, tag, f) => {
    f.placeable ??= (await ok(f, DASH + 'library', { action: 'add', kind: 'widget', scope: 'dashboard', name: 'Placeable', panelId: s.serviceWidgets[0].id }, f.a)).entry.id;
    return { path: DASH + 'library/use', body: { scope: 'dashboard', id: f.placeable, revision: s.revision, pageId: 'home' }, expect: { 'serviceWidgets.length': s.serviceWidgets.length + 1, 'serviceWidgets.-1.config.url': s.serviceWidgets[0].config.url } };
  }, { covers: 'placing a saved widget' }),
  {
    endpoint: '/studio/api/dashboards', covers: 'create', load: registry, read: registry, refuse: 'DASHBOARD_REVISION_CONFLICT',
    change: (s, tag) => ({ path: '/studio/api/dashboards', body: { revision: s.revision, action: 'create', name: `Board ${tag}`, slug: `board-${tag}` }, expect: { [`dashboards.[slug=board-${tag}].name`]: `Board ${tag}`, [`dashboards.[slug=board-${tag}].archived`]: false } }),
  },
  {
    endpoint: '/studio/api/dashboards', covers: 'update', load: registry, read: registry, refuse: 'DASHBOARD_REVISION_CONFLICT',
    change: (s, tag) => ({ path: '/studio/api/dashboards', body: { revision: s.revision, action: 'update', id: s.dashboards.find(item => item.slug === 'board-one').id, name: `Renamed ${tag}`, slug: 'board-one' }, expect: { 'dashboards.[slug=board-one].name': `Renamed ${tag}` } }),
  },
  {
    endpoint: '/studio/api/dashboards', covers: 'archive, restore', load: registry, read: registry, refuse: 'DASHBOARD_REVISION_CONFLICT',
    change: s => { const entry = s.dashboards.find(item => item.slug === 'board-one'); return { path: '/studio/api/dashboards', body: entry.archived ? { revision: s.revision, action: 'restore', id: entry.id } : { revision: s.revision, action: 'archive', id: entry.id, confirmed: true }, expect: { 'dashboards.[slug=board-one].archived': !entry.archived } }; },
  },
  {
    endpoint: '/studio/api/dashboards', covers: 'delete', load: registry, read: registry, refuse: 'DASHBOARD_REVISION_CONFLICT',
    prepare: async f => { for (const slug of ['gone-a', 'gone-b', 'gone-c']) { const s = await registry(f, f.a); if (!s.dashboards.some(item => item.slug === slug)) await ok(f, '/studio/api/dashboards', { revision: s.revision, action: 'create', name: slug, slug }, f.a); } },
    change: async (s, tag, f) => {
      const entry = s.dashboards.find(item => item.slug?.startsWith('gone-') && !item.archived);
      const archived = await ok(f, '/studio/api/dashboards', { revision: s.revision, action: 'archive', id: entry.id, confirmed: true }, f.a);
      return { path: '/studio/api/dashboards', body: { revision: archived.registry?.revision ?? archived.revision, action: 'delete', id: entry.id, confirmName: entry.name }, expect: { [`dashboards.[id=${entry.id}]`]: undefined } };
    },
    first: (s, tag) => ({ path: '/studio/api/dashboards', body: { revision: s.revision, action: 'create', name: `Pair ${tag}`, slug: `pair-${tag}` }, expect: { [`dashboards.[slug=pair-${tag}].name`]: `Pair ${tag}` } }),
    other: s => { const entry = s.dashboards.find(item => item.slug === 'board-one'); return { path: '/studio/api/dashboards', body: { revision: s.revision, action: 'delete', id: entry.id, confirmName: entry.name } }; },
  },
  {
    endpoint: '/studio/api/dashboards', covers: 'retention', load: registry, read: registry, refuse: 'DASHBOARD_REVISION_CONFLICT',
    change: (s, tag) => ({ path: '/studio/api/dashboards', body: { revision: s.revision, action: 'retention', days: NUMBER[tag] % 2 ? 7 : 90 }, expect: { archiveRetention: NUMBER[tag] % 2 ? 7 : 90 } }),
  },
  {
    endpoint: '/studio/api/platform', load: (f, cookie) => f.request('/studio/api/platform', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/api/platform', { cookie }).then(answer => answer.json), refuse: 'PLATFORM_REVISION_CONFLICT',
    change: (s, tag) => { const { backgroundChoices, baseChoices, ...settings } = s; return { path: '/studio/api/platform', body: { ...settings, mode: NUMBER[tag] % 2 ? 'dark' : 'light', css: `.platform-${tag} { color: red; }\n` }, expect: { mode: NUMBER[tag] % 2 ? 'dark' : 'light', css: `.platform-${tag} { color: red; }\n` } }; },
  },
  {
    endpoint: DASH + 'logo', load: (f, cookie) => f.request(DASH + 'access', { cookie }).then(answer => answer.json), read: async (f, cookie) => ({ logo: (await f.request('/home/studio/logo', { cookie })).buffer.toString('base64') }),
    change: (s, tag) => ({ path: DASH + 'logo', body: { image: SVG(COLOURS[tag]), loaded: s.dashboard.logo?.version ?? null }, expect: { logo: SVG(COLOURS[tag]).split(',')[1] } }),
    single: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: DASH + 'images', covers: 'add', load: state, read: (f, cookie) => f.request(DASH + 'images', { cookie }).then(answer => answer.json),
    change: (s, tag) => ({ path: DASH + 'images', body: { kind: 'background', name: `Picture ${tag}`, image: PNG(NUMBER[tag]) }, expect: { [`images.[name=Picture ${tag}].kind`]: 'background' } }),
  },
  {
    endpoint: DASH + 'images/delete', load: (f, cookie) => f.request(DASH + 'images', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'images', { cookie }).then(answer => answer.json),
    prepare: async f => { for (const name of ['Spare 1', 'Spare 2', 'Spare 3', 'Spare 4']) await ok(f, DASH + 'images', { kind: 'background', name, image: PNG(name.length + Number(name.at(-1)) * 7) }, f.a); },
    change: s => { const image = s.images.find(item => item.name.startsWith('Spare')); return { path: DASH + 'images/delete', body: { id: image.id, confirm: true }, expect: { [`images.[id=${image.id}]`]: undefined } }; },
    other: s => { const image = s.images.findLast(item => item.name.startsWith('Spare')); return { path: DASH + 'images/delete', body: { id: image.id, confirm: true }, expect: { [`images.[id=${image.id}]`]: undefined } }; },
  },
  {
    endpoint: DASH + 'connections', covers: 'add', load: state, read: (f, cookie) => f.request(DASH + 'connections', { cookie }).then(answer => answer.json),
    change: (s, tag) => ({ path: DASH + 'connections', body: { action: 'add', name: `Link ${tag}`, url: `https://${tag}.example.test`, key: `key-${tag}` }, expect: { [`connections.[name=Link ${tag}].url`]: `https://${tag}.example.test` } }),
  },
  {
    endpoint: DASH + 'connections', covers: 'update', load: (f, cookie) => f.request(DASH + 'connections', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'connections', { cookie }).then(answer => answer.json),
    change: (s, tag) => { const entry = s.connections.find(item => item.name.startsWith('Link one') || item.name.startsWith('Renamed')); return { path: DASH + 'connections', body: { action: 'update', id: entry.id, loaded: entry, name: `Renamed ${tag}` }, expect: { [`connections.[id=${entry.id}].name`]: `Renamed ${tag}` } }; },
    other: (s, tag) => { const entry = s.connections.find(item => item.name.startsWith('Link one') || item.name.startsWith('Renamed')); return { path: DASH + 'connections', body: { action: 'update', id: entry.id, loaded: entry, url: `https://moved-${tag}.example.test` }, expect: { [`connections.[id=${entry.id}].url`]: `https://moved-${tag}.example.test` } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: DASH + 'connections', covers: 'delete', load: (f, cookie) => f.request(DASH + 'connections', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'connections', { cookie }).then(answer => answer.json),
    prepare: async f => { f.spares = (f.spares ?? 0) + 1; for (const name of ['a', 'b']) await ok(f, DASH + 'connections', { action: 'add', name: `Spare ${f.spares}${name}`, url: 'https://spare.example.test' }, f.a); },
    change: s => { const entry = s.connections.find(item => item.name.startsWith('Spare')); return { path: DASH + 'connections', body: { action: 'delete', id: entry.id }, expect: { [`connections.[id=${entry.id}]`]: undefined } }; },
    other: s => { const entry = s.connections.findLast(item => item.name.startsWith('Spare')); return { path: DASH + 'connections', body: { action: 'delete', id: entry.id }, expect: { [`connections.[id=${entry.id}]`]: undefined } }; },
  },
  {
    endpoint: DASH + 'library', covers: 'add, rename', load: (f, cookie) => f.request(DASH + 'library', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'library', { cookie }).then(answer => answer.json),
    prepare: async f => { const s = await state(f, f.a); f.shared ??= (await ok(f, DASH + 'library', { action: 'add', kind: 'widget', scope: 'everyone', name: 'Shared widget', panelId: s.serviceWidgets[0].id }, f.a)).entry.id; },
    change: (s, tag) => ({ path: DASH + 'library', body: { action: 'rename', kind: 'widget', scope: 'everyone', id: s.widgets.find(item => item.name.startsWith('Shared')).id, loaded: s.widgets.find(item => item.name.startsWith('Shared')), name: `Shared ${tag}` }, expect: { [`widgets.[id=${s.widgets.find(item => item.name.startsWith('Shared')).id}].name`]: `Shared ${tag}` } }),
    other: (s, tag, f) => ({ path: DASH + 'library', body: { action: 'add', kind: 'widget', scope: 'dashboard', name: `Library ${tag}`, panelId: f.panelId }, expect: { [`widgets.[name=Library ${tag}].scope`]: 'dashboard' } }),
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: DASH + 'library', personal: true, covers: 'update', load: (f, cookie) => f.request(DASH + 'library', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'library', { cookie }).then(answer => answer.json),
    prepare: async f => { f.look ??= (await ok(f, DASH + 'library', { action: 'add', kind: 'look', scope: 'me', name: 'Own look', look: { fill: 'tint', corners: 'round' } }, f.a)).entry.id; },
    change: (s, tag, f) => { const entry = s.looks.find(item => item.id === f.look); const corners = ['square', 'default', 'round'][NUMBER[tag] % 3]; return { path: DASH + 'library', body: { action: 'update', kind: 'look', scope: 'me', id: entry.id, loaded: entry, look: { ...entry.look, corners } }, expect: { [`looks.[id=${entry.id}].look.corners`]: corners } }; },
    single: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/api/saved-items', covers: 'rename, delete', load: (f, cookie) => f.request('/studio/api/saved-items', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/api/saved-items', { cookie }).then(answer => answer.json),
    prepare: async f => { const s = await state(f, f.a); const have = (await f.request('/studio/api/saved-items', { cookie: f.a })).json.items; for (const name of ['Item a', 'Item b']) if (!have.some(item => item.name === name) && !(name === 'Item a' && have.some(item => /^Item (one|two|four|five)$/.test(item.name)))) await ok(f, DASH + 'library', { action: 'add', kind: 'widget', scope: 'everyone', name, panelId: s.serviceWidgets[0].id }, f.a); },
    change: (s, tag) => { const item = s.items.find(entry => entry.name.startsWith('Item a') || entry.name.startsWith('Item one') || /^Item (two|four)/.test(entry.name)); return { path: '/studio/api/saved-items', body: { action: 'rename', place: item.place, kind: item.kind, id: item.id, loaded: { name: item.name }, name: `Item ${tag}` }, expect: { [`items.[id=${item.id}].name`]: `Item ${tag}` } }; },
    other: s => { const item = s.items.find(entry => entry.name === 'Item b'); return { path: '/studio/api/saved-items', body: { action: 'delete', place: item.place, kind: item.kind, id: item.id }, expect: { [`items.[id=${item.id}]`]: undefined } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/api/trusted-certificates', covers: 'add, remove', load: (f, cookie) => f.request('/studio/api/trusted-certificates', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/api/trusted-certificates', { cookie }).then(answer => answer.json),
    change: () => ({ path: '/studio/api/trusted-certificates', body: { action: 'add', pem: PEMS[0] }, expectFrom: answer => ({ 'certificates.[source=added].source': 'added', 'certificates.length': answer.certificates.length }) }),
    first: s => { const added = s.certificates.find(entry => entry.source === 'added'); return { path: '/studio/api/trusted-certificates', body: { action: 'remove', id: added.id }, expect: { [`certificates.[id=${added.id}]`]: undefined } }; },
    other: () => ({ path: '/studio/api/trusted-certificates', body: { action: 'add', pem: PEMS[1] }, expect: { 'certificates.[source=added].source': 'added' } }),
  },
  {
    endpoint: '/studio/api/backups', covers: 'create, delete', load: (f, cookie) => f.request('/studio/api/backups', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/api/backups', { cookie }).then(answer => answer.json),
    change: async (s, tag, f) => { const made = await ok(f, '/studio/api/backups', { action: 'create' }, f.a); return { path: '/studio/api/backups', body: { action: 'delete', name: made.name }, expect: { [`backups.[name=${made.name}]`]: undefined } }; },
    first: async () => ({ path: '/studio/api/backups', body: { action: 'create' }, expectFrom: answer => ({ [`backups.[name=${answer.name}].name`]: answer.name }) }),
    other: async () => { await new Promise(done => setTimeout(done, 1100)); return { path: '/studio/api/backups', body: { action: 'create' }, expectFrom: answer => ({ [`backups.[name=${answer.name}].name`]: answer.name }) }; },
  },
  {
    endpoint: DASH + 'preferences', personal: true, load: (f, cookie) => f.request(DASH + 'preferences', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'preferences', { cookie }).then(answer => answer.json),
    change: (s, tag) => ({ path: DASH + 'preferences', body: { loaded: s.preferences, preferences: { ...s.preferences, mode: { one: 'dark', two: 'light', four: 'dark', five: 'system' }[tag] } }, expect: { 'preferences.mode': { one: 'dark', two: 'light', four: 'dark', five: 'system' }[tag] } }),
    other: (s, tag) => ({ path: DASH + 'preferences', body: { loaded: s.preferences, preferences: { ...s.preferences, motion: NUMBER[tag] % 2 ? 'reduced' : 'full' } }, expect: { 'preferences.motion': NUMBER[tag] % 2 ? 'reduced' : 'full' } }),
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/account/preferences', personal: true, load: (f, cookie) => f.request('/studio/auth/account/preferences', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/auth/account/preferences', { cookie }).then(answer => answer.json),
    change: (s, tag) => ({ path: '/studio/auth/account/preferences', body: { loaded: s.preferences, preferences: { ...s.preferences, searchEngine: ENGINES[NUMBER[tag]] } }, expect: { 'preferences.searchEngine': ENGINES[NUMBER[tag]] } }),
    other: s => ({ path: '/studio/auth/account/preferences', body: { loaded: s.preferences, preferences: { ...s.preferences, searchOpens: 'same' } }, expect: { 'preferences.searchOpens': 'same' } }),
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: DASH + 'my-images', personal: true, covers: 'add', load: state, read: (f, cookie) => f.request(DASH + 'my-images', { cookie }).then(answer => answer.json),
    change: (s, tag) => ({ path: DASH + 'my-images', body: { kind: 'logo', name: `Mine ${tag}`, image: PNG(40 + NUMBER[tag]) }, expect: { [`images.[name=Mine ${tag}].kind`]: 'logo' } }),
  },
  {
    endpoint: DASH + 'my-images/delete', personal: true, load: (f, cookie) => f.request(DASH + 'my-images', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'my-images', { cookie }).then(answer => answer.json),
    prepare: async f => { for (const n of [61, 62, 63, 64]) await ok(f, DASH + 'my-images', { kind: 'logo', name: `Old ${n}`, image: PNG(n) }, f.a); },
    change: s => { const image = s.images.find(item => item.name.startsWith('Old')); return { path: DASH + 'my-images/delete', body: { id: image.id }, expect: { [`images.[id=${image.id}]`]: undefined } }; },
    other: s => { const image = s.images.findLast(item => item.name.startsWith('Old')); return { path: DASH + 'my-images/delete', body: { id: image.id }, expect: { [`images.[id=${image.id}]`]: undefined } }; },
  },
  {
    endpoint: DASH + 'my-images/use', personal: true, load: (f, cookie) => f.request(DASH + 'my-images', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'images', { cookie }).then(answer => answer.json),
    prepare: async f => { for (const n of [71, 72, 73, 74, 75]) await ok(f, DASH + 'my-images', { kind: 'logo', name: `Use ${n}`, image: PNG(n) }, f.a); },
    change: (s, tag) => { const image = s.images.filter(item => item.name.startsWith('Use'))[NUMBER[tag] - 1]; return { path: DASH + 'my-images/use', body: { id: image.id }, expect: { [`images.[name=${image.name}].kind`]: 'logo' } }; },
  },
  {
    endpoint: DASH + 'my-connections', personal: true, covers: 'add, update', load: (f, cookie) => f.request(DASH + 'my-connections', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'my-connections', { cookie }).then(answer => answer.json),
    prepare: async f => { if (!(await f.request(DASH + 'my-connections', { cookie: f.a })).json.connections.some(item => item.name.startsWith('Own'))) await ok(f, DASH + 'my-connections', { action: 'add', name: 'Own start', url: 'https://own.example.test' }, f.a); },
    change: (s, tag) => { const entry = s.connections.find(item => item.name.startsWith('Own')); return { path: DASH + 'my-connections', body: { action: 'update', id: entry.id, loaded: entry, name: `Own ${tag}` }, expect: { [`connections.[id=${entry.id}].name`]: `Own ${tag}` } }; },
    other: (s, tag) => { const entry = s.connections.find(item => item.name.startsWith('Own')); return { path: DASH + 'my-connections', body: { action: 'update', id: entry.id, loaded: entry, url: `https://own-${tag}.example.test` }, expect: { [`connections.[id=${entry.id}].url`]: `https://own-${tag}.example.test` } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: DASH + 'my-connections', personal: true, covers: 'delete', load: (f, cookie) => f.request(DASH + 'my-connections', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'my-connections', { cookie }).then(answer => answer.json),
    prepare: async f => { f.ownSpares = (f.ownSpares ?? 0) + 1; for (const name of ['a', 'b']) await ok(f, DASH + 'my-connections', { action: 'add', name: `Spare ${f.ownSpares}${name}`, url: 'https://spare.example.test' }, f.a); },
    change: s => { const entry = s.connections.find(item => item.name.startsWith('Spare')); return { path: DASH + 'my-connections', body: { action: 'delete', id: entry.id }, expect: { [`connections.[id=${entry.id}]`]: undefined } }; },
    other: s => { const entry = s.connections.findLast(item => item.name.startsWith('Spare')); return { path: DASH + 'my-connections', body: { action: 'delete', id: entry.id }, expect: { [`connections.[id=${entry.id}]`]: undefined } }; },
  },
  {
    endpoint: DASH + 'my-connections/use', personal: true, load: (f, cookie) => f.request(DASH + 'my-connections', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request(DASH + 'connections', { cookie }).then(answer => answer.json),
    prepare: async f => { if (f.copies) return; f.copies = true; for (const n of [1, 2, 3, 4, 5]) await ok(f, DASH + 'my-connections', { action: 'add', name: `Copy ${n}`, url: `https://copy-${n}.example.test` }, f.a); },
    change: (s, tag) => { const entry = s.connections.find(item => item.name === `Copy ${NUMBER[tag]}`); return { path: DASH + 'my-connections/use', body: { id: entry.id }, expect: { [`connections.[id=${entry.id}].url`]: entry.url } }; },
  },
  opsItem('monitor', () => ({ name: 'monitor start', scope: 'default', type: 'http', interval: 600, http: { url: 'https://watched.example.test' } }), (item, tag) => ['interval', 600 + NUMBER[tag] * 60]),
  opsItem('maintenance', async f => ({ name: 'maintenance start', scope: 'default', kind: 'now', minutes: 60, monitors: [f.ops.monitor ?? (await ok(f, '/studio/api/ops/config', { kind: 'monitor', action: 'save', item: { name: 'For maintenance', scope: 'default', type: 'push', push: { period: 3600 } } }, f.a)).item.id] }), (item, tag) => ['tags', [`tag-${tag}`]]),
  opsItem('channel', () => ({ name: 'channel start', type: 'ntfy', url: 'https://hook.example.test/start' }), (item, tag) => ['topicPriority', NUMBER[tag]]),
  opsItem('view', () => ({ name: 'view start', query: 'severity:error', range: '1h' }), (item, tag) => ['query', `severity:${tag === 'three' ? 'warn' : 'info'}`]),
  opsItem('source', () => ({ name: 'source start', kind: 'https', scope: 'default' }), (item, tag) => ['resource', `resource-${tag}`]),
  {
    endpoint: '/studio/api/ops/config', covers: 'override', load: opsConfig, read: opsConfig,
    prepare: async f => { f.overrideChannel ??= (await ok(f, '/studio/api/ops/config', { kind: 'channel', action: 'save', item: { name: 'For overrides', type: 'webhook', url: 'https://overrides.example.test' } }, f.a)).item.id; },
    change: (s, tag, f) => { const loaded = s.overrides['card:reread'] ?? null; return { path: '/studio/api/ops/config', body: { kind: 'override', id: 'card:reread', loaded, paused: loaded?.paused === true, notify: { channels: [f.overrideChannel], resendMinutes: NUMBER[tag] } }, expect: { 'overrides.card:reread.notify.resendMinutes': NUMBER[tag] } }; },
    other: (s, tag, f) => { const loaded = s.overrides['card:reread']; return { path: '/studio/api/ops/config', body: { kind: 'override', id: 'card:reread', loaded, paused: !loaded.paused, notify: loaded.notify }, expect: { 'overrides.card:reread.paused': !loaded.paused, 'overrides.card:reread.notify.channels': [f.overrideChannel] } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  opsItem('alert', async f => ({ name: 'alert start', query: 'severity:error', threshold: 1, minutes: 5, quietMinutes: 30, channels: [f.ops.channel ?? (await ok(f, '/studio/api/ops/config', { kind: 'channel', action: 'save', item: { name: 'For alerts', type: 'webhook', url: 'https://alerts.example.test' } }, f.a)).item.id] }), (item, tag) => ['threshold', 10 + NUMBER[tag]]),
  {
    endpoint: '/studio/api/ops/config', covers: 'monitor:pause, monitor:resume', load: opsConfig, read: opsConfig,
    prepare: async f => { f.paused ??= (await ok(f, '/studio/api/ops/config', { kind: 'monitor', action: 'save', item: { name: 'Pausable', scope: 'default', type: 'push', push: { period: 3600 } } }, f.a)).item.id; },
    change: (s, tag, f) => { const item = s.monitors.find(entry => entry.id === f.paused); return { path: '/studio/api/ops/config', body: { kind: 'monitor', action: item.paused ? 'resume' : 'pause', id: item.id }, expect: { [`monitors.[id=${item.id}].paused`]: !item.paused } }; },
    other: (s, tag, f) => { const item = s.monitors.find(entry => entry.id === f.paused); return { path: '/studio/api/ops/config', body: { kind: 'monitor', action: 'save', id: item.id, loaded: item, item: { ...item, name: `Pausable ${tag}` } }, expect: { [`monitors.[id=${item.id}].name`]: `Pausable ${tag}` } }; },
  },
  {
    endpoint: '/studio/api/ops/config', covers: 'settings', load: opsConfig, read: opsConfig,
    change: (s, tag) => ({ path: '/studio/api/ops/config', body: { kind: 'settings', loaded: s.settings, settings: { ...s.settings, logDays: 10 + NUMBER[tag] } }, expect: { 'settings.logDays': 10 + NUMBER[tag] } }),
    other: (s, tag) => ({ path: '/studio/api/ops/config', body: { kind: 'settings', loaded: s.settings, settings: { ...s.settings, metricDays: 20 + NUMBER[tag] } }, expect: { 'settings.metricDays': 20 + NUMBER[tag] } }),
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/admin/settings', load: overview, read: overview,
    change: (s, tag) => ({ path: '/studio/auth/admin/settings', body: { loaded: s.settings, deploymentName: `Deployment ${tag}` }, expect: { 'settings.deploymentName': `Deployment ${tag}` } }),
    other: s => ({ path: '/studio/auth/admin/settings', body: { loaded: s.settings, emailCode: !s.settings.emailCode }, expect: { 'settings.emailCode': !s.settings.emailCode } }),
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/admin/update', load: overview, read: overview,
    change: (s, tag, f) => { const user = s.users.find(item => item.id === f.bId); return { path: '/studio/auth/admin/update', body: { id: user.id, loaded: { ...user, role: user.manualRole }, displayName: `Bea ${tag}` }, expect: { [`users.[id=${user.id}].displayName`]: `Bea ${tag}` } }; },
    other: (s, tag, f) => { const user = s.users.find(item => item.id === f.bId); return { path: '/studio/auth/admin/update', body: { id: user.id, loaded: { ...user, role: user.manualRole }, email: `bea-${tag}@example.test` }, expect: { [`users.[id=${user.id}].email`]: `bea-${tag}@example.test` } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/admin/invite', load: overview, read: overview,
    change: (s, tag) => ({ path: '/studio/auth/admin/invite', body: { username: `guest-${tag}`, displayName: `Guest ${tag}`, email: `guest-${tag}@example.test` }, expect: { [`users.[username=guest-${tag}].displayName`]: `Guest ${tag}`, [`users.[username=guest-${tag}].email`]: `guest-${tag}@example.test`, [`users.[username=guest-${tag}].role`]: 'member' } }),
  },
  {
    endpoint: '/studio/auth/admin/group', covers: 'create, update', load: overview, read: overview,
    prepare: async f => { if (!(await overview(f, f.a)).groups.some(group => group.name.startsWith('Team'))) await ok(f, '/studio/auth/admin/group', { action: 'create', name: 'Team start' }, f.a); },
    change: (s, tag) => { const group = s.groups.find(item => item.name.startsWith('Team')); return { path: '/studio/auth/admin/group', body: { action: 'update', id: group.id, loaded: { policyId: null, defaultDashboardId: null, ...group }, name: `Team ${tag}` }, expect: { [`groups.[id=${group.id}].name`]: `Team ${tag}` } }; },
    other: s => { const group = s.groups.find(item => item.name.startsWith('Team')); return { path: '/studio/auth/admin/group', body: { action: 'update', id: group.id, loaded: { policyId: null, defaultDashboardId: null, ...group }, defaultDashboardId: 'default' }, expect: { [`groups.[id=${group.id}].defaultDashboardId`]: 'default' } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/admin/group', covers: 'create, delete, reorder', load: overview, read: overview,
    change: (s, tag) => ({ path: '/studio/auth/admin/group', body: { action: 'create', name: `Crew ${tag}` }, expect: { [`groups.[name=Crew ${tag}].kind`]: 'local' } }),
    first: s => { const group = s.groups.find(item => item.name === 'Crew one'); return { path: '/studio/auth/admin/group', body: { action: 'delete', id: group.id }, expect: { [`groups.[id=${group.id}]`]: undefined } }; },
    other: s => ({ path: '/studio/auth/admin/group', body: { action: 'reorder', ids: [...s.groups.map(group => group.id)].reverse() } }),
    refuse: 'GROUPS_CHANGED',
  },
  {
    endpoint: '/studio/auth/admin/group', covers: 'reorder', load: overview, read: overview,
    prepare: async f => { const have = (await overview(f, f.a)).groups; for (const name of ['Order a', 'Order b', 'Order c']) if (!have.some(group => group.name === name)) await ok(f, '/studio/auth/admin/group', { action: 'create', name }, f.a); },
    change: (s, tag) => { const ids = s.groups.map(group => group.id); const turned = [...ids.slice(NUMBER[tag] % ids.length), ...ids.slice(0, NUMBER[tag] % ids.length)]; return { path: '/studio/auth/admin/group', body: { action: 'reorder', ids: turned, loaded: ids }, expect: { 'groups.0.id': turned[0], 'groups.-1.id': turned.at(-1) } }; },
    single: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/admin/group', covers: 'move', load: overview, read: overview,
    change: s => { const group = s.groups.at(-1), above = s.groups.at(-2); return { path: '/studio/auth/admin/group', body: { action: 'move', id: group.id, direction: 'up', loaded: s.groups.map(item => item.id) }, expect: { 'groups.-1.id': above.id, 'groups.-2.id': group.id } }; },
    single: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/admin/policy', covers: 'create, update', load: overview, read: overview,
    prepare: async f => { if (!(await overview(f, f.a)).policies.some(policy => policy.name.startsWith('Policy'))) await ok(f, '/studio/auth/admin/policy', { action: 'create', name: 'Policy start', idleMinutes: 60, absoluteMinutes: 600, persistent: false, stepUpMinutes: 10, maxSessions: null }, f.a); },
    change: (s, tag) => { const policy = s.policies.find(item => item.name.startsWith('Policy')); return { path: '/studio/auth/admin/policy', body: { action: 'update', id: policy.id, loaded: policy, name: `Policy ${tag}` }, expect: { [`policies.[id=${policy.id}].name`]: `Policy ${tag}` } }; },
    other: (s, tag) => { const policy = s.policies.find(item => item.name.startsWith('Policy')); return { path: '/studio/auth/admin/policy', body: { action: 'update', id: policy.id, loaded: policy, idleMinutes: 60 + NUMBER[tag] }, expect: { [`policies.[id=${policy.id}].idleMinutes`]: 60 + NUMBER[tag] } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/admin/grants', load: overview, read: overview,
    change: (s, tag) => ({ path: '/studio/auth/admin/grants', body: { dashboardId: 'default', loaded: s.grants.default ?? [], grants: [{ subject: 'user:' + s.users.find(user => user.username === 'guest-one').id, level: NUMBER[tag] % 2 ? 'view' : 'arrange' }] }, expect: { 'grants.default': [{ subject: 'user:' + s.users.find(user => user.username === 'guest-one').id, level: NUMBER[tag] % 2 ? 'view' : 'arrange' }] } }),
    other: s => ({ path: '/studio/auth/admin/grants', body: { dashboardId: 'default', loaded: s.grants.default ?? [], grants: [...(s.grants.default ?? []), { subject: 'user:' + s.users.find(user => user.username === 'guest-two').id, level: 'view' }] } }),
    refuseOrReport: true,
  },
  {
    endpoint: '/studio/auth/account/profile', personal: true, load: (f, cookie) => f.request('/studio/auth/account', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/auth/account', { cookie }).then(answer => answer.json),
    change: (s, tag) => ({ path: '/studio/auth/account/profile', body: { loaded: s.user, displayName: `Ada ${tag}` }, expect: { 'user.displayName': `Ada ${tag}` } }),
    other: (s, tag) => ({ path: '/studio/auth/account/profile', body: { loaded: s.user, email: `ada-${tag}@example.test` }, expect: { 'user.email': `ada-${tag}@example.test` } }),
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,
  },
  {
    endpoint: '/studio/auth/account/default-dashboard', personal: true, load: (f, cookie) => f.request('/studio/auth/account', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/auth/account', { cookie }).then(answer => answer.json),
    change: (s, tag) => ({ path: '/studio/auth/account/default-dashboard', body: { dashboardId: NUMBER[tag] % 2 ? 'default' : null }, expect: { 'user.defaultDashboardId': NUMBER[tag] % 2 ? 'default' : null } }),
    lastChoice: true,
  },
  {
    endpoint: '/studio/auth/account/saved', personal: true, covers: 'rename, delete', load: (f, cookie) => f.request('/studio/auth/account/saved', { cookie }).then(answer => answer.json), read: (f, cookie) => f.request('/studio/auth/account/saved', { cookie }).then(answer => answer.json),
    prepare: async f => { for (const n of [81, 82]) await ok(f, DASH + 'my-images', { kind: 'background', name: `Kept ${n}`, image: PNG(n) }, f.a); },
    change: (s, tag) => { const item = s.items.find(entry => entry.name === 'Kept 81' || /^Kept (one|two|four)$/.test(entry.name)); return { path: '/studio/auth/account/saved', body: { action: 'rename', kind: item.kind, id: item.id, loaded: { name: item.name }, name: `Kept ${tag}` }, expect: { [`items.[id=${item.id}].name`]: `Kept ${tag}` } }; },
    other: s => { const item = s.items.find(entry => entry.name === 'Kept 82'); return { path: '/studio/auth/account/saved', body: { action: 'delete', kind: item.kind, id: item.id }, expect: { [`items.[id=${item.id}]`]: undefined } }; },
    sameField: true, reported: answer => answer.json?.changedElsewhere?.length > 0,

  },
];

const USES = {
  nativeRedirect: 'Rewrites a native redirect under the dashboard’s own address; not a Studio route.',
  handed: 'Hands the route to a reader whose own comparisons are read in its file.',
  dashboardRecord: 'A field of the dashboard record the address belongs to, not the address.',
  nameAfterPrefix: 'The name after a listed prefix (a file, a page or a dashboard id), read only after that prefix is matched.',
  assets: 'Serves the sign-in page assets by file name; every asset address is listed under the assets prefix.',
  returnAddress: 'The address to come back to after signing in, not a dispatch.',
  query: 'Reads the query string of the request; the address itself is compared as path.',
  logKinds: 'Kinds of the GET-only log reader under logs/, a listed read.',
  history: 'The edit history’s own step names (snapshot actions), not a request field.',
  audit: 'Wording of the audit event for an action already handled.',
};

const EXEMPT = {
  reads: ['/studio/api/access', '/studio/api/state', '/studio/api/export', '/studio/api/history', '/studio/api/panel-status', '/studio/api/overview', '/studio/api/preview/', '/studio/api/images/', '/studio/api/my-images/', '/studio/api/backups/', '/studio/api/backups/file/', '/studio/auth/account', '/studio/auth/dashboards', '/studio/auth/admin/overview', '/studio/auth/admin/audit', '/studio/auth/state', '/studio/auth/assets/', '/studio/auth/assets/app.css', '/studio/auth/assets/app.js', '/studio/auth/assets/ops.js', '/studio/auth/assets/studio-ui.css', '/studio/auth/assets/webauthn.js', '/studio/auth/oidc/start', '/studio/auth/oidc/callback', '/studio/auth/sign-in', '/studio/auth/setup', '/studio/auth/enroll', '/studio/auth/recover', '/studio/auth/recovery', '/studio/api/ops/access', '/studio/api/ops/overview', '/studio/api/ops/monitors', '/studio/api/ops/incidents', '/studio/api/ops/metrics', '/studio/api/ops/metrics/list', '/studio/api/ops/containers/', '/studio/api/ops/logs/', '/studio/api/ops/views', '/studio/auth/', '/studio/auth/admin/', '/studio/api/ops/', '/studio/', '/studio/health', '/studio/live', '/studio/ready', '/studio/config-ready', '/studio/application-ready', '/studio/catalog.json', '/studio/brand/', '/studio/logo', '/studio/theme.css', '/studio/platform.css', '/studio/account', '/studio/admin', '/studio/dashboards', '/studio/edit', '/studio/operations', '/studio/settings'],
  reasons: {
    '/studio/api/history/probe': 'Records measured widget values, not anything a person typed; covered by the chart history tests.',
    '/studio/api/connection-test': 'Tests a connection and stores nothing.',
    '/studio/api/client-errors': 'Log intake from the browser; appends events and stores no editable field.',
    '/studio/api/ops/test': 'Tests a monitor and stores nothing.',
    '/studio/api/ops/channels/test': 'Sends a test notification and stores nothing.',
    '/studio/api/ops/monitors/': 'Check now (POST …/check) runs the check and stores only its result; there is no edited field.',
    '/studio/api/ops/incidents/': 'Acknowledge and note need an incident raised by the monitoring engine; a note is appended, an acknowledgement is one-way; neither can lose another person’s field.',
    '/studio/push/': 'Push monitor intake from outside services; stores check results only.',
    '/studio/ingest/logs': 'Log intake from outside services; appends events only.',
    '/studio/api/backups/upload': 'Uploading a backup adds one file; two uploads are two files (create is covered with two editors).',
    '/studio/auth/password': 'Sign-in step; stores a short-lived sign-in attempt, not an edited field.',
    '/studio/auth/second-factor': 'Sign-in step.', '/studio/auth/second-factor/passkey': 'Sign-in step.', '/studio/auth/second-factor/email': 'Sign-in step; sends a code.',
    '/studio/auth/passkey/options': 'Sign-in step.', '/studio/auth/passkey/verify': 'Sign-in step.', '/studio/auth/sign-out': 'Ends the own session.',
    '/studio/auth/setup/start': 'One-time first-administrator setup.', '/studio/auth/setup/resume': 'One-time first-administrator setup.',
    '/studio/auth/invite/details': 'Reads an invitation.', '/studio/auth/invite/start': 'Accepting an invitation, done once by the invited person.',
    '/studio/auth/enroll/totp/start': 'Enrolment ceremony of one person.', '/studio/auth/enroll/totp/confirm': 'Enrolment ceremony of one person.', '/studio/auth/enroll/passkey/options': 'Enrolment ceremony of one person.', '/studio/auth/enroll/passkey/verify': 'Enrolment ceremony of one person.', '/studio/auth/enroll/finish': 'Enrolment ceremony of one person.',
    '/studio/auth/recover/request': 'Recovery ceremony; sends a link.', '/studio/auth/recover/details': 'Recovery ceremony.', '/studio/auth/recover/finish': 'Recovery ceremony of one person.', '/studio/auth/recovery/redeem': 'Recovery ceremony of one person.',
    '/studio/auth/oidc/backchannel-logout': 'Identity provider ends sessions.', '/studio/auth/oidc/begin': 'Starts a provider sign-in; stores a short-lived state.',
    '/studio/auth/reauth/password': 'Confirm-it’s-you step.', '/studio/auth/reauth/second-factor': 'Confirm-it’s-you step.', '/studio/auth/reauth/passkey/options': 'Confirm-it’s-you step.', '/studio/auth/reauth/passkey/verify': 'Confirm-it’s-you step.',
    '/studio/auth/claim/password': 'Claim ceremony of one person.', '/studio/auth/claim/second-factor': 'Claim ceremony of one person.', '/studio/auth/claim/passkey/options': 'Claim ceremony of one person.', '/studio/auth/claim/passkey/verify': 'Claim ceremony of one person.',
    '/studio/auth/account/password': 'Credential change; the secret is not readable back by design, and the old password is required, so a stale form is refused.',
    '/studio/auth/account/totp/start': 'Credential ceremony of one person.', '/studio/auth/account/totp/confirm': 'Credential ceremony of one person.', '/studio/auth/account/totp/remove': 'Credential removal, one-way.',
    '/studio/auth/account/passkey/options': 'Credential ceremony of one person.', '/studio/auth/account/passkey/verify': 'Credential ceremony of one person.', '/studio/auth/account/passkey/rename': 'Passkey names are only shown on the own account page; same single-field pattern as the start dashboard.', '/studio/auth/account/passkey/remove': 'Credential removal, one-way.',
    '/studio/auth/account/backup-codes': 'Makes new backup codes; nothing to merge.', '/studio/auth/account/sessions/revoke': 'Ends sessions, one-way.', '/studio/auth/account/unlink': 'Removes the provider link, one-way.',
    '/studio/auth/account/link/confirm': 'Provider link ceremony.', '/studio/auth/account/link/cancel': 'Provider link ceremony.',
    '/studio/auth/admin/reset': 'One-way action on an account (new reset link), no edited field.', '/studio/auth/admin/unlink': 'One-way action on an account.', '/studio/auth/admin/delete': 'One-way action; a later edit of the deleted account answers 404.', '/studio/auth/admin/sessions/revoke': 'One-way action.',
  },
  opsKinds: {},
  actions: {
    '/studio/api/dashboards': { expire: 'Refused by the endpoint (“Choose a supported dashboard operation”); the archive sweep runs it inside the server.' },
    '/studio/api/service': { add: 'Goes through the same revision-checked dashboard save as the covered update.', delete: 'Goes through the same revision-checked dashboard save as the covered update.' },
    '/studio/api/service-widget': { add: 'Goes through the same revision-checked dashboard save as the covered update.', delete: 'Goes through the same revision-checked dashboard save as the covered update.' },
    '/studio/api/info-widget': { update: 'Goes through the same revision-checked dashboard save as the covered add.', delete: 'Goes through the same revision-checked dashboard save as the covered add.' },
    '/studio/api/bookmark': { update: 'Goes through the same revision-checked dashboard save as the covered add.', delete: 'Goes through the same revision-checked dashboard save as the covered add.' },
    '/studio/api/library': { delete: 'One-way removal; a later change of the removed item answers 404.' },
    '/studio/api/backups': { restore: 'Restarts the application to apply the backup; covered by the backup restore tests.' },
    '/studio/auth/admin/policy': { delete: 'One-way removal; a later change of the removed policy answers 404.' },
    '/studio/api/ops/config': { delete: 'One-way removal; a later change of the removed item answers 404.', token: 'Makes a new push or log-source token; there is no edited field to merge.' },
  },
  actionCode: {
    'server/auth/service.mjs#group': ['/studio/auth/admin/group'],
    'server/auth/service.mjs#policy': ['/studio/auth/admin/policy'],
    'server/config.mjs#mutateServiceInner': ['/studio/api/service'],
    'server/config.mjs#mutateInfoInner': ['/studio/api/info-widget'],
    'server/config.mjs#mutateBookmarkInner': ['/studio/api/bookmark'],
    'server/config.mjs#mutateServiceWidgetInner': ['/studio/api/service-widget'],
    'server/dashboards.mjs#createDashboardRegistry': ['/studio/api/dashboards'],
    'server/observability/controller.mjs#changeConfig': ['/studio/api/ops/config'],
    'server/saved-items.mjs#change': ['/studio/api/saved-items', '/studio/auth/account/saved'],
  },
  notActions: {
    'server/config.mjs#commit': 'The edit history’s own step names (undo, redo), set by the undo and redo endpoints, not a request field.',
    'server/config.mjs#saveCurrent': 'The name the dashboard save gives its history step, not a request field.',
    'server/observability/controller.mjs#audit': 'Wording of the audit event for an action already handled.',
    'server/observability/engine.mjs#watchEvents': 'Docker event names read from the Docker engine, not a request field.',
  },
  unresolved: {
    'server/index.mjs: [ change . action': [1, 'Picks the Activity entry type of a dashboard change; it reads nothing and saves nothing.'],
    'server/index.mjs: method local': [1, 'Picks the Activity entry type of a request that already passed its own save check; it reads nothing and saves nothing.'],
    'server/index.mjs: scoped = path === basePath': [1, USES.nativeRedirect],
    'server/index.mjs: || path . startsWith ( basePath + "/" )': [1, USES.nativeRedirect],
    'server/index.mjs: ? path': [1, USES.nativeRedirect],
    'server/index.mjs: : path': [1, USES.nativeRedirect],
    'server/index.mjs: { … path': [1, 'The request path rendererPost sends to the native renderer, not a Studio route.'],
    'server/index.mjs: handleApi ( … path': [1, USES.handed],
    'server/index.mjs: handlePublic ( … path': [1, USES.handed],
    'server/index.mjs: brandFile ( path': [1, USES.handed],
    'server/index.mjs: isAuthPath ( path': [2, USES.handed],
    'server/index.mjs: isAuthNavigation ( … req . url . split ( "?" ) [ 0 ]': [1, USES.handed],
    'server/index.mjs: requiredLevel ( … local': [2, USES.handed],
    'server/index.mjs: handlePersonal ( … local': [1, USES.handed],
    'server/index.mjs: handlePersonalConnections ( … local': [1, USES.handed],
    'server/index.mjs: handleLibrary ( … local': [1, USES.handed],
    'server/index.mjs: resolveDashboardRoute ( … req . url': [2, 'Finds the dashboard an address belongs to (server/dashboards.mjs); the address inside it, route.path, is read here as a route.'],
    'server/index.mjs: sharedPublic ( pathname': [1, 'Shared icons and pictures outside /studio/ (server/dashboards.mjs); the routes after it are read here.'],
    'server/index.mjs: route . dashboard': [10, USES.dashboardRecord],
    'server/index.mjs: route . dashboard . id': [6, USES.dashboardRecord],
    'server/index.mjs: route . dashboard . name': [3, USES.dashboardRecord],
    'server/index.mjs: route . shared': [3, USES.dashboardRecord],
    'server/index.mjs: route . redirect': [2, USES.dashboardRecord],
    'server/index.mjs: url = route . path': [2, 'Hands the request to the dashboard’s own handler with the address inside the dashboard; that handler’s routes are read in this file.'],
    'server/index.mjs: { req . url =': [1, 'Hands the request to the dashboard’s own handler with the address inside the dashboard; that handler’s routes are read in this file.'],
    'server/index.mjs: } req . url =': [2, 'Hands the request to the dashboard’s own handler with the address inside the dashboard; that handler’s routes are read in this file.'],
    'server/index.mjs: + route . path . slice ( local . length )': [1, 'Hands the request to the dashboard’s own handler with the address inside the dashboard; that handler’s routes are read in this file.'],
    'server/index.mjs: local . length': [1, 'Hands the request to the dashboard’s own handler with the address inside the dashboard; that handler’s routes are read in this file.'],
    'server/index.mjs: decodedName ( path . slice ( "/studio/api/preview/" . length )': [1, USES.nameAfterPrefix],
    'server/index.mjs: decodedName ( path . slice ( "/studio/api/backups/file/" . length )': [1, USES.nameAfterPrefix],
    'server/index.mjs: exportBackup ( path . slice ( "/studio/api/backups/" . length )': [1, USES.nameAfterPrefix],
    'server/index.mjs: sendStudioPage ( … path . slice ( "/studio/" . length )': [1, USES.nameAfterPrefix],
    'server/auth/routes.mjs: sendStudioPage ( … path . split ( "/" ) . pop ( )': [1, USES.nameAfterPrefix],
    'server/branding.mjs: ? name': [1, USES.nameAfterPrefix],
    'server/branding.mjs: has ( name': [1, USES.nameAfterPrefix],
    'server/index.mjs: sendStudioAsset ( … path': [1, USES.assets],
    'server/auth/routes.mjs: sendStudioAsset ( … path': [1, USES.assets],
    'server/auth/routes.mjs: get ( path': [1, USES.assets],
    'server/index.mjs: encodeURIComponent ( req . url': [1, USES.returnAddress],
    'server/index.mjs: encodeURIComponent ( next': [1, USES.returnAddress],
    'server/auth/routes.mjs: encodeURIComponent ( path': [1, USES.returnAddress],
    'server/index.mjs: + req . url . slice ( 1 )': [1, USES.returnAddress],
    'server/index.mjs: URL ( req . url': [1, USES.query],
    'server/auth/routes.mjs: URL ( req . url': [1, USES.query],
    'server/observability/controller.mjs: URL ( req . url': [2, USES.query],
    'server/auth/service.mjs: URL ( req . url': [1, 'Reads the provider’s answer from the sign-in callback address (a listed read).'],
    'server/index.mjs: path : req . url': [1, 'Passes the request on to the native renderer unchanged.'],
    'server/index.mjs: requestPath : req . url': [1, 'Passes the request on to the native renderer unchanged.'],
    'server/index.mjs: => String ( req . url ) . split ( "?" ) [ 0 ]': [1, 'Names the page for the request log of a native page (the editor’s own pages are read here).'],
    'server/index.mjs: operations = String ( req . url || "" ) . split ( "?" ) [ 0 ] === "/studio/operations"': [1, 'Chooses the framed sign-in page for the Operations page, whose route is listed.'],
    'server/icon-files.mjs: iconAddress ( String ( req . url ) . split ( "?" ) [ 0 ]': [1, 'Shared icon files under /studio-icons/, outside /studio/.'],
    'server/static-assets.mjs: resolve ( … pathname . slice ( immutable ? "/_next/static/" . length : 1 )': [1, 'Native static files under /_next/ and the public folder, outside /studio/.'],
    'server/static-assets.mjs: relative ( … path': [1, 'Native static files under /_next/ and the public folder, outside /studio/.'],
    'server/auth/access.mjs: method path': [1, 'The step-up list only sets the level of routes that are read where they are dispatched.'],
    'server/auth/routes.mjs: ! route': [1, 'The handler the sign-in route table holds for this route; every key of that table is read as a route.'],
    'server/auth/routes.mjs: await route ( )': [1, 'The handler the sign-in route table holds for this route; every key of that table is read as a route.'],
    'server/auth/service.mjs: { … path =': [1, 'The cookie Path attribute, not a request.'],
    'server/auth/service.mjs: `${ path': [1, 'The cookie Path attribute, not a request.'],
    'server/observability/controller.mjs: `${ path': [2, 'A dotted field name while secrets are looked for in the settings, not an address.'],
    'server/observability/controller.mjs: kind = route . slice ( 5 )': [1, USES.logKinds],
    'server/observability/controller.mjs: if ( kind === "export"': [1, USES.logKinds],
    'server/observability/controller.mjs: if ( kind === "search"': [1, USES.logKinds],
    'server/observability/controller.mjs: if ( kind === "facets"': [1, USES.logKinds],
    'server/observability/controller.mjs: if ( kind === "histogram"': [1, USES.logKinds],
    'server/observability/controller.mjs: if ( kind === "groups"': [1, USES.logKinds],
    'server/observability/controller.mjs: if ( kind === "context"': [1, USES.logKinds],
    'server/config.mjs: snapshotAction ( action': [1, USES.history],
    'server/config.mjs: `${ action': [1, USES.history],
    'server/config.mjs: { … action': [1, USES.history],
    'server/config.mjs: ; activeEdit . action =': [1, USES.history],
    'server/config.mjs: commit ( … action': [1, USES.history],
    'server/config.mjs: snapshotAction ( backup . action': [1, USES.history],
    'server/config.mjs: action : backup . action': [1, USES.history],
    'server/config.mjs: ( action': [1, USES.history],
    'server/config.mjs: { action': [1, USES.history],
    'server/config.mjs: typeof archive . action === "string"': [1, USES.history],
    'server/config.mjs: test ( archive . action': [1, USES.history],
    'server/auth/service.mjs: { action': [2, USES.audit],
    'server/observability/controller.mjs: audit ( … action': [1, USES.audit],
    'server/observability/controller.mjs: changed : action': [1, USES.audit],
    'server/observability/controller.mjs: kind action': [1, USES.audit],
    'server/index.mjs: String ( change . action': [2, USES.audit],
    'server/dashboards.mjs: hasOwn ( … change . action': [1, 'Checks the dashboard action against the operations the registry accepts (its fields table, which is read as the list of dashboard actions).'],
    'server/saved-items.mjs: { action': [1, 'The request’s action, taken from the parameters; its comparisons in this function are read.'],
    'server/auth/mail.mjs: ) action': [1, 'The button of a sign-in e-mail, not a request field.'],
    'server/observability/engine.mjs: ) : action': [1, 'Docker event names read from the Docker engine, not a request field.'],
    'server/observability/engine.mjs: `${ action': [2, 'Docker event names read from the Docker engine, not a request field.'],
  },
  patterns: [
    '/^(?:[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}|\\/studio\\/api\\/images\\/[a-f0-9]{24})$/',
    '/^\\/(?:(?:[^/]+\\/)?studio\\/(?:edit|settings)|studio\\/)$/',
    '/^\\/(?:[^/]+\\/)?(?:api|studio)\\//',
    '/^\\/(?:[^/]+\\/)?(?:api|studio\\/api)(?:\\/|$)/',
    '/^\\/(?:[^/]+\\/)?studio\\/api\\//',
    '/^\\/(?:api|_next|studio)(?:\\/|$)/',
    '/^\\/(?:api|studio\\/api)\\//',
    '/^\\/(?:studio-(?:edit|settings)(?:\\/|$)|_next\\/data\\/[^/]+\\/studio-(?:edit|settings)\\.json$)/',
    '/^\\/studio\\/(?:push\\/[A-Za-z0-9_-]{16,64}|ingest\\/logs)$/',
    '/^\\/studio\\/api\\/images\\/([^/]+)$/',
    '/^\\/studio\\/api\\/images\\/[a-f0-9]{24}$/',
    '/^\\/studio\\/api\\/my-images\\/([a-f0-9]{24})$/',
    '/^\\/studio\\/api\\/my-images\\/[a-f0-9]{24}$/',
    '/^\\/studio\\/push\\/([A-Za-z0-9_-]{16,64})$/',
    '/^containers\\/([^/]+)$/ under /studio/api/ops/',
    '/^incidents\\/([0-9a-f-]{36})(?:\\/(ack|note))?$/ under /studio/api/ops/',
    '/^monitors\\/([^/]+)(?:\\/(check|history))?$/ under /studio/api/ops/',
  ],
};

const normal = endpoint => endpoint.replace(/^\/home(?=\/studio\/)/, '');
const covered = new Set(SAVES.map(entry => normal(entry.endpoint)));

test('every endpoint has a save-reread-compare check or a logged exemption, and no entry names an endpoint that is gone', () => {
  const { endpoints, opsKinds, registryActions, unresolved, actions, patterns } = discoverEndpoints();
  const listed = new Set([...covered, ...EXEMPT.reads, ...Object.keys(EXEMPT.reasons)]);
  assert.deepEqual([...endpoints].filter(endpoint => !listed.has(endpoint)).sort(), [], 'endpoints with neither a check nor an exemption');
  assert.deepEqual([...listed].filter(endpoint => !endpoints.has(endpoint)).sort(), [], 'checks or exemptions for endpoints the code no longer has');
  for (const reason of Object.values(EXEMPT.reasons)) assert.ok(reason, 'every exemption has its reason');
  const opsCovered = new Set(SAVES.filter(entry => entry.endpoint === '/studio/api/ops/config').flatMap(entry => entry.covers.split(', ').map(item => item.split(':')[0])));
  assert.deepEqual([...opsKinds].filter(kind => !opsCovered.has(kind) && !EXEMPT.opsKinds[kind] && kind !== 'https').sort(), [], 'Operations kinds with neither a check nor an exemption');
  const counts = {};
  for (const item of unresolved) counts[item] = (counts[item] ?? 0) + 1;
  assert.deepEqual(Object.keys(counts).filter(item => !EXEMPT.unresolved[item]).sort(), [], 'uses of a route or an action that the reader does not resolve and no list names');
  assert.deepEqual(Object.entries(EXEMPT.unresolved).filter(([item, [count, reason]]) => counts[item] !== count || !reason).map(([item, [count]]) => `${item}: listed ${count}, found ${counts[item] ?? 0}`), [], 'listed uses found another number of times: read the new or removed use and change the list');
  assert.deepEqual([...patterns].filter(item => !EXEMPT.patterns.includes(item)).sort(), [], 'route patterns that are on no list');
  assert.deepEqual(EXEMPT.patterns.filter(item => !patterns.has(item)), [], 'listed route patterns the code no longer has');
  const found = new Map([['/studio/api/dashboards', new Set(registryActions)]]);
  const unclaimed = [];
  for (const [owner, names] of actions) {
    if (EXEMPT.notActions[owner]) continue;
    const targets = owner.startsWith('/') ? [owner] : EXEMPT.actionCode[owner];
    if (!targets) { unclaimed.push(owner); continue; }
    for (const target of targets) { if (!found.has(target)) found.set(target, new Set()); for (const name of names) found.get(target).add(name); }
  }
  assert.deepEqual(unclaimed.sort(), [], 'actions compared in code that no endpoint claims');
  for (const owner of [...Object.keys(EXEMPT.actionCode), ...Object.keys(EXEMPT.notActions)]) assert.ok(actions.has(owner), `${owner} still compares actions`);
  const actionsCovered = endpoint => SAVES.filter(entry => normal(entry.endpoint) === endpoint && entry.covers).flatMap(entry => entry.covers.split(', ')).flatMap(item => (endpoint === '/studio/api/ops/config' ? (item.includes(':') ? [item.split(':')[1]] : []) : [item]));
  const uncovered = [], stale = [];
  for (const [endpoint, names] of found) {
    const covers = new Set(actionsCovered(endpoint));
    for (const name of names) if (!covers.has(name) && !EXEMPT.actions[endpoint]?.[name]) uncovered.push(`${endpoint}: ${name}`);
    for (const name of covers) if (!names.has(name)) stale.push(`${endpoint}: ${name}`);
    for (const name of Object.keys(EXEMPT.actions[endpoint] ?? {})) if (!names.has(name)) stale.push(`${endpoint}: ${name} (exemption)`);
  }
  assert.deepEqual(uncovered.sort(), [], 'actions with neither a check nor an exemption');
  assert.deepEqual(stale.sort(), [], 'checks or exemptions for actions the code no longer has');
});

test('an endpoint listed as read-only refuses a save', async t => {
  const f = await startStudio(t);
  for (const endpoint of EXEMPT.reads.filter(item => !item.endsWith('/') && !item.startsWith('/studio/auth/assets/'))) {
    const target = /^\/studio\/api\/(?!overview|ops\/|preview)/.test(endpoint) ? '/home' + endpoint : endpoint;
    const answer = await f.post(target, {}, f.a);
    assert.ok([404, 405].includes(answer.status), `${endpoint} answered ${answer.status} to a save: ${answer.text.slice(0, 200)}`);
  }
});

async function saveRereadCompare(f, entry, known) {
  const step = (label, check) => {
    if (entry.faultAt !== label) return check();
    known.reached = true;
    try { check(); } catch (error) {
      if (!String(error.message).startsWith(label)) throw error;
      known.error = error;
    }
    return known.error;
  };
  const pair = entry.personal ? { a: f.a, b: f.a2 ??= await f.again() } : { a: f.a, b: f.b };
  await entry.prepare?.(f);
  const before = await entry.load(f, pair.a);
  const one = await entry.change(before, 'one', f);
  const saved = await f.post(one.path, one.body, pair.a);
  assert.equal(saved.status, 200, `the first save is accepted: ${saved.text}`);
  compare(one.expect ?? one.expectFrom(saved.json), await entry.read(f, pair.a), 'reread after one save');

  await entry.prepare?.(f);
  const seenA = await entry.load(f, pair.a), seenB = await entry.load(f, pair.b);
  const readBefore = await entry.read(f, pair.a);
  const first = await (entry.single ? entry.change : entry.first ?? entry.change)(seenA, 'two', f);
  const second = await (entry.single ? entry.change : entry.other ?? entry.change)(seenB, 'three', f);
  const answerA = await f.post(first.path, first.body, pair.a);
  assert.equal(answerA.status, 200, `the first editor’s save is accepted: ${answerA.text}`);
  const firstExpect = first.expect ?? first.expectFrom(answerA.json);
  const afterA = await entry.read(f, pair.a);
  compare(firstExpect, afterA, 'reread after the first editor’s save');
  const answerB = await f.post(second.path, second.body, pair.b);
  const reread = await entry.read(f, pair.a);
  if (entry.refuse) {
    const codes = [entry.refuse].flat();
    assert.equal(answerB.status, 409, `the second editor’s save from the older revision is refused: ${answerB.text}`);
    assert.ok(codes.includes(answerB.json?.code), `the refusal is the documented conflict answer (${codes.join(' or ')}): ${answerB.text}`);
    assert.deepEqual(reread, afterA, 'nothing changed after the refused save');
    return;
  }
  if (entry.refuseOrReport && (answerB.status === 409 || answerB.json?.changedElsewhere?.length)) { compare(firstExpect, reread, 'the first editor’s change is kept'); return; }
  if (entry.lastChoice) {
    assert.equal(answerB.status, 200, answerB.text);
    compare(second.expect, reread, 'one person, one value: the later choice is that person’s own and is kept');
    return;
  }
  if (entry.single) {
    if (step(STEP.single, () => assert.ok(answerB.status === 409 || entry.reported?.(answerB), `${STEP.single}: ${answerB.status} ${answerB.text.slice(0, 200)}`))) return;
    compare(firstExpect, reread, 'the first editor’s value is kept');
    return;
  }
  assert.equal(answerB.status, 200, `the second editor’s different change is merged: ${answerB.text}`);
  step(STEP.survives, () => compare(firstExpect, reread, STEP.survives));
  compare(second.expect ?? second.expectFrom(answerB.json), reread, 'the second editor’s change is stored');
  entry.mergeCheck?.(reread, readBefore);

  if (!entry.sameField) return;
  await entry.prepare?.(f);
  const sameA = await entry.load(f, pair.a), sameB = await entry.load(f, pair.b);
  const four = await entry.change(sameA, 'four', f), five = await entry.change(sameB, 'five', f);
  assert.equal((await f.post(four.path, four.body, pair.a)).status, 200);
  const late = await f.post(five.path, five.body, pair.b);
  if (step(STEP.sameField, () => assert.ok(late.status === 409 || entry.reported?.(late), `${STEP.sameField}: ${late.status} ${late.text.slice(0, 200)}`))) return;
  compare(four.expect, await entry.read(f, pair.a), 'the first editor’s value is kept');
}

function claimedNotSent(entry, sent) {
  const actions = new Set(sent.filter(([target]) => target === entry.endpoint).map(([, body]) => (entry.endpoint === '/studio/api/ops/config' ? [body.kind, body.action].filter(Boolean).join(':') : body.action)).filter(Boolean));
  return actions.size ? (entry.covers ?? '').split(', ').filter(item => item && !actions.has(item)) : [];
}

test('every save is reread and compared, and two editors from one revision lose nothing', async t => {
  t.mock.method(console, 'log', () => {});
  const f = await startStudio(t);
  const post = f.post, sent = [];
  f.post = (target, body, cookie) => { sent.push([target, body]); return post(target, body, cookie); };
  f.panelId = (await state(f, f.a)).serviceWidgets[0].id;
  for (const entry of SAVES) {
    const name = `${entry.endpoint}${entry.covers ? ` (${entry.covers})` : ''}`;
    await t.test(name, async st => {
      const known = {};
      sent.length = 0;
      await saveRereadCompare(f, entry, known);
      assert.deepEqual(claimedNotSent(entry, sent), [], 'actions this entry says it covers and never sends');
      if (!entry.fault) return;
      assert.ok(known.reached, `the step with the known fault was reached: ${entry.faultAt}`);
      assert.ok(known.error, `the known fault is gone: remove fault and faultAt from this entry (${entry.faultAt})`);
      await st.test(`known fault: ${entry.faultAt}`, { todo: entry.fault }, () => { if (known.error) throw known.error; });
    });
  }
});
