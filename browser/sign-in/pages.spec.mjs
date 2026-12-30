import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

const shell = name => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Studio</title>
<link rel="stylesheet" href="/studio/auth/assets/app.css"><script src="/studio/auth/assets/app.js" defer></script><script src="/studio/auth/assets/ops.js" defer></script></head>
<body data-page="${name}" data-deployment-name="Studio"><main id="app" class="auth-main"></main></body></html>`;

class Refused { constructor(status, code, error) { Object.assign(this, { status, body: { code, error } }); } }
const STEP_UP = new Refused(401, 'REAUTH_REQUIRED', 'Confirm it’s you to continue.');
const BROKEN = new Refused(503, 'UNAVAILABLE', 'Studio is busy.');
const CONFLICT = new Refused(409, 'DASHBOARD_REVISION_CONFLICT', 'The dashboard list changed.');

const person = (id, more = {}) => ({ id, username: id, displayName: id, role: 'member', manualRole: 'member', source: 'local', status: 'active', groupIds: [], oidcGroups: [], effectiveGroups: [], sessionCount: 1, createdAt: 1, factors: { password: true, totp: true, passkeys: [], backupCodesLeft: 10 }, ...more });
const admins = () => ({ users: [person('robin', { role: 'admin', manualRole: 'admin' }), person('sam', { sessionCount: 2 })], groups: [], policies: [{ id: 'default', name: 'Default', idleMinutes: 60, absoluteMinutes: null, persistent: true, stepUpMinutes: 15, maxSessions: null }], settings: { localSignIn: true, emailCode: false, deploymentName: '', oidc: { adminGroups: [], allowedGroups: [], autoCreate: false } }, grants: {}, dashboards: [], oidc: null, deploymentNameDefault: 'Studio', email: true, keyConfigured: true, currentUserId: 'robin', canDisableLocal: false });
const overview = (more = {}) => ({ authEnabled: true, mainNeedsAddress: false, revision: 'r1', archiveRetention: 30, suggestedSlug: 'dashboard', operations: false, landingId: null, user: { username: 'robin', displayName: 'Robin', role: 'admin', defaultDashboardId: null }, dashboards: [], ...more });
const dashboard = (id, more = {}) => ({ id, name: id, slug: id, path: '/' + id, archived: false, level: 'admin', audience: { groups: [], people: [] }, ...more });
const account = (more = {}) => ({ user: person('robin', { defaultDashboardId: null }), policy: admins().policies[0], sessions: [], fresh: true, oidc: null, email: true, localSignIn: true, pendingLink: null, ...more });

const OTHER_DEVICE = { id: 's2', current: false, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0', method: 'local', ip: '192.0.2.7', createdAt: 1, lastSeenAt: 1 };

async function open(page, path, name, answers) {
  const known = {
    'GET /studio/api/overview': () => overview(), 'GET /studio/auth/state': { user: { username: 'robin', displayName: 'Robin', role: 'admin' } },
    'GET /studio/auth/account': () => account(), 'GET /studio/auth/dashboards': { dashboards: [{ id: 'one', name: 'One' }] }, 'GET /studio/auth/account/preferences': { preferences: {}, languages: ['de', 'fr'] }, 'GET /studio/auth/account/saved': { items: [] },
    'GET /studio/auth/admin/overview': () => admins(), ...answers };
  await page.route(url => url.pathname.startsWith('/studio/') && !url.pathname.startsWith('/studio/auth/assets/'), async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: shell(name) });
    const answer = known[`${request.method()} ${pathname}`];
    const value = typeof answer === 'function' ? await answer(request.headers()['content-type'] === 'application/gzip' ? null : request.postDataJSON(), request) : answer ?? new Refused(404, 'NOT_FOUND', 'Not found.');
    return route.fulfill({ status: value instanceof Refused ? value.status : 200, contentType: 'application/json', body: JSON.stringify(value instanceof Refused ? value.body : value) });
  });
  await page.goto(path);
}
const operations = () => ({
  'GET /studio/api/overview': overview({ operations: true, dashboards: [dashboard('one')] }),
  'GET /studio/api/ops/access': { admin: true, monitoring: true, logs: true, dashboards: [{ id: 'one', name: 'one' }] },
  'GET /studio/api/ops/config': BROKEN, 'GET /studio/api/ops/monitors': { monitors: [] }, 'GET /studio/api/ops/views': { views: [] },
  'GET /studio/api/ops/overview': { total: 0, counts: {}, incidents: [], attention: [], health: null },
  'GET /studio/api/ops/monitors/card': { monitor: { id: 'card', name: 'Card', scope: 'one', type: 'http', card: true, state: 'up' }, override: null, incidents: [], history: { availability: { day: null }, first: null, hourly: [], daily: [], recent: [] } },
  'GET /studio/api/ops/logs/histogram': { bars: [], step: 60000 }, 'GET /studio/api/ops/logs/facets': { facets: {}, total: 60 },
  'GET /studio/api/ops/logs/search': { next: null, events: Array.from({ length: 60 }, (_, index) => ({ id: index, seq: index, stream: 's', ts: Date.now() - index, severity: 6, scope: 'one', source_type: 'studio', event_type: 'test', message: `line ${index}`, repeat: 1, fields: {} })) },
});
const focused = page => page.evaluate(() => document.activeElement === document.body ? 'nothing' : document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim());

test('an administrator isn’t offered to reset their own sign-in, and session counts leave out the current one', async ({ page }) => {
  await open(page, '/studio/admin#people', 'admin', { 'POST /studio/auth/admin/sessions/revoke': () => admins() });
  await page.locator('.nav-row', { hasText: 'robin' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: /^(Reset sign-in|Sign out everywhere|Disable account|Delete)/ })).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.nav-row', { hasText: 'sam' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Reset sign-in' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out everywhere (2)' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Signed out everywhere.' })).toBeVisible();
});

test('signing out your own other devices says so', async ({ page }) => {
  const view = admins();
  view.users[0].sessionCount = 3;
  await open(page, '/studio/admin#people', 'admin', { 'GET /studio/auth/admin/overview': view, 'POST /studio/auth/admin/sessions/revoke': () => admins() });
  await page.locator('.nav-row', { hasText: 'robin' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out everywhere (2)' }).click();
  await expect(page.getByText('Signed out of other devices.')).toBeVisible();
});

test('a refused backup download asks for confirmation inside its dialog', async ({ page }) => {
  await open(page, '/studio/admin#backups', 'admin', { 'GET /studio/api/backups': { backups: [{ name: 'one.tar.gz', createdAt: '2026-01-02T03:04:05Z', bytes: 2048 }] }, 'GET /studio/api/backups/file/one.tar.gz': STEP_UP });
  await page.locator('#admin-panel .nav-row').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Download' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Confirm it’s you' })).toBeVisible();
});

test('settings that save at once go back to the saved value when the save fails', async ({ page }) => {
  await open(page, '/studio/account', 'account', { 'POST /studio/auth/account/preferences': BROKEN });
  const failed = page.getByRole('alert').filter({ hasText: 'Studio is busy.' });
  await page.getByRole('switch', { name: 'Descriptions' }).click();
  await expect(failed).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Descriptions' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'New tab' }).click();
  await expect(page.getByRole('radio', { name: 'This tab' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'Reduced' }).click();
  await expect(page.getByRole('radiogroup', { name: 'Motion' }).getByRole('radio', { name: 'Follow device' })).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Language', { exact: true }).selectOption('de');
  await expect(page.getByLabel('Language', { exact: true })).toHaveValue('dashboard');
  await page.getByLabel('Search with', { exact: true }).selectOption('bing');
  await expect(page.getByLabel('Search with', { exact: true })).toHaveValue('google');
});

test('a switch refused for a fresh confirmation goes back and asks to make the change again', async ({ page }) => {
  await open(page, '/studio/admin#sign-in', 'admin', { 'POST /studio/auth/admin/settings': STEP_UP });
  const codes = page.getByRole('switch', { name: 'Emailed codes as a second step' });
  await codes.click();
  await expect(page.getByText('then make the change again.')).toBeVisible();
  await expect(codes).toHaveAttribute('aria-checked', 'false');
});

test('leaving or failing the archive time question keeps the saved time', async ({ page }) => {
  const archived = dashboard('Old', { archived: true, path: null, archivedAt: new Date(Date.now() - 20 * 86400e3).toISOString() });
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ dashboards: [archived] }), 'POST /studio/api/dashboards': BROKEN });
  await page.getByText('Archived (1)').click();
  const saved = page.getByRole('radio', { name: '30 days' });
  await page.getByRole('radio', { name: '7 days' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete Old now?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(saved).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'Never' }).click();
  await expect(page.getByText('Studio is busy.')).toBeVisible();
  await expect(saved).toHaveAttribute('aria-checked', 'true');
});

test('with sign-in off, a restore comes back to Administration', async ({ page }) => {
  await open(page, '/studio/admin', 'admin', {
    'GET /studio/api/overview': overview({ authEnabled: false, user: null }),
    'GET /studio/api/backups': { backups: [{ name: 'one.tar.gz', createdAt: '2026-01-02T03:04:05Z', bytes: 2048 }] },
    'POST /studio/api/backups': { restarting: true, start: 'before' }, 'GET /studio/live': { start: 'after' }, 'GET /studio/api/saved-items': { items: [] },
    'GET /studio/api/platform': { mode: 'system', accent: '#b299be', base: 'graphite', baseChoices: [], css: '', revision: null }, 'GET /studio/api/trusted-certificates': BROKEN,
  });
  await page.locator('.nav-row', { hasText: 'KB' }).click();
  await page.getByRole('button', { name: 'Restore this backup' }).click();
  await expect(page.getByRole('dialog', { name: 'Restore this backup?' })).toContainText('every dashboard, the dashboard list and the default look. What is there now is saved as a backup first. Studio restarts.');
  await expect(page.getByRole('dialog', { name: 'Restore this backup?' })).not.toContainText(/people|signs in again/);
  const loaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Restored.', { exact: true })).toBeVisible();
  await loaded;
  await expect(page).toHaveURL(/\/studio\/admin$/);
});

test('archiving, restoring, deleting and the archive time apply to a list that changed elsewhere', async ({ page }) => {
  let revision = 'r1';
  const done = [];
  const list = () => overview({ revision, dashboards: [dashboard('Live'), dashboard('Old', { archived: true, path: null })] });
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': list, 'POST /studio/api/dashboards': change => { if (change.revision !== revision) return CONFLICT; done.push(change.action); return {}; } });
  await page.getByText('Archived (1)').click();
  revision = 'r2';
  await page.getByRole('button', { name: 'More for Live' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click();
  await expect.poll(() => done).toEqual(['archive']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  revision = 'r3';
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Old is back.')).toBeVisible();
  revision = 'r4';
  await page.getByRole('radio', { name: 'Never' }).click();
  await expect(page.getByText('Archived dashboards are kept until you delete them.')).toBeVisible();
  revision = 'r5';
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Old');
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByText('Old is deleted.')).toBeVisible();
  expect(done).toEqual(['archive', 'restore', 'retention', 'delete']);
});

test('a rename still asks before it is saved over a list that changed elsewhere', async ({ page }) => {
  let sent = 0;
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ dashboards: [dashboard('Live')] }), 'POST /studio/api/dashboards': () => { sent++; return CONFLICT; } });
  await page.getByRole('button', { name: 'More for Live' }).click();
  await page.getByRole('menuitem', { name: 'Rename or change address' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Save again to apply it.')).toBeVisible();
  expect(sent).toBe(1);
});

test('only a completed confirmation is announced', async ({ page, context }) => {
  await open(page, '/studio/account?confirmed=1', 'account', { 'GET /studio/auth/account': () => account({ fresh: false }) });
  await expect(page.getByRole('heading', { name: 'My account' })).toBeVisible();
  await expect(page.getByText('Confirmed.')).toHaveCount(0);
  const done = await context.newPage();
  await open(done, '/studio/account?confirmed=1', 'account', {});
  await expect(done.getByText('Confirmed. You can close this tab')).toBeVisible();
});

test('choices fit a 320 px screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const kinds = ['widget', 'look', 'connection', 'logo', 'background'].map(kind => ({ id: kind, kind, name: kind }));
  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account/saved': { items: kinds } });
  await expect(page.getByRole('radiogroup', { name: 'Show' })).toBeVisible();
  const overflow = () => page.evaluate(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, ...[...document.querySelectorAll('.segmented')].map(item => item.scrollWidth - item.clientWidth)));
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.unrouteAll();
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': overview({ dashboards: [dashboard('Old', { archived: true, path: null })] }) });
  await page.getByText('Archived (1)').click();
  await expect(page.getByRole('radio', { name: '90 days' })).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.unrouteAll();
  await open(page, '/studio/operations#logs', 'operations', operations());
  await expect(page.getByRole('radiogroup', { name: 'Time range' })).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
});

test('focus stays on a group moved from the keyboard, and never drops to nothing after a dialog saves', async ({ page }) => {
  const view = admins();
  view.groups = ['Alpha', 'Beta', 'Gamma'].map(name => ({ id: name, name, kind: 'local', memberCount: 0 }));
  await open(page, '/studio/admin#groups', 'admin', { 'GET /studio/auth/admin/overview': () => view, 'POST /studio/auth/admin/group': change => {
    if (change.action !== 'move') return view;
    const from = view.groups.findIndex(item => item.id === change.id);
    view.groups.splice(from + (change.direction === 'up' ? -1 : 1), 0, ...view.groups.splice(from, 1));
    return view;
  } });
  await page.getByRole('button', { name: 'Move down: Alpha' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('li[data-group-id]').nth(1)).toHaveAttribute('data-group-id', 'Alpha');
  await expect.poll(() => focused(page)).toBe('Move down: Alpha');
  await page.keyboard.press('Enter');
  await expect(page.locator('li[data-group-id]').nth(2)).toHaveAttribute('data-group-id', 'Alpha');
  await expect.poll(() => focused(page)).toBe('Move up: Alpha');

  await page.locator('.nav-row', { hasText: 'Beta' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe('Administration');
  await page.locator('.nav-row', { hasText: 'Beta' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => focused(page)).toContain('Beta');
});

test('a dialog that closes before the page reloads its list keeps focus on the page', async ({ page }) => {
  await open(page, '/studio/dashboards', 'dashboards', { 'POST /studio/api/dashboards': {} });
  await page.getByRole('button', { name: 'New dashboard' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByLabel('Name').fill('Two');
  await page.getByRole('button', { name: 'Create dashboard' }).click();
  await expect(page.getByText('Two is ready.')).toBeVisible();
  await expect.poll(() => focused(page)).toBe('Dashboards');
});

test('Operations says why an editor can’t open', async ({ page }) => {
  await open(page, '/studio/operations#monitors', 'operations', operations());
  const reason = page.getByRole('alert').filter({ hasText: 'Studio is busy.' });
  for (const name of ['New monitor', 'Maintenance']) {
    await page.goto('/studio/operations#overview');
    await page.goto('/studio/operations#monitors');
    await expect(reason).toHaveCount(0);
    await page.getByRole('button', { name }).click();
    await expect(reason).toBeVisible();
  }
  await page.goto('/studio/operations#overview');
  await page.goto('/studio/operations#monitor/card');
  await expect(reason).toHaveCount(0);
  await page.getByRole('button', { name: 'Notifications' }).click();
  await expect(reason).toBeVisible();
});

test('Copy on a log event reports beside the event', async ({ page }) => {
  await open(page, '/studio/operations#logs', 'operations', operations());
  const last = page.locator('.ops-event').last();
  await last.locator('.ops-event-row').click();
  await last.getByRole('button', { name: 'Copy' }).click();
  await expect(last.locator('.notice')).not.toBeEmpty();
  await expect(last.locator('.notice')).toBeInViewport();
});

const LONG = 'M'.repeat(100);
const monitor = (more = {}, detail = {}) => ({ monitor: { id: 'web', name: 'Web', scope: 'one', type: 'http', card: false, state: 'up', interval: 60, target: 'https://service.example.com/health/of/a/long/address', ms: 12, ...more }, override: null, incidents: [], definition: null, history: { availability: { day: null }, first: null, hourly: [], daily: [], recent: [] }, ...detail });
const twoDashboards = (one = {}, two = {}, more = {}) => ({ admin: true, monitoring: true, logs: true, dashboards: [{ id: 'one', name: 'One', monitoring: true, logs: true, ...one }, { id: 'two', name: 'Two', monitoring: true, logs: true, ...two }], ...more });
const remember = (page, id) => page.addInitScript(value => { if (!sessionStorage.getItem('set')) { sessionStorage.setItem('set', '1'); localStorage.setItem('studio-ops-dashboard', value); } }, id);
const widerThanPage = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('editing a web monitor shows and keeps the status codes it was saved with', async ({ page }) => {
  const definition = { id: 'web', name: 'Web', scope: 'one', type: 'http', http: { url: 'https://service.example.com', accept: '200,204' } };
  let saved;
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': monitor({}, { definition }),
    'GET /studio/api/ops/config': { dashboards: [{ id: 'one', name: 'One' }], monitors: [definition], channels: [], maintenance: [] }, 'POST /studio/api/ops/config': body => { saved = body; return {}; } });
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Up when it answers' })).toHaveValue('200,204');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saved?.item.http.accept).toBe('200,204');
});

test('a slow monitor or incident, or its redraw after a check, never replaces the section opened since', async ({ page }) => {
  let answered = 0, release;
  const slow = value => async () => { await new Promise(resolve => { release = resolve; }); answered++; return value; };
  const incident = { incident: { id: 'late', name: 'Late incident', scope: 'one', opened: 1, monitor_id: 'web' }, monitor: null, timeline: [] };
  const answers = { ...operations(), 'GET /studio/api/ops/monitors/web': slow(monitor()), 'GET /studio/api/ops/incidents/late': slow(incident), 'POST /studio/api/ops/monitors/web/check': {} };
  await open(page, '/studio/operations#overview', 'operations', answers);
  const search = page.getByRole('searchbox', { name: 'Search the logs' });
  for (const address of ['monitor/web', 'incident/late']) {
    release = null;
    await page.evaluate(hash => { location.hash = hash; }, address);
    await expect.poll(() => Boolean(release)).toBe(true);
    await page.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(search).toBeVisible();
    const before = answered;
    release();
    await expect.poll(() => answered).toBe(before + 1);
    await page.waitForTimeout(300);
    await expect(search).toBeVisible();
  }
  answers['GET /studio/api/ops/monitors/web'] = monitor();
  await page.unrouteAll();
  await open(page, '/studio/operations#monitor/web', 'operations', answers);
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByRole('button', { name: 'Check now' })).toBeEnabled();
  await page.getByRole('button', { name: 'Logs', exact: true }).click();
  await page.waitForTimeout(3000);
  await expect(search).toBeVisible();
});

test('long names and log values fit a 320 px Operations page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const facets = { facets: { resource: [{ value: LONG + LONG, count: 3 }] }, total: 3 };
  const event = { id: 1, seq: 1, stream: 's', ts: Date.now(), severity: 6, scope: 'one', source_type: 'studio', event_type: 'test', message: 'line', repeat: 1, fields: { [LONG]: LONG } };
  await open(page, '/studio/operations#overview', 'operations', { ...operations(), 'GET /studio/api/ops/access': twoDashboards({ name: LONG }), 'GET /studio/api/ops/incidents': { incidents: [] }, 'GET /studio/api/ops/logs/facets': facets, 'GET /studio/api/ops/logs/search': { next: null, events: [event] } });
  for (const section of ['overview', 'monitors', 'incidents', 'logs']) {
    await page.goto('/studio/operations#' + section);
    await expect(page.getByRole('combobox', { name: 'Show' })).toBeVisible();
    if (section === 'logs') {
      await expect(page.locator('.ops-chip', { hasText: LONG })).toBeVisible();
      await page.locator('.ops-event-row').click();
      await expect(page.locator('.ops-event-detail')).toBeVisible();
    }
    expect(await widerThanPage(page), section).toBeLessThanOrEqual(0);
  }
});

test('a long channel name, failure message and actor are whole at 320 px in Operations', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const name = 'Notificationsforeverybodyupstairsanddownstairs_tablet';
  const web = monitor();
  await open(page, '/studio/operations#overview', 'operations', {
    ...operations(), 'GET /studio/api/ops/overview': { total: 0, counts: {}, incidents: [], health: null, attention: [{ kind: 'channel', name, text: 'Notifications are failing to send' }] },
    'GET /studio/api/ops/monitors/web': { ...web, history: { ...web.history, recent: [{ ts: Date.now(), state: 'down', message: name }] } }, 'GET /studio/api/ops/metrics': { points: [] },
    'GET /studio/api/ops/incidents/i1': { incident: { id: 'i1', name: 'Web', scope: 'one', monitor_id: 'web', opened: Date.now() - 60000, closed: null }, monitor: null, timeline: [{ ts: Date.now(), kind: 'acknowledged', actor: name }] },
  });
  for (const section of ['overview', 'monitor/web', 'incident/i1']) {
    await page.goto('/studio/operations#' + section);
    await expect(page.locator('.item-row .nav-title', { hasText: name })).toBeVisible();
    expect.soft(await problems(page, '.item-row'), section).toEqual([]);
  }
});

test('a monitor’s labels are whole at 320 px, and its name stays when the screen turns', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': monitor(), 'GET /studio/api/ops/metrics': { points: [] } });
  await expect(page.locator('.admin-section-title')).toHaveText('Web');
  const cut = () => page.evaluate(() => [...document.querySelectorAll('.row-title > span, .group-head h2')].filter(node => node.getClientRects().length && node.scrollWidth > node.clientWidth).map(node => node.textContent));
  await expect(page.getByText('Target')).toBeVisible();
  expect(await cut()).toEqual([]);
  await page.setViewportSize({ width: 800, height: 700 });
  await expect(page.locator('.ops-name')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(page.locator('.admin-section-title')).toHaveText('Web');
  await page.getByRole('button', { name: 'Monitors', exact: true }).click();
  await expect(page.locator('.admin-section-title')).toHaveText('Monitors');
});

test('a link to one dashboard’s lines isn’t narrowed to the remembered dashboard', async ({ page }) => {
  await remember(page, 'two');
  const asked = [];
  const incident = { incident: { id: 'i', name: 'Web', scope: 'one', opened: Date.now() - 60e3, monitor_id: 'web' }, monitor: null, timeline: [] };
  await open(page, '/studio/operations#logs?panel=p1&scope=one&name=Card', 'operations', { ...operations(), 'GET /studio/api/ops/access': twoDashboards(), 'GET /studio/api/ops/incidents/i': incident,
    'GET /studio/api/ops/logs/search': (body, request) => { asked.push(new URL(request.url()).searchParams.get('dashboard')); return { next: null, events: [] }; } });
  const show = page.getByRole('combobox', { name: 'Show' });
  await expect.poll(() => asked).toEqual(['one']);
  await expect(show).toHaveValue('one');
  await page.goto('/studio/operations#incident/i');
  await page.getByRole('button', { name: 'Logs around it' }).click();
  await expect.poll(() => asked.length).toBeGreaterThan(1);
  asked.push('reload');
  await page.reload();
  await expect.poll(() => asked.at(-1)).not.toBe('reload');
  expect(asked.filter(id => id !== 'reload').every(id => id === 'one')).toBe(true);
  await show.selectOption('two');
  await expect.poll(() => asked.at(-1)).toBe('two');
  await page.getByRole('button', { name: 'Overview' }).click();
  await expect(show).toHaveValue('two');
});

test('each Operations section offers only the dashboards it can show', async ({ page }) => {
  await remember(page, 'two');
  const asked = [];
  const access = twoDashboards({}, { monitoring: false }, { admin: false });
  access.dashboards.push({ id: 'three', name: 'Three', monitoring: true, logs: false });
  await open(page, '/studio/operations#overview', 'operations', { ...operations(), 'GET /studio/api/ops/access': access,
    'GET /studio/api/ops/overview': (body, request) => { asked.push(new URL(request.url()).searchParams.get('dashboard')); return { total: 0, counts: {}, incidents: [], attention: [], health: null }; } });
  const show = page.getByRole('combobox', { name: 'Show' });
  await expect(show.locator('option')).toHaveText(['All my dashboards', 'One', 'Three']);
  await expect(show).toHaveValue('');
  expect(asked).toEqual([null]);
  await page.getByRole('button', { name: 'Logs', exact: true }).click();
  await expect(show.locator('option')).toHaveText(['All my dashboards', 'One', 'Two']);
  await expect(show).toHaveValue('two');
});

test('an address Studio can’t read opens the list', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await open(page, '/studio/operations#overview', 'operations', operations());
  await expect(page.getByText('Nothing is down.')).toBeVisible();
  await page.evaluate(() => { location.hash = 'monitor/%'; });
  await expect(page.getByRole('searchbox', { name: 'Find a monitor' })).toBeVisible();
  expect(errors).toEqual([]);
});

for (const timezoneId of ['America/Los_Angeles', 'Asia/Tokyo']) test.describe(timezoneId, () => {
  test.use({ timezoneId });
  test('days are named by the server’s date, and 100% means every check', async ({ page }) => {
    const today = Math.floor(Date.now() / 86400e3) * 86400e3;
    const daily = [2, 1, 0].map(ago => ({ start: today - ago * 86400e3, up: 10, down: 0, maint: 0 }));
    await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': monitor({}, { history: { availability: { day: 0.99995, week: 1 }, first: 1, hourly: [], daily, recent: [] } }) });
    await expect(page.getByText('Last 90 days')).toBeVisible();
    const titles = await page.locator('svg[aria-label^="Status each day"] title').allTextContents();
    const named = start => new Date(start).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    expect(titles).toHaveLength(90);
    expect(titles.slice(-3)).toEqual(daily.map(day => `${named(day.start)}: up`));
    expect(titles.at(-4)).toBe(`${named(today - 3 * 86400e3)}: not checked`);
    await expect(page.locator('.ops-avail strong').nth(0)).toHaveText('99.99%');
    await expect(page.locator('.ops-avail strong').nth(1)).toHaveText('100%');
  });
});

for (const timeZone of ['Pacific/Pago_Pago', 'Etc/GMT+12', 'Pacific/Kiritimati', 'America/New_York']) test(`days are named by the date in ${timeZone} when Studio runs there`, async ({ page }) => {
  const now = Date.parse('2026-04-10T15:00:00Z');
  await page.clock.setFixedTime(now);
  const clock = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(now).map(part => [part.type, Number(part.value)]));
  const midnight = now - ((clock.hour * 60 + clock.minute) * 60 + clock.second) * 1000;
  const daily = [2, 1, 0].map(ago => ({ start: midnight - ago * 86400e3, up: 10, down: 0, maint: 0 }));
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': monitor({}, { history: { timeZone, availability: { day: 1 }, first: 1, hourly: [], daily, recent: [] } }) });
  await expect(page.getByText('Last 90 days')).toBeVisible();
  const today = Date.parse(new Date(now).toLocaleDateString('en-CA', { timeZone }) + 'T00:00:00Z');
  const named = ago => new Date(today - ago * 86400e3).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  expect(await page.locator('svg[aria-label^="Status each day"] title').allTextContents()).toEqual(Array.from({ length: 90 }, (_, index) => `${named(89 - index)}: ${index > 86 ? 'up' : 'not checked'}`));
});

test('Find similar moves to the search box', async ({ page }) => {
  await open(page, '/studio/operations#logs', 'operations', operations());
  await page.locator('.ops-event-row').first().click();
  await page.getByRole('button', { name: 'Find similar' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.ops-event-detail')).toHaveCount(0);
  expect(await focused(page)).toBe('Search the logs');
});

test('long names wrap at 320 px, and a direction control in one leaves the sentence alone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const name = LONG + '\u202Eabc', shown = LONG + 'abc';
  let archived = false;
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ dashboards: [dashboard('d1', { name, archived, path: archived ? null : '/d1' })] }), 'POST /studio/api/dashboards': () => { archived = true; return {}; } });
  await page.getByRole('button', { name: /^More for/ }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  const title = page.getByRole('dialog').getByRole('heading');
  await expect(title).toHaveText(`Archive ${shown}?`);
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click();
  const said = page.locator('.notice', { hasText: 'is archived.' });
  await expect(said).toHaveText(`${shown} is archived.`);
  expect(await widerThanPage(page)).toBeLessThanOrEqual(0);
  await page.unrouteAll();
  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account': account({ user: person('robin', { displayName: LONG, defaultDashboardId: null }) }) });
  await expect(page.locator('.identity-name')).toBeVisible();
  expect(await widerThanPage(page)).toBeLessThanOrEqual(0);
});

test('menus open on their first item and move with the arrow keys', async ({ page }) => {
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': overview({ dashboards: [dashboard('Live')] }) });
  for (const [opener, first, second, last] of [['Studio. Open the menu', 'All dashboards', 'Administration', 'Live'], ['Account: Robin', 'My account', 'Sign out', 'Sign out'], ['More for Live', 'Make my default', 'Set as default for others', 'Archive']]) {
    const button = page.getByRole('button', { name: opener });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe(first);
    await expect(page.getByRole('menuitem', { name: last, exact: true })).toBeVisible();
    for (const [key, item] of [['ArrowDown', second], ['ArrowUp', first], ['ArrowUp', last], ['ArrowDown', first], ['End', last], ['Home', first]]) {
      await page.keyboard.press(key);
      expect(await focused(page), key).toBe(item);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(button).toBeFocused();
  }
});

test('new backup codes stay until they are saved, and the count is current afterwards', async ({ page }) => {
  let left = 9;
  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account': () => account({ user: person('robin', { defaultDashboardId: null, factors: { password: true, totp: true, passkeys: [], backupCodesLeft: left } }) }),
    'POST /studio/auth/account/backup-codes': () => { left = 10; return { backupCodes: ['aaaa-bbbb'] }; } });
  await page.getByRole('button', { name: 'New codes' }).click();
  await page.getByRole('button', { name: 'Create new codes' }).click();
  const codes = page.getByRole('dialog', { name: 'New backup codes' });
  await expect(codes).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(codes).toBeVisible();
  await codes.getByLabel('I have saved these codes').check();
  await page.keyboard.press('Escape');
  await expect(codes).toHaveCount(0);
  await expect(page.getByText('10 of 10 left')).toBeVisible();
});

test('no name can turn the words after it around, and ordinary names stay as they are', async ({ page }) => {
  await open(page, '/studio/dashboards', 'dashboards', {});
  await expect(page.getByRole('heading', { name: 'Dashboards', exact: true })).toBeVisible();
  const draw = name => page.evaluate(name => {
    const line = window.StudioUI.h('p', { text: `${name} is archived now.` });
    document.body.append(line);
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const letters = [];
    for (let node; (node = walker.nextNode());) for (let at = 0; at < node.data.length; at++) letters.push([node, at]);
    const lefts = letters.slice(-'archived now.'.length).map(([node, at]) => { const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1); return range.getBoundingClientRect().left; });
    const text = line.textContent;
    line.remove();
    return { text, inOrder: lefts.every((left, index) => !index || left >= lefts[index - 1]) };
  }, name);
  for (const name of ['La\u202Eb', 'La\u2069\u202Eb', 'La\u2069\u2069\u202Eb', 'La\u202C\u202Eb', 'My\u2069 \u202ELab']) expect(await draw(name), JSON.stringify(name)).toEqual({ text: `${name.replace(/[^\w ]/g, '')} is archived now.`, inOrder: true });
  for (const name of ['Lab', 'Küche 2', 'שלום', 'مختبر 12', '家', '👩‍🔬 Lab', 'Lab\u200F']) expect(await draw(name), name).toEqual({ text: `${name} is archived now.`, inOrder: true });
});

test('a dashboard with a direction control in its name can be deleted by typing the name shown', async ({ page }) => {
  let sent;
  const name = 'La\u202Eb';
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': overview({ dashboards: [dashboard('d1', { name, archived: true, path: null })] }), 'POST /studio/api/dashboards': change => { sent = change.confirmName; return {}; } });
  await page.getByText('Archived (1)').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Lab');
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await expect.poll(() => sent).toBe(name);
});

async function use(page, control, key, redrawn) {
  await control.focus();
  const old = await control.elementHandle();
  await page.keyboard.press(key);
  if (redrawn) await expect.poll(() => old.evaluate(node => node.isConnected)).toBe(false);
  await page.waitForTimeout(200);
  return focused(page);
}

test('a control that saves and redraws the page keeps keyboard focus', async ({ page }) => {
  const facets = { facets: { source_type: [{ value: 'docker', count: 3 }], error_class: [{ value: 'timeout', count: 2 }] }, total: 60 };
  await open(page, '/studio/operations#logs', 'operations', { ...operations(), 'GET /studio/api/ops/access': twoDashboards(), 'GET /studio/api/ops/logs/facets': () => { facets.facets.source_type[0].count++; return facets; } });
  const facet = name => page.getByRole('group', { name, exact: true });
  await expect(facet('Problem')).toBeVisible();
  for (const [row, chip] of [['Level', /^Errors$/], ['Source', /^Docker/], ['Source', 'Any'], ['Problem', /^timeout/], ['Problem', 'Any']]) {
    await use(page, facet(row).getByRole('button', { name: chip }), 'Enter', true);
    await expect(facet(row).getByRole('button', { name: chip }), `${row}: ${chip}`).toBeFocused();
  }
  const show = page.getByRole('combobox', { name: 'Show' });
  expect(await use(page, show, 'ArrowDown', true)).toBe('Show');
  await page.unrouteAll();

  await open(page, '/studio/account', 'account', { 'POST /studio/auth/account/preferences': body => body });
  const engine = page.getByLabel('Search with', { exact: true });
  await use(page, engine, 'ArrowDown', true);
  await expect(engine).toBeFocused();
  await page.unrouteAll();

  const view = admins();
  await open(page, '/studio/admin#sign-in', 'admin', { 'GET /studio/auth/admin/overview': () => view, 'POST /studio/auth/admin/settings': change => { Object.assign(view.settings, change); return view; } });
  expect(await use(page, page.getByRole('switch', { name: 'Emailed codes as a second step' }), 'Space', true)).toBe('Emailed codes as a second step');
  await page.unrouteAll();

  let kept = 30;
  const archived = [dashboard('Old', { archived: true, path: null }), dashboard('Older', { archived: true, path: null })];
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ archiveRetention: kept, dashboards: archived }), 'POST /studio/api/dashboards': change => { if (change.action === 'retention') kept = change.days; else archived.shift(); return {}; } });
  await page.getByText('Archived (2)').click();
  await page.getByRole('radio', { name: '30 days' }).focus();
  for (const name of ['90 days', 'Never']) {
    await page.keyboard.press('ArrowRight');
    await expect(page.getByText(name === 'Never' ? 'Archived dashboards are kept' : `Archived dashboards are deleted ${name}`)).toBeVisible();
    await expect(page.getByRole('radio', { name })).toBeFocused();
  }
  expect(await use(page, page.getByRole('button', { name: 'Restore' }).first(), 'Enter', true)).toBe('Dashboards');
});

test('a button that works for a moment keeps keyboard focus', async ({ page }) => {
  await open(page, '/studio/admin#people', 'admin', { 'POST /studio/auth/admin/invite': BROKEN });
  await page.getByRole('button', { name: 'Invite a person' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Username' }).fill('sam');
  const create = page.getByRole('dialog').getByRole('button', { name: 'Create invitation' });
  await create.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('Studio is busy.');
  await expect(create).toBeFocused();
  await page.unrouteAll();

  await open(page, '/studio/account', 'account', { 'POST /studio/auth/account/backup-codes': { backupCodes: ['aaaa-bbbb'] }, 'POST /studio/auth/account/totp/start': { token: 't', secret: 'ABCD', uri: 'otpauth://totp/x', qr: '' } });
  await page.getByRole('button', { name: 'New codes' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Create new codes' }).focus();
  await page.keyboard.press('Enter');
  await page.getByLabel('I have saved these codes').check();
  await page.getByRole('button', { name: 'Done' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await focused(page)).toBe('My account');
  await page.unrouteAll();
  await open(page, '/studio/account?linked=1', 'account', {});
  await expect(page.getByText('account is linked.')).toBeVisible();
  expect(await focused(page)).toBe('My account');
});

test('a refused rename keeps keyboard focus on Save', async ({ page }) => {
  let refusal = new Refused(409, 'DASHBOARD_SLUG_CONFLICT', 'That address is already used.');
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': overview({ dashboards: [dashboard('d1', { name: 'Home' })] }), 'POST /studio/api/dashboards': () => refusal });
  await page.getByRole('button', { name: 'More for Home' }).click();
  await page.getByRole('menuitem', { name: 'Rename or change address' }).click();
  const rename = page.getByRole('dialog', { name: 'Rename Home' });
  const save = rename.getByRole('button', { name: 'Save' });
  for (const said of ['That address is already used.', 'Someone else changed the dashboard list.']) {
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(rename.getByRole('alert')).toContainText(said);
    await expect(save).toBeFocused();
    refusal = CONFLICT;
  }
});

test('a link to a monitor or an incident opens Logs for someone with Logs only', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const access = { admin: false, monitoring: false, logs: true, dashboards: [{ id: 'one', name: 'One', monitoring: false, logs: true }] };
  const search = page.getByRole('searchbox', { name: 'Search the logs' });
  for (const link of ['monitor/web', 'monitor/%', 'incident/late']) {
    await open(page, '/studio/operations#' + link, 'operations', { ...operations(), 'GET /studio/api/ops/access': access });
    await expect(search).toBeVisible();
    await page.evaluate(hash => { location.hash = hash + '2'; }, link);
    await page.waitForTimeout(100);
    await expect(search).toBeVisible();
    await page.goto('about:blank');
    await page.unrouteAll();
  }
  expect(errors).toEqual([]);
});

test('a slow response time answer never replaces the range chosen since', async ({ page }) => {
  let release, answered = 0;
  const points = ms => ({ points: [0, 1, 2].map(index => [Date.now() - index * 60e3, ms]).reverse() });
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': monitor(), 'GET /studio/api/ops/metrics': async (body, request) => {
    if (new URL(request.url()).searchParams.get('range') === '7d') return points(700);
    await new Promise(resolve => { release = resolve; });
    answered++;
    return points(24);
  } });
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.getByRole('radio', { name: '7 d' }).click();
  await expect(page.getByText('Average 700 ms')).toBeVisible();
  release();
  await expect.poll(() => answered).toBe(1);
  await page.waitForTimeout(300);
  await expect(page.getByText('Average 700 ms')).toBeVisible();
});

test('a monitor saved after Check now shows what was saved', async ({ page }) => {
  const definition = { id: 'web', name: 'Web', scope: 'one', type: 'http', http: { url: 'https://service.example.com' } };
  let name = 'Web', asked = 0;
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': () => { asked++; return monitor({ name }, { definition }); }, 'POST /studio/api/ops/monitors/web/check': {},
    'GET /studio/api/ops/config': { dashboards: [{ id: 'one', name: 'One' }], monitors: [definition], channels: [], maintenance: [] }, 'POST /studio/api/ops/config': body => { name = body.item.name; return {}; } });
  await page.getByRole('button', { name: 'Check now' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect.poll(() => asked).toBe(2);
  await page.getByRole('dialog').getByLabel('Name').fill('Renamed');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.ops-name')).toHaveText('Renamed');
});

test('a group order that can’t be saved goes back', async ({ page }) => {
  const view = admins();
  view.groups = ['Alpha', 'Beta', 'Gamma'].map(name => ({ id: name, name, kind: 'local', memberCount: 0 }));
  await open(page, '/studio/admin#groups', 'admin', { 'GET /studio/auth/admin/overview': view, 'POST /studio/auth/admin/group': BROKEN });
  const rows = page.locator('li[data-group-id]');
  const from = await rows.nth(2).locator('.drag-handle').boundingBox();
  const to = await rows.nth(0).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 4 });
  await page.mouse.move(from.x + from.width / 2, to.y + 4, { steps: 4 });
  await expect(rows.nth(0)).toHaveAttribute('data-group-id', 'Gamma');
  await page.mouse.up();
  await expect(page.getByText('Studio is busy.')).toBeVisible();
  await expect.poll(() => rows.evaluateAll(items => items.map(item => item.dataset.groupId))).toEqual(['Alpha', 'Beta', 'Gamma']);
});

test('the archive time asks about archives a list that changed elsewhere now holds', async ({ page }) => {
  let revision = 'r1';
  const sent = [];
  const old = (name, days) => dashboard(name, { archived: true, path: null, archivedAt: new Date(Date.now() - days * 86400e3).toISOString() });
  const list = [old('Recent', 2)];
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ revision, dashboards: list }), 'POST /studio/api/dashboards': change => { if (change.revision !== revision) return CONFLICT; sent.push(change.days); return {}; } });
  await page.getByText('Archived (1)').click();
  list.push(old('Family photos', 8)); revision = 'r2';
  await page.getByRole('radio', { name: '7 days' }).click();
  const ask = page.getByRole('dialog', { name: 'Delete Family photos now?' });
  await expect(ask).toBeVisible();
  expect(sent).toEqual([]);
  await ask.getByRole('button', { name: 'Keep them' }).click();
  await expect(page.getByRole('radio', { name: '30 days' })).toHaveAttribute('aria-checked', 'true');
  expect(sent).toEqual([]);
  await page.getByRole('radio', { name: '7 days' }).click();
  list.push(old('Garden', 9)); revision = 'r3';
  await ask.getByRole('button', { name: 'Change and delete' }).click();
  const both = page.getByRole('dialog', { name: 'Delete 2 archived dashboards now?' });
  await expect(both).toContainText('Family photos, Garden are past their time');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  expect(sent).toEqual([]);
  revision = 'r4';
  await both.getByRole('button', { name: 'Change and delete' }).click();
  await expect(page.getByText('Archived dashboards are deleted 7 days after archiving.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(sent).toEqual([7]);
});

test('each switch’s name holds the words beside it', async ({ page }) => {
  const check = async () => {
    const wrong = await page.locator('.row-item [role=switch]').evaluateAll(items => items.map(item => [item.closest('.row-item').querySelector('.row-title').textContent.trim(), item.getAttribute('aria-label')]).filter(([label, name]) => !name.includes(label)));
    expect(wrong).toEqual([]);
  };
  const cfg = { dashboards: [{ id: 'one', name: 'One' }], monitors: [], channels: [], alerts: [], sources: [], maintenance: [], settings: { logDays: 30, auditDays: 90, metricDays: 30, budgetMB: 1024, syslog: { enabled: true, port: 5514, udp: true, tcp: true } } };
  await open(page, '/studio/admin#sign-in', 'admin', { 'GET /studio/api/ops/config': cfg });
  await expect(page.getByRole('switch', { name: 'Emailed codes as a second step', exact: true })).toBeVisible();
  await check();
  await page.goto('/studio/admin#policies');
  await page.locator('.nav-row', { hasText: 'Default' }).click();
  await expect(page.getByRole('switch', { name: 'After the browser closes', exact: true })).toBeVisible();
  await check();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.goto('/studio/admin#monitoring');
  await expect(page.getByRole('switch', { name: 'Receive syslog', exact: true })).toBeVisible();
  await check();
  await page.unrouteAll();
  const definition = { id: 'web', name: 'Web', scope: 'one', type: 'http', http: { url: 'https://service.example.com', keyword: 'ok' } };
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/config': cfg, 'GET /studio/api/ops/monitors/web': monitor({}, { definition }) });
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('switch', { name: 'Down when it appears instead', exact: true })).toBeAttached();
  await check();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.goto('/studio/operations#monitor/card');
  await page.getByRole('button', { name: 'Notifications' }).click();
  await expect(page.getByRole('switch', { name: 'Pause the check', exact: true })).toBeVisible();
  await check();
});

test('a change refused for a fresh confirmation finishes by itself once confirmed', async ({ page, context }) => {
  let fresh = false;
  const done = [];
  const refuse = work => () => { if (!fresh) return STEP_UP; done.push(work); return work === 'upload' ? {} : work.startsWith('saved') ? { items: [] } : view; };
  const view = { ...admins(), canDisableLocal: true, oidc: { name: 'Example SSO', redirectUri: '', backchannelLogoutUri: '', refreshMinutes: 1, lastSignIn: { refreshToken: false } }, groups: [{ id: 'family', name: 'Family', kind: 'local', memberCount: 0 }] };
  view.users[1].linked = true;
  view.policies.push({ ...view.policies[0], id: 'strict', name: 'Strict', maxSessions: 1 });
  await open(page, '/studio/admin#people', 'admin', { 'GET /studio/auth/admin/overview': () => view,
    'POST /studio/auth/admin/delete': refuse('person'), 'POST /studio/auth/admin/unlink': refuse('unlink'), 'POST /studio/auth/admin/group': refuse('group'), 'POST /studio/auth/admin/policy': refuse('policy'), 'POST /studio/auth/admin/settings': refuse('local'),
    'GET /studio/api/saved-items': { items: [{ id: 'l', kind: 'look', name: 'Dusk', owner: 'sam', canChange: true, place: { type: 'person', id: 'sam' } }] }, 'POST /studio/api/saved-items': refuse('saved'),
    'GET /studio/api/backups': { backups: [] }, 'POST /studio/api/backups/upload': refuse('upload') });
  const confirmed = await context.newPage();
  await open(confirmed, '/studio/dashboards', 'dashboards', {});
  const confirm = async box => {
    await expect(box.getByText('then this change finishes by itself.')).toBeVisible();
    const [tab] = await Promise.all([context.waitForEvent('page'), box.getByRole('button', { name: 'Confirm it’s you' }).click()]);
    await tab.close();
    fresh = true;
    await confirmed.evaluate(() => { const channel = new BroadcastChannel('studio-reauth'); channel.postMessage('confirmed'); channel.close(); });
  };
  const dialog = page.getByRole('dialog');
  for (const [section, row, action, button, said, work] of [
    ['people', 'sam', 'Unlink Example SSO', 'Unlink', 'Unlinked.', 'unlink'], ['people', 'sam', 'Delete', 'Delete', 'Person deleted.', 'person'], ['groups', 'Family', 'Delete group', 'Delete', 'Group deleted.', 'group'],
    ['policies', 'Strict', 'Delete session policy', 'Delete', 'Session policy deleted.', 'policy'], ['saved', 'Dusk', 'Delete this saved look', 'Delete', 'Dusk is deleted.', 'saved']]) {
    fresh = false;
    await page.goto('/studio/admin#' + section);
    await page.locator('#admin-panel .nav-row', { hasText: row }).click();
    await dialog.getByRole('button', { name: action, exact: true }).click();
    await dialog.last().getByRole('button', { name: button, exact: true }).click();
    await confirm(dialog.last());
    await expect(page.getByText(said, { exact: true })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(done.splice(0)).toEqual([work]);
  }
  fresh = false;
  await page.goto('/studio/admin#sign-in');
  await page.getByRole('switch', { name: 'Local sign-in' }).click();
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await confirm(dialog);
  await expect(page.getByText('Local sign-in turned off.')).toBeVisible();
  expect(done.splice(0)).toEqual(['local']);
  fresh = false;
  await page.goto('/studio/admin#backups');
  await expect(page.getByText('No backups yet.')).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'one.tar.gz', mimeType: 'application/gzip', buffer: Buffer.from('backup') });
  await confirm(page.locator('#admin-panel'));
  await expect(page.getByText('Backup uploaded. Open it to restore it.')).toBeVisible();
  expect(done.splice(0)).toEqual(['upload']);
  await expect(page.getByRole('button', { name: 'Upload' })).toBeFocused();
  fresh = false;
  await page.goto('/studio/admin#sign-in');
  const codes = page.getByRole('switch', { name: 'Emailed codes as a second step' });
  await codes.focus();
  await page.keyboard.press('Space');
  await expect(page.getByText('then make the change again.')).toBeVisible();
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'Confirm it’s you' }).click()]);
  await tab.close();
  await confirmed.evaluate(() => { const channel = new BroadcastChannel('studio-reauth'); channel.postMessage('confirmed'); channel.close(); });
  await expect(page.getByText('Confirmed. Try the change again.')).toBeVisible();
  await expect(codes).toBeFocused();
  expect(done).toEqual([]);
});

for (const n of [1, 2]) test(`counts of ${n} read as words`, async ({ page }) => {
  const view = { ...admins(), oidc: { name: 'Example SSO', redirectUri: '', backchannelLogoutUri: '', refreshMinutes: n, lastSignIn: { refreshToken: false } } };
  view.policies[0].maxSessions = n;
  const cfg = { dashboards: [], monitors: [], channels: [], alerts: [], sources: [], maintenance: [], settings: { syslog: { enabled: true, port: 5514, udp: true, tcp: true } }, storage: { unknownSyslogSenders: n } };
  await open(page, '/studio/admin#policies', 'admin', { 'GET /studio/auth/admin/overview': view, 'GET /studio/api/ops/config': cfg });
  await expect(page.getByText(`idle 1 hour · ${n === 1 ? '1 device' : '2 devices'}`, { exact: true })).toBeVisible();
  await page.goto('/studio/admin#sign-in');
  await expect(page.getByText(`those devices are signed out after ${n === 1 ? '1 minute' : '2 minutes'}. Request`)).toBeVisible();
  await page.goto('/studio/admin#monitoring');
  await expect(page.getByText(n === 1 ? '1 message came from a sender that isn’t listed, and was left out.' : '2 messages came from senders that aren’t listed, and were left out.')).toBeVisible();
  await page.unrouteAll();
  await open(page, '/studio/operations#logs', 'operations', { ...operations(), 'GET /studio/api/ops/logs/histogram': { bars: [{ start: Date.now(), n, errors: n, warnings: 0 }], step: 60000 } });
  const chart = page.locator('.ops-histogram');
  await expect(chart).toHaveAttribute('aria-label', n === 1 ? 'Events over time: 1 in total, 1 error' : 'Events over time: 2 in total, 2 errors');
  await expect(chart.locator('title')).toHaveText(n === 1 ? /: 1 event, 1 error$/ : /: 2 events, 2 errors$/);
});

for (const localSignIn of [true, false]) test(`unlinking says what still signs you in with local sign-in ${localSignIn ? 'on' : 'off'}, and why it is refused`, async ({ page }) => {
  const last = 'Studio needs at least one active administrator. Make someone else an administrator first.';
  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account': account({ localSignIn, oidc: { name: 'Example SSO' }, user: person('robin', { defaultDashboardId: null, linked: true }) }), 'POST /studio/auth/account/unlink': new Refused(409, 'LAST_ADMIN', last) });
  await page.getByRole('button', { name: 'Unlink Example SSO account' }).click();
  const ask = page.getByRole('dialog', { name: 'Unlink your Example SSO account?' });
  await expect(ask).toContainText(`Your passkeys, password and authenticator app ${localSignIn ? 'keep working' : 'don’t work while local sign-in is off'}.`);
  await ask.getByRole('button', { name: 'Unlink' }).click();
  await expect(ask.getByRole('alert')).toHaveText(last);
  await expect(ask.getByRole('button', { name: 'Unlink' })).toBeFocused();
});

for (const localSignIn of [true, false]) test(`an administrator’s unlink question is true with local sign-in ${localSignIn ? 'on' : 'off'}`, async ({ page }) => {
  const view = { ...admins(), oidc: { name: 'Example SSO', refreshMinutes: 1 } };
  view.settings.localSignIn = localSignIn;
  view.users[1].linked = true;
  await open(page, '/studio/admin#people', 'admin', { 'GET /studio/auth/admin/overview': view });
  await page.locator('.nav-row', { hasText: 'sam' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Unlink Example SSO' }).click();
  await expect(page.getByRole('dialog').last().locator('p').first()).toHaveText('That provider account can no longer sign in as them, and its sign-ins are ended. ' + (localSignIn ? 'They keep their local sign-in methods.' : 'Their passkeys, password and authenticator app don’t work while local sign-in is off.'));
});

test('confirming for one change never runs an earlier one whose notice was replaced', async ({ page, context }) => {
  let fresh = false;
  const sent = [];
  const answer = work => () => { sent.push(work); return fresh ? { bytes: 2048 } : STEP_UP; };
  await open(page, '/studio/admin#backups', 'admin', { 'GET /studio/api/backups': { backups: [] }, 'POST /studio/api/backups': answer('create'), 'POST /studio/api/backups/upload': answer('upload') });
  const confirm = async () => { const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'Confirm it’s you' }).click()]); await tab.close(); };
  await page.getByRole('button', { name: 'Create backup' }).click();
  await confirm();
  await page.locator('input[type=file]').setInputFiles({ name: 'one.tar.gz', mimeType: 'application/gzip', buffer: Buffer.from('backup') });
  await expect.poll(() => sent).toEqual(['create', 'upload']);
  await expect(page.getByRole('button', { name: 'Upload' })).toBeEnabled();
  await confirm();
  fresh = true;
  const other = await context.newPage();
  await open(other, '/studio/dashboards', 'dashboards', {});
  await other.evaluate(() => { const channel = new BroadcastChannel('studio-reauth'); channel.postMessage('confirmed'); channel.close(); });
  await expect(page.getByText('Backup uploaded. Open it to restore it.')).toBeVisible();
  await page.waitForTimeout(300);
  expect(sent).toEqual(['create', 'upload', 'upload']);
});

test('a slow list of open incidents never replaces the recent ones chosen since', async ({ page }) => {
  let release = null, answered = 0;
  const hold = async value => { await new Promise(resolve => { release = resolve; }); answered++; return value; };
  const incident = (name, closed) => ({ id: name, name, scope: 'one', opened: 1, closed });
  await open(page, '/studio/operations#incidents', 'operations', { ...operations(),
    'GET /studio/api/ops/incidents': (body, request) => new URL(request.url()).searchParams.get('open') ? hold({ incidents: [incident('Open one')] }) : { incidents: [incident('Open one'), incident('Ended one', 2)] } });
  await expect(page.getByText('Ended one')).toBeVisible();
  await page.getByRole('radio', { name: 'Open', exact: true }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.getByRole('radio', { name: 'Recent' }).click();
  release();
  await expect.poll(() => answered).toBe(1);
  await page.waitForTimeout(300);
  await expect(page.getByText('Ended one')).toBeVisible();
});

test('a slow page of older log lines never joins a search made since', async ({ page }) => {
  let release = null, answered = 0;
  const hold = async value => { await new Promise(resolve => { release = resolve; }); answered++; return value; };
  const line = (message, id) => ({ id, seq: id, stream: 's', ts: Date.now(), severity: 6, scope: 'one', source_type: 'studio', event_type: 'test', message, repeat: 1, fields: {} });
  await open(page, '/studio/operations#logs', 'operations', { ...operations(),
    'GET /studio/api/ops/logs/search': (body, request) => { const asked = new URL(request.url()).searchParams; return asked.get('before') ? hold({ next: null, events: [line('older line', 9)] }) : { next: { ts: 1, id: 1 }, events: [line(`first of ${asked.get('q') ?? 'all'}`, 1)] }; } });
  await page.getByRole('button', { name: 'Show older' }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.getByRole('searchbox', { name: 'Search the logs' }).fill('pear');
  await expect(page.getByText('first of pear')).toBeVisible();
  release();
  await expect.poll(() => answered).toBe(1);
  await page.waitForTimeout(300);
  await expect(page.locator('.ops-event')).toHaveCount(1);
});

test('a name can’t turn the line that says who can open a dashboard around', async ({ page }) => {
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': overview({ dashboards: [dashboard('One', { audience: { groups: ['Fam\u202Eily'], people: ['Sam\u202E'] } })] }) });
  await expect(page.locator('.facts-line')).toHaveText('Administrators, Family group and Sam · Changed never');
  expect(await page.locator('.facts-line').evaluate(line => /[\u202A-\u202E\u2066-\u2069]/.test(line.textContent))).toBe(false);
});

test('saving the default look keeps the platform CSS as it was written, and focus on Save', async ({ page }) => {
  const css = '.note::before { content: "\u202Bملاحظة\u202C: "; }';
  let sent;
  await open(page, '/studio/admin#appearance', 'admin', { 'GET /studio/api/platform': { mode: 'system', accent: '#b299be', base: 'graphite', baseChoices: [], css, revision: 'r1' }, 'POST /studio/api/platform': body => { sent = body.css; return { mode: 'system', accent: '#b299be', base: 'graphite', baseChoices: [], css: body.css, revision: 'r2' }; } });
  const save = page.getByRole('button', { name: 'Save default look' });
  await save.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Saved.')).toBeVisible();
  expect(sent).toBe(css);
  await expect(save).toBeFocused();
});

test('a trusted certificate shows its plain name', async ({ page }) => {
  const item = { id: 'c', source: 'added', authority: true, name: 'Smith\\, Jones \\"Home\\" CA', issuer: 'A\\\\B \\+ C', notBefore: '2026-01-01T00:00:00Z', notAfter: '2099-01-01T00:00:00Z', fingerprint: 'AA' };
  await open(page, '/studio/admin#certificates', 'admin', { 'GET /studio/api/trusted-certificates': { certificates: [item] }, 'POST /studio/api/trusted-certificates': { certificates: [] } });
  const name = 'Smith, Jones "Home" CA';
  await expect(page.locator('#admin-panel .nav-title')).toHaveText(name);
  await page.locator('#admin-panel .nav-row').click();
  await expect(page.getByRole('dialog').getByRole('heading').first()).toHaveText(name);
  await expect(page.getByRole('dialog').getByText('A\\B + C', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stop trusting it' }).click();
  await expect(page.getByRole('dialog').last().getByRole('heading')).toHaveText(`Stop trusting ${name}?`);
  await page.getByRole('button', { name: 'Stop trusting', exact: true }).click();
  await expect(page.getByText(`${name} is no longer trusted.`)).toBeVisible();
});

test('focus is on the link once an invitation is created', async ({ page }) => {
  await open(page, '/studio/admin#people', 'admin', { 'POST /studio/auth/admin/invite': { link: 'https://studio.example.com/x', expiresInHours: 72, user: { username: 'kim' } } });
  await page.getByRole('button', { name: 'Invite a person' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Username' }).fill('kim');
  await page.getByRole('button', { name: 'Create invitation' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').getByRole('textbox', { name: 'One-time link' })).toBeFocused();
});

test('a monitor drawn again leaves focus where the person is', async ({ page }) => {
  const definition = { id: 'web', name: 'Web', scope: 'one', type: 'http', http: {} };
  let asked = 0, paused = false;
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': () => { asked++; return monitor({ paused }, { definition }); }, 'POST /studio/api/ops/monitors/web/check': {}, 'GET /studio/api/ops/config': { dashboards: [{ id: 'one', name: 'One' }], monitors: [definition], channels: [], maintenance: [] }, 'POST /studio/api/ops/config': () => { paused = !paused; return {}; } });
  const check = page.getByRole('button', { name: 'Check now' });
  await expect(check).toBeVisible();
  for (const to of [check, page.getByRole('button', { name: 'About Availability' })]) {
    const before = asked;
    await check.focus();
    await page.keyboard.press('Enter');
    await expect(check).toBeEnabled();
    await to.focus();
    await expect.poll(() => asked).toBe(before + 1);
    await page.waitForTimeout(200);
    await expect(to).toBeFocused();
  }
  const before = asked;
  await check.click();
  await page.getByRole('button', { name: 'Edit' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => asked).toBe(before + 1);
  await page.waitForTimeout(200);
  await expect(page.getByRole('button', { name: 'Edit' })).toBeFocused();
  await page.getByRole('button', { name: 'Pause' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Resume' })).toBeFocused();
});

test('adding a note to an incident keeps focus on Add note', async ({ page }) => {
  await open(page, '/studio/operations#incident/i', 'operations', { ...operations(), 'GET /studio/api/ops/incidents/i': { incident: { id: 'i', name: 'Web', scope: 'one', opened: 1, monitor_id: 'web' }, monitor: null, timeline: [] }, 'POST /studio/api/ops/incidents/i/note': {} });
  await page.getByRole('textbox', { name: 'Note' }).fill('On it');
  const add = page.getByRole('button', { name: 'Add note' });
  await use(page, add, 'Enter', true);
  await expect(add).toBeFocused();
});

test('the 30-second refresh leaves focus on a row whose count or state changed', async ({ page }) => {
  await page.clock.install();
  let up = 5, warning = false;
  await open(page, '/studio/operations#overview', 'operations', { ...operations(), 'GET /studio/api/ops/overview': () => ({ total: 5, counts: { up: up--, down: 1 }, incidents: [], attention: [], health: null }),
    'GET /studio/api/ops/monitors': () => ({ monitors: [{ id: 'web', name: 'Web', scope: 'one', type: 'http', state: 'up', day: 1, ms: 1, warning }] }) });
  const row = page.locator('#ops-panel .nav-row', { hasText: 'Up' });
  await row.focus();
  await page.clock.runFor(31000);
  await expect(row).toContainText('4');
  await expect(row).toBeFocused();
  await page.goto('/studio/operations#monitors');
  const web = page.locator('#ops-panel .nav-row', { hasText: 'Web' });
  await expect(web).not.toContainText('Warning');
  await web.focus();
  warning = true;
  await page.clock.runFor(31000);
  await expect(web).toContainText('Warning');
  await expect(web).toBeFocused();
});

test('controls that rebuild or remove their own row keep focus on the page', async ({ page }) => {
  const cfg = { dashboards: [{ id: 'one', name: 'One' }], monitors: [], channels: [], alerts: [], sources: [], maintenance: [], settings: { syslog: { enabled: true, port: 5514, udp: true, tcp: true } } };
  await open(page, '/studio/admin#monitoring', 'admin', { 'GET /studio/api/ops/config': cfg });
  const udp = page.getByRole('switch', { name: 'UDP' });
  await udp.focus();
  await page.keyboard.press('Space');
  await expect(udp).toHaveAttribute('aria-checked', 'false');
  await expect(udp).toBeFocused();
  await page.unrouteAll();

  const event = id => ({ id, seq: id, stream: 's', ts: Date.now(), severity: 6, scope: 'one', source_type: 'studio', event_type: 'test', message: `line ${id}`, repeat: 1, fields: {} });
  let pages = 0;
  await open(page, '/studio/operations#overview', 'operations', { ...operations(), 'GET /studio/api/ops/overview': { total: 1, counts: { up: 1 }, incidents: [], attention: [], health: null }, 'GET /studio/api/ops/logs/search': () => ({ next: { ts: 1, id: 1 }, events: [event(++pages)] }) });
  await page.locator('#ops-panel .nav-row', { hasText: 'Up' }).click();
  await page.getByRole('button', { name: 'Showing only Up. Show all' }).focus();
  await page.keyboard.press('Enter');
  expect(await focused(page)).toBe('Operations');
  await page.goto('/studio/operations#logs');
  const older = page.getByRole('button', { name: 'Show older' });
  await older.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.ops-event')).toHaveCount(2);
  await expect(older).toBeFocused();
});

test('on a phone, Back puts focus on the section it leaves, and opening one puts it on Back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  for (const [path, name, title, section] of [['/studio/admin', 'admin', 'Administration', 'Groups'], ['/studio/operations', 'operations', 'Operations', 'Incidents']]) {
    await open(page, path, name, { ...operations(), 'GET /studio/api/ops/incidents': { incidents: [] } });
    const row = page.locator('.admin-section', { hasText: section });
    const back = page.getByRole('button', { name: title, exact: true });
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(back).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row).toBeFocused();
    await page.goForward();
    await expect(back).toBeFocused();
    await page.unrouteAll();
    await page.goto('about:blank');
  }
});

test('leaving a dialog opened from a row’s menu returns to the menu’s button', async ({ page }) => {
  let mine = null;
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ dashboards: [dashboard('Live')], user: { username: 'robin', role: 'admin', defaultDashboardId: mine } }), 'POST /studio/auth/account/default-dashboard': change => { mine = change.dashboardId; return {}; } });
  const more = page.getByRole('button', { name: 'More for Live' });
  await more.click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This site’s address now opens it.')).toBeVisible();
  await expect(more).toBeFocused();
});

test('saving the main dashboard’s address leaves focus on the page', async ({ page }) => {
  let slug = null;
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ mainNeedsAddress: !slug, dashboards: [dashboard('default', { name: 'Main', slug, path: slug && '/' + slug })] }), 'POST /studio/api/dashboards': change => { slug = change.slug; return {}; } });
  await page.getByRole('dialog').getByRole('textbox', { name: 'Address' }).press('Enter');
  await expect(page.getByText('Main is at /dashboard.')).toBeVisible();
  await expect.poll(() => focused(page)).toBe('Dashboards');
});

test('a group typed and left with Tab is added without taking focus back', async ({ page }) => {
  await open(page, '/studio/admin#sign-in', 'admin', { 'GET /studio/auth/admin/overview': { ...admins(), oidc: { name: 'Example SSO', redirectUri: '', backchannelLogoutUri: '', refreshMinutes: 1 } } });
  const input = page.getByRole('textbox', { name: 'Add an administrator group' });
  await input.fill('ops');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Remove ops' })).toBeVisible();
  await page.waitForTimeout(100);
  expect(await focused(page)).toBe('About Allowed groups');
  await input.fill('staff');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Remove staff' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove ops' })).toBeFocused();
});

test('an answer that comes late never takes focus from where the person went', async ({ page }) => {
  let release;
  const hold = value => () => new Promise(resolve => { release = () => resolve(typeof value === 'function' ? value() : value); });
  const view = admins();
  view.groups = ['Alpha', 'Beta', 'Gamma'].map(name => ({ id: name, name, kind: 'local', memberCount: 0 }));
  await open(page, '/studio/admin#groups', 'admin', { 'GET /studio/auth/admin/overview': view, 'POST /studio/auth/admin/group': hold(view), 'GET /studio/api/backups': { backups: [] }, 'POST /studio/api/backups': hold({ bytes: 2048 }) });
  await page.getByRole('button', { name: 'Move down: Alpha' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.getByRole('button', { name: 'New group' }).focus();
  release();
  await expect(page.getByText('Group order saved.')).toBeVisible();
  await page.waitForTimeout(100);
  await expect(page.getByRole('button', { name: 'New group' })).toBeFocused();
  release = null;
  await page.goto('/studio/admin#backups');
  await page.getByRole('button', { name: 'Create backup' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.getByRole('button', { name: 'Upload' }).focus();
  release();
  await expect(page.getByText('Backup created')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upload' })).toBeFocused();
  await page.unrouteAll();

  release = null;
  await open(page, '/studio/auth/sign-in', 'sign-in', { 'GET /studio/auth/state': { localSignIn: true, recoveryEmail: true }, 'POST /studio/auth/password': hold(new Refused(401, 'INVALID', 'That didn’t work.')) });
  await page.getByRole('textbox', { name: 'Username' }).fill('robin');
  await page.getByLabel('Password', { exact: true }).fill('wrong');
  await page.keyboard.press('Enter');
  await expect.poll(() => Boolean(release)).toBe(true);
  const forgot = page.getByRole('link', { name: 'Forgot your password?' });
  await forgot.focus();
  release();
  await expect(page.getByRole('alert')).toHaveText('That didn’t work.');
  await expect(forgot).toBeFocused();
  await page.unrouteAll();

  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account': account({ oidc: { name: 'Example SSO' }, pendingLink: { provider: { name: 'Example SSO' }, local: { username: 'robin' } }, sessions: [OTHER_DEVICE] }), 'POST /studio/auth/account/sessions/revoke': {} });
  await expect(page.getByRole('button', { name: 'Link accounts' })).toBeFocused();
  const end = page.getByRole('button', { name: 'Sign out Firefox on Linux' });
  await use(page, end, 'Enter', true);
  await expect(end).toBeFocused();
});

test('dragging a group keeps focus on the control in its row', async ({ page }) => {
  const view = admins();
  view.groups = ['Alpha', 'Beta', 'Gamma'].map(name => ({ id: name, name, kind: 'local', memberCount: 0 }));
  let refuse = true;
  await open(page, '/studio/admin#groups', 'admin', { 'GET /studio/auth/admin/overview': view, 'POST /studio/auth/admin/group': change => { if (refuse) return BROKEN; view.groups.sort((a, b) => change.ids.indexOf(a.id) - change.ids.indexOf(b.id)); return view; } });
  const rows = page.locator('li[data-group-id]');
  const used = page.locator('.nav-row', { hasText: 'Beta' });
  for (const said of ['Studio is busy.', 'Group order saved.']) {
    await used.focus();
    const from = await rows.nth(1).locator('.drag-handle').boundingBox();
    const to = await rows.nth(0).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, to.y + 4, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByText(said)).toBeVisible();
    await expect(used).toBeFocused();
    refuse = false;
  }
});

test('setting up an authenticator app during enrolment goes on to its code', async ({ page }) => {
  await open(page, '/studio/auth/setup', 'setup', { 'GET /studio/auth/state': { setupRequired: true, setupInProgress: true }, 'POST /studio/auth/setup/resume': { token: 't', enrollment: { passkeys: [], hasTotp: false, complete: false } }, 'POST /studio/auth/enroll/totp/start': { secret: 'ABCD', qr: '' }, 'POST /studio/auth/enroll/totp/confirm': new Refused(400, 'BAD_CODE', 'That code is wrong.') });
  await page.getByRole('button', { name: 'Set up an authenticator app' }).focus();
  await page.keyboard.press('Enter');
  const code = page.getByRole('textbox', { name: 'Code from the app' });
  await expect(code).toBeFocused();
  await code.fill('123456');
  await page.getByRole('button', { name: 'Confirm code' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('That code is wrong.')).toBeVisible();
  await expect(code).toBeFocused();
});

for (const source of ['local', 'oidc']) test(`after a recovery link, ${source === 'local' ? 'a local account is asked to add a passkey or authenticator app' : 'an account from single sign-on isn’t asked to add what it can’t have'}`, async ({ page }) => {
  await open(page, '/studio/account?recovered=1', 'account', { 'GET /studio/auth/account': account({ recovery: true, oidc: { name: 'Example SSO' }, user: person('robin', { defaultDashboardId: null, source }) }) });
  await expect(page.locator('.notice.warn')).toHaveText('You signed in with a command-line recovery link. This session ends when you close the browser.' + (source === 'local' ? ' Add a passkey or authenticator app now if you lost yours.' : ''));
});

const settled = page => page.waitForTimeout(250);
function held(value) {
  let release = null;
  return { answer: async (...request) => { await new Promise(resolve => { release = resolve; }); release = null; return typeof value === 'function' ? value(...request) : value; }, waiting: () => expect.poll(() => Boolean(release)).toBe(true), release: () => release() };
}
const incidentAnswers = (more = {}) => ({ ...operations(), 'GET /studio/api/ops/incidents/i': { incident: { id: 'i', name: 'Web', scope: 'one', opened: 1, monitor_id: 'web' }, monitor: null, timeline: [] }, 'POST /studio/api/ops/incidents/i/ack': {}, ...more });
const opsConfig = (more = {}) => ({ dashboards: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }], monitors: [], channels: [], alerts: [], sources: [], maintenance: [], settings: { logDays: 30, auditDays: 365, metricDays: 90, budgetMB: 1024, syslog: { enabled: true, port: 5514, udp: true, tcp: true } }, ...more });
const store = (cfg, { settings: { syslog, ...rest } }) => Object.assign(cfg.settings, rest, { syslog: { ...cfg.settings.syslog, ...syslog } });
const sharing = () => ({ ...admins(), groups: [{ id: 'family', name: 'Family', kind: 'local', memberCount: 0 }, { id: 'guests', name: 'Guests', kind: 'local', memberCount: 0 }], dashboards: [dashboard('one'), dashboard('two')], grants: { one: [{ subject: 'user:sam', level: 'view' }], two: [{ subject: 'user:sam', level: 'view' }] } });

test('a note is added once, however often Add note is pressed', async ({ page }) => {
  const sent = [];
  let slow = null;
  const answers = incidentAnswers({ 'POST /studio/api/ops/incidents/i/note': body => { sent.push(body.text); return {}; } });
  const incident = answers['GET /studio/api/ops/incidents/i'];
  answers['GET /studio/api/ops/incidents/i'] = () => slow ? slow.answer() : incident;
  await open(page, '/studio/operations#incident/i', 'operations', answers);
  const note = page.getByRole('textbox', { name: 'Note' }), add = page.getByRole('button', { name: 'Add note' });
  await note.fill('Restarted the proxy');
  slow = held(incident);
  await add.click();
  await slow.waiting();
  await expect(add).toBeEnabled();
  await add.click();
  await settled(page);
  expect(sent).toEqual(['Restarted the proxy']);
  await expect(note).toHaveValue('');
  await note.fill('Next');
  slow.release();
  await settled(page);
  await expect(note).toHaveValue('Next');
  await expect(note).toBeFocused();
});

test('a note not added yet stays after “I’m on it”, also when the incident can’t be drawn again', async ({ page }) => {
  let broken = false;
  const answers = incidentAnswers();
  const incident = answers['GET /studio/api/ops/incidents/i'];
  answers['GET /studio/api/ops/incidents/i'] = () => broken ? BROKEN : incident;
  await open(page, '/studio/operations#incident/i', 'operations', answers);
  const note = page.getByRole('textbox', { name: 'Note' });
  await note.fill('Looking into it');
  const old = await page.getByRole('button', { name: 'I’m on it' }).elementHandle();
  await page.getByRole('button', { name: 'I’m on it' }).click();
  await expect.poll(() => old.evaluate(node => node.isConnected)).toBe(false);
  await expect(note).toHaveValue('Looking into it');
  broken = true;
  await page.getByRole('button', { name: 'I’m on it' }).click();
  await expect(page.getByText('Studio is busy.')).toBeVisible();
  broken = false;
  await page.evaluate(() => { location.hash = 'incidents'; });
  await page.evaluate(() => { location.hash = 'incident/i'; });
  await expect(note).toHaveValue('Looking into it');
});

test('Check now keeps the response time range and an open explanation', async ({ page }) => {
  let asked = 0;
  const ranges = [];
  await open(page, '/studio/operations#monitor/web', 'operations', { ...operations(), 'GET /studio/api/ops/monitors/web': () => { asked++; return monitor(); }, 'POST /studio/api/ops/monitors/web/check': {},
    'GET /studio/api/ops/metrics': (body, request) => { ranges.push(new URL(request.url()).searchParams.get('range')); return { points: [] }; } });
  await page.getByRole('radio', { name: '7 d', exact: true }).click();
  await page.getByRole('button', { name: 'About Availability' }).click();
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect.poll(() => asked).toBe(2);
  await expect.poll(() => ranges.length).toBe(3);
  expect(ranges).toEqual(['24h', '7d', '7d']);
  await expect(page.getByRole('radio', { name: '7 d', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Maintenance and time not checked are left out.')).toBeVisible();
});

test('the 30-second refresh leaves an open explanation open', async ({ page }) => {
  await page.clock.install();
  let asked = 0;
  await open(page, '/studio/operations#overview', 'operations', { ...operations(), 'GET /studio/api/ops/overview': () => { asked++; return { total: 0, counts: {}, incidents: [], attention: [], health: { status: 'ok', running: 0, queue: 0 } }; } });
  await page.getByRole('button', { name: 'About Studio' }).click();
  await page.clock.runFor(31000);
  await expect.poll(() => asked).toBe(2);
  await settled(page);
  await expect(page.getByText('How Studio’s own monitoring and log storage is doing.')).toBeVisible();
});

for (const width of [1280, 390]) test(`leaving Logs right after typing leaves its search behind at ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 700 });
  const asked = [];
  await open(page, '/studio/operations', 'operations', { ...operations(), 'GET /studio/api/ops/logs/search': (body, request) => { asked.push(new URL(request.url()).searchParams.get('q')); return { next: null, events: [] }; } });
  await page.getByRole('button', { name: 'Logs', exact: true }).click();
  await expect(page.getByText('No events match.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search the logs' }).fill('pear');
  await page.getByRole('button', { name: width === 390 ? 'Operations' : 'Monitors', exact: true }).click();
  await page.waitForTimeout(600);
  expect(new URL(page.url()).hash).toBe(width === 390 ? '' : '#monitors');
  expect(asked).not.toContain('pear');
});

test('an Operations section drawn again keeps what was typed and chosen in it', async ({ page }) => {
  const asked = [];
  await open(page, '/studio/operations#monitors', 'operations', { ...operations(), 'GET /studio/api/ops/access': twoDashboards(), 'GET /studio/api/ops/incidents': { incidents: [] }, 'GET /studio/api/ops/logs/groups': { groups: [] },
    'GET /studio/api/ops/monitors/web': monitor(), 'GET /studio/api/ops/logs/search': (body, request) => { asked.push(new URL(request.url()).searchParams.get('q') ?? ''); return { next: null, events: [] }; } });
  const section = name => page.getByRole('navigation', { name: 'Operations sections' }).getByRole('button', { name }).click();
  const find = page.getByRole('searchbox', { name: 'Find a monitor' });
  await find.fill('web');
  await section('Monitors');
  await expect(find).toHaveValue('web');
  await page.getByRole('combobox', { name: 'Show' }).selectOption('two');
  await expect(find).toHaveValue('web');
  await page.evaluate(() => { location.hash = 'monitor/web'; });
  await page.locator('.ops-back').click();
  await expect(find).toHaveValue('web');

  await section('Incidents');
  await page.getByRole('radio', { name: 'Open', exact: true }).click();
  await section('Incidents');
  await expect(page.getByRole('radio', { name: 'Open', exact: true })).toHaveAttribute('aria-checked', 'true');

  await section('Logs');
  const search = page.getByRole('searchbox', { name: 'Search the logs' });
  await search.fill('pear');
  await expect.poll(() => asked.at(-1)).toBe('pear');
  await page.getByRole('radio', { name: 'Similar together' }).click();
  await search.fill('pear tart');
  await section('Logs');
  await expect(search).toHaveValue('pear tart');
  await expect(page.getByRole('radio', { name: 'Similar together' })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => new URL(page.url()).hash).toBe('#logs?q=pear+tart');
  await section('Monitors');
  await expect(find).toHaveValue('');
});

test('a save in one Monitoring and logs group keeps what is unsaved in another', async ({ page }) => {
  const cfg = opsConfig();
  const sent = [];
  let slow = null;
  await open(page, '/studio/admin#monitoring', 'admin', { 'GET /studio/api/ops/config': () => cfg, 'POST /studio/api/ops/config': async change => { sent.push(change.settings); if (slow) await slow.answer(); store(cfg, change); return {}; } });
  const days = page.getByRole('spinbutton', { name: 'Keep logs for (days)' }), tcp = page.getByRole('switch', { name: 'TCP' });
  const save = title => page.locator('#admin-panel .group', { has: page.getByRole('heading', { name: title, exact: true }) }).getByRole('button', { name: 'Save', exact: true });
  await days.fill('7');
  await tcp.click();
  await save('Syslog').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(save('Syslog')).toBeHidden();
  await expect(days).toHaveValue('7');
  expect(sent[0]).toEqual({ syslog: { tcp: false } });
  for (const names of [['Monitoring and logs'], ['People', 'Monitoring and logs']]) {
    for (const name of names) await page.getByRole('button', { name, exact: true }).click();
    await expect(days).toHaveValue('7');
    await expect(save('Storage')).toBeVisible();
  }
  slow = held({});
  await save('Storage').click();
  await slow.waiting();
  await days.fill('8');
  slow.release();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await settled(page);
  await expect(days).toHaveValue('8');
  slow = null;
  await save('Storage').click();
  await expect(save('Storage')).toBeHidden();
  expect(sent.slice(1)).toEqual([{ logDays: '7' }, { logDays: '8' }]);
});

test('Monitoring and logs keeps what another administrator saved since', async ({ page }) => {
  const cfg = opsConfig();
  await open(page, '/studio/admin#monitoring', 'admin', { 'GET /studio/api/ops/config': () => cfg, 'POST /studio/api/ops/config': change => { store(cfg, change); return {}; } });
  const days = page.getByRole('spinbutton', { name: 'Keep logs for (days)' });
  const save = page.locator('#admin-panel').getByRole('button', { name: 'Save', exact: true });
  await days.fill('41');
  store(cfg, { settings: { auditDays: 400 } });
  await page.getByRole('button', { name: 'Monitoring and logs', exact: true }).click();
  await settled(page);
  await expect(days).toHaveValue('41');
  store(cfg, { settings: { syslog: { port: 4336 } } });
  await save.click();
  await expect(save).toHaveCount(0);
  expect(cfg.settings).toEqual({ ...opsConfig().settings, logDays: '41', auditDays: 400, syslog: { enabled: true, port: 4336, udp: true, tcp: true } });
  await expect(page.getByRole('spinbutton', { name: 'Keep sign-in and audit events for (days)' })).toHaveValue('400');
  store(cfg, { settings: { budgetMB: 4096, syslog: { port: 4337 } } });
  await page.getByRole('switch', { name: 'UDP' }).click();
  await save.click();
  await expect(save).toHaveCount(0);
  expect([cfg.settings.budgetMB, cfg.settings.syslog]).toEqual([4096, { enabled: true, port: 4337, udp: false, tcp: true }]);
});

test('a value typed back while its change was being saved is saved too', async ({ page }) => {
  const cfg = opsConfig(), slow = held(change => { store(cfg, change); return {}; });
  let hold = true;
  await open(page, '/studio/admin#monitoring', 'admin', { 'GET /studio/api/ops/config': () => cfg, 'POST /studio/api/ops/config': change => hold ? slow.answer(change) : (store(cfg, change), {}) });
  const days = page.getByRole('spinbutton', { name: 'Keep logs for (days)' });
  const save = page.locator('#admin-panel').getByRole('button', { name: 'Save', exact: true });
  await days.fill('7');
  await page.locator('#admin-panel .group', { hasText: 'Disk budget' }).getByRole('button', { name: 'Save', exact: true }).click();
  await slow.waiting();
  await days.fill('30');
  hold = false;
  slow.release();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  expect(cfg.settings.logDays).toBe('7');
  await save.click();
  await expect(save).toHaveCount(0);
  expect(cfg.settings.logDays).toBe('30');
});

test('unsaved Storage fields stay when an earlier save answers after the section was drawn again', async ({ page }) => {
  const cfg = opsConfig(), slow = held(change => { store(cfg, change); return {}; });
  await open(page, '/studio/admin#monitoring', 'admin', { 'GET /studio/api/ops/config': () => cfg, 'POST /studio/api/ops/config': slow.answer });
  const days = page.getByRole('spinbutton', { name: 'Keep logs for (days)' });
  const save = title => page.locator('#admin-panel .group', { has: page.getByRole('heading', { name: title, exact: true }) }).getByRole('button', { name: 'Save', exact: true });
  await days.fill('7');
  await page.getByRole('switch', { name: 'TCP' }).click();
  await save('Syslog').click();
  await slow.waiting();
  await page.getByRole('button', { name: 'Monitoring and logs', exact: true }).click();
  await settled(page);
  slow.release();
  await expect(save('Syslog')).toBeHidden();
  await settled(page);
  await expect(days).toHaveValue('7');
  await expect(save('Storage')).toBeVisible();
  await page.getByRole('switch', { name: 'UDP' }).click();
  await page.getByRole('button', { name: 'Monitoring and logs', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('switch', { name: 'UDP' })).toHaveAttribute('aria-checked', 'false');
  await expect(save('Syslog')).toBeVisible();
});

test('unsaved access changes stay when their section is pressed again or another save finishes', async ({ page }) => {
  const view = sharing();
  const move = held(() => view), grants = held(change => { view.grants[change.dashboardId] = change.grants; return { grants: change.grants }; });
  await open(page, '/studio/admin#groups', 'admin', { 'GET /studio/auth/admin/overview': () => view, 'POST /studio/auth/admin/group': move.answer, 'POST /studio/auth/admin/grants': grants.answer });
  const section = name => page.getByRole('navigation', { name: 'Administration sections' }).getByRole('button', { name }).click();
  const one = page.locator('#admin-panel .group', { has: page.getByRole('heading', { name: 'one', exact: true }) });
  const arrange = one.getByRole('radio', { name: 'Arrange' });
  let asked = 0;
  page.on('dialog', dialog => { asked++; dialog.accept(); });
  await page.getByRole('button', { name: 'Move down: Family' }).focus();
  await page.keyboard.press('Enter');
  await move.waiting();
  await section('Dashboard access');
  await arrange.click();
  move.release();
  await expect(page.getByText('Group order saved.')).toBeVisible();
  await expect(arrange).toHaveAttribute('aria-checked', 'true');
  await section('Dashboard access');
  await settled(page);
  await expect(arrange).toHaveAttribute('aria-checked', 'true');
  await expect(one.getByText('Unsaved')).toBeVisible();
  await one.getByRole('button', { name: 'Save' }).click();
  await grants.waiting();
  await one.getByRole('switch', { name: /^Logs on one/ }).click();
  grants.release();
  await expect(page.getByText('Access saved.')).toBeVisible();
  await expect(one.getByRole('switch', { name: /^Logs on one/ })).toHaveAttribute('aria-checked', 'true');
  await expect(one.getByText('Unsaved')).toBeVisible();
  expect(asked).toBe(0);
  await section('Groups');
  await section('People');
  expect(asked).toBe(1);
  await section('Dashboard access');
  await expect(one.getByRole('switch', { name: /^Logs on one/ })).toHaveAttribute('aria-checked', 'false');
});

test('sign-in settings keep unsaved values when another setting is saved', async ({ page }) => {
  const view = { ...admins(), oidc: { name: 'Example SSO', redirectUri: '', backchannelLogoutUri: '', refreshMinutes: 5 } };
  const slow = held(change => { view.settings.emailCode = change.emailCode; return view; });
  await open(page, '/studio/admin#sign-in', 'admin', { 'GET /studio/auth/admin/overview': () => view, 'POST /studio/auth/admin/settings': change => 'emailCode' in change ? slow.answer(change) : (change.oidc ? Object.assign(view.settings.oidc, change.oidc) : Object.assign(view.settings, change), view) });
  const name = page.getByRole('textbox', { name: 'Name', exact: true }), allowed = page.getByRole('textbox', { name: 'Add an allowed group' });
  await name.fill('Home');
  await allowed.fill('family');
  await allowed.press('Enter');
  await page.getByRole('switch', { name: 'Create accounts at first sign-in' }).click();
  await page.getByRole('switch', { name: 'Emailed codes as a second step' }).click();
  await slow.waiting();
  await allowed.pressSequentially('gue');
  slow.release();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await settled(page);
  await expect(allowed).toBeFocused();
  await expect(allowed).toHaveValue('gue');
  await allowed.pressSequentially('sts');
  await allowed.press('Enter');
  await expect(page.locator('.chip')).toHaveText(['family', 'guests']);
  await expect(name).toHaveValue('Home');
  await expect(page.getByRole('switch', { name: 'Create accounts at first sign-in' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.getByText('Single sign-on settings saved.')).toBeVisible();
  expect(view.settings.oidc).toEqual({ adminGroups: [], allowedGroups: ['family', 'guests'], autoCreate: true });
  await expect(name).toHaveValue('Home');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Name saved.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
});

test('single sign-on groups keep what another administrator saved since, and a list emptied here is saved empty', async ({ page }) => {
  const view = { ...admins(), oidc: { name: 'Example SSO', redirectUri: '', backchannelLogoutUri: '', refreshMinutes: 5 } };
  view.settings.oidc = { adminGroups: [], allowedGroups: ['family'], autoCreate: false };
  const sent = [];
  await open(page, '/studio/admin#sign-in', 'admin', { 'GET /studio/auth/admin/overview': () => view, 'POST /studio/auth/admin/settings': change => { if (change.oidc) { sent.push(change.oidc); Object.assign(view.settings.oidc, change.oidc); } else Object.assign(view.settings, change); return view; } });
  const allowed = page.getByRole('textbox', { name: 'Add an allowed group' }), save = page.locator('#admin-panel').getByRole('button', { name: 'Save', exact: true });
  await allowed.fill('guests');
  await allowed.press('Enter');
  view.settings.oidc.adminGroups = ['studio-admins'];
  await page.getByRole('switch', { name: 'Emailed codes as a second step' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await save.click();
  await expect(page.getByText('Single sign-on settings saved.')).toBeVisible();
  expect(view.settings.oidc).toEqual({ adminGroups: ['studio-admins'], allowedGroups: ['family', 'guests'], autoCreate: false });
  await expect(page.locator('.chip')).toHaveText(['studio-admins', 'family', 'guests']);
  await page.getByRole('button', { name: 'Remove studio-admins' }).click();
  await save.click();
  await expect(page.locator('.chip')).toHaveText(['family', 'guests']);
  await expect(save).toHaveCount(0);
  expect(sent[1]).toEqual({ adminGroups: [] });
});

test('an unsaved default look and the kind of saved item stay when their section is pressed again', async ({ page }) => {
  const look = { mode: 'system', accent: '#b299be', base: 'graphite', baseChoices: [], css: '', revision: 'r1' };
  const slow = held(change => ({ ...look, ...change, revision: 'r2' }));
  const item = (id, kind) => ({ id, kind, name: id, owner: 'sam', canChange: true, place: { type: 'person', id: 'sam' } });
  await open(page, '/studio/admin#appearance', 'admin', { 'GET /studio/api/platform': look, 'POST /studio/api/platform': slow.answer, 'GET /studio/api/saved-items': { items: [item('Dusk', 'look'), item('Clock', 'widget')] } });
  const css = page.getByRole('textbox', { name: 'Platform CSS' });
  await css.fill('a {}');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await settled(page);
  await expect(css).toHaveValue('a {}');
  await page.getByRole('button', { name: 'Save default look' }).click();
  await slow.waiting();
  await css.fill('a {} b {}');
  slow.release();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(css).toHaveValue('a {} b {}');
  await page.getByRole('button', { name: 'Saved items', exact: true }).click();
  await page.getByRole('radio', { name: 'Looks' }).click();
  await page.getByRole('button', { name: 'Saved items', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('radio', { name: 'Looks' })).toHaveAttribute('aria-checked', 'true');
});

test('My account keeps an unsaved profile and search address when something else is saved', async ({ page }) => {
  let sent = null;
  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account': account({ sessions: [OTHER_DEVICE] }), 'GET /studio/auth/account/preferences': { preferences: { searchEngine: 'custom', searchUrl: 'https://search.example.com/?q=%s' }, languages: [] }, 'POST /studio/auth/account/preferences': BROKEN,
    'POST /studio/auth/account/sessions/revoke': () => account(), 'POST /studio/auth/account/profile': change => { sent = change; return account({ user: person('robin', { displayName: change.displayName.trim(), email: change.email }) }); } });
  const name = page.getByRole('textbox', { name: 'Name', exact: true }), address = page.getByRole('textbox', { name: 'Search address' });
  await address.fill('https://search.example.net/');
  await name.fill(' Robin B ');
  const old = await page.getByRole('button', { name: 'Sign out other devices' }).elementHandle();
  await page.getByRole('button', { name: 'Sign out other devices' }).click();
  await expect.poll(() => old.evaluate(node => node.isConnected)).toBe(false);
  await expect(name).toHaveValue(' Robin B ');
  await expect(address).toHaveValue('https://search.example.net/');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Profile saved.')).toBeVisible();
  expect(sent.displayName).toBe(' Robin B ');
  await expect(name).toHaveValue('Robin B');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeHidden();
});

test('a profile save leaves out what the person did not change', async ({ page }) => {
  const sent = [];
  await open(page, '/studio/account', 'account', { 'POST /studio/auth/account/profile': change => { sent.push(change); return account(); } });
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Robin B');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Profile saved.')).toBeVisible();
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('robin@example.com');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => sent.map(({ loaded, ...change }) => change)).toEqual([{ displayName: 'Robin B' }, { email: 'robin@example.com' }]);
});

test('a refused search address is gone once another engine was chosen', async ({ page }) => {
  let preferences = { searchEngine: 'custom', searchUrl: 'https://search.example.com/?q=%s' };
  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account/preferences': { preferences, languages: [] },
    'POST /studio/auth/account/preferences': change => change.preferences.searchUrl.includes('%s') ? { preferences: preferences = change.preferences } : new Refused(400, 'INVALID_PREFERENCES', 'Put %s in the address.') });
  const address = page.getByRole('textbox', { name: 'Search address' }), engine = page.getByLabel('Search with', { exact: true });
  await address.fill('https://search.example.net/');
  await address.press('Tab');
  await expect(page.getByText('Put %s in the address.')).toBeVisible();
  await expect(address).toHaveValue('https://search.example.net/');
  await engine.selectOption('bing');
  await expect(address).toHaveCount(0);
  await engine.selectOption('custom');
  await expect(address).toHaveValue('https://search.example.com/?q=%s');
});

test('another type and back keeps what was typed for a monitor or a channel', async ({ page }) => {
  await open(page, '/studio/operations#monitors', 'operations', { ...operations(), 'GET /studio/api/ops/config': opsConfig() });
  const dialog = page.getByRole('dialog'), type = dialog.getByLabel('Type', { exact: true });
  await page.getByRole('button', { name: 'New monitor' }).click();
  await dialog.getByLabel('Address', { exact: true }).fill('https://service.example.com/');
  await type.selectOption('tcp');
  await type.selectOption('http');
  await expect(dialog.getByLabel('Address', { exact: true })).toHaveValue('https://service.example.com/');
  await type.selectOption('group');
  await dialog.getByRole('radio', { name: 'All are down' }).click();
  await dialog.getByLabel('Dashboard', { exact: true }).selectOption('two');
  await expect(dialog.getByRole('radio', { name: 'All are down' })).toHaveAttribute('aria-checked', 'true');
  await page.unrouteAll();
  await open(page, '/studio/admin#monitoring', 'admin', { 'GET /studio/api/ops/config': opsConfig() });
  await page.locator('#admin-panel .group', { hasText: 'Notification channels' }).getByRole('button', { name: 'Add' }).first().click();
  await dialog.getByLabel('Address', { exact: true }).fill('https://ntfy.example.com/x');
  await type.selectOption('email');
  await type.selectOption('ntfy');
  await expect(dialog.getByLabel('Address', { exact: true })).toHaveValue('https://ntfy.example.com/x');
});

test('adding a passkey during enrolment keeps the authenticator app’s setup and code', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'SimpleWebAuthnBrowser', { value: { browserSupportsWebAuthn: () => true, startRegistration: async () => ({}) } }); });
  await open(page, '/studio/auth/setup', 'setup', { 'GET /studio/auth/state': { setupRequired: true, setupInProgress: true }, 'POST /studio/auth/setup/resume': { token: 't', enrollment: { passkeys: [], hasTotp: false, complete: false } },
    'POST /studio/auth/enroll/totp/start': { qr: 'data:,', secret: 'S' }, 'POST /studio/auth/enroll/passkey/options': { options: {} }, 'POST /studio/auth/enroll/passkey/verify': { enrollment: { passkeys: [{ name: 'Key' }], hasTotp: false, complete: true } } });
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await page.getByLabel('Code from the app').fill('123');
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByText('1 added')).toBeVisible();
  await expect(page.getByLabel('Code from the app')).toHaveValue('123');
});

test('a phone’s title of a monitor or an incident has no direction control', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const answers = incidentAnswers({ 'GET /studio/api/ops/monitors/web': monitor({ name: 'We\u202Eb' }) });
  answers['GET /studio/api/ops/incidents/i'].incident.name = 'We\u202Eb';
  await open(page, '/studio/operations#monitor/web', 'operations', answers);
  for (const address of ['monitor/web', 'incident/i']) {
    await page.evaluate(hash => { location.hash = hash; }, address);
    await expect(page.locator('.ops-name')).toHaveText('Web');
    expect(await page.locator('.admin-section-title').textContent()).toBe('Web');
  }
});

test('confirming runs the change whose notice is left, when the one asked about last was cancelled', async ({ page, context }) => {
  let fresh = false;
  const sent = [];
  await open(page, '/studio/admin#monitoring', 'admin', { 'GET /studio/api/ops/config': opsConfig(), 'POST /studio/api/ops/config': change => { sent.push(change.kind); return fresh ? {} : STEP_UP; } });
  const confirm = async box => { const [tab] = await Promise.all([context.waitForEvent('page'), box.getByRole('button', { name: 'Confirm it’s you' }).click()]); await tab.close(); };
  const panel = page.locator('#admin-panel'), dialog = page.getByRole('dialog');
  await page.getByRole('spinbutton', { name: 'Keep logs for (days)' }).fill('7');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await confirm(panel);
  await confirm(panel);
  await panel.getByRole('button', { name: 'Add', exact: true }).first().click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await confirm(dialog);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(sent).toEqual(['settings', 'channel']);
  fresh = true;
  const other = await context.newPage();
  await open(other, '/studio/dashboards', 'dashboards', {});
  await other.evaluate(() => { const channel = new BroadcastChannel('studio-reauth'); channel.postMessage('confirmed'); channel.close(); });
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await settled(page);
  expect(sent).toEqual(['settings', 'channel', 'settings']);
});

test('a name’s direction controls are left out of labels and tooltips, and kept in a field’s value', async ({ page }) => {
  const name = 'Sa\u202Em';
  await open(page, '/studio/admin#people', 'admin', { 'GET /studio/auth/state': { user: { username: 'robin', displayName: name, role: 'admin' } }, 'GET /studio/api/overview': overview({ user: { username: 'robin', displayName: name, role: 'admin', defaultDashboardId: null } }) });
  const button = page.locator('.icon-button[title="Sam"]');
  await expect(button).toHaveAttribute('aria-label', 'Account: Sam');
  expect(await page.evaluate(value => window.StudioUI.h('input', { value }).value, name)).toBe(name);
});

test('a deployment name just saved leaves its direction controls out of the menu’s label', async ({ page }) => {
  const view = admins();
  await open(page, '/studio/admin#sign-in', 'admin', { 'GET /studio/auth/admin/overview': () => view, 'POST /studio/auth/admin/settings': change => { Object.assign(view.settings, change); return view; } });
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('La\u202Eb');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Name saved.', { exact: true })).toBeVisible();
  await expect(page.locator('.switcher-button')).toHaveAttribute('aria-label', 'Lab. Open the menu');
  await expect(page.locator('.switcher-name').first()).toHaveText('Lab');
  await expect(page).toHaveTitle('Sign-in settings · Administration · Lab');
});

test('the tab’s title has no direction control when a page opens', async ({ page }) => {
  await open(page, '/studio/admin#sign-in', 'admin', {});
  await page.route(url => url.pathname === '/studio/admin', route => route.fulfill({ contentType: 'text/html', body: shell('admin').replace('data-deployment-name="Studio', 'data-deployment-name="La\u202Eb') }));
  await page.reload();
  await expect(page.locator('#admin-panel')).toBeVisible();
  await expect(page).toHaveTitle('Sign-in settings · Administration · Lab');
});

const whole = async (page, text, root = page) => {
  await expect(root.getByText(text, { exact: true }).first()).toBeVisible();
  expect.soft(await page.evaluate(() => [...document.querySelectorAll('.dialog-actions > button, .nav-text > small, .nav-title > span:first-child, .row-title > :is(label, span), .group-head h2')].filter(node => node.getClientRects().length && node.scrollWidth > node.clientWidth).map(node => node.textContent)), text).toEqual([]);
  expect(await widerThanPage(page), text).toBeLessThanOrEqual(0);
};
for (const width of [320, 360, 390]) test(`no label, detail or button is cut on a ${width} px screen`, async ({ page }) => {
  await page.setViewportSize({ width, height: 700 });
  const view = { ...admins(), policies: [...admins().policies, { ...admins().policies[0], id: 'strict', name: 'Strict' }], groups: [{ id: 'g1', kind: 'local', name: 'Family', policyId: 'strict', defaultDashboardId: 'one', memberCount: 1 }], dashboards: [{ id: 'one', name: 'One', archived: false }] };
  const settings = { logDays: 30, auditDays: 90, metricDays: 30, budgetMB: 1024, syslog: { enabled: false, port: 5514, udp: true, tcp: true } };
  await open(page, '/studio/admin#policies', 'admin', {
    'GET /studio/auth/admin/overview': view,
    'GET /studio/auth/admin/audit': { events: [{ type: 'policy-changed', at: new Date().toISOString(), by: 'robin' }] },
    'GET /studio/api/ops/config': { dashboards: [], channels: [], alerts: [], sources: [], settings },
  });
  await page.getByRole('button', { name: /^Strict/ }).click();
  await whole(page, 'Save session policy', page.getByRole('dialog'));
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.goto('/studio/admin#groups');
  await whole(page, '1 person · opens One · session policy Strict');
  await page.goto('/studio/admin#activity');
  await whole(page, 'Session policy changed');
  await page.goto('/studio/admin#monitoring');
  await whole(page, 'Notification channels');
  await page.goto('/studio/admin#people');
  await page.getByRole('button', { name: 'Invite a person' }).click();
  await whole(page, 'Create invitation', page.getByRole('dialog'));
});

for (const width of [320, 344]) test(`the Authenticator app row is whole beside two buttons on a ${width} px screen`, async ({ page }) => {
  await page.setViewportSize({ width, height: 700 });
  await open(page, '/studio/account', 'account', {
    'GET /studio/auth/account': account({ user: person('robin', { defaultDashboardId: null, factors: { password: true, totp: true, passkeys: [{ id: 'k1', name: 'Laptop', createdAt: 1, lastUsedAt: null }], backupCodesLeft: 10 } }), sessions: [OTHER_DEVICE] }),
  });
  await whole(page, 'Authenticator app');
});

test('an administrator sets a dashboard as the default for others by keyboard, with long names whole at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const view = { ...admins(), dashboards: [{ id: 'one', name: LONG, archived: false }, { id: 'two', name: LONG + 'b', archived: false }], groups: [{ id: 'g1', kind: 'local', name: LONG, memberCount: 1 }], grants: { one: [{ subject: 'user:sam', level: 'view' }, { subject: 'group:g1', level: 'view' }] } };
  Object.assign(view.users[1], { displayName: LONG, defaultDashboardId: 'two' });
  const sent = [];
  await open(page, '/studio/dashboards', 'dashboards', {
    'GET /studio/api/overview': overview({ dashboards: [dashboard('one', { name: LONG })] }),
    'GET /studio/auth/admin/overview': view,
    'POST /studio/auth/admin/update': body => { sent.push(body); view.users[1].defaultDashboardId = body.defaultDashboardId; return { ...view, changedElsewhere: [] }; },
  });
  const more = page.getByRole('button', { name: /^More for/ });
  await more.click();
  await page.getByRole('menuitem', { name: 'Set as default for others' }).press('Enter');
  const dialog = page.getByRole('dialog');
  await whole(page, 'People', dialog);
  const person = dialog.getByRole('switch').first();
  await expect(person).toHaveAttribute('aria-checked', 'false');
  await person.press('Space');
  await dialog.getByRole('button', { name: 'Save' }).press('Enter');
  await expect(page.locator('.notice', { hasText: 'Saved.' })).toBeVisible();
  await expect(more).toBeFocused();
  expect(sent).toEqual([{ id: 'sam', defaultDashboardId: 'one', loaded: { defaultDashboardId: 'two' } }]);
});

const problems = (page, scope) => page.evaluate(scope => {
  const root = document.querySelector(scope);
  const seen = [];
  const found = [];
  const words = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) {
    const node = words.currentNode, parent = node.parentElement;
    if (!node.textContent.trim() || !parent.getClientRects().length || parent.closest('.visually-hidden, .preview, option')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const boxes = [...range.getClientRects()];
    if (getComputedStyle(parent).webkitLineClamp !== 'none') found.push('clamped: ' + node.textContent);
    if (boxes.some(box => box.left < -1 || box.right > innerWidth + 1)) found.push('off the screen: ' + node.textContent);
    for (let outer = parent; outer && outer !== document.body; outer = outer.parentElement) {
      const { overflowX, textOverflow } = getComputedStyle(outer);
      if (overflowX !== 'hidden' && textOverflow === 'clip') continue;
      const edge = outer.getBoundingClientRect();
      if (outer.scrollWidth > outer.clientWidth || boxes.some(box => box.right > edge.right + 1 || box.bottom > edge.bottom + 3)) found.push('cut: ' + node.textContent);
    }
    seen.push({ parent, boxes, name: node.textContent });
  }
  for (const control of root.querySelectorAll('button:not(:has(span, h2)), .avatar, input')) if (control.getClientRects().length && !control.textContent.trim()) seen.push({ parent: control, boxes: [control.getBoundingClientRect()], name: control.getAttribute('aria-label') ?? control.className });
  seen.forEach((one, index) => seen.slice(index + 1).forEach(other => {
    if (one.boxes.some(a => other.boxes.some(b => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 5))) found.push(`over each other: ${one.name} / ${other.name}`);
  }));
  return found;
}, scope);

for (const colorScheme of ['light', 'dark']) for (const width of [320, 360, 390, 770, 1100]) test(`long names and reading text are whole on a ${width} px screen in ${colorScheme} mode`, async ({ page }) => {
  test.slow();
  await page.emulateMedia({ colorScheme });
  await page.setViewportSize({ width, height: 700 });
  const words = 'Kitchen display for everybody in the whole house, upstairs too';
  const me = { username: 'robin', displayName: words + ' ' + LONG.slice(0, 30), role: 'admin', defaultDashboardId: null };
  const board = dashboard('one', { name: words + ' and garden ' + LONG.slice(0, 20), path: '/' + 'k'.repeat(64), lastChanged: 1, audience: { groups: ['Family and friends of the house', 'Neighbours across the road', 'People from the football club', 'Guests in the summer'], people: ['Alexandra Kim the elder', 'Bernadette of the third floor', LONG.slice(0, 40)] } });
  const view = { ...admins(), dashboards: [{ id: 'one', name: board.name, slug: 'k'.repeat(64), archived: false }], groups: [{ id: 'g1', kind: 'local', name: words, memberCount: 1 }], grants: { one: [{ subject: 'user:sam', level: 'view' }, { subject: 'group:g1', level: 'arrange' }] } };
  view.users[1].displayName = LONG;
  const event = { id: 1, seq: 1, stream: 's', ts: Date.now(), severity: 3, scope: 'one', source_type: 'studio', event_type: 'test', resource: 'resource ' + LONG, message: 'the whole message is read here '.repeat(12), repeat: 1, fields: {} };
  const named = shell('dashboards').replace('data-deployment-name="Studio"', `data-deployment-name="${words}"`);
  await open(page, '/studio/dashboards', 'dashboards', {
    ...operations(), 'GET /studio/api/overview': overview({ operations: true, user: me, dashboards: [board] }), 'GET /studio/auth/state': { user: me }, 'GET /studio/auth/admin/overview': view,
    'GET /studio/api/ops/access': { admin: true, monitoring: true, logs: true, dashboards: [{ id: 'one', name: board.name }] },
    'GET /studio/api/ops/logs/facets': { facets: { resource: [{ value: words + words, count: 3 }] }, total: 1 }, 'GET /studio/api/ops/logs/search': { next: null, events: [event] },
  });
  await page.route('**/studio/*', (route, request) => request.resourceType() === 'document' ? route.fulfill({ contentType: 'text/html', body: named.replace('data-page="dashboards"', `data-page="${new URL(request.url()).pathname.split('/').at(-1)}"`) }) : route.fallback());
  await page.goto('/studio/dashboards');
  const check = async (text, scope) => {
    await expect(page.locator(scope).getByText(text).first()).toBeVisible();
    expect.soft(await problems(page, scope), scope).toEqual([]);
    expect.soft(await widerThanPage(page), scope).toBeLessThanOrEqual(0);
  };
  await check(words, '.top-bar .switcher-button');
  await check(board.name, '.dashboard-row');
  const bar = await page.evaluate(() => [document.querySelector('.top-bar').getBoundingClientRect().bottom, document.querySelector('.switcher-button').getBoundingClientRect().bottom, document.querySelector('.page-body').getBoundingClientRect().top]);
  expect(bar[1]).toBeLessThanOrEqual(bar[0]);
  expect(bar[0]).toBeLessThanOrEqual(bar[2]);
  await page.locator('.switcher-button').click();
  await check(board.name, '.switcher-popover');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Account: / }).click();
  await check(me.displayName, '.account-popover');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^More for/ }).click();
  await page.getByRole('menuitem', { name: 'Set as default for others' }).click();
  await check(LONG, 'dialog form');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^More for/ }).click();
  await page.getByRole('menuitem', { name: 'Rename or change address' }).click();
  await page.locator('.address-prefix').evaluate(node => { node.textContent = 'a-long-host-name.of-a-long-network.example.test/'; });
  await check('a-long-host-name', 'dialog form');
  await page.goto('/studio/admin#access');
  await check(words, '#admin-panel');
  await page.goto('/studio/operations#logs');
  await check('the whole message', '.ops-event-row');
  await check(words, '.ops-facets');
});

for (const width of [320, 570]) test(`a long provider name is whole on a ${width} px screen`, async ({ page }) => {
  await page.setViewportSize({ width, height: 700 });
  const name = 'The identity provider of the whole big house and all of its many gardens and neighbours too';
  await open(page, '/studio/admin#groups', 'admin', { 'GET /studio/auth/admin/overview': { ...admins(), oidc: { name }, groups: [{ id: 'g1', kind: 'idp', name: 'Family', memberCount: 1 }] } });
  await expect(page.locator('.nav-title', { hasText: name })).toBeVisible();
  expect.soft(await problems(page, '.nav-title')).toEqual([]);
  await page.getByRole('button', { name: 'New group' }).click();
  await expect(page.getByRole('radio', { name })).toBeVisible();
  expect(await problems(page, 'dialog form')).toEqual([]);
});

test('pressing Esc again and again never closes a dialog that holds typed text', async ({ page }) => {
  await open(page, '/studio/admin#groups', 'admin', { 'GET /studio/auth/admin/overview': { ...admins(), groups: [{ id: 'g1', name: 'Family', kind: 'local', memberCount: 0 }] } });
  await page.locator('.nav-row', { hasText: 'Family' }).click();
  const family = page.getByRole('dialog', { name: 'Family' }), question = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await family.getByRole('textbox', { name: 'Name' }).pressSequentially(' typed');
  for (let press = 1; press <= 8; press++) {
    await page.keyboard.press('Escape');
    await expect(question, `press ${press}`).toHaveCount(press % 2);
    await expect(page.locator('dialog[open][aria-label="Family"]'), `press ${press}`).toHaveCount(1);
  }
  await expect(family.getByRole('textbox', { name: 'Name' })).toHaveValue('Family typed');
  await family.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('pressing Esc again and again never closes a dialog that has to stay open', async ({ page }) => {
  const press = async (dialog, asked) => {
    for (let times = 1; times <= 8; times++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      await expect(dialog, `press ${times}`).toBeVisible();
      await expect(page.locator('dialog[open]'), `press ${times}`).toHaveCount(1);
      await asked?.();
    }
  };
  const main = overview({ mainNeedsAddress: true, dashboards: [dashboard('default', { name: 'Main', slug: null, path: null })] });
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': main });
  const address = page.getByRole('dialog').getByRole('textbox');
  await address.fill('typed-address');
  await press(page.getByRole('dialog'), () => expect(address).toHaveValue('typed-address'));

  await page.unrouteAll();
  await open(page, '/studio/admin#backups', 'admin', {
    'GET /studio/api/backups': { backups: [{ name: 'one.tar.gz', createdAt: '2026-01-02T03:04:05Z', bytes: 2048 }] },
    'POST /studio/api/backups': { restarting: true, start: 'same' }, 'GET /studio/live': { start: 'same' },
  });
  await page.locator('.nav-row', { hasText: 'KB' }).click();
  await page.getByRole('button', { name: 'Restore this backup' }).click();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await press(page.getByRole('dialog', { name: 'Restoring' }));
});

test('a notice for a skipped person is in sight while the dialog for others stays open, and a dashboard shared with nobody can be set', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const view = { ...admins(), dashboards: [{ id: 'one', name: 'One', archived: false }, { id: 'two', name: 'Two', archived: false }] };
  view.users.push(...Array.from({ length: 30 }, (_, index) => person('p' + index)), person('zed'));
  await open(page, '/studio/dashboards', 'dashboards', {
    'GET /studio/api/overview': overview({ dashboards: [dashboard('one', { name: 'One', path: null })] }),
    'GET /studio/auth/admin/overview': view,
    'POST /studio/auth/admin/update': body => {
      if (body.id === 'zed') return BROKEN;
      view.users.find(user => user.id === body.id).defaultDashboardId = body.id === 'p1' ? 'two' : body.defaultDashboardId;
      return { ...view, changedElsewhere: body.id === 'p1' ? ['defaultDashboardId'] : [] };
    },
  });
  await page.getByRole('button', { name: 'More for One' }).click();
  await expect(page.getByRole('menuitem', { name: 'Set as default for others' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Set as default for others' }).press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('switch').first()).toBeFocused();
  for (const name of ['p0', 'p1', 'zed']) await dialog.getByRole('switch', { name, exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  const skipped = dialog.locator('.notice', { hasText: 'Saved, except “p1”.' });
  await expect(skipped).toBeVisible();
  await expect.poll(() => skipped.evaluate(node => { const box = node.getBoundingClientRect(); return [box.top + 4, box.bottom - 4].every(y => node.contains(document.elementFromPoint(box.left + 20, y))); })).toBe(true);
  await expect(dialog.locator('.row-item', { hasText: 'p1Two' })).toHaveCount(1);
  await expect(dialog.locator('.row-item', { hasText: 'zed' })).toContainText('Unsaved');
});

test('“Choose on the Dashboards page” asks before a typed Profile on My account is lost', async ({ page }) => {
  await open(page, '/studio/account', 'account', {});
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Robin the second');
  const questions = [];
  page.on('dialog', question => { questions.push(question.type()); return question.dismiss(); });
  await page.getByRole('link', { name: 'Choose on the Dashboards page' }).click({ noWaitAfter: true });
  await expect.poll(() => questions).toEqual(['beforeunload']);
  await expect(name).toHaveValue('Robin the second');
});

test('“Choose on the Dashboards page” asks before typed changes in a person’s dialog are lost', async ({ page }) => {
  await open(page, '/studio/admin#people', 'admin', {});
  await page.locator('.nav-row', { hasText: 'sam' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Sam the second');
  const questions = [];
  page.on('dialog', question => { questions.push(question.type()); return question.dismiss(); });
  await dialog.getByRole('link', { name: 'Choose on the Dashboards page' }).click({ noWaitAfter: true });
  await expect.poll(() => questions).toEqual(['beforeunload']);
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Sam the second');
});

for (const [where, refused] of [['a typed Profile on My account', false], ['unsaved Dashboard access', false], ['a typed Profile on My account', true]]) {
  test(refused ? `a refused Sign out still asks before ${where} is lost` : `Sign out never asks once the session has ended, with ${where}`, async ({ page }) => {
    const steps = [];
    const answers = { 'POST /studio/auth/sign-out': () => { steps.push('sign-out'); return refused ? BROKEN : { ok: true, logoutUrl: null }; } };
    if (where === 'unsaved Dashboard access') {
      await open(page, '/studio/admin#access', 'admin', { ...answers, 'GET /studio/auth/admin/overview': { ...admins(), dashboards: [dashboard('one')] } });
      await page.getByRole('combobox', { name: 'Add a person or group to one' }).selectOption('user:sam');
      await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
    } else {
      await open(page, '/studio/account', 'account', answers);
      await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Robin the second');
    }
    page.on('dialog', question => { steps.push(question.type()); return question.dismiss(); });
    page.on('request', request => { if (request.isNavigationRequest()) steps.push(new URL(request.url()).pathname); });
    await page.getByRole('button', { name: /^Account: / }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard changes' }).click({ noWaitAfter: true });
    await expect.poll(() => steps.length).toBe(2);
    expect(steps).toEqual(['sign-out', refused ? 'beforeunload' : '/studio/auth/sign-in']);
  });
}

test('while a dialog saves, Tab never reaches the page behind it and comes back into the dialog', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let saving = false;
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': overview({ dashboards: [dashboard('d1', { name: 'Home' })] }), 'POST /studio/api/dashboards': async () => { saving = true; await gate; return {}; } });
  await page.getByRole('button', { name: 'More for Home' }).click();
  await page.getByRole('menuitem', { name: 'Rename or change address' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename Home' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saving).toBe(true);
  const places = [];
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press('Tab');
    places.push(await dialog.evaluate(element => element.contains(document.activeElement) ? 'dialog' : document.activeElement === document.body ? 'nothing on the page' : 'page behind'));
  }
  expect(places).not.toContain('page behind');
  expect(places.slice(0, 2)).toContain('dialog');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toHaveCount(0);
});

const FONTS = ['', '* { letter-spacing: .6px !important }', '* { font-family: monospace !important; letter-spacing: 1.2px !important }'];

for (const [kind, name, pages] of [['short', 'Home', ['Home', 'TV', 'Net']], ['ordinary', 'Living room dashboard', ['Overview', 'Media server', 'Network', 'Garden']]])
  test(`the dashboard’s search bar sits in the middle of the top bar where ${kind} names leave room, and never jumps on a tablet`, async ({ page }) => {
    const css = await readFile(new URL('../../homepage/src/styles/studio.css', import.meta.url), 'utf8');
    for (const font of FONTS) {
      await page.setViewportSize({ width: 2400, height: 800 });
      await page.setContent(`<!doctype html><style>* { box-sizing: border-box } body { margin: 0 } button { border: 0 } a { text-decoration: none } ${css} ${font}</style><main class="studio-app">
        <header class="studio-topbar studio-topbar-search"><div class="studio-top-start"><span class="studio-brand"><svg width="30" height="30"></svg></span>
          <div class="studio-switcher"><button class="studio-switcher-button"><span class="studio-switcher-name">${name}</span><svg width="16" height="16"></svg></button></div>
          <nav class="studio-pages">${pages.map(name => `<a class="studio-page-tab" href="#a"><span class="studio-page-name">${name}</span></a>`).join('')}</nav></div>
        <button class="studio-search-bar"><svg width="16" height="16"></svg><span>Start typing…</span></button>
        <nav class="studio-top-actions"><div class="studio-account-menu"><button class="studio-icon-button studio-account-button"><svg width="17" height="17"></svg></button></div></nav></header></main>`);
      const { before, brand, edge, gap, account, need, tabs } = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const tabs = [...document.querySelectorAll('.studio-page-tab')].map(tab => tab.getBoundingClientRect().width + 4), start = box('.studio-top-start');
        const before = box('.studio-pages').left - start.left, need = Math.ceil(before + tabs.reduce((sum, tab) => sum + tab, 0));
        document.querySelector('.studio-topbar').style.setProperty('--studio-start-need', `${need}px`);
        return { before, brand: before - box('.studio-switcher').width, edge: start.left, gap: box('.studio-search-bar').left - start.right, account: box('.studio-account-button').width, need, tabs };
      });
      let last = null;
      for (const width of [681, 700, 768, 820, 860, 900, 901, 940, 980, 1010, 1022, 1023, 1024, 1025]) {
        const at = `${width} px${font && ` with ${font}`}`, inside = width - 2 * edge - 2 * gap;
        const start = Math.min(need, 360, inside - 240 - account), room = start - Math.min(before, brand + start * 0.32);
        const middle = inside - 240 >= 2 * Math.min(need, 360);
        await page.setViewportSize({ width, height: 800 });
        const bar = await page.evaluate(tabs => {
          const pages = document.querySelector('.studio-pages').getBoundingClientRect().width, range = document.createRange();
          let used = tabs.reduce((sum, tab) => sum + tab, 0) <= pages ? 0 : 92;
          document.querySelectorAll('.studio-page-tab').forEach((tab, index) => { used += tabs[index]; tab.style.display = index && used > pages ? 'none' : ''; });
          range.selectNodeContents(document.querySelector('.studio-page-name'));
          const search = document.querySelector('.studio-search-bar').getBoundingClientRect();
          return { pageLines: range.getClientRects().length, pages, start: document.querySelector('.studio-top-start').getBoundingClientRect().width, left: search.left, middle: (search.left + search.right) / 2 };
        }, tabs);
        expect(await problems(page, '.studio-topbar'), at).toEqual([]);
        if (room >= tabs[0]) expect(bar.pageLines, `${at}: ${pages[0]} on one line`).toBe(1);
        expect(bar.start, `${at}: room for the names`).toBeGreaterThan(start - 0.5);
        expect(bar.pages, `${at}: room for the page tabs`).toBeGreaterThan(room - 0.5);
        expect(bar.start, `${at}: no wider than the names`).toBeLessThan((middle ? Math.max(need, (inside - (width - 2 * edge) * 0.44) / 2) : start) + 1);
        if (middle) expect(Math.abs(bar.middle - width / 2), `${at}: in the middle`).toBeLessThanOrEqual(1);
        if (last) expect(Math.abs(bar.left - last.left), `${last.width} to ${at}`).toBeLessThanOrEqual(width - last.width);
        last = { width, left: bar.left };
      }
    }
  });

test('a select in a settings row shows its arrow and keeps room for it', async ({ page }) => {
  const selects = [];
  for (const [path, name, row] of [['/studio/account', 'account'], ['/studio/admin#people', 'admin', 'sam']]) {
    await open(page, path, name, {});
    if (row) await page.locator('.nav-row', { hasText: row }).click();
    await expect(page.locator('.row-control select').first()).toBeVisible();
    selects.push(...await page.locator('.row-control select').evaluateAll(found => found.map(select => ({ name: select.getAttribute('aria-label') || select.id, image: getComputedStyle(select).backgroundImage, right: parseFloat(getComputedStyle(select).paddingRight) }))));
  }
  expect(selects.length).toBeGreaterThan(1);
  for (const select of selects) {
    expect(select.image, select.name).not.toBe('none');
    expect(select.right, select.name).toBeGreaterThanOrEqual(22);
  }
});

test('one box holds both parts of a dashboard address', async ({ page }) => {
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ mainNeedsAddress: true, dashboards: [dashboard('default', { name: 'Main', slug: null, path: null })] }) });
  const address = page.getByRole('dialog').locator('.address-input');
  await expect(address).toBeVisible();
  const look = await address.evaluate(box => {
    const rect = element => element.getBoundingClientRect(), outer = rect(box), prefix = rect(box.querySelector('.address-prefix'));
    return { inside: prefix.left > outer.left && prefix.right < outer.right && prefix.top >= outer.top && prefix.bottom <= outer.bottom, ring: getComputedStyle(box).boxShadow, own: getComputedStyle(box.querySelector('input')).boxShadow };
  });
  expect(look.inside).toBe(true);
  expect(look.ring).toMatch(/inset/);
  expect(look.own).toBe('none');
});

test('the field for adding a group keeps its own box beside the chips', async ({ page }) => {
  const view = { ...admins(), oidc: { name: 'Example SSO', redirectUri: '', backchannelLogoutUri: '', refreshMinutes: 1, lastSignIn: { refreshToken: false } } };
  view.settings.oidc.adminGroups = ['family'];
  await open(page, '/studio/admin#sign-in', 'admin', { 'GET /studio/auth/admin/overview': view });
  const fields = page.locator('.chips input');
  await expect(fields.first()).toBeVisible();
  const edges = await fields.evaluateAll(found => found.map(field => getComputedStyle(field).boxShadow));
  expect(edges.length).toBeGreaterThan(1);
  for (const edge of edges) expect(edge).toMatch(/^rgb\([^)]+\) 0px 0px 0px 1px inset$/);
});
