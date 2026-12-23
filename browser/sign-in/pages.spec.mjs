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
