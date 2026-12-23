// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFile, readdir, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { componentText, describeCatalog, describeSecrets } from './catalog-descriptions.mjs';

export const HOMEPAGE_VERSION = '2.7.0';
export const SOURCE_COMMIT = '2e5f10134ae3961bb936d3e7c441f9a1f4a4bf4f';
const SOURCE_BASE = `https://github.com/gethomepage/homepage/blob/${SOURCE_COMMIT}/`;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const registryTypes = text => [...text.matchAll(/^\s+([a-z0-9_]+):\s*dynamic\(/gm)].map(match => match[1]);
const sha256 = text => createHash('sha256').update(text).digest('hex');

// Inspect configuration boundaries, never arbitrary nested objects with a type.
// A Calendar integration is not a separate Sonarr service. A provider is not an
// information widget merely because its mapping has the same name.
export function inspectExamples(value, kind, knownTypes) {
  const types = new Set(knownTypes);
  const found = [];
  if (kind === 'info') {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!record(item)) continue;
      for (const [type, options] of Object.entries(item)) {
        if (types.has(type) && record(options)) found.push({ ...options, type });
      }
    }
    return found;
  }
  function visit(node) {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!record(node)) return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'widget') {
        if (record(child) && types.has(child.type)) found.push(child);
        continue; // Do not descend into integrations, mappings, or API examples.
      }
      if (key === 'widgets' && Array.isArray(child)) {
        for (const widget of child) if (record(widget) && types.has(widget.type)) found.push(widget);
        continue;
      }
      visit(child);
    }
  }
  visit(value);
  return found;
}

export function fieldType(value) {
  if (value === null || value === undefined) return null; // A blank example proves no type.
  if (Array.isArray(value)) return 'array';
  if (record(value)) return 'object';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  return 'string';
}

function label(key) {
  const labels = { url: 'Service URL', key: 'API key', username: 'Username', password: 'Password', fields: 'Values it includes', env: 'Environment ID', refreshInterval: 'Refresh interval (ms)', headers: 'Request headers', mappings: 'Value mappings', text_size: 'Text size', wan: 'WAN interface', type: 'Widget type' };
  return labels[key] || key.replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, char => char.toUpperCase());
}

function defineField(item, key, types, metadata = {}) {
  let field = item.fields.find(candidate => candidate.key === key);
  if (!field) {
    field = { key, label: label(key), type: types[0], valueTypes: [...types], exampleValue: null, sensitive: /(?:password|token|secret|api.?key|^key$)/i.test(key) };
    item.fields.push(field);
  }
  field.type = types[0];
  field.valueTypes = [...types];
  Object.assign(field, metadata);
  return field;
}

const TEXT_SIZES = [['xs', 'Extra small'], ['sm', 'Small'], ['md', 'Medium'], ['lg', 'Large'], ['xl', 'Extra large'], ['2xl', '2× large'], ['3xl', '3× large'], ['4xl', '4× large']];

// Studio's own fillers: their settings, and what the dialog says about them.
// Nothing here comes from Homepage's documentation.
export function studioFillers() {
  const item = (type, name, fields, guide, example) => ({
    type, name, docs: '', fields, defaults: {}, example, examples: [example],
    documentationStatus: 'studio', coverage: 'Made by Studio. Every setting it has is in the dialog.',
    sources: [{ path: 'homepage/src/components/studio/fillers.jsx', url: 'https://github.com/theuncleben/homepage-studio/blob/main/homepage/src/components/studio/fillers.jsx' }],
    guide: [{ type: 'p', text: guide }],
  });
  const field = (key, label, metadata = {}) => ({ key, label, type: 'string', valueTypes: ['string'], exampleValue: null, sensitive: false, ...metadata });
  const size = (fallback) => field('text_size', 'Text size', { choices: TEXT_SIZES.map(([value]) => value), defaultChoice: fallback, choiceLabels: Object.fromEntries(TEXT_SIZES) });
  return [
    item('heading', 'Heading', [field('text', 'Text', { exampleValue: 'Media' }), size('xl')],
      'A title for a row of widgets. For a title that stands on the page, without a card, set Edge to None in Look. Align in Look centres it.',
      '- heading:\n    text: Media\n    text_size: xl'),
    item('note', 'Note', [field('text', 'Text', { editor: 'multiline', exampleValue: 'Guest Wi-Fi: Garden\nhttps://wiki.example.org', description: 'Plain text. Line breaks are kept, and web addresses (https://…) become links. Nothing in it is read as HTML.' }), size('sm')],
      'Text you write yourself, such as a reminder, the guest Wi-Fi or on-call numbers. Everyone who can see the dashboard can read it, so keep passwords and keys out of it.',
      '- note:\n    text: |\n      Guest Wi-Fi: Garden\n      https://wiki.example.org'),
    item('picture', 'Picture', [
      field('image', 'Picture', { editor: 'picture', description: 'One of this dashboard’s backgrounds. Upload a new one here.' }),
      field('fit', 'Fit', { choices: ['fill', 'fit'], defaultChoice: 'fill', choiceLabels: { fill: 'Fill the card', fit: 'Show it whole' } }),
      field('alt', 'Description', { description: 'What the picture shows, for screen readers. Leave empty for a decorative picture.' }),
    ], 'One picture, from the same library as card and page backgrounds. Removing it from the library asks first while this widget uses it.',
      '- picture:\n    image: /studio/api/images/0123456789abcdef01234567\n    fit: fill'),
    item('spacer', 'Spacer', [],
      'Holds space so the widgets around it stay where you put them. It is only visible while editing. Use Show on to keep it in one layout, such as Desktop.',
      '- spacer: {}'),
  ];
}

// Only literal documented field lists are collected. Multiple or qualified
// lists keep their contexts; they are never flattened into a universal enum.
export function documentedFields(markdown) {
  const result = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = /Allowed fields[^:\n]*:\s*`(\[[^`]+\])`/i.exec(line);
    if (!match) continue;
    let choices;
    try { choices = JSON.parse(match[1]); } catch { continue; }
    if (!Array.isArray(choices) || !choices.every(choice => typeof choice === 'string')) continue;
    result.push({ context: line.trim(), choices, unconditional: /^\s*Allowed fields(?: \((?:max \d+|limited to a max of \d+|up to \d+)\))?:/i.test(line), maxItems: /Allowed fields \((?:max|limited to a max of|up to) (\d+)\):/i.exec(line)?.[1] });
  }
  return result;
}

// The names a widget's `fields` option can match, read from the values its
// component draws: a Block's field, else its label (services/widget/
// container.jsx). A Block without a value is only the loading placeholder.
// Returns null when a name is made at run time, so the source can't list them.
export function drawnFields(text, folder) {
  const names = new Set();
  for (const [, block] of text.matchAll(/<Block\b([\s\S]*?)\/>/g)) {
    if (!/\svalue=/.test(block)) continue;
    const name = (/\sfield=("[^"]+"|\{[^}]*\})/.exec(block) || /\slabel=("[^"]+"|\{[^}]*\})/.exec(block))?.[1];
    if (!name) continue; // A message, such as "No data".
    const literals = /\bt\(|`/.test(name) ? [] : [...name.matchAll(/"(\w+\.[\w.]+)"/g)].map(match => match[1]);
    if (!literals.length) return null;
    for (const literal of literals) names.add(literal.startsWith(`${folder}.`) ? literal.slice(folder.length + 1) : literal);
  }
  return [...names];
}

// Widgets that show different values per mode or version, whose pages name the
// modes in ways documentedFields can't read. Checked against their components.
const REVIEWED_FIELD_MODES = {
  fileflows: [
    { context: 'Version 1 (default)', choices: ['queue', 'processing', 'processed', 'time'] },
    { context: 'Version 2 (version: 2)', choices: ['queue', 'processing', 'processed', 'failed'] },
  ],
  healthchecks: [
    { context: 'Single check (uuid set)', choices: ['status', 'last_ping'] },
    { context: 'All checks (uuid omitted)', choices: ['up', 'down'] },
  ],
  lubelogger: [
    { context: 'All vehicles (vehicleID omitted)', choices: ['vehicles', 'serviceRecords', 'reminders'] },
    { context: 'Single vehicle (vehicleID set)', choices: ['vehicle', 'serviceRecords', 'reminders', 'nextReminder'] },
  ],
};

// Setup guidance for the widget dialog and the widget reference: a page's
// prose, lists, tables, notes and shell commands, as plain blocks. YAML
// examples are left out (the dialog's fields and Advanced YAML cover them),
// as are images and, when the field picker lists them, "Allowed fields".
// Inline Markdown (`code`, **bold**, [links]) stays in the text; links are
// made absolute against the documentation site.
export function guideBlocks(markdown, folderUrl, { dropAllowedFields = false } = {}) {
  const lines = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split(/\r?\n/);
  const absolute = text => text.replace(/\]\((?!https?:|#)([^)\s]+)\)/g, (_, href) => `](${new URL(href.replace(/\.md(?=#|$)/, '/').replace(/(^|\/)index\/$/, '$1'), folderUrl).href})`);
  // Homepage's four-value limit is left out: Studio cards show every chosen value.
  const withoutFieldLimit = text => text
    .replace(/If more than (?:4|four) fields are provided, only the first 4 are displayed\./g, '')
    .replace(/Only 4 fields can be shown at a time, with the default being/g, 'The default is')
    .replace(/ and a maximum of 4 fields can be displayed/g, '')
    .replace(/At most four metrics are shown per widget\./g, '')
    .replace(/Up to a maximum of four custom states/g, 'Custom states')
    .replace(/4 spools are displayed by default\. If more than 4 spools are configured in spoolman you can use the spoolIds configuration option to control which are displayed\./g, 'You can use the spoolIds configuration option to control which spools are displayed.')
    .replace(/The widget defaults to the first four above\./g, 'The widget defaults to `download`, `nondownload`, `read` and `unread`.')
    .replace(/(:\*\*)? \(max 4\)(:?)/g, (_, boldColon, colon) => boldColon || colon);
  const clean = text => absolute(withoutFieldLimit(text).replace(/<br\s*\/?>/gi, ' ').replace(/<img\b[^>]*>/gi, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\s+/g, ' ').trim());
  const blocks = [];
  const parse = (source, into) => {
    let index = 0;
    let paragraph = [];
    const flush = () => {
      const text = clean(paragraph.join(' '));
      paragraph = [];
      if (text && !(dropAllowedFields && /^Allowed fields/i.test(text))) into.push({ type: 'p', text });
    };
    while (index < source.length) {
      const line = source[index];
      const fence = /^\s*```\s*([\w-]*)/.exec(line);
      if (fence) {
        flush();
        const body = [];
        index += 1;
        while (index < source.length && !/^\s*```/.test(source[index])) body.push(source[index++]);
        index += 1;
        if (/^ya?ml$/i.test(fence[1])) {
          // "For version 2:" introduces an example that isn't shown.
          if (into.at(-1)?.type === 'p' && into.at(-1).text.endsWith(':')) into.pop();
          continue;
        }
        const code = body.join('\n').trim();
        if (code) into.push({ type: 'code', text: code });
        continue;
      }
      const note = /^!!!\s+(\w+)/.exec(line);
      if (note) {
        flush();
        const body = [];
        index += 1;
        while (index < source.length && (/^\s{4}/.test(source[index]) || !source[index].trim())) body.push(source[index++].replace(/^ {4}/, ''));
        const children = [];
        parse(body, children);
        if (children.length) into.push({ type: 'note', tone: note[1].toLowerCase() === 'warning' ? 'warning' : 'note', blocks: children });
        continue;
      }
      const heading = /^(#{1,6})\s+(.+)$/.exec(line);
      if (heading) { flush(); into.push({ type: 'heading', text: clean(heading[2]) }); index += 1; continue; }
      if (/^\s*\|/.test(line)) {
        flush();
        const rows = [];
        while (index < source.length && /^\s*\|/.test(source[index])) {
          const cells = source[index++].trim().replace(/^\||\|$/g, '').split('|').map(cell => clean(cell));
          if (!cells.every(cell => /^:?-+:?$/.test(cell))) rows.push(cells);
        }
        if (rows.length) into.push({ type: 'table', rows });
        continue;
      }
      const item = /^(\s*)(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
      if (item && !item[1]) {
        flush();
        const ordered = /^\d+\./.test(line.trim());
        const items = [];
        while (index < source.length) {
          const current = /^(?:[-*]|\d+\.)\s+(.*)$/.exec(source[index]);
          if (current) { items.push(current[1]); index += 1; continue; }
          if (/^\s+\S/.test(source[index]) && items.length) { items[items.length - 1] += ' ' + source[index].trim().replace(/^(?:[-*]|\d+\.)\s+/, ''); index += 1; continue; }
          break;
        }
        const kept = items.map(clean).filter(text => text && !(dropAllowedFields && /^Allowed fields/i.test(text)));
        if (kept.length) into.push({ type: ordered ? 'ol' : 'ul', items: kept });
        continue;
      }
      if (!line.trim()) { flush(); index += 1; continue; }
      if (/^\s*<img\b[^>]*>\s*$/i.test(line) || /^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(line)) { index += 1; continue; }
      paragraph.push(line.trim());
      index += 1;
    }
    flush();
  };
  parse(lines, blocks);
  // A heading left with nothing under it (its examples were removed) goes too.
  return blocks.filter((block, position) => block.type !== 'heading' || (blocks[position + 1] && blocks[position + 1].type !== 'heading'));
}

function applyReviewedCorrections(byType) {
  const set = (kind, type, key, types, metadata = {}) => {
    const item = byType[kind].get(type);
    if (item) defineField(item, key, types, { source: item.docs, ...metadata });
  };
  const note = (kind, type, message) => {
    const item = byType[kind].get(type);
    if (item) item.setupNotes = [...(item.setupNotes || []), message];
  };

  for (const kind of ['service', 'info']) {
    set(kind, 'customapi', 'headers', ['object']);
    set(kind, 'customapi', 'requestBody', ['string', 'object']);
  }
  // The service widget's code knows these three; block is its default. The
  // information widget has no display setting.
  set('service', 'customapi', 'display', ['string'], {
    choices: ['block', 'list', 'dynamic-list'],
    defaultChoice: 'block',
    choiceLabels: { block: 'Block', list: 'List', 'dynamic-list': 'Dynamic list' },
    description: 'Dynamic list shows one row per item of an array in the answer; its mappings are then an object (items, name, label), not a list.',
  });
  set('service', 'calendar', 'integrations', ['array'], { description: 'A list of Calendar integrations. Omit this property or use an empty list when none are configured.' });
  note('service', 'homeassistant', 'Defining fields disables custom states/templates. Omit fields to use custom.');
  note('info', 'longhorn', 'Connection URL and optional username/password belong in settings.yaml under providers.longhorn, not in this widget.');
  note('info', 'stocks', 'Configure the provider API key in settings.yaml under providers.finnhub. The widget contains the watchlist and display settings.');

  set('service', 'ntfy', 'key', ['string'], { label: 'Access token', sensitive: true, description: 'Optional Bearer token for a private topic. Omit for public topics or Basic authentication.' });
  set('service', 'ntfy', 'username', ['string'], { description: 'Optional Basic authentication username; use together with password.' });
  set('service', 'ntfy', 'password', ['string'], { description: 'Optional Basic authentication password; use together with username.' });
  set('service', 'qnap', 'volume', ['string'], { description: 'Optional QNAP volume name to show through the volumeUsage field; poolUsage otherwise aggregates volumes.' });
  set('info', 'datetime', 'locale', ['string'], { exampleValue: 'en-GB', description: 'Leave empty to follow the dashboard’s language. A language tag such as en-GB or de writes this clock in that language’s style.' });
  // Text size is a choice of the sizes the widget's code knows (its docs leave
  // out lg, the default). Format gets the Date & Time editor: what the time
  // and the date show, with a live example; other Intl options stay in YAML.
  const sizes = TEXT_SIZES;
  set('info', 'datetime', 'text_size', ['string'], { label: 'Text size', choices: sizes.map(([value]) => value), defaultChoice: 'lg', choiceLabels: Object.fromEntries(sizes) });
  set('info', 'datetime', 'format', ['object'], { label: 'Shows', editor: 'dateTimeFormat', description: 'What the clock writes. More Intl.DateTimeFormat options, such as hour or weekday on their own, can be set in YAML.' });
  set('info', 'glances', 'disk', ['string', 'array'], { description: 'One mount path or a list of mount paths reported by Glances.' });
  set('info', 'resources', 'network', ['boolean', 'string'], { description: 'false disables network; true uses the default interface; a string selects an interface. A named host interface requires the documented read-only /sys mount.' });
  for (const key of ['username', 'password']) set('service', 'rutorrent', key, ['string', 'boolean'], { description: 'Use a credential string, omit when unnecessary, or use the native boolean false to disable it. Boolean true is not a credential.' });
  set('service', 'peanut', 'key', ['string'], { label: 'UPS name', sensitive: false, description: 'The UPS name, not an API credential. The documented default is ups.' });
  // Widgets that speak to more than one release of their app. Homepage
  // can't tell which release it is talking to, so the version field is a
  // choice between the documented releases. Labels follow each widget's
  // documentation; the first choice is the native default, used when the
  // field is left out. Checked against the widgets' own code in the fork.
  const versions = (kinds, type, app, choices, extra = '', lead = `Which ${app} you run, so the widget uses the matching API`) => {
    for (const kind of kinds) {
      const item = byType[kind].get(type);
      if (!item) continue;
      set(kind, type, 'version', ['number'], {
        label: `${app} version`,
        choices: choices.map(([value]) => value),
        defaultChoice: choices[0][0],
        choiceLabels: Object.fromEntries(choices.map(([value, text]) => [String(value), text])),
        description: `${lead}. Homepage can't detect it.${extra ? ' ' + extra : ''}`,
      });
    }
  };
  versions(['service'], 'authentik', 'Authentik', [[1, 'Before 2025.8.0'], [2, '2025.8.0 or later']], 'Version 2 also shows authorizations.');
  versions(['service'], 'beszel', 'Beszel', [[1, 'Before 0.9.0'], [2, '0.9.0 or later']]);
  versions(['service'], 'fileflows', 'FileFlows', [[1, 'Before 26.10'], [2, '26.10 or later']], 'Version 2 reads the Fenrus Dashboard Endpoint, which must be turned on in FileFlows; use the token it shows as the key. It shows Failed instead of Time.');
  versions(['service', 'info'], 'glances', 'Glances', [[3, 'Glances 3'], [4, 'Glances 4 or later']]);
  versions(['service'], 'gluetun', 'Gluetun', [[1, 'Before 3.40.1'], [2, '3.40.1 or later']]);
  versions(['service'], 'grafana', 'Grafana', [[1, '10.4 or earlier'], [2, 'Later than 10.4']]);
  versions(['service'], 'immich', 'Immich', [[1, 'Before 1.118'], [2, '1.118 or later']]);
  versions(['service'], 'jellyfin', 'Jellyfin', [[1, 'Before 10.12'], [2, '10.12 or later']]);
  versions(['service'], 'komga', 'Komga API', [[1, 'Before v2'], [2, 'v2 or later']], '', 'Which Komga API version your server offers, so the widget uses the matching API');
  versions(['service'], 'mealie', 'Mealie', [[1, 'Mealie 1'], [2, 'Later than 1']]);
  versions(['service'], 'netalertx', 'NetAlertX', [[1, 'Before 26.1.17'], [2, 'After 26.1.17']], 'With version 2, the address is the NetAlertX backend port.');
  versions(['service'], 'pfsense', 'pfSense REST API', [[1, 'API v1'], [2, 'API v2']], 'Version 1 uses an API token and version 2 an API key; see the setup guide.', 'Which version of the pfSense REST API package you run, so the widget uses the matching API');
  versions(['service'], 'pihole', 'Pi-hole', [[5, 'Pi-hole 5'], [6, 'Pi-hole 6 or later']], 'With Pi-hole 6 the key can be your password or an app password.');
  versions(['service'], 'pulse', 'Pulse', [[1, 'Before Pulse 6'], [2, 'Pulse 6']]);
  versions(['service'], 'speedtest', 'Speedtest Tracker', [[1, 'Before 1.2.1'], [2, '1.2.1 or later']], 'These are alexjustesen/speedtest-tracker releases. henrywhitaker3/Speedtest-Tracker (1.12.0 or earlier) works only with version 1. Version 2 needs an API key.');
  versions(['service'], 'truenas', 'TrueNAS API', [[1, 'REST API'], [2, 'WebSocket API']], 'Homepage’s documentation lists version 1 for TrueNAS before 26.04 and version 2 for TrueNAS after 25.04.', 'Which of TrueNAS’s APIs the widget uses');
  versions(['service'], 'vikunja', 'Vikunja', [[1, 'Before 1.0.0-rc4'], [2, '1.0.0-rc4 or later']]);
  versions(['service'], 'wgeasy', 'wg-easy', [[1, 'Before 15'], [2, '15 or later']]);
  note('service', 'komga', 'Username plus password takes precedence over key. Clear both when choosing API-key authentication.');
  // These documented credentials have deliberately blank examples, which do
  // not prove a type. Their pinned native proxies confirm string credentials.
  set('service', 'photoprism', 'key', ['string'], { label: 'App password', sensitive: true, description: 'PhotoPrism app password. Omit username and password when using this authentication method.' });
  note('service', 'photoprism', 'Username plus password takes precedence over key. Clear both when choosing an app password.');
  set('service', 'gamedig', 'gameToken', ['string'], { label: 'Game token', sensitive: true, description: 'Optional GameDig token for server types that require one. Leave unset for other games.' });

  // Reviewed native lists whose prose, emphasis or malformed example syntax
  // cannot safely be treated as a generic documentation schema. Keep the
  // original documented order and leave native defaults absent.
  const reviewedFieldLists = {
    arcane: ['running', 'stopped', 'total', 'images', 'images_used', 'images_unused', 'image_updates'],
    backrest: ['num_success_latest', 'num_failure_latest', 'num_success_30', 'num_plans', 'num_failure_30', 'bytes_added_30'],
    dockhand: ['running', 'stopped', 'paused', 'total', 'cpu', 'memory', 'images', 'volumes', 'events_today', 'pending_updates', 'stacks'],
    emby: ['movies', 'series', 'episodes', 'songs'],
    evcc: ['pv_power', 'grid_power', 'home_power', 'charge_power'],
    suwayomi: ['download', 'nondownload', 'read', 'unread', 'downloadedread', 'downloadedunread', 'nondownloadedread', 'nondownloadedunread'],
    unraid: ['cpu', 'memoryPercent', 'memoryAvailable', 'memoryUsed', 'notifications', 'arrayFree', 'arrayUsedSpace', 'arrayUsedPercent', 'status', 'pool1UsedSpace', 'pool1FreeSpace', 'pool1UsedPercent', 'pool2UsedSpace', 'pool2FreeSpace', 'pool2UsedPercent', 'pool3UsedSpace', 'pool3FreeSpace', 'pool3UsedPercent', 'pool4UsedSpace', 'pool4FreeSpace', 'pool4UsedPercent'],
  };
  for (const [type, choices] of Object.entries(reviewedFieldLists)) {
    set('service', type, 'fields', ['array'], {
      choices,
      exampleValue: null,
      description: 'Optional ordered list of visible native fields. Leave unset for the native default.',
      ...(type === 'evcc' ? { source: `${SOURCE_BASE}src/widgets/evcc/component.jsx` } : {}),
    });
  }
  note('service', 'emby', 'The fields selection controls count blocks, which require enableBlocks: true. Now Playing remains independently configurable.');
  note('service', 'unraid', 'Each selected pool field also needs its corresponding pool name, such as pool1 for pool1UsedSpace.');
  set('service', 'portainer', 'fields', ['array'], {
    exampleValue: null,
    description: 'Optional ordered list for the selected native environment mode. Docker and Kubernetes use different fields; leave unset for the mode default.',
    optionGroups: [
      { context: 'Docker mode (kubernetes omitted or false)', choices: ['running', 'stopped', 'total'] },
      { context: 'Kubernetes mode (kubernetes: true)', choices: ['applications', 'services', 'namespaces'] },
    ],
  });
  note('info', 'resources', 'CPU and memory describe container usage. Disks must be mounted into the Homepage container. Glances provides separate host/remote statistics.');
  note('info', 'openmeteo', 'Without a latitude and longitude, the card says “Click to allow” and, once clicked, uses the location of the browser viewing it. That works only over HTTPS or on localhost; a VPN or private network alone is not enough. Enter both to show one place for everyone.');
  // These pages introduce each list in preceding prose rather than in its
  // "Allowed fields" line. Retain the documented context explicitly.
  for (const [type, contexts] of [
    ['azuredevops', ['Pipelines', 'Pull requests']],
    ['beszel', ['All systems (systemId omitted)', 'Single system (systemId set)']],
    ['komodo', ['Containers (default)', 'Stacks (showStacks: true)', 'Summary (showSummary: true)']],
    ['openmediavault', ['Services (services.getStatus)', 'S.M.A.R.T. (smart.getListBg)', 'Downloads (downloader.getDownloadList)']],
    ['tracearr', ['Summary view (view: summary or both)']],
    ['uptimerobot', ['Monitor-Specific API Key', 'Read-Only API Key']],
  ]) {
    const groups = byType.service.get(type)?.fields.find(field => field.key === 'fields')?.optionGroups;
    if (groups?.length === contexts.length) groups.forEach((group, index) => { group.context = contexts[index]; });
  }
}

export async function buildCatalog(sourceDirectory) {
  const source = resolve(sourceDirectory);
  const packageJson = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  if (packageJson.version !== HOMEPAGE_VERSION) throw new Error(`Catalog input must be the verified Homepage v${HOMEPAGE_VERSION} source tree.`);
  const serviceRegistry = await readFile(join(source, 'src/widgets/components.js'), 'utf8');
  const infoRegistry = await readFile(join(source, 'src/components/widgets/widget.jsx'), 'utf8');
  const registry = { service: registryTypes(serviceRegistry), info: registryTypes(infoRegistry) };
  const byType = { service: new Map(), info: new Map() };
  const warnings = [];
  const docRecords = [];

  for (const [kind, folder] of [['service', 'services'], ['info', 'info']]) {
    for (const filename of (await readdir(join(source, 'docs/widgets', folder))).filter(name => name.endsWith('.md') && name !== 'index.md').sort()) {
      const path = `docs/widgets/${folder}/${filename}`;
      const markdown = await readFile(join(source, path), 'utf8');
      const title = /^title:\s*(.+)$/m.exec(markdown)?.[1]?.replace(/^['"]|['"]$/g, '') || filename.replace('.md', '');
      const docs = `https://gethomepage.dev/widgets/${folder}/${filename.replace('.md', '')}/`;
      const sourceRecord = { path, url: `${SOURCE_BASE}${path}`, sha256: sha256(markdown) };
      const typesInPage = new Set();
      let blockIndex = 0;
      for (const block of markdown.matchAll(/```ya?ml\s*\n([\s\S]*?)```/g)) {
        blockIndex += 1;
        let parsed;
        // Parse quoted native templates as-is. Replacing {{...}} corrupts valid
        // Home Assistant expressions and is unnecessary for this pinned corpus.
        try { parsed = parse(block[1], { maxAliasCount: 20 }); }
        catch { warnings.push({ path, block: blockIndex, reason: 'Incomplete or invalid YAML example; preserved in native documentation, not treated as a schema.' }); continue; }
        for (const widget of inspectExamples(parsed, kind, registry[kind])) {
          typesInPage.add(widget.type);
          let item = byType[kind].get(widget.type);
          if (!item) {
            item = { type: widget.type, name: title, docs, fields: [], defaults: kind === 'service' ? { type: widget.type } : {}, example: block[1].trim(), examples: [], documentationStatus: 'documented-example', sources: [], coverage: 'Configuration aids from native examples and explicitly reviewed documentation. This is not a complete validation schema; additional native options remain available through advanced YAML/JSON.' };
            byType[kind].set(widget.type, item);
          }
          if (!item.sources.some(entry => entry.path === path)) item.sources.push(sourceRecord);
          if (!item.examples.includes(block[1].trim())) item.examples.push(block[1].trim());
          for (const [key, value] of Object.entries(widget)) {
            if (key === 'type') continue;
            const type = fieldType(value);
            if (type === null) continue;
            const known = item.fields.find(field => field.key === key);
            if (known) { if (!known.valueTypes.includes(type)) known.valueTypes.push(type); continue; }
            defineField(item, key, [type], { exampleValue: value, source: docs });
          }
        }
      }
      docRecords.push({ kind, folder, markdown, docs, types: [...typesInPage] });
    }
  }

  for (const doc of docRecords) {
    if (doc.kind !== 'service' || doc.types.length !== 1) continue;
    const options = REVIEWED_FIELD_MODES[doc.types[0]] || documentedFields(doc.markdown);
    if (!options.length) continue;
    const item = byType.service.get(doc.types[0]);
    const field = defineField(item, 'fields', ['array'], { exampleValue: null, source: doc.docs, description: 'Optional ordered list of visible native fields. Leave unset for the native default.' });
    if (options.length === 1 && options[0].unconditional) {
      // Homepage's "up to 4" is not recorded: Studio cards show every chosen
      // value (owner request, 4 Nov 2026).
      field.choices = options[0].choices;
    } else {
      field.optionGroups = options.map(({ context, choices }) => ({ context, choices }));
      field.description = 'Allowed fields depend on the native mode or version. Review the contextual lists in the documentation; keep their order. Leave unset for the native default.';
    }
  }
  applyReviewedCorrections(byType);
  // Homepage's pages can list a value the widget never draws, or leave one out.
  for (const item of byType.service.values()) {
    const field = item.fields.find(entry => entry.key === 'fields');
    const path = new RegExp(`^\\s+${item.type}: dynamic\\(\\(\\) => import\\("([^"]+)"`, 'm').exec(serviceRegistry)?.[1];
    if (!field?.choices || !path) continue;
    const drawn = drawnFields(await componentText(source, path), path.split('/')[1]);
    if (drawn) field.choices = [...field.choices.filter(choice => drawn.includes(choice)), ...drawn.filter(name => !field.choices.includes(name))];
  }
  for (const doc of docRecords) {
    for (const type of doc.types) {
      const item = byType[doc.kind].get(type);
      if (!item || item.guide) continue;
      const guide = guideBlocks(doc.markdown, `https://gethomepage.dev/widgets/${doc.folder}/`, { dropAllowedFields: Boolean(item.fields.find(field => field.key === 'fields')?.choices) });
      if (guide.length) item.guide = guide;
    }
  }

  for (const kind of ['service', 'info']) {
    for (const type of registry[kind]) {
      if (byType[kind].has(type)) continue;
      byType[kind].set(type, { type, name: label(type), docs: `https://gethomepage.dev/widgets/${kind === 'service' ? 'services' : 'info'}/`, fields: [], defaults: kind === 'service' ? { type } : {}, example: kind === 'service' ? `widget:\n  type: ${type}` : `- ${type}: {}`, documentationStatus: 'registry-only', coverage: 'Registered native implementation without a complete dedicated documentation example in this pinned corpus. Advanced native configuration is required; integration behavior has not been live-tested.', sources: [{ path: kind === 'service' ? 'src/widgets/components.js' : 'src/components/widgets/widget.jsx', url: `${SOURCE_BASE}${kind === 'service' ? 'src/widgets/components.js' : 'src/components/widgets/widget.jsx'}`, sha256: sha256(kind === 'service' ? serviceRegistry : infoRegistry) }] });
    }
  }
  const weather = byType.info.get('weatherapi');
  if (weather) { weather.name = 'WeatherAPI'; weather.documentationStatus = 'registered-undocumented'; weather.setupNotes = ['A distinct native implementation exists in the source, but the pinned documentation has no dedicated WeatherAPI configuration page. Use advanced configuration with source review; this entry is not evidence of live-tested support.']; }

  // Studio's own information widgets (U6, owner feedback T8 on 65f724c):
  // fillers where Homepage has nothing. Studio draws them
  // (homepage/src/components/studio/fillers.jsx); Homepage doesn't know them.
  for (const item of studioFillers()) byType.info.set(item.type, item);

  // Product names as their makers write them (upstream page titles vary).
  const NAMES = { adguard: 'AdGuard Home', pihole: 'Pi-hole', truenas: 'TrueNAS', opnsense: 'OPNsense', gitlab: 'GitLab', mikrotik: 'MikroTik', seerr: 'Seerr', unifi: 'UniFi Controller', unifi_console: 'UniFi Controller', healthchecks: 'Healthchecks', weatherapi: 'WeatherAPI', openwrt: 'OpenWrt', nzbget: 'NZBGet', calibreweb: 'Calibre-Web', coinmarketcap: 'CoinMarketCap', crowdsec: 'CrowdSec', pyload: 'pyLoad' };
  for (const kind of ['service', 'info']) for (const [type, name] of Object.entries(NAMES)) if (byType[kind].has(type)) byType[kind].get(type).name = name;
  await describeCatalog(source, byType, serviceRegistry);
  describeSecrets(byType);

  return {
    homepageVersion: HOMEPAGE_VERSION,
    sourceCommit: SOURCE_COMMIT,
    generatedFrom: 'Verified pinned Homepage registries, structurally scoped examples, and reviewed native documentation corrections',
    schemaNotice: 'Catalog presence and documented configuration are not runtime integration tests. Example literals are not defaults. Guided metadata is incomplete; advanced native YAML/JSON remains available.',
    generationWarnings: warnings,
    service: [...byType.service.values()].sort((a, b) => a.name.localeCompare(b.name)),
    info: [...byType.info.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export async function writeCatalog(sourceDirectory, destinationDirectory = process.cwd()) {
  const source = resolve(sourceDirectory);
  const destination = resolve(destinationDirectory);
  const catalog = await buildCatalog(source);
  await mkdir(join(destination, 'public'), { recursive: true });
  await writeFile(join(destination, 'public/catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  await mkdir(join(destination, 'third-party'), { recursive: true });
  await copyFile(join(source, 'LICENSE'), join(destination, 'third-party/homepage-LICENSE'));
  // Do not overwrite the product's derived-image/source-availability notice.
  await writeFile(join(destination, 'third-party/catalog-NOTICE.txt'), `Catalog documentation examples derive from gethomepage/homepage v${HOMEPAGE_VERSION}, pinned commit ${SOURCE_COMMIT}. These upstream examples retain Homepage's GPL-3.0 license; see homepage-LICENSE. Studio's generator and reviewed metadata use AGPL-3.0-or-later. No source or license for the derived renderer is replaced by this generated catalog notice.\n`);
  return catalog;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = await writeCatalog(process.argv[2] || 'homepage', process.argv[3] || process.cwd());
  console.log(JSON.stringify({ serviceWidgets: catalog.service.length, informationWidgets: catalog.info.length, examplesSkipped: catalog.generationWarnings.length, registeredWithoutCompleteExamples: [...catalog.service, ...catalog.info].filter(widget => widget.documentationStatus !== 'documented-example').map(widget => widget.type) }, null, 2));
}
