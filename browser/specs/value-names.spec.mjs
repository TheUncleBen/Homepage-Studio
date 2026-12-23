import { expect, test } from '../helpers/dashboard.mjs';
import { seedNative } from '../helpers/engineering.mjs';

const WORDS = 'Average response time over the last 24 h';
const WORD = 'W'.repeat(40);
const LONG = `Average response time ${'of every request in the last hour '.repeat(6)}`.trim();
const ARRANGEMENTS = {
  List: { type: 'numbers', arrange: 'list' },
  'List in two columns': { type: 'numbers', arrange: 'list', columns: '2' },
  Grid: { type: 'numbers', arrange: 'grid', columns: '2' },
  Row: { type: 'numbers', arrange: 'row' },
  Auto: { type: 'numbers' },
  Quiet: { type: 'quiet' },
  Big: { type: 'big' },
  Bars: { type: 'bars' },
  'Legend beside': { type: 'pie', legend: 'beside' },
  'Legend below': { type: 'pie', legend: 'below' },
  'Chart legend': { type: 'chart' },
};

function cutNames(panel) {
  return [...panel.querySelectorAll('.studio-value-label, .studio-bar-label, .studio-chart-name')].flatMap(name => {
    const range = document.createRange();
    range.selectNodeContents(name);
    const lines = [...range.getClientRects()];
    const problems = Number.parseFloat(getComputedStyle(name).fontSize) < 10 ? [`${name.textContent}: under 10 px`] : [];
    if (!lines.length) problems.push(`${name.textContent}: not drawn`);
    for (let node = name; node && node !== panel.parentElement; node = node.parentElement) {
      if (node !== panel && getComputedStyle(node).overflow === 'visible') continue;
      const box = node.getBoundingClientRect();
      if (lines.some(line => line.left < box.left - 1 || line.right > box.right + 1 || line.top < box.top - 2 || line.bottom > box.bottom + 2))
        problems.push(`${name.textContent}: cut by ${node.className}`);
    }
    return problems;
  });
}

for (const [kind, label] of Object.entries({ words: WORDS, 'one word': WORD, 'a very long label': LONG }))
  test(`a value's name shows in full in every arrangement: ${kind}`, async ({ page, request }) => {
    const labels = ['Up', label, 'Checks'];
    await page.route('**/api/services/proxy?**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"a":99,"b":182,"c":1440}' }));
    await page.route('**/studio/api/history?**', route => {
      const at = Date.now();
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        fields: labels.map(name => ({ field: name, label: name, format: 'plain' })),
        points: [[at - 1800000, 90, 170, 1300], [at, 99, 182, 1440]],
        latest: { at, values: { Up: 99, [label]: 182, Checks: 1440 } },
      }) });
    });
    const names = Object.keys(ARRANGEMENTS);
    await seedNative(request, {
      servicesYaml: JSON.stringify([{ Names: names.map(name => ({ [name]: { widget: {
        type: 'customapi', url: 'https://metrics.example.test/',
        mappings: labels.map((text, index) => ({ field: 'abc'[index], label: text, format: 'number' })),
      } } })) }]),
    }, board => {
      names.forEach((name, index) => {
        const panel = board.panels.find(entry => entry.title === name);
        panel.rect = { x: (index % 6) * 4, y: Math.floor(index / 6) * 4, w: 4, h: 4 };
        panel.look = { blocks: [{ id: 'b1', ...ARRANGEMENTS[name], values: labels }] };
      });
    });
    for (const viewport of [{ width: 1584, height: 1080 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/dashboard');
      for (const name of names) {
        const panel = page.locator('.studio-panel').filter({ has: page.getByText(name, { exact: true }) }).first();
        await panel.scrollIntoViewIfNeeded();
        await expect(panel.getByText(label, { exact: true }).first()).toBeVisible();
        if (viewport.width > 390) expect((await panel.boundingBox()).width, `${name} is about 240 px wide`).toBeLessThanOrEqual(260);
        await expect.poll(() => panel.evaluate(cutNames), { message: `${name} at ${viewport.width} px` }).toEqual([]);
      }
    }
  });
