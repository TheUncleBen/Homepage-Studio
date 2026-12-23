import { expect, origin, test } from '../helpers/dashboard.mjs';
import { seedNative } from '../helpers/engineering.mjs';

const ICONS = {
  'Material icon': 'mdi-home',
  'Simple icon': 'si-github',
  'Selfhst icon': 'sh-immich.svg',
  'Built-in icon': 'sonarr.png',
  'Unknown icon': 'studio-test-no-such-logo.png',
};

test('every named icon is asked of Studio only, and the included ones are drawn', async ({ page, request }) => {
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Fixtures: Object.entries(ICONS).map(([name, icon]) => ({ [name]: { href: 'https://example.test/', icon } })) }]),
  }, board => {
    board.panels.filter(panel => panel.kind === 'service').forEach((panel, index) => { panel.rect = { x: (index % 3) * 6, y: Math.floor(index / 3) * 4, w: 5, h: 3 }; });
  });
  const hosts = new Set();
  const answers = new Map();
  page.on('request', sent => { const url = new URL(sent.url()); if (/^https?:$/.test(url.protocol)) hosts.add(url.origin); });
  page.on('response', answer => { const { pathname } = new URL(answer.url()); if (pathname.startsWith('/studio-icons/')) answers.set(pathname, answer); });
  await page.goto('/dashboard');
  const card = name => page.locator(`[data-panel-kind="service"][aria-label="${name}"]`);
  for (const name of Object.keys(ICONS)) await expect(card(name)).toBeVisible();
  const addresses = ['/studio-icons/mdi/home.svg', '/studio-icons/si/github.svg', '/studio-icons/sh/immich.webp', '/studio-icons/webp/sonarr.webp', '/studio-icons/webp/studio-test-no-such-logo.webp'];
  await expect.poll(() => addresses.filter(address => !answers.has(address)), { timeout: 30000 }).toEqual([]);
  expect([...hosts]).toEqual([new URL(origin).origin]);

  for (const [name, address] of [['Material icon', addresses[0]], ['Simple icon', addresses[1]]]) {
    expect(answers.get(address).status()).toBe(200);
    expect(answers.get(address).headers()['content-security-policy']).toContain('sandbox');
    const drawn = await card(name).locator('div[style*="mask"]').first().evaluate(element => {
      const box = element.getBoundingClientRect();
      return { mask: getComputedStyle(element).maskImage, visible: box.width > 0 && box.height > 0 };
    });
    expect(drawn.mask).toContain(address);
    expect(drawn.visible).toBe(true);
  }
  const width = address => page.locator(`img[src$="${address}"]`).first().evaluate(image => image.naturalWidth);
  await expect.poll(() => width(addresses[3])).toBeGreaterThan(0);
  if (answers.get(addresses[2]).status() === 200) await expect.poll(() => width(addresses[2])).toBeGreaterThan(0);
  else expect(answers.get(addresses[2]).status()).toBe(404);
  expect(answers.get(addresses[4]).status()).toBe(404);
});
