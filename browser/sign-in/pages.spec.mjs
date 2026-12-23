import { expect, test } from '@playwright/test';

// Studio's own pages against answers this file makes up: the deployment only
// serves their scripts and styles, so no account is needed or created. Each
// test sets what the server says, including the failures a real deployment
// rarely gives on demand.
const shell = name => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Studio</title>
<link rel="stylesheet" href="/studio/auth/assets/app.css"><script src="/studio/auth/assets/app.js" defer></script><script src="/studio/auth/assets/ops.js" defer></script></head>
<body data-page="${name}" data-deployment-name="Studio"><main id="app" class="auth-main"></main></body></html>`;

class Refused { constructor(status, code, error) { Object.assign(this, { status, body: { code, error } }); } }
const STEP_UP = new Refused(401, 'REAUTH_REQUIRED', 'Confirm it’s you to continue.');
const BROKEN = new Refused(503, 'UNAVAILABLE', 'Studio is busy.');
const CONFLICT = new Refused(409, 'DASHBOARD_REVISION_CONFLICT', 'The dashboard list changed.');

const person = (id, more = {}) => ({ id, username: id, displayName: id, role: 'member', manualRole: 'member', source: 'local', status: 'active', groupIds: [], oidcGroups: [], sessionCount: 1, createdAt: 1, factors: { password: true, totp: true, passkeys: [], backupCodesLeft: 10 }, ...more });
const admins = () => ({ users: [person('robin', { role: 'admin', manualRole: 'admin' }), person('sam', { sessionCount: 2 })], groups: [], policies: [{ id: 'default', name: 'Default', idleMinutes: 60, absoluteMinutes: null, persistent: true, stepUpMinutes: 15, maxSessions: null }], settings: { localSignIn: true, emailCode: false, deploymentName: '', oidc: { adminGroups: [], allowedGroups: [], autoCreate: false } }, grants: {}, dashboards: [], oidc: null, deploymentNameDefault: 'Studio', email: true, keyConfigured: true, currentUserId: 'robin', canDisableLocal: false });
const overview = (more = {}) => ({ authEnabled: true, mainNeedsAddress: false, revision: 'r1', archiveRetention: 30, suggestedSlug: 'dashboard', operations: false, landingId: null, user: { username: 'robin', displayName: 'Robin', role: 'admin', defaultDashboardId: null }, dashboards: [], ...more });
const dashboard = (id, more = {}) => ({ id, name: id, slug: id, path: '/' + id, archived: false, level: 'admin', audience: { groups: [], people: [] }, ...more });
const account = (more = {}) => ({ user: person('robin', { defaultDashboardId: null }), policy: admins().policies[0], sessions: [], fresh: true, oidc: null, email: true, localSignIn: true, pendingLink: null, ...more });

// Opens a page with `answers`: "METHOD /path" to a value, or a function of the request body.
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
    const value = typeof answer === 'function' ? await answer(request.postDataJSON(), request) : answer ?? new Refused(404, 'NOT_FOUND', 'Not found.');
    return route.fulfill({ status: value instanceof Refused ? value.status : 200, contentType: 'application/json', body: JSON.stringify(value instanceof Refused ? value.body : value) });
  });
  await page.goto(path);
}
// Operations with one card monitor, a page of log events, and settings that can't be loaded.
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
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Delete' })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Reset sign-in' })).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Sign out everywhere (0)' })).toBeDisabled();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.nav-row', { hasText: 'sam' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Reset sign-in' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out everywhere (2)' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Signed out everywhere.' })).toBeVisible();
});

test('signing out your own other sessions says so', async ({ page }) => {
  const view = admins();
  view.users[0].sessionCount = 3;
  await open(page, '/studio/admin#people', 'admin', { 'GET /studio/auth/admin/overview': view, 'POST /studio/auth/admin/sessions/revoke': () => admins() });
  await page.locator('.nav-row', { hasText: 'robin' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out everywhere (2)' }).click();
  await expect(page.getByText('Signed out of other sessions.')).toBeVisible();
});

test('a refused backup download asks for confirmation inside its dialog', async ({ page }) => {
  await open(page, '/studio/admin#backups', 'admin', { 'GET /studio/api/backups': { backups: [{ name: 'one.tar.gz', createdAt: '2026-01-02T03:04:05Z', bytes: 2048 }] }, 'GET /studio/api/backups/file/one.tar.gz': STEP_UP });
  await page.locator('#admin-panel .nav-row').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Download' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Confirm it’s you' })).toBeVisible();
});

test('settings that save at once go back to the saved value when the save fails', async ({ page }) => {
  await open(page, '/studio/account', 'account', { 'POST /studio/auth/account/preferences': BROKEN, 'POST /studio/auth/account/default-dashboard': BROKEN });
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
  await page.getByLabel(/^Opens at/).selectOption('one');
  await expect(page.getByLabel(/^Opens at/)).toHaveValue('');
});

test('a switch refused for a fresh confirmation goes back and asks to make the change again', async ({ page }) => {
  await open(page, '/studio/admin#sign-in', 'admin', { 'POST /studio/auth/admin/settings': STEP_UP });
  const codes = page.getByRole('switch', { name: 'Emailed sign-in codes' });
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
  // At the end of the list only Move up is left.
  await expect.poll(() => focused(page)).toBe('Move up: Alpha');

  await page.locator('.nav-row', { hasText: 'Beta' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe('Administration');
  // Cancel still returns to the row that opened the dialog.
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

// ---- Operations: what it shows, sends and fits ----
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
  // A choice under Show still wins, and other sections keep the remembered one.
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
    const today = Math.floor(Date.now() / 86400e3) * 86400e3; // a server in UTC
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

test('Find similar moves to the search box', async ({ page }) => {
  await open(page, '/studio/operations#logs', 'operations', operations());
  await page.locator('.ops-event-row').first().click();
  await page.getByRole('button', { name: 'Find similar' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.ops-event-detail')).toHaveCount(0);
  expect(await focused(page)).toBe('Search the logs');
});

// ---- Names in sentences, menus and backup codes ----

test('long names wrap at 320 px, and a direction control in one leaves the sentence alone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const name = LONG + '\u202Eabc';
  let archived = false;
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': () => overview({ dashboards: [dashboard('d1', { name, archived, path: archived ? null : '/d1' })] }), 'POST /studio/api/dashboards': () => { archived = true; return {}; } });
  await page.getByRole('button', { name: /^More for/ }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  const title = page.getByRole('dialog').getByRole('heading');
  await expect(title).toHaveText(`Archive ${name}?`);
  await expect(title.locator('bdi')).toHaveText(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click();
  const said = page.locator('.notice', { hasText: 'is archived.' });
  await expect(said).toHaveText(`${name} is archived.`);
  await expect(said.locator('bdi')).toHaveText(name);
  expect(await widerThanPage(page)).toBeLessThanOrEqual(0);
  await page.unrouteAll();
  await open(page, '/studio/account', 'account', { 'GET /studio/auth/account': account({ user: person('robin', { displayName: LONG, defaultDashboardId: null }) }) });
  await expect(page.locator('.identity-name')).toBeVisible();
  expect(await widerThanPage(page)).toBeLessThanOrEqual(0);
});

test('menus open on their first item and move with the arrow keys', async ({ page }) => {
  await open(page, '/studio/dashboards', 'dashboards', { 'GET /studio/api/overview': overview({ dashboards: [dashboard('Live')] }) });
  for (const [opener, first, second, last] of [['Studio. Open the menu', 'All dashboards', 'Administration', 'Live'], ['Account: Robin', 'My account', 'Sign out', 'Sign out'], ['More for Live', 'Make my default', 'Rename or change address', 'Archive']]) {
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
