import { addInformation, expect, openEditor, test } from '../helpers/dashboard.mjs';
import { seedNative } from '../helpers/engineering.mjs';

test('fillers: a heading and a note show on the dashboard, a note stays text, and a spacer is invisible there', async ({ page }) => {
  await openEditor(page);
  await addInformation(page, 'Heading', 'text: Media\n');
  await addInformation(page, 'Note', 'text: "Guest Wi-Fi: Garden\\n<b>not bold</b> https://wiki.example.test/a."\n');
  await addInformation(page, 'Spacer', '{}\n');
  await expect(page.locator('.studio-filler-spacer')).toBeVisible();
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { level: 2, name: 'Media' })).toBeVisible();
  const note = page.locator('.studio-filler-note');
  await expect(note).toContainText('<b>not bold</b>');
  await expect(note.locator('b')).toHaveCount(0);
  await expect(note.getByRole('link', { name: 'https://wiki.example.test/a' })).toHaveAttribute('rel', 'noopener noreferrer');
  const spacer = page.locator('[data-panel-kind="informationWidget"]').filter({ has: page.locator('.studio-filler-spacer') });
  await expect(spacer).toHaveCSS('box-shadow', 'none');
  await expect(spacer.locator('.studio-filler-spacer > span')).toBeHidden();
});

test('Show on keeps a widget off the layouts it leaves out', async ({ page, request }) => {
  await seedNative(request, {
    widgetsYaml: JSON.stringify([{ greeting: { text: 'Everywhere' } }, { greeting: { text: 'Desktop only' } }]),
  }, board => {
    const only = board.panels.find(panel => panel.nativeLocator?.index === 1);
    only.behaviour = { showOn: 'desktop' };
  });
  await page.goto('/dashboard');
  await expect(page.getByText('Desktop only', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Everywhere', { exact: true })).toBeVisible();
  await expect(page.getByText('Desktop only', { exact: true })).toBeHidden();
});

test('the search bar sits in the top bar on wide screens and the icon replaces it on phones', async ({ page }) => {
  await page.goto('/dashboard');
  const search = page.getByRole('button', { name: 'Search', exact: true });
  await expect(search).toHaveCount(1);
  await expect(search).toHaveClass(/studio-search-bar/);
  await expect(search).toContainText('Start typing');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(search).toHaveCount(1);
  await expect(search).toHaveClass(/studio-search-icon/);
});

test('on a wide screen the widget editor docks beside the board and keeps the desktop layout', async ({ page, request }) => {
  await seedNative(request, { widgetsYaml: JSON.stringify([{ greeting: { text: 'Docked fixture' } }, { greeting: { text: 'Second fixture' } }]) });
  await openEditor(page);
  await page.getByRole('button', { name: 'Edit Greeting', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveClass(/studio-dialog-docked/);
  await expect(page.getByText('Docked fixture', { exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Layout size' }).getByRole('button', { name: 'Desktop', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await dialog.evaluate(element => element.matches(':modal'))).toBe(false);
  const room = await dialog.evaluate(element => element.getBoundingClientRect().width + 64);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(room + 1);
  const panelLeft = await dialog.evaluate(element => element.getBoundingClientRect().left);
  const edited = page.locator('.studio-panel').filter({ hasText: 'Docked fixture' }).first();
  await expect.poll(async () => (await edited.boundingBox()).x + (await edited.boundingBox()).width).toBeLessThanOrEqual(panelLeft);
  await page.getByRole('button', { name: 'Edit Greeting 2', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Edit Greeting 2' })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Data', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit Greeting', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByRole('dialog')).not.toHaveClass(/studio-dialog-docked/);
});

function topBarProblems() {
  const bar = document.querySelector('.studio-topbar');
  const shown = [...document.querySelectorAll('.studio-topbar :is(.studio-switcher-name, .studio-page-name, .studio-page-more, .studio-account-name, [role="menuitem"]), .studio-menu-label')].filter(node => node.checkVisibility({ visibilityProperty: true }));
  const problems = shown.flatMap(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = [...range.getClientRects()];
    const found = !node.closest('.studio-pages-scroll') && lines.some(line => line.left < -1 || line.right > innerWidth + 1) ? [`${node.textContent}: off the screen`] : [];
    for (let holder = node; holder && holder !== document.body; holder = holder.parentElement) {
      const style = getComputedStyle(holder);
      if (style.position === 'fixed' || holder.matches('.studio-pages-scroll')) break;
      if (style.overflow === 'visible' || /auto|scroll/.test(style.overflowX + style.overflowY)) continue;
      const box = holder.getBoundingClientRect();
      if (lines.some(line => line.left < box.left - 1 || line.right > box.right + 1 || line.top < box.top - 2 || line.bottom > box.bottom + 2)) found.push(`${node.textContent}: cut by ${holder.className}`);
    }
    return found;
  });
  const parts = [...bar.querySelectorAll('.studio-brand, .studio-switcher-button, .studio-pages > a, .studio-pages > button, .studio-pages-scroll, .studio-search-bar, .studio-top-actions > button, .studio-account-button')].filter(node => node.checkVisibility()).map(node => [node.className, node.getBoundingClientRect()]);
  const edge = bar.getBoundingClientRect();
  for (const [index, [name, box]] of parts.entries()) {
    if (box.top < edge.top - 1 || box.bottom > edge.bottom + 1 || box.right > edge.right + 1) problems.push(`${name}: outside the bar`);
    for (const [other, near] of parts.slice(index + 1))
      if (Math.min(box.right, near.right) - Math.max(box.left, near.left) > 1 && Math.min(box.bottom, near.bottom) - Math.max(box.top, near.top) > 1) problems.push(`${name} over ${other}`);
  }
  if (document.querySelector('.studio-canvas').getBoundingClientRect().top < edge.bottom) problems.push('the bar covers the dashboard');
  return problems;
}

for (const [kind, long] of Object.entries({ 'with spaces': 'Living room and garden '.repeat(5), 'without spaces': 'W'.repeat(100) }))
  test(`the longest names show in full in the top bar and its menus: ${kind}`, async ({ page, request }) => {
    const [name, pageName] = [long.slice(0, 100).trim().padEnd(100, 'x'), long.slice(0, 40).trim().padEnd(40, 'x')];
    await seedNative(request, { widgetsYaml: JSON.stringify([{ greeting: { text: 'Names fixture' } }]) }, board => {
      board.pages = ['home', 'p2', 'p3'].map((id, index) => ({ id, name: `${index}${pageName.slice(1)}` }));
      for (const panel of board.panels) panel.pageId = 'home';
    });
    await page.route('**/studio/api/access', async route => {
      const access = await (await route.fetch()).json();
      await route.fulfill({ json: { ...access, dashboard: { ...access.dashboard, name }, authEnabled: true, user: { username: 'robin', displayName: name, role: 'admin' } } });
    });
    await page.route('**/studio/api/overview', route => route.fulfill({ json: { dashboards: [{ id: 'other', name, path: '/other' }] } }));
    for (const width of [320, 360, 390, 690, 768, 900, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const address of ['/dashboard', '/dashboard/studio/edit']) {
        const where = `${address} at ${width} px`;
        await page.goto(address);
        await expect(page.locator('.studio-switcher-name'), where).toHaveText(name);
        await expect(page.locator('.studio-page-name').filter({ visible: true }).first(), where).toBeVisible();
        await expect.poll(() => page.evaluate(topBarProblems), { message: where }).toEqual([]);
        await page.getByRole('button', { name: /Open the menu$/ }).click();
        await expect(page.getByRole('menuitem', { name, exact: true }), where).toBeVisible();
        expect(await page.evaluate(topBarProblems), `${where}, dashboards menu`).toEqual([]);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: `Account: ${name}` }).click();
        await expect(page.locator('.studio-account-name'), where).toBeVisible();
        expect(await page.evaluate(topBarProblems), `${where}, account menu`).toEqual([]);
        await page.keyboard.press('Escape');
        if (address === '/dashboard') await page.locator('.studio-page-more').click();
        else await page.getByRole('button', { name: /page options$/ }).first().click();
        await expect(page.locator('.studio-menu'), where).toBeVisible();
        expect(await page.evaluate(topBarProblems), `${where}, page menu`).toEqual([]);
      }
    }
  });

test("a new or renamed page's tab and its options button end inside a full tab strip", async ({ page, request }) => {
  const outside = () => {
    const strip = document.querySelector('.studio-pages-scroll').getBoundingClientRect();
    const tab = document.querySelector('.studio-pages-scroll .studio-page-tab[aria-current="page"]');
    return [tab, ...tab.querySelectorAll('button')].filter(node => {
      const box = node.getBoundingClientRect();
      return box.left < strip.left - 1 || box.right > strip.right + 1;
    }).map(node => node.className);
  };
  for (const width of [1440, 390]) {
    await seedNative(request, { widgetsYaml: JSON.stringify([{ greeting: { text: 'Pages fixture' } }]) }, board => {
      board.pages = Array.from({ length: 19 }, (_, index) => ({ id: `p${index}`, name: `Room ${index + 1} and its sensors, east and west side`.slice(0, 40) }));
      for (const panel of board.panels) panel.pageId = 'p0';
    });
    await page.setViewportSize({ width, height: 900 });
    await openEditor(page);
    expect(await page.locator('.studio-pages-scroll').evaluate(strip => strip.scrollWidth > strip.clientWidth), `the strip is full at ${width} px`).toBe(true);
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByRole('textbox', { name: 'Page name' }).fill('Garage and workshop cameras, north side');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Garage and workshop cameras, north side page options' })).toBeAttached();
    await expect.poll(() => page.evaluate(outside), { message: `new page at ${width} px` }).toEqual([]);
    await page.getByRole('button', { name: 'Garage and workshop cameras, north side', exact: true }).press('F2');
    await page.getByRole('textbox', { name: 'Page name' }).fill('Garage, workshop and the garden cameras');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Garage, workshop and the garden cameras page options' })).toBeAttached();
    await expect.poll(() => page.evaluate(outside), { message: `renamed page at ${width} px` }).toEqual([]);
  }
});
