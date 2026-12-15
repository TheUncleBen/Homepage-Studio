import { DASHBOARDS, HOME, expect, openEditor, resetDashboard, saveFiles, test } from '../helpers/dashboard.mjs';
import { archiveFixtures, fixtureId, registryMutation } from '../helpers/dashboards.mjs';

// Hostile-data sweep: names and text an administrator or an imported file may
// hold. Every value must show as plain text, never run as markup or script,
// and never push the page wider than the window.
const MARKUP = '<img src=x onerror="window.__studioHostile=1">';
const SCRIPT = '<script>window.__studioHostile=1</script>';
const LONG = 'W'.repeat(240);
const RTL = 'مرحبا بالعالم ‮abc‬ שלום';
const EMOJI = '🧪 👩🏽‍💻 🏳️‍🌈 Ζ̸̢̛a̵l̴g̷o̶';
// Link targets that would run script if followed.
const SCRIPT_LINKS = { 'Script link': 'javascript:window.__studioHostile=1', 'Data link': 'data:text/html,<script>opener.__studioHostile=1</script>' };

// The page's own JSON data legitimately carries the escaped text, so only an
// element made from the hostile value itself counts as inserted markup.
async function expectNoScriptRan(page) {
  expect(await page.evaluate(() => window.__studioHostile), 'Hostile markup never runs').toBeUndefined();
  const inserted = await page.evaluate(() => document.querySelectorAll('img[src="x"]').length + [...document.scripts].filter(script => script.textContent.trim() === 'window.__studioHostile=1').length);
  expect(inserted, 'Hostile markup is never inserted as elements').toBe(0);
}

async function expectNoHorizontalOverflow(page, where) {
  const sizes = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(sizes.scroll, `${where} stays within the window width`).toBeLessThanOrEqual(sizes.client + 1);
}

test('hostile names and text show as plain text without running or widening the page', async ({ page, request }) => {
  const suffix = fixtureId();
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.dismiss().catch(() => {}); });
  const services = [MARKUP, LONG, RTL, EMOJI].map((name, index) => ({ [`${name} ${index}`]: { href: 'https://example.test/', description: SCRIPT } }));
  for (const [name, href] of Object.entries(SCRIPT_LINKS)) services.push({ [`${name} service`]: { href, description: 'Hostile link target' } });
  const ids = [];
  try {
    await saveFiles(request, {
      servicesYaml: JSON.stringify([{ [`${MARKUP} group`]: services }]),
      widgetsYaml: JSON.stringify([{ greeting: { text: `${SCRIPT} ${LONG}` } }]),
      bookmarksYaml: JSON.stringify([{ Links: Object.entries(SCRIPT_LINKS).map(([name, href]) => ({ [`${name} bookmark`]: [{ href, abbr: 'HL' }] })) }]),
    });
    const names = [`${MARKUP.slice(0, 60)} ${suffix}`, `${'N'.repeat(91)} ${suffix}`, `${RTL} ${suffix}`];
    for (const [index, name] of names.entries()) {
      const created = await registryMutation(request, 'create', { name, slug: `hostile-${index}-${suffix}` });
      ids.push(created.dashboard.id);
    }

    await page.goto(HOME);
    await expect(page.getByText(`${MARKUP} 0`, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText(`${RTL} 2`, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expectNoScriptRan(page);
    await expectNoHorizontalOverflow(page, 'The dashboard');

    // Following a javascript: or data: target never runs it on the dashboard.
    for (const name of Object.keys(SCRIPT_LINKS)) for (const kind of ['service', 'bookmark']) {
      const link = page.getByRole('link', { name: new RegExp(`${name} ${kind}`) }).filter({ visible: true }).first();
      await expect(link).toBeVisible();
      const popup = page.waitForEvent('popup', { timeout: 1500 }).catch(() => null);
      await link.click({ modifiers: [] }).catch(() => {});
      const opened = await popup;
      if (opened) {
        // A link that opens a new window would run there: check that window too.
        await opened.waitForLoadState().catch(() => {});
        expect(await opened.evaluate(() => window.__studioHostile), `${name} ${kind} runs nothing in the window it opens`).toBeUndefined();
        expect(opened.url(), `${name} ${kind} never opens a data: page`).not.toMatch(/^data:/);
        await opened.close();
      }
      if (!page.url().endsWith(HOME)) await page.goto(HOME);
      await expectNoScriptRan(page);
    }

    await openEditor(page);
    await expect(page.getByText(`${EMOJI} 3`, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expectNoScriptRan(page);
    await expectNoHorizontalOverflow(page, 'The editor');

    await page.goto(DASHBOARDS);
    for (const name of names) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await expectNoScriptRan(page);
    await expectNoHorizontalOverflow(page, 'The Dashboards page');

    // A phone-width window is where long unbroken text most often escapes.
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(HOME);
    await expect(page.getByText(`${MARKUP} 0`, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, 'The dashboard at 320 px');
    await page.goto(DASHBOARDS);
    await expect(page.getByRole('heading', { name: names[1], exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'The Dashboards page at 320 px');
    await expectNoScriptRan(page);
    expect(dialogs, 'No alert, confirm or prompt opens').toEqual([]);
  } finally {
    await page.setViewportSize({ width: 1440, height: 1080 });
    await resetDashboard(request);
    await page.goto(HOME);
    await archiveFixtures(request, ids);
  }
});
