import { expect, test } from '../helpers/dashboard.mjs';
import { seedNative } from '../helpers/engineering.mjs';

const SIZES = [[4, 3], [4, 5], [6, 3], [8, 4], [12, 2], [20, 3]];
const TEXTS = [{}, { textSize: 'small' }, { textSize: 'large' }, { text: 'fixed', textSize: 'small' }, { text: 'fixed', textSize: 'large' }];
const HEADERS = [{}, { logoPos: 'above' }, { header: 'name' }];
const CARDS = SIZES.flatMap(([w, h], row) => TEXTS.map((text, column) => ({
  name: `Server ${row * TEXTS.length + column}`, w, h, look: { ...text, ...HEADERS[(row + column) % HEADERS.length] },
})));
const buttons = page => page.locator('.studio-investigate-button');

async function withAccess(page, operations) {
  await page.route('**/studio/api/access', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ authEnabled: true, level: 'view', dashboard: { id: 'default', name: 'Home' }, user: { displayName: 'Sam', username: 'sam', role: 'user' }, operations }),
  }));
  await page.route('**/studio/api/panel-status', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"available":false,"panels":{}}' }));
  await page.route('**/api/siteMonitor?**', route => {
    const down = new URL(route.request().url()).searchParams.get('serviceName').endsWith('3');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: down ? 503 : 200, latency: 12 }) });
  });
}

async function seedCards(request) {
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Fixtures: CARDS.map(({ name }) => ({ [name]: { icon: 'mdi-server', href: 'https://example.test/', siteMonitor: 'https://up.example.test/' } })) }]),
  }, board => {
    let x = 0, y = 0, tallest = 0;
    for (const card of CARDS) {
      if (x + card.w > 24) { x = 0; y += tallest; tallest = 0; }
      const panel = board.panels.find(entry => entry.title === card.name);
      panel.rect = { x, y, w: card.w, h: card.h };
      panel.look = card.look;
      x += card.w;
      tallest = Math.max(tallest, card.h);
    }
  });
}

const measure = page => page.locator('.studio-panel').evaluateAll(panels => panels.map(panel => {
  const box = selector => panel.querySelector(selector)?.getBoundingClientRect();
  const icon = box('.studio-investigate-button svg');
  const button = box('.studio-investigate-button');
  const dot = box('.studio-status-dot');
  const card = panel.getBoundingClientRect();
  return {
    name: panel.getAttribute('aria-label'),
    apart: icon && dot && dot.height > 0 ? Math.abs(icon.y + icon.height / 2 - dot.y - dot.height / 2) : Infinity,
    size: button && [button.width, button.height].map(value => Math.round(value)),
    inside: Boolean(button) && button.left >= card.left && button.right <= card.right && button.top >= card.top && button.bottom <= card.bottom,
  };
}));

async function expectOneRow(page, size) {
  await expect(buttons(page)).toHaveCount(CARDS.length);
  await expect(page.locator('.studio-status-up, .studio-status-down')).toHaveCount(CARDS.length);
  await expect.poll(async () => (await measure(page)).filter(card => !(card.apart <= 0.5) || !card.inside || String(card.size) !== String(size))).toEqual([]);
}

test('the status dot and the Investigate icon share one row on every card and text size, at rest and on hover', async ({ page, request }) => {
  await withAccess(page, { monitoring: false, logs: true });
  await seedCards(request);
  await page.goto('/dashboard');
  await expectOneRow(page, [36, 30]);
  for (const index of [0, 7, 14, 21, 28]) {
    await page.locator('.studio-panel').nth(index).hover();
    await expectOneRow(page, [36, 30]);
    await buttons(page).nth(index).hover();
    await expectOneRow(page, [36, 30]);
  }
});

test('the Investigate button opens the same sheet from the keyboard as the menu does, and is only there with access', async ({ page, request }) => {
  await withAccess(page, { monitoring: true, logs: false });
  await seedCards(request);
  await page.goto('/dashboard');
  const button = page.getByRole('button', { name: 'Investigate Server 0', exact: true });
  await expect(button).toHaveAttribute('title', 'Investigate');
  await button.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: /^Server 0: what’s happening/ });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.locator('.studio-panel[aria-label="Server 0"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Investigate', exact: true }).click();
  await expect(sheet).toBeVisible();
  await page.unroute('**/studio/api/access');
  await withAccess(page, { monitoring: false, logs: false });
  await page.reload();
  await expect(page.locator('.studio-status-up').first()).toBeVisible();
  await expect(buttons(page)).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('the status dot and the Investigate icon share one row and the button is large enough to tap', async ({ page, request }) => {
    await withAccess(page, { monitoring: true, logs: true });
    await seedCards(request);
    await page.goto('/dashboard');
    await expectOneRow(page, [44, 44]);
    await buttons(page).first().tap();
    await expect(page.getByRole('dialog', { name: /what’s happening/ })).toBeVisible();
  });
});
