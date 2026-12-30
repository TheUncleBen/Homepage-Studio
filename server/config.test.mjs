import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createConfigStore, MAX_IMPORT_BYTES } from './config.mjs';
import { MAX_LIBRARY_BYTES } from './image-library.mjs';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

const INITIAL = `# Ben's dashboard\n- Infrastructure:\n    # Firewall status\n    - pfSense:\n        href: https://firewall.example.test\n        icon: pfsense\n        widget:\n          type: pfsense\n          url: http://firewall.internal\n          key: {{HOMEPAGE_VAR_FIREWALL_KEY}} # keep this reference\n        customUnknown: keep-me\n    - Hosts:\n        - Portainer:\n            href: https://portainer.example.test\n            widget:\n              type: portainer\n              url: http://portainer.internal\n              env: 1\n              key: '{{HOMEPAGE_FILE_PORTAINER_KEY}}'\n- Media: []\n`;

async function fixture(t, services = INITIAL, storeOptions = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'homepage-studio-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const configDir = path.join(directory, 'config');
  const stateDir = path.join(directory, 'state');
  await fs.mkdir(configDir);
  await fs.writeFile(path.join(configDir, 'services.yaml'), services);
  await fs.writeFile(path.join(configDir, 'widgets.yaml'), '# Header widgets\n- datetime:\n    text_size: xl # readable clock\n- resources:\n    cpu: true\n    memory: true\n');
  await fs.writeFile(path.join(configDir, 'settings.yaml'), 'title: Ben\nlayout:\n  Infrastructure:\n    style: row\n    columns: 3\n');
  await fs.writeFile(path.join(configDir, 'bookmarks.yaml'), '- References:\n    - Homepage:\n        - href: https://gethomepage.dev\n          abbr: HP\n');
  for (const file of ['docker.yaml', 'kubernetes.yaml', 'proxmox.yaml']) await fs.writeFile(path.join(configDir, file), '{}\n');
  for (const file of ['custom.css', 'custom.js']) await fs.writeFile(path.join(configDir, file), '');
  const options = { configDir, stateDir, ...storeOptions };
  const store = createConfigStore(options);
  return { directory, configDir, stateDir, store, options };
}

test('load preserves secret references and exposes nested services without resolving environment values', async (t) => {
  const { store } = await fixture(t);
  process.env.HOMEPAGE_VAR_FIREWALL_KEY = 'must-never-enter-browser-output';
  t.after(() => { delete process.env.HOMEPAGE_VAR_FIREWALL_KEY; });
  const result = await store.load();
  assert.equal(result.services.length, 2);
  assert.deepEqual(result.services[1].groupPath, ['Infrastructure', 'Hosts']);
  assert.equal(result.services[1].group, 'Infrastructure / Hosts');
  assert.equal(result.services[0].config.widget.key, '{{HOMEPAGE_VAR_FIREWALL_KEY}}');
  assert.equal(result.services[1].config.widget.key, '{{HOMEPAGE_FILE_PORTAINER_KEY}}');
  assert.equal(result.servicesYaml, INITIAL);
  assert.ok(!JSON.stringify(result).includes('must-never-enter-browser-output'));
  assert.deepEqual(result.infoWidgets.map((widget) => widget.type), ['datetime', 'resources']);
});

test('invalid syntax or shape rejects the entire save without changing any file or creating a backup', async (t) => {
  const { store, configDir, stateDir } = await fixture(t);
  const before = await store.load();
  for (const changes of [
    { servicesYaml: '- broken: [unterminated' },
    { servicesYaml: 'not: a-service-list\n' },
    { settingsYaml: '- not-a-settings-mapping\n' },
    { bookmarksYaml: '- Docs:\n  - Wrong: scalar\n' },
    { widgetsYaml: '- resources: nope\n' },
    { servicesYaml: null },
    { board: { version: 3, columns: 24, panels: [], stacks: [] } },
  ]) {
    await assert.rejects(store.save({ revision: before.revision, settingsYaml: 'title: Must not be written\n', ...changes }), (error) => error.status === 422);
    assert.equal((await store.load()).revision, before.revision);
    assert.equal(await fs.readFile(path.join(configDir, 'services.yaml'), 'utf8'), INITIAL);
  }
  assert.deepEqual(await fs.readdir(path.join(stateDir, 'backups')), []);
});

test('invalid YAML reports the original line and column without echoing source text', async (t) => {
  const { store } = await fixture(t);
  const before = await store.load();
  const cases = [
    ['settingsYaml', 'settings.yaml', 'title: Ben\nkey: "{{HOMEPAGE_VAR_SYNTHETIC_SECRET}}" extra\nsecret: synthetic-private-marker\n', 2, 42],
    ['settingsYaml', 'settings.yaml', 'title: Ben\nsecret: synthetic-private-marker\nlist: [a, b\n', 4, 1],
    ['servicesYaml', 'services.yaml', '- broken: [unterminated', 1, 24],
  ];
  for (const [field, file, text, line, column] of cases) {
    await assert.rejects(store.save({ revision: before.revision, [field]: text }), (error) => {
      assert.equal(error.code, 'INVALID_YAML');
      assert.equal(error.status, 422);
      assert.equal(error.message, `${file} contains invalid YAML at line ${line}, column ${column}.`);
      assert.equal(error.details.file, file);
      assert.deepEqual({ line: error.details.errors[0].line, column: error.details.errors[0].column }, { line, column });
      assert.equal(typeof error.details.errors[0].code, 'string');
      const serialized = JSON.stringify({ message: error.message, details: error.details });
      assert.ok(!serialized.includes('synthetic-private-marker'));
      assert.ok(!serialized.includes('HOMEPAGE_VAR_SYNTHETIC_SECRET'));
      assert.ok(!serialized.includes('HOMEPAGESTUDIOPLACEHOLDER'));
      return true;
    }, JSON.stringify(text));
  }
});

test('optimistic revision rejects stale and simultaneous saves', async (t) => {
  const { store } = await fixture(t);
  const before = await store.load();
  const outcomes = await Promise.allSettled([
    store.save({ revision: before.revision, settingsYaml: 'title: First edit\n' }),
    store.save({ revision: before.revision, settingsYaml: 'title: Second edit\n' }),
  ]);
  assert.equal(outcomes.filter((entry) => entry.status === 'fulfilled').length, 1);
  const rejected = outcomes.find((entry) => entry.status === 'rejected');
  assert.equal(rejected.reason.code, 'REVISION_CONFLICT');
  assert.equal(rejected.reason.status, 409);
  await assert.rejects(store.save({ revision: before.revision, settingsYaml: 'title: Stale\n' }), { code: 'REVISION_CONFLICT' });
  assert.equal((await store.load()).settingsYaml, 'title: First edit\n');
});

test('nested add, edit, rename, move and delete retain unknown fields, comments and stable IDs', async (t) => {
  const { store, options } = await fixture(t);
  let result = await store.load();
  const firewall = result.services.find((entry) => entry.name === 'pfSense');
  result = await store.mutateService({ revision: result.revision, action: 'update', id: firewall.id, name: 'Firewall', config: { description: 'Network gateway', icon: null } });
  const updated = result.services.find((entry) => entry.name === 'Firewall');
  assert.equal(updated.id, firewall.id);
  assert.equal(updated.config.customUnknown, 'keep-me');
  assert.equal(updated.config.icon, undefined);
  assert.equal(updated.config.widget.key, '{{HOMEPAGE_VAR_FIREWALL_KEY}}');
  assert.match(result.servicesYaml, /# Ben's dashboard/);
  assert.match(result.servicesYaml, /# Firewall status/);
  assert.match(result.servicesYaml, /key: \{\{HOMEPAGE_VAR_FIREWALL_KEY\}\} # keep this reference/);
  result = await store.mutateService({ revision: result.revision, action: 'add', group: ['Infrastructure', 'Hosts'], name: 'New service', config: { href: 'http://new.example.test', widgets: [{ type: 'resources' }] } });
  const added = result.services.find((entry) => entry.name === 'New service');
  assert.match(added.config.id, /^studio-[a-f\d-]{36}$/);
  assert.equal(added.id, added.config.id);
  result = await store.mutateService({ revision: result.revision, action: 'update', id: added.id, name: 'Moved service', group: 'Media' });
  assert.equal(result.services.find((entry) => entry.id === added.id).group, 'Media');
  const board = structuredClone(result.board);
  assert.ok(!result.board.panels.some((panel) => panel.id === added.id));
  board.panels.find((panel) => panel.nativeLocator?.serviceId === added.id).rect = { x: 0, y: 40, w: 4, h: 3 };
  result = await store.saveBoard({ revision: result.revision, board });
  const restarted = createConfigStore(options);
  assert.deepEqual((await restarted.load()).board, result.board);
  assert.equal((await restarted.load()).services.find((entry) => entry.name === 'Moved service').id, added.id);
  result = await restarted.mutateService({ revision: result.revision, action: 'delete', id: added.id });
  assert.ok(!result.services.some((entry) => entry.id === added.id));
  assert.ok(!result.board.panels.some((panel) => panel.nativeLocator?.serviceId === added.id));
});

test('nested widget edits retain comments and unrelated options while null clears a whole native widget', async (t) => {
  const { store } = await fixture(t);
  let result = await store.load();
  const service = result.services[0];
  result = await store.mutateService({ revision: result.revision, action: 'update', id: service.id, config: { widget: { ...service.config.widget, url: 'http://replacement.internal' } } });
  assert.match(result.servicesYaml, /keep this reference/);
  assert.match(result.servicesYaml, /http:\/\/replacement.internal/);
  result = await store.mutateService({ revision: result.revision, action: 'update', id: service.id, config: { widget: null } });
  assert.equal(result.services[0].config.widget, undefined);
  assert.equal(result.services[0].config.customUnknown, 'keep-me');
});

test('new groups can be created; duplicate names and IDs fail without overwriting', async (t) => {
  const { store } = await fixture(t);
  let result = await store.load();
  result = await store.mutateService({ revision: result.revision, action: 'add', name: 'ntfy', group: ['Applications', 'Messaging'], config: { href: 'http://ntfy.example.test' } });
  assert.ok(result.groups.some((group) => group.label === 'Applications / Messaging'));
  await assert.rejects(store.mutateService({ revision: result.revision, action: 'add', name: 'ntfy', group: 'Applications / Messaging', config: {} }), { code: 'DUPLICATE_SERVICE' });
  await assert.rejects(store.save({ revision: result.revision, servicesYaml: '- Group:\n    - A:\n        id: same\n    - B:\n        id: same\n' }), { code: 'INVALID_CONFIG' });
  assert.equal((await store.load()).revision, result.revision);
});

test('information widget add/edit/delete preserve identity across restart and exact reordering', async (t) => {
  const { store, options } = await fixture(t);
  let result = await store.load();
  const clock = result.infoWidgets.find((entry) => entry.type === 'datetime');
  result = await store.mutateInfoWidget({ revision: result.revision, action: 'update', id: clock.id, config: { text_size: '2xl', locale: 'en-US' } });
  assert.equal(result.infoWidgets[0].id, clock.id);
  assert.match(result.widgetsYaml, /# Header widgets/);
  assert.match(result.widgetsYaml, /readable clock/);
  result = await store.mutateInfoWidget({ revision: result.revision, action: 'add', type: 'customapi', config: { url: 'http://metrics.example.test', mappings: [{ field: 'count', label: 'Count' }] } });
  const added = result.infoWidgets.find((entry) => entry.type === 'customapi');
  assert.match(added.id, /^info-[a-f\d-]{36}$/);
  result = await store.mutateInfoWidget({ revision: result.revision, action: 'update', id: added.id, type: 'customapi', config: { url: null, mappings: null, method: 'POST' } });
  const changed = result.infoWidgets.find((entry) => entry.type === 'customapi');
  assert.equal(changed.id, added.id);
  assert.deepEqual(changed.config, { method: 'POST' });
  const restarted = createConfigStore(options);
  assert.deepEqual((await restarted.load()).infoWidgets, result.infoWidgets);
  result = await restarted.mutateInfoWidget({ revision: result.revision, action: 'delete', id: clock.id });
  assert.ok(!result.infoWidgets.some((entry) => entry.id === clock.id));
  assert.equal(result.infoWidgets.find((entry) => entry.type === 'customapi').id, added.id);
});

test('an information widget named by a number or true is never saved with its name twice', async (t) => {
  for (const name of ['123', 'true']) {
    const { store } = await fixture(t);
    let result = await store.load();
    result = await store.save({ revision: result.revision, widgetsYaml: `- ${name}:\n    a: 1\n` });
    await assert.rejects(store.mutateInfoWidget({ revision: result.revision, action: 'update', id: result.infoWidgets[0].id, config: { b: 2 } }), /widgets\.yaml contains invalid YAML/);
    assert.equal((await store.load()).widgetsYaml, `- ${name}:\n    a: 1\n`);
  }
});

test('information widgets use readable native names, numbered by configuration order without changing identities', async (t) => {
  const { store } = await fixture(t);
  let result = await store.load();
  const panel = (id) => result.board.panels.find((entry) => entry.id === id);
  const clock = result.infoWidgets.find((entry) => entry.type === 'datetime');
  const resources = result.infoWidgets.find((entry) => entry.type === 'resources');
  assert.equal(panel(clock.id).title, 'Date & Time');
  assert.equal(panel(resources.id).title, 'Resources');
  result = await store.save({ revision: result.revision, widgetsYaml: '# Header widgets\n- datetime:\n    text_size: xl # readable clock\n- resources:\n    cpu: true\n    memory: true\n- datetime:\n    format: { timeStyle: short }\n- my_custom-thing: {}\n' });
  const second = result.infoWidgets.find((entry) => entry.type === 'datetime' && entry.id !== clock.id);
  assert.equal(result.infoWidgets.find((entry) => entry.type === 'datetime' && entry.index === 0).id, clock.id);
  assert.equal(panel(clock.id).title, 'Date & Time');
  assert.equal(panel(second.id).title, 'Date & Time 2');
  assert.equal(panel(result.infoWidgets.find((entry) => entry.type === 'my_custom-thing').id).title, 'My Custom Thing');
  const before = result.board.panels.map((entry) => [entry.id, entry.title]);
  result = await store.mutateInfoWidget({ revision: result.revision, action: 'add', type: 'greeting', config: { text: 'Hello' } });
  for (const [id, title] of before) assert.equal(panel(id).title, title);
  assert.equal(result.board.panels.find((entry) => entry.nativeLocator.type === 'greeting').title, 'Greeting');
  result = await store.mutateInfoWidget({ revision: result.revision, action: 'add', type: 'datetime', config: {} });
  assert.deepEqual(result.board.panels.filter((entry) => entry.nativeLocator.type === 'datetime').map((entry) => entry.title).sort(), ['Date & Time', 'Date & Time 2', 'Date & Time 3']);
  assert.equal(panel(clock.id).title, 'Date & Time');
  assert.equal(panel(second.id).title, 'Date & Time 2');
});

test('information widget names match the shipped catalog', async () => {
  const { infoWidgetLabel } = await import('./board.mjs');
  const catalog = JSON.parse(await fs.readFile(new URL('../public/catalog.json', import.meta.url), 'utf8'));
  for (const entry of catalog.info) assert.equal(infoWidgetLabel(entry.type), entry.name.replace(/\s*\(source only\)$/, ''), entry.type);
});

test('raw widget reordering keeps identity by configuration fingerprint', async (t) => {
  const { store } = await fixture(t);
  let result = await store.load();
  result = await store.save({ revision: result.revision, board: result.board });
  const before = Object.fromEntries(result.infoWidgets.map((entry) => [entry.type, entry.id]));
  result = await store.save({ revision: result.revision, widgetsYaml: '- resources:\n    cpu: true\n    memory: true\n- datetime:\n    text_size: xl\n' });
  assert.deepEqual(Object.fromEntries(result.infoWidgets.map((entry) => [entry.type, entry.id])), before);
});

test('inserting another information widget of the same type does not steal existing identities', async (t) => {
  const { store } = await fixture(t);
  let result = await store.load();
  result = await store.save({ revision: result.revision, widgetsYaml: '- resources:\n    cpu: true\n- resources:\n    memory: true\n' });
  const cpuId = result.infoWidgets[0].id;
  const memoryId = result.infoWidgets[1].id;
  result = await store.save({ revision: result.revision, widgetsYaml: '- resources:\n    disk: /\n- resources:\n    cpu: true\n- resources:\n    memory: true\n' });
  assert.equal(result.infoWidgets[1].id, cpuId);
  assert.equal(result.infoWidgets[2].id, memoryId);
  assert.notEqual(result.infoWidgets[0].id, cpuId);
  assert.equal(new Set(result.infoWidgets.map((entry) => entry.id)).size, 3);
});

test('editing a null document and anchored service options remains valid and preserves aliases', async (t) => {
  const { store } = await fixture(t, '# Empty dashboard\nnull\n');
  let result = await store.load();
  result = await store.mutateService({ revision: result.revision, action: 'add', name: 'First', config: { href: 'http://first.example.test' } });
  assert.equal(result.services[0].name, 'First');
  result = await store.save({ revision: result.revision, servicesYaml: '- Group:\n    - First:\n        href: &shared http://shared.example.test\n        widget:\n          type: customapi\n          url: *shared\n' });
  const originalId = result.services[0].id;
  result = await store.mutateService({ revision: result.revision, action: 'update', id: originalId, config: { description: 'Keep the original alias', widget: { ...result.services[0].config.widget, refreshInterval: 15000 } } });
  assert.match(result.servicesYaml, /&shared/);
  assert.match(result.servicesYaml, /\*shared/);
  assert.equal(result.services[0].config.widget.url, 'http://shared.example.test');
});

test('placeholder restoration preserves dollar replacement sequences literally', async (t) => {
  const source = '- Group:\n    - Service:\n        href: http://example.test\n        widget:\n          type: customapi\n          key: {{HOMEPAGE_VAR_DOLLAR_$&}}\n';
  const { store } = await fixture(t, source);
  let result = await store.load();
  assert.equal(result.services[0].config.widget.key, '{{HOMEPAGE_VAR_DOLLAR_$&}}');
  result = await store.mutateService({ revision: result.revision, action: 'update', id: result.services[0].id, config: { description: 'Retain literal placeholder' } });
  assert.match(result.servicesYaml, /\{\{HOMEPAGE_VAR_DOLLAR_\$&\}\}/);
  assert.ok(!result.servicesYaml.includes('HOMEPAGESTUDIOPLACEHOLDER'));
});

test('read rejects config symlinks without touching their target', async (t) => {
  const { store, configDir, directory } = await fixture(t);
  const target = path.join(directory, 'outside.yaml');
  await fs.writeFile(target, INITIAL);
  await fs.unlink(path.join(configDir, 'services.yaml'));
  await fs.symlink(target, path.join(configDir, 'services.yaml'));
  await assert.rejects(store.load(), { code: 'UNSAFE_PATH' });
  assert.equal(await fs.readFile(target, 'utf8'), INITIAL);
});

test('a symlinked state path and backup traversal are rejected', async (t) => {
  const { store, stateDir, directory, options } = await fixture(t);
  const before = await store.load();
  await assert.rejects(store.restoreBackup({ revision: before.revision, backupId: '../../services' }), { code: 'INVALID_BACKUP' });
  const outside = path.join(directory, 'outside-state');
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(directory, 'state-link'));
  await assert.rejects(createConfigStore({ ...options, stateDir: path.join(directory, 'state-link') }).load(), { code: 'UNSAFE_PATH' });
  const externalState = path.join(directory, 'external-state.json');
  await fs.writeFile(externalState, JSON.stringify({ version: 2 }));
  await fs.symlink(externalState, path.join(stateDir, 'state.json'));
  await assert.rejects(store.save({ revision: before.revision, settingsYaml: 'title: Change\n' }), { code: 'UNSAFE_PATH' });
});

test('saves keep a private exact backup and a restore creates a new reversible revision', async (t) => {
  const { store, stateDir } = await fixture(t);
  const before = await store.load();
  let result = await store.save({ revision: before.revision, settingsYaml: '# New title\ntitle: Studio\n', servicesYaml: '- New group: []\n' });
  const backups = await store.listBackups();
  assert.equal(backups.length, 1);
  const backupPath = path.join(stateDir, 'backups', `${backups[0].id}.json`);
  const backup = JSON.parse(await fs.readFile(backupPath, 'utf8'));
  assert.equal(backup.before['services.yaml'], INITIAL);
  assert.equal((await fs.stat(backupPath)).mode & 0o777, 0o600);
  result = await store.restoreBackup({ revision: result.revision, backupId: backups[0].id });
  assert.equal(result.servicesYaml, before.servicesYaml);
  assert.equal(result.settingsYaml, before.settingsYaml);
  assert.equal((await store.listBackups()).length, 2);
});

test('a damaged snapshot is listed as unreadable and kept on disk while the others stay listed', async (t) => {
  const { store, stateDir } = await fixture(t);
  let current = await store.load();
  current = await store.save({ revision: current.revision, servicesYaml: '- First: []\n' });
  current = await store.save({ revision: current.revision, servicesYaml: '- Second: []\n' });
  current = await store.save({ revision: current.revision, servicesYaml: '- Third: []\n' });
  const [garbled, incomplete, healthy] = await store.listBackups();
  const garbledPath = path.join(stateDir, 'backups', `${garbled.id}.json`);
  const incompletePath = path.join(stateDir, 'backups', `${incomplete.id}.json`);
  await fs.writeFile(garbledPath, '{{');
  await fs.writeFile(incompletePath, JSON.stringify({ version: 1 }));
  const listed = await store.listBackups();
  assert.deepEqual(listed.slice(0, 2), [{ id: garbled.id, unreadable: true }, { id: incomplete.id, unreadable: true }]);
  assert.deepEqual(listed.slice(2), [healthy]);
  for (const id of [garbled.id, incomplete.id]) {
    await assert.rejects(store.exportBackup(id), { code: 'INVALID_BACKUP' });
    await assert.rejects(store.restoreBackup({ revision: current.revision, backupId: id }), { code: 'INVALID_BACKUP' });
  }
  assert.equal(await fs.readFile(garbledPath, 'utf8'), '{{');
  assert.equal(await fs.readFile(incompletePath, 'utf8'), JSON.stringify({ version: 1 }));
  const restored = await store.restoreBackup({ revision: current.revision, backupId: healthy.id });
  assert.equal(restored.servicesYaml, INITIAL);
});

test('startup recovers an interrupted multi-file save from its durable journal', async (t) => {
  const { store, stateDir, configDir, options } = await fixture(t);
  const before = await store.load();
  await store.save({ revision: before.revision, servicesYaml: '- Changed: []\n', settingsYaml: 'title: Changed\n' });
  const [backup] = await store.listBackups();
  await fs.writeFile(path.join(configDir, 'settings.yaml'), before.settingsYaml);
  await fs.writeFile(path.join(stateDir, 'transaction.json'), JSON.stringify({ version: 1, backupId: backup.id }));
  const recovered = await createConfigStore(options).load();
  assert.equal(recovered.revision, before.revision);
  assert.equal(recovered.servicesYaml, before.servicesYaml);
  await assert.rejects(fs.access(path.join(stateDir, 'transaction.json')), { code: 'ENOENT' });
});

test('recovery preserves unrelated external changes and refuses to overwrite them', async (t) => {
  const { store, stateDir, configDir, options } = await fixture(t);
  const before = await store.load();
  await store.save({ revision: before.revision, settingsYaml: 'title: Intended update\n' });
  const [backup] = await store.listBackups();
  await fs.writeFile(path.join(configDir, 'settings.yaml'), 'title: External edit after crash\n');
  await fs.writeFile(path.join(stateDir, 'transaction.json'), JSON.stringify({ version: 1, backupId: backup.id }));
  await assert.rejects(createConfigStore(options).load(), { code: 'RECOVERY_REQUIRED' });
  assert.equal(await fs.readFile(path.join(configDir, 'settings.yaml'), 'utf8'), 'title: External edit after crash\n');
  assert.ok((await fs.readdir(stateDir)).includes('transaction.json'));
});

test('empty config initializes a valid editor view and accepts a first native service', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'homepage-studio-empty-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createConfigStore({ configDir: path.join(directory, 'config'), stateDir: path.join(directory, 'state') });
  let result = await store.load();
  assert.deepEqual(result.services, []);
  result = await store.mutateService({ revision: result.revision, action: 'add', name: 'First', group: 'Services', config: { href: 'http://service.example.test' } });
  assert.equal(result.services[0].name, 'First');
});

test('generated identity state over the read limit rejects before any backup or configuration commit', async (t) => {
  const { store, configDir, stateDir } = await fixture(t);
  const before = await store.load();
  const originalFiles = Object.fromEntries(await Promise.all(['services.yaml', 'widgets.yaml', 'settings.yaml', 'bookmarks.yaml'].map(async (name) => [name, await fs.readFile(path.join(configDir, name), 'utf8')])));
  const widgetsYaml = '- datetime: {}\n'.repeat(16000);
  assert.ok(Buffer.byteLength(widgetsYaml) < 2 * 1024 * 1024, 'The accepted input size is smaller than the generated state.');
  await assert.rejects(store.save({ revision: before.revision, widgetsYaml, settingsYaml: 'title: Must not be committed\n' }), { code: 'CONFIG_SIZE_LIMIT', status: 422 });
  for (const [name, expected] of Object.entries(originalFiles)) assert.equal(await fs.readFile(path.join(configDir, name), 'utf8'), expected);
  assert.equal((await store.load()).revision, before.revision);
  assert.deepEqual(await store.listBackups(), []);
  await assert.rejects(fs.access(path.join(stateDir, 'state.json')), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(stateDir, 'transaction.json')), { code: 'ENOENT' });
  const next = await store.save({ revision: before.revision, settingsYaml: 'title: Editor still usable\n' });
  assert.equal(next.settingsYaml, 'title: Editor still usable\n');
});

test('default retention keeps the newest 25 pre-save snapshots and restore stays reversible', async (t) => {
  const { store } = await fixture(t);
  let current = await store.load();
  assert.equal(current.backupRetention, 25);
  const previous = [];
  for (let i = 0; i < 30; i++) {
    previous.push(current);
    current = await store.save({ revision: current.revision, settingsYaml: `title: Revision ${i}\n` });
  }
  const backups = await store.listBackups();
  assert.equal(backups.length, 25);
  assert.deepEqual(new Set(backups.map((backup) => backup.revision)), new Set(previous.slice(-25).map((state) => state.revision)));
  const restore = backups.find((backup) => backup.revision === previous[5].revision);
  const restored = await store.restoreBackup({ revision: current.revision, backupId: restore.id });
  assert.equal(restored.settingsYaml, previous[5].settingsYaml);
  const afterRestore = await store.listBackups();
  assert.equal(afterRestore.length, 25);
  assert.ok(afterRestore.some((backup) => backup.revision === current.revision), 'The state before restore remains in history.');
});

test('retention is configurable and rejects invalid values instead of silently rounding or disabling backups', async (t) => {
  const { store, options } = await fixture(t, INITIAL, { backupRetention: 2 });
  let current = await store.load();
  for (let i = 0; i < 4; i++) current = await store.save({ revision: current.revision, settingsYaml: `title: Revision ${i}\n` });
  assert.equal((await store.listBackups()).length, 2);
  assert.equal(current.backupRetention, 2);
  for (const backupRetention of [0, -1, 1.5, NaN, Infinity, '25']) {
    assert.throws(() => createConfigStore({ ...options, backupRetention }), { code: 'INVALID_STORE_OPTIONS' });
  }
});

test('startup recovers an old journal before reducing snapshot retention', async (t) => {
  const { store, options, configDir, stateDir } = await fixture(t, INITIAL, { backupRetention: 5 });
  const before = await store.load();
  let current = await store.save({ revision: before.revision, servicesYaml: '- Partial: []\n', settingsYaml: 'title: First\n' });
  const [recoveryBackup] = await store.listBackups();
  current = await store.save({ revision: current.revision, settingsYaml: 'title: Second\n' });
  await store.save({ revision: current.revision, settingsYaml: 'title: Third\n' });
  await fs.writeFile(path.join(configDir, 'settings.yaml'), before.settingsYaml);
  await fs.writeFile(path.join(stateDir, 'transaction.json'), JSON.stringify({ version: 1, backupId: recoveryBackup.id }));
  const restarted = createConfigStore({ ...options, backupRetention: 1 });
  assert.equal((await restarted.initialize()).revision, before.revision);
  await assert.rejects(fs.access(path.join(stateDir, 'transaction.json')), { code: 'ENOENT' });
  assert.equal((await restarted.listBackups()).length, 1);
});

test('failed recovery preserves its old snapshot and all history even when the new retention cap is smaller', async (t) => {
  const { store, options, configDir, stateDir } = await fixture(t, INITIAL, { backupRetention: 5 });
  let current = await store.load();
  current = await store.save({ revision: current.revision, settingsYaml: 'title: First\n' });
  const [recoveryBackup] = await store.listBackups();
  current = await store.save({ revision: current.revision, settingsYaml: 'title: Second\n' });
  await store.save({ revision: current.revision, settingsYaml: 'title: Third\n' });
  await fs.writeFile(path.join(configDir, 'settings.yaml'), 'title: External edit\n');
  await fs.writeFile(path.join(stateDir, 'transaction.json'), JSON.stringify({ version: 1, backupId: recoveryBackup.id }));
  await assert.rejects(createConfigStore({ ...options, backupRetention: 1 }).initialize(), { code: 'RECOVERY_REQUIRED' });
  assert.equal((await fs.readdir(path.join(stateDir, 'backups'))).length, 3);
  await fs.access(path.join(stateDir, 'backups', `${recoveryBackup.id}.json`));
  await fs.access(path.join(stateDir, 'transaction.json'));
  assert.equal(await fs.readFile(path.join(configDir, 'settings.yaml'), 'utf8'), 'title: External edit\n');
});

test('retention cleanup failure reports a warning without turning a committed save into a failed request', async (t) => {
  const { store, stateDir } = await fixture(t, INITIAL, { backupRetention: 1 });
  let current = await store.load();
  current = await store.save({ revision: current.revision, settingsYaml: 'title: First\n' });
  const [old] = await store.listBackups();
  const oldPath = path.join(stateDir, 'backups', `${old.id}.json`);
  const unlink = fs.unlink;
  fs.unlink = async (file, ...args) => {
    if (file === oldPath) throw Object.assign(new Error('Injected history permission failure'), { code: 'EACCES' });
    return unlink.call(fs, file, ...args);
  };
  try {
    const saved = await store.save({ revision: current.revision, settingsYaml: 'title: Saved despite cleanup failure\n' });
    assert.notEqual(saved.revision, current.revision);
    assert.equal(saved.settingsYaml, 'title: Saved despite cleanup failure\n');
    assert.equal(saved.warnings[0]?.code, 'BACKUP_RETENTION_FAILED');
    assert.equal((await store.listBackups()).length, 2);
    await assert.rejects(store.checkReadiness(), { code: 'BACKUP_RETENTION_FAILED', status: 503 });
    await assert.rejects(fs.access(path.join(stateDir, 'transaction.json')), { code: 'ENOENT' });
  } finally { fs.unlink = unlink; }
  await store.checkReadiness();
  assert.equal((await store.listBackups()).length, 1);
  assert.deepEqual((await store.load()).warnings, []);
});

test('initialization persists all nine empty native files before reporting readiness', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'homepage-studio-readiness-empty-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createConfigStore({ configDir: path.join(directory, 'config'), stateDir: path.join(directory, 'state') });
  assert.deepEqual((await store.initialize()).services, []);
  assert.equal((await store.checkReadiness()).configuration, 'ok');
  assert.deepEqual((await fs.readdir(path.join(directory, 'config'))).sort(), ['bookmarks.yaml', 'custom.css', 'custom.js', 'docker.yaml', 'kubernetes.yaml', 'proxmox.yaml', 'services.yaml', 'settings.yaml', 'widgets.yaml']);
  await fs.unlink(path.join(directory, 'config', 'docker.yaml'));
  await assert.rejects(store.checkReadiness(), { code: 'CONFIG_NOT_INITIALIZED', status: 503 });
});

test('an injected mid-save storage failure restores the exact previous revision before pruning old history', async (t) => {
  const { store, configDir, stateDir } = await fixture(t, INITIAL, { backupRetention: 1 });
  const initial = await store.load();
  const before = await store.save({ revision: initial.revision, settingsYaml: 'title: Before injected failure\n' });
  const rename = fs.rename;
  let injected = false;
  fs.rename = async (from, to, ...args) => {
    if (!injected && to === path.join(configDir, 'settings.yaml')) {
      injected = true;
      throw Object.assign(new Error('Injected mid-transaction failure'), { code: 'EIO' });
    }
    return rename.call(fs, from, to, ...args);
  };
  try {
    await assert.rejects(store.save({ revision: before.revision, servicesYaml: '- Must roll back: []\n', settingsYaml: 'title: Must roll back\n' }), { code: 'EIO' });
  } finally { fs.rename = rename; }
  assert.equal(injected, true);
  assert.equal((await store.load()).revision, before.revision);
  await assert.rejects(fs.access(path.join(stateDir, 'transaction.json')), { code: 'ENOENT' });
  const backups = await store.listBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].revision, before.revision);
});

test('snapshot retention follows commit order through tied clocks, clock rollback and a writer restart', async (t) => {
  const { store, options } = await fixture(t, INITIAL, { backupRetention: 3 });
  const RealDate = globalThis.Date, realRandomUUID = crypto.randomUUID;
  let clock = RealDate.parse('2026-01-01T12:00:00.000Z'), sequence = 1000000;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  };
  crypto.randomUUID = () => `00000000-0000-4000-8000-${(sequence--).toString(16).padStart(12, '0')}`;
  syncBuiltinESMExports();
  const before = [];
  try {
    let current = await store.load(), active = store;
    for (let i = 0; i < 8; i++) {
      if (i === 4) { clock -= 3600000; active = createConfigStore(options); }
      before.push(current.revision);
      current = await active.mutateSettings({ revision: current.revision, config: { title: `Operation ${i}` } });
    }
    const backups = await active.listBackups();
    assert.deepEqual(backups.map((entry) => entry.revision), before.slice(-3).reverse());
    assert.equal(new Set(backups.map((entry) => entry.id)).size, 3);
    assert.ok(backups.every((entry) => entry.createdAt === new RealDate(clock).toISOString()), 'Display dates retain the real wall clock.');
    const restored = await active.restoreBackup({ revision: current.revision, backupId: backups[0].id });
    assert.equal(restored.settingsConfig.title, 'Operation 6');
  } finally {
    globalThis.Date = RealDate;
    crypto.randomUUID = realRandomUUID;
    syncBuiltinESMExports();
  }
});

test('deleting a page with its widgets removes their native entries in one save', async (t) => {
  const { store, configDir } = await fixture(t);
  let result = await store.load();
  const firewall = result.services.find((entry) => entry.name === 'pfSense');
  const firewallWidget = result.serviceWidgets.find((entry) => entry.serviceId === firewall.id);
  const portainer = result.services.find((entry) => entry.name === 'Portainer');
  const portainerWidget = result.serviceWidgets.find((entry) => entry.serviceId === portainer.id);
  const clock = result.infoWidgets.find((entry) => entry.type === 'datetime');
  const bookmark = result.bookmarks[0];
  const away = new Set([firewallWidget.id, portainerWidget.id, clock.id, bookmark.id]);
  const board = { ...result.board, pages: [...result.board.pages, { id: 'lab', name: 'Lab' }] };
  let y = 0;
  board.panels = board.panels.map((panel) => (away.has(panel.id) ? { ...panel, pageId: 'lab', rect: { x: 0, y: (y += 10) - 10, w: 8, h: 10 } } : panel));
  result = await store.saveBoard({ revision: result.revision, board });
  result = await store.deletePage({ revision: result.revision, pageId: 'lab' });
  assert.deepEqual(result.board.pages.map((page) => page.id), ['home']);
  assert.ok(result.board.panels.every((panel) => !away.has(panel.id)));
  const services = await fs.readFile(path.join(configDir, 'services.yaml'), 'utf8');
  assert.ok(!services.includes('pfSense'));
  assert.ok(!services.includes('Portainer'));
  assert.ok(services.includes('# Ben\'s dashboard'));
  assert.ok(!(await fs.readFile(path.join(configDir, 'widgets.yaml'), 'utf8')).includes('datetime'));
  assert.ok(!(await fs.readFile(path.join(configDir, 'bookmarks.yaml'), 'utf8')).includes('gethomepage'));
  assert.ok(!result.board.panels.some((panel) => panel.nativeLocator?.serviceId === portainer.id));
  const backups = await store.listBackups();
  assert.equal(backups[0].action, 'page-deleted');
  await assert.rejects(store.deletePage({ revision: result.revision, pageId: 'home' }), /at least one page|no longer exists/);
});

test('a content edit can carry the arrangement, so look, page and the edit commit together', async (t) => {
  const { store } = await fixture(t);
  let result = await store.load();
  const board = { ...result.board, pages: [...result.board.pages, { id: 'lab', name: 'Lab' }] };
  const firewall = result.services.find((entry) => entry.name === 'pfSense');
  const firewallWidget = result.serviceWidgets.find((entry) => entry.serviceId === firewall.id);
  board.panels = board.panels.map((panel) => (panel.id === firewallWidget.id ? { ...panel, look: { fill: 'solid', colour: '#336699' }, behaviour: { target: 'same' } } : panel));
  result = await store.mutateService({ revision: result.revision, action: 'update', id: firewall.id, name: 'Firewall', config: {}, board, pageId: 'lab' });
  const panel = result.board.panels.find((item) => item.id === firewallWidget.id);
  assert.deepEqual(panel.look, { fill: 'solid', colour: '#336699' });
  assert.deepEqual(panel.behaviour, { target: 'same' });
  assert.deepEqual(result.board.pages.map((page) => page.id), ['home', 'lab']);
  result = await store.mutateService({ revision: result.revision, action: 'add', group: 'Media', name: 'Jellyfin', config: { href: 'https://media.example.test' }, board: result.board, pageId: 'lab' });
  assert.equal(result.board.panels.find((item) => item.title === 'Jellyfin').pageId, 'lab');
  await assert.rejects(store.mutateService({ revision: result.revision, action: 'update', id: firewall.id, config: {}, board: { ...result.board, panels: [{ ...result.board.panels[0], look: { fill: 'neon' } }] } }), /offered choices/);
});

test('duplicating a page copies every widget on it, placed and styled like the original', async (t) => {
  const { store, configDir } = await fixture(t);
  let result = await store.load();
  const firewall = result.services.find((entry) => entry.name === 'pfSense');
  const firewallWidget = result.serviceWidgets.find((entry) => entry.serviceId === firewall.id);
  const portainerWidget = result.serviceWidgets.find((entry) => entry.serviceId !== firewall.id);
  const clock = result.infoWidgets.find((entry) => entry.type === 'datetime');
  const bookmark = result.bookmarks[0];
  const away = [firewallWidget.id, portainerWidget.id, clock.id, bookmark.id];
  const board = { ...result.board, pages: [...result.board.pages, { id: 'lab', name: 'Lab' }] };
  board.panels = board.panels.map((panel) => {
    const index = away.indexOf(panel.id);
    return index < 0 ? panel : { ...panel, pageId: 'lab', rect: { x: 0, y: index * 10, w: 8, h: 10 }, ...(panel.id === clock.id ? { look: { fill: 'tint' } } : {}) };
  });
  result = await store.saveBoard({ revision: result.revision, board });
  const before = result.board.panels.length;
  result = await store.duplicatePage({ revision: result.revision, pageId: 'lab' });
  assert.equal(result.pageId, 'lab-copy');
  assert.deepEqual(result.board.pages.map((page) => page.name), ['Home', 'Lab', 'Lab copy']);
  const copies = result.board.panels.filter((panel) => panel.pageId === 'lab-copy');
  assert.equal(copies.length, 4);
  assert.equal(result.board.panels.length, before + 4);
  assert.deepEqual(copies.find((panel) => panel.kind === 'informationWidget').look, { fill: 'tint' });
  assert.deepEqual(copies.map((panel) => panel.rect.y).sort((a, b) => a - b), [0, 10, 20, 30]);
  const services = await fs.readFile(path.join(configDir, 'services.yaml'), 'utf8');
  assert.ok(services.includes('pfSense copy'));
  assert.ok(services.includes('{{HOMEPAGE_VAR_FIREWALL_KEY}}'));
  assert.equal((services.match(/type: portainer/g) || []).length, 2);
  assert.ok((await fs.readFile(path.join(configDir, 'bookmarks.yaml'), 'utf8')).includes('Homepage copy'));
  assert.equal((await store.listBackups())[0].action, 'page-duplicated');
});

test('several widgets are duplicated or deleted together in one save', async (t) => {
  const { store, configDir } = await fixture(t);
  let result = await store.load();
  const clock = result.infoWidgets.find((entry) => entry.type === 'datetime');
  const bookmark = result.bookmarks[0];
  const board = structuredClone(result.board);
  board.panels = board.panels.map((panel) => (panel.id === clock.id ? { ...panel, look: { fill: 'tint' }, rect: { ...panel.rect, w: 5, h: 2 } } : panel));
  result = await store.saveBoard({ revision: result.revision, board });
  const before = result.board.panels.length;
  result = await store.duplicatePanels({ revision: result.revision, ids: [clock.id, bookmark.id] });
  assert.equal(result.ids.length, 2);
  assert.equal(result.board.panels.length, before + 2);
  const copies = result.board.panels.filter((panel) => result.ids.includes(panel.id));
  const clockCopy = copies.find((panel) => panel.kind === 'informationWidget');
  assert.deepEqual(clockCopy.look, { fill: 'tint' });
  assert.deepEqual([clockCopy.rect.w, clockCopy.rect.h], [5, 2]);
  const others = result.board.panels.filter((panel) => panel.id !== clockCopy.id && panel.pageId === clockCopy.pageId);
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  assert.ok(others.every((panel) => !overlaps(panel.rect, clockCopy.rect)));
  assert.equal((await fs.readFile(path.join(configDir, 'widgets.yaml'), 'utf8')).match(/datetime/g).length, 2);
  assert.ok((await fs.readFile(path.join(configDir, 'bookmarks.yaml'), 'utf8')).includes('Homepage copy'));
  assert.equal((await store.listBackups())[0].action, 'widgets-duplicated');

  result = await store.deletePanels({ revision: result.revision, ids: result.ids });
  assert.equal(result.board.panels.length, before);
  assert.equal((await fs.readFile(path.join(configDir, 'widgets.yaml'), 'utf8')).match(/datetime/g).length, 1);
  assert.ok(!(await fs.readFile(path.join(configDir, 'bookmarks.yaml'), 'utf8')).includes('Homepage copy'));
  assert.equal((await store.listBackups())[0].action, 'widgets-deleted');

  await assert.rejects(store.deletePanels({ revision: result.revision, ids: ['nope'] }), /no longer exists/);
  await assert.rejects(store.duplicatePanels({ revision: result.revision, ids: [] }), /Choose the widgets/);
  await assert.rejects(store.deletePanels({ revision: 'stale', ids: [clock.id] }), /changed|revision|reload/i);
});

test('a new deployment writes readable block YAML into its empty files, and a flow file someone wrote keeps its style', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'homepage-studio-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const configDir = path.join(directory, 'config');
  const store = createConfigStore({ configDir, stateDir: path.join(directory, 'state') });
  await store.initialize();
  let current = await store.load();
  current = await store.mutateSettings({ revision: current.revision, config: { title: 'Home', theme: 'dark' } });
  current = await store.mutateService({ revision: current.revision, action: 'add', group: ['Services'], name: 'App', config: { href: 'http://app.example.test' } });
  assert.equal(await fs.readFile(path.join(configDir, 'settings.yaml'), 'utf8'), 'title: Home\ntheme: dark\n');
  const services = await fs.readFile(path.join(configDir, 'services.yaml'), 'utf8');
  assert.match(services, /^- Services:\n {4}- App:\n {8}href: http:\/\/app\.example\.test\n/);
  current = await store.save({ revision: current.revision, settingsYaml: '{ title: Mine }\n' });
  await store.mutateSettings({ revision: current.revision, config: { theme: 'light' } });
  assert.equal(await fs.readFile(path.join(configDir, 'settings.yaml'), 'utf8'), '{ title: Mine, theme: light }\n');
});

test('a YAML error at a secret reference is reported where the reference starts in the original file', async (t) => {
  const { store } = await fixture(t);
  const current = await store.load();
  const settingsYaml = 'title: "{{HOMEPAGE_VAR_A}}" # {{HOMEPAGE_VAR_B}}\ncolor: "x"{{HOMEPAGE_VAR_C}}\n';
  await assert.rejects(store.save({ revision: current.revision, settingsYaml }), (error) => {
    assert.equal(error.code, 'INVALID_YAML');
    assert.deepEqual([error.details.errors[0].line, error.details.errors[0].column], [2, 'color: "x"'.length + 1]);
    return true;
  });
});

test('a dashboard import has room for a full image library beside nine configuration files at their limit', async (t) => {
  const { store } = await fixture(t);
  const limit = 2 * 1024 * 1024;
  let current = await store.load();
  current = await store.save({ revision: current.revision, customCss: 'x'.repeat(limit) });
  await assert.rejects(store.save({ revision: current.revision, customCss: 'x'.repeat(limit + 1) }));
  assert.ok(MAX_IMPORT_BYTES > Math.ceil(MAX_LIBRARY_BYTES / 3) * 4 + 9 * limit);
});

test('changing a widget writes the identity its service already had, so a new name keeps it', async (t) => {
  const { store, configDir, options } = await fixture(t);
  let current = await store.load();
  const service = current.services.find((entry) => entry.name === 'pfSense');
  const widget = current.serviceWidgets.find((entry) => entry.serviceId === service.id);
  assert.equal(service.config.id, undefined);
  current = await store.mutateServiceWidget({ revision: current.revision, action: 'add', serviceId: service.id, type: 'glances', config: { url: 'http://host.internal' } });
  assert.ok((await fs.readFile(path.join(configDir, 'services.yaml'), 'utf8')).includes(`id: ${service.id}`));
  const ids = current.serviceWidgets.filter((entry) => entry.serviceId === service.id).map((entry) => entry.id).sort();
  assert.equal(ids.length, 2);
  await store.mutateServiceWidget({ revision: current.revision, action: 'update', id: widget.id, config: {}, service: { name: 'Edge' } });
  const restarted = await createConfigStore(options).load();
  assert.equal(restarted.services.find((entry) => entry.name === 'Edge').id, service.id);
  assert.deepEqual(restarted.serviceWidgets.filter((entry) => entry.serviceId === service.id).map((entry) => entry.id).sort(), ids);
});

test('deleting services at several levels of one group removes exactly those', async (t) => {
  const link = (name, indent) => `${indent}- ${name}:\n${indent}    href: https://${name.toLowerCase()}.example.test\n`;
  const { store } = await fixture(t, `- Outer:\n${link('A', '    ')}    - Inner:\n${link('B', '        ')}${link('C', '        ')}${link('D', '        ')}${link('E', '    ')}`);
  const current = await store.load();
  const id = (name) => current.services.find((entry) => entry.name === name).id;
  const result = await store.deletePanels({ revision: current.revision, ids: [id('A'), id('B'), id('C')] });
  assert.deepEqual(result.services.map((entry) => entry.name).sort(), ['D', 'E']);
});

test('a duplicated service with a list of widgets and a single one gives each copy its own original look', async (t) => {
  const { store } = await fixture(t, '- Lab:\n    - Host:\n        widget:\n          type: portainer\n          url: http://p.internal\n        widgets:\n          - type: glances\n            url: http://g.internal\n          - type: pfsense\n            url: http://f.internal\n');
  let current = await store.load();
  assert.deepEqual(current.serviceWidgets.map((entry) => entry.type), ['glances', 'pfsense', 'portainer']);
  const colours = { glances: '#111111', pfsense: '#222222', portainer: '#333333' };
  const colour = (panel) => colours[panel.nativeLocator?.type];
  current = await store.saveBoard({ revision: current.revision, board: { ...current.board, panels: current.board.panels.map((panel) => (colour(panel) ? { ...panel, look: { fill: 'solid', colour: colour(panel) } } : panel)) } });
  const result = await store.duplicatePanels({ revision: current.revision, ids: current.board.panels.filter(colour).map((panel) => panel.id) });
  const copies = result.board.panels.filter((panel) => result.ids.includes(panel.id));
  assert.equal(copies.length, 3);
  for (const copy of copies) assert.equal(copy.look.colour, colour(copy), copy.nativeLocator.type);
});

test('a start puts back a file that was missing before an interrupted save, and only then writes its default', async (t) => {
  const { store, configDir, stateDir, options } = await fixture(t);
  await fs.rm(path.join(configDir, 'proxmox.yaml'));
  const current = await store.load();
  await store.save({ revision: current.revision, proxmoxYaml: 'url: https://proxmox.example.test\n', settingsYaml: 'title: After\n' });
  const [{ id }] = await store.listBackups();
  assert.equal((await store.exportBackup(id)).before['proxmox.yaml'], null);
  await fs.rm(path.join(configDir, 'proxmox.yaml'));
  await fs.writeFile(path.join(stateDir, 'transaction.json'), JSON.stringify({ version: 1, backupId: id }));
  const recovered = await createConfigStore(options).initialize();
  assert.equal(recovered.settingsYaml, current.settingsYaml);
  assert.equal(await fs.readFile(path.join(configDir, 'proxmox.yaml'), 'utf8'), '{}\n');
  await assert.rejects(fs.access(path.join(stateDir, 'transaction.json')), { code: 'ENOENT' });
});

test('listing the snapshot history reads one snapshot at a time', async (t) => {
  const { store } = await fixture(t);
  let current = await store.load();
  for (const title of ['One', 'Two', 'Three']) current = await store.save({ revision: current.revision, settingsYaml: `title: ${title}\n` });
  const open = fs.open;
  let reading = 0, most = 0, reads = 0;
  t.mock.method(fs, 'open', async (file, ...rest) => {
    if (!/backup-[^/]+\.json$/.test(String(file))) return open(file, ...rest);
    reads += 1; reading += 1; most = Math.max(most, reading);
    const handle = await open(file, ...rest);
    const close = handle.close.bind(handle);
    handle.close = () => { reading -= 1; return close(); };
    return handle;
  });
  assert.equal((await store.listBackups()).length, 3);
  assert.equal(reads, 3);
  assert.equal(most, 1);
});

test('a new widget whose name is taken says which name it got', async (t) => {
  const { store } = await fixture(t);
  const add = async (revision) => store.mutateServiceWidget({ revision, action: 'add', newService: { name: 'Plex', group: ['Media'] }, type: 'plex', config: { url: 'http://plex.example.test', key: 'k' } });
  const first = await add((await store.load()).revision);
  assert.equal(first.savedAs, undefined);
  const second = await add(first.revision);
  assert.equal(second.savedAs, 'Plex 2');
  assert.ok(second.board.panels.some((panel) => panel.title === 'Plex 2'));
});
