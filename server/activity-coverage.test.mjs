import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { requiredLevel } from './auth/access.mjs';

const read = name => fs.readFile(new URL(name, import.meta.url), 'utf8');

const WRITES_ACTIVITY = {
  '/studio/api/dashboards': ['dashboard-created', 'dashboard-duplicated', 'dashboard-renamed', 'dashboard-address-changed', 'dashboard-archived', 'dashboard-restored', 'dashboard-deleted', 'retention-changed', 'access-changed'],
  '/studio/api/platform': ['default-look-changed', 'platform-css-changed'],
  '/studio/api/trusted-certificates': ['certificate-trusted', 'certificate-removed'],
  '/studio/api/saved-items': ['saved-item-renamed', 'saved-item-deleted'],
  '/studio/api/backups': ['backup-created', 'backup-deleted', 'backup-restored'],
  '/studio/api/backups/': ['backup-downloaded'],
  '/studio/api/backups/file/': ['backup-downloaded'],
  '/studio/api/backups/upload': ['backup-uploaded'],
  '/studio/api/save': ['dashboard-files-changed'],
  '/studio/api/import': ['dashboard-imported'],
  '/studio/api/export': ['dashboard-exported'],
  '/studio/auth/admin/invite': ['user-invited'],
  '/studio/auth/admin/update': ['user-updated'],
  '/studio/auth/admin/reset': ['user-reset'],
  '/studio/auth/admin/unlink': ['identity-unlinked'],
  '/studio/auth/admin/delete': ['user-deleted'],
  '/studio/auth/admin/sessions/revoke': ['sessions-revoked'],
  '/studio/auth/admin/group': ['group-changed'],
  '/studio/auth/admin/policy': ['policy-changed'],
  '/studio/auth/admin/settings': ['settings-changed'],
  '/studio/auth/admin/grants': ['access-changed'],
};

const EXEMPT = {
  '/studio/api/restore': 'restores one of the dashboard’s own snapshots in the editor; not part of question 9, reported for Ben',
  '/studio/api/connections': 'a dashboard’s saved connections; left out by the question, reported for Ben',
  '/studio/api/connection-test': 'tries a connection and changes nothing',
  '/studio/api/ops/': 'Operations changes keep their own audit (observability/controller.mjs)',
  '/studio/api/settings': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/service': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/service-widget': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/bookmark': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/info-widget': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/page-delete': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/page-duplicate': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/widgets-delete': 'editing a dashboard in the editor, which keeps its own undo history',
  '/studio/api/widgets-duplicate': 'editing a dashboard in the editor, which keeps its own undo history',
};

const READ_ONLY = {
  'GET /studio/api/state': 'read only',
  'GET /studio/api/access': 'read only',
  'GET /studio/api/history': 'read only',
  'GET /studio/api/panel-status': 'read only',
  'GET /studio/auth/admin/overview': 'read only',
  'GET /studio/auth/admin/audit': 'read only',
};

const NOT_ADMIN_CHANGES = {
  '/studio/api/overview': 'read only: answers GET and refuses anything else',
  '/studio/api/preview/': 'read only',
  '/studio/auth/admin/': 'the prefix every administrator address shares',
  '/studio/api/images/': 'the prefix of image addresses anyone who can view reads',
  '/studio/api/my-connections': 'each person’s own saved connections, not administrator-only',
  '/studio/api/my-connections/use': 'each person’s own saved connections, not administrator-only',
};

const WRITTEN_ELSEWHERE = {
  'backup-restored': ['written at the next start, which carries out the restore the route staged', /options\.restore\?\.restored\) await auth\.audit\('backup-restored'/],
};

const methodOf = line => /'POST'|_POST\b/.test(line) ? 'POST' : /method === 'GET'|\['GET', 'HEAD'\]|_GET\b/.test(line) ? 'GET' : 'POST';

export function unlisted(sources) {
  const found = new Set(sources.flatMap(source => source.split('\n').flatMap(line => [...line.matchAll(/'(\/studio\/(?:api|auth\/admin)\/[A-Za-z0-9/_.-]*)'/g)].map(match => `${methodOf(line)} ${match[1]}`))));
  return [...found].filter(entry => {
    const [method, path] = entry.split(' ');
    if (WRITES_ACTIVITY[path] || EXEMPT[path] || NOT_ADMIN_CHANGES[path]) return false;
    if (method === 'GET' && READ_ONLY[entry]) return false;
    return requiredLevel(method, path).level === 'admin';
  }).sort();
}

const blockFrom = (lines, index) => {
  let depth = 0, end = index;
  for (; end < lines.length; end++) {
    for (const character of lines[end]) depth += character === '{' ? 1 : character === '}' ? -1 : 0;
    if (depth <= 0) break;
  }
  return lines.slice(index, end + 1).join('\n');
};

export function routeText(path, { index, routes, service }) {
  const quoted = new RegExp(`'(?:(?:GET|POST) )?${path.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}'`);
  const indexLines = index.split('\n'), serviceLines = service.split('\n');
  const admin = serviceLines.findIndex(line => /^  const admin = \{/.test(line));
  const blocks = indexLines.flatMap((line, at) => quoted.test(line) ? [blockFrom(indexLines, at)] : []);
  for (const line of routes.split('\n')) {
    const called = quoted.test(line) && line.match(/auth\.admin\.(\w+)\(/)?.[1];
    if (!called) continue;
    const at = serviceLines.findIndex((item, number) => number > admin && new RegExp(`^    async ${called}\\(`).test(item));
    if (at > admin) blocks.push(blockFrom(serviceLines, at));
  }
  return blocks.join('\n');
}

const sources = async () => [await read('./index.mjs'), await read('./auth/access.mjs'), await read('./auth/routes.mjs')];
const handlers = async () => ({ index: await read('./index.mjs'), routes: await read('./auth/routes.mjs'), service: await read('./auth/service.mjs') });
const missing = files => Object.entries(WRITES_ACTIVITY).flatMap(([path, types]) => types.filter(type => {
  const elsewhere = WRITTEN_ELSEWHERE[type];
  return !(elsewhere ? elsewhere[1].test(files.index) : routeText(path, files).includes(`'${type}'`));
}).map(type => `${path} ${type}`));

test('every administrator-only address that changes something writes an Activity entry or is on the written list of exemptions', async () => {
  assert.deepEqual(unlisted(await sources()), []);
  assert.deepEqual(missing(await handlers()), []);
  for (const [path, reason] of Object.entries({ ...EXEMPT, ...READ_ONLY, ...NOT_ADMIN_CHANGES })) assert.ok(reason, path);
});

test('the Activity check finds a new administrator address nobody listed, a change on a read-only address, and an entry written outside its route', async () => {
  const planted = [...await sources(), "if (path === '/studio/api/planted' && req.method === 'POST') return json(res, 200, {});"];
  assert.deepEqual(unlisted(planted), ['POST /studio/api/planted']);
  const onHistory = [...await sources(), "if (path === '/studio/api/history' && req.method === 'POST') return json(res, 200, await store.clearHistory());"];
  assert.deepEqual(unlisted(onHistory), ['POST /studio/api/history']);
  const files = await handlers();
  const moved = { ...files, index: files.index.replace("await record('platform-css-changed');", 'void 0;') + "\nconst elsewhere = 'platform-css-changed';\n" };
  assert.notEqual(moved.index, files.index + "\nconst elsewhere = 'platform-css-changed';\n");
  assert.deepEqual(missing(moved), ['/studio/api/platform platform-css-changed']);
  const unlinked = { ...files, service: files.service.replace("await audit('user-reset'", "await audit('user-reset-elsewhere'") + "\nconst elsewhere = 'user-reset';\n" };
  assert.deepEqual(missing(unlinked), ['/studio/auth/admin/reset user-reset']);
});
