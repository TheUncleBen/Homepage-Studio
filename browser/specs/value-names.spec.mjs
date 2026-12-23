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

const ROUND = {
  Gauge: { type: 'gauge' },
  'Donut and legend': { type: 'pie', legend: 'beside' },
  'Donut alone': { type: 'pie', legend: 'off' },
};
const WIDTHS = { 240: 4, 354: 6, 600: 10 };
const WHOLE = 'Transcodes waiting for hardware decoders';

function cutNames(panel) {
  const names = [...panel.querySelectorAll('.studio-value-label, .studio-bar-label, .studio-chart-name, .studio-chart-hole .studio-chart-centre')];
  const drawn = names.filter(name => name.checkVisibility());
  const hidden = names.filter(name => !drawn.includes(name) && !name.closest('.studio-chart-legend') && !drawn.some(other => other.textContent === name.textContent));
  return [...hidden.map(name => `${name.textContent}: not drawn`), ...drawn.flatMap(name => {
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
  })];
}

function outsideHole(panel) {
  const round = panel.querySelector('.studio-chart-round').getBoundingClientRect();
  const [x, y, hole] = [(round.left + round.right) / 2, (round.top + round.bottom) / 2, Math.min(round.width, round.height) * 0.34 + 1];
  return [...panel.querySelectorAll('.studio-chart-hole > *')].filter(part => {
    const range = document.createRange();
    range.selectNodeContents(part);
    return [...range.getClientRects()].some(line => Math.hypot(Math.max(x - line.left, line.right - x), Math.max(y - line.top, line.bottom - y)) > hole);
  }).map(part => part.textContent);
}

async function answerWith(page, values) {
  const labels = Object.keys(values);
  await page.route('**/api/services/proxy?**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(Object.fromEntries(labels.map((name, index) => ['abc'[index], values[name]]))) }));
  await page.route('**/studio/api/history?**', route => {
    const at = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      fields: labels.map(name => ({ field: name, label: name, format: 'plain' })),
      points: [at - 1800000, at].map(time => [time, ...Object.values(values)]),
      latest: { at, values },
    }) });
  });
}

async function seedRound(request, labels, blocks) {
  const panels = Object.entries(blocks).flatMap(([kind, block]) => Object.entries(WIDTHS).map(([width, w]) => ({ name: `${kind} ${width}`, width: Number(width), w, block })));
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Names: panels.map(({ name }) => ({ [name]: { widget: {
      type: 'customapi', url: 'https://metrics.example.test/',
      mappings: labels.map((text, index) => ({ field: 'abc'[index], label: text, format: 'number' })),
    } } })) }]),
  }, board => {
    panels.forEach(({ name, w, block }, index) => {
      const panel = board.panels.find(entry => entry.title === name);
      panel.rect = { x: [0, 4, 10][index % 3], y: Math.floor(index / 3) * 5, w, h: 5 };
      panel.look = { blocks: [{ id: 'b1', values: block.type === 'gauge' ? labels.slice(0, 1) : labels, ...block }] };
    });
  });
  return panels;
}

async function openRound(page, panels, check) {
  await page.setViewportSize({ width: 1536, height: 1080 });
  await page.goto('/dashboard');
  for (const { name, width } of panels) {
    const panel = page.locator('.studio-panel').filter({ has: page.getByText(name, { exact: true }) }).first();
    await panel.scrollIntoViewIfNeeded();
    await expect(panel.locator('.studio-chart-round, svg.studio-chart-gauge')).toBeVisible();
    expect(Math.abs((await panel.boundingBox()).width - width), `${name} is about ${width} px wide`).toBeLessThanOrEqual(20);
    await check(panel, name);
  }
}

for (const [kind, label] of Object.entries({ 'with spaces': WHOLE, 'without spaces': WORD }))
  test(`the longest name shows in full under a gauge and with a donut: ${kind}`, async ({ page, request }) => {
    await answerWith(page, { [label]: 70, Checks: 30 });
    const panels = await seedRound(request, [label, 'Checks'], ROUND);
    await openRound(page, panels, async (panel, name) => {
      await expect(panel.locator('.studio-chart-name').filter({ hasText: label, visible: true }).first(), name).toBeVisible();
      await expect.poll(() => panel.evaluate(cutNames), { message: name }).toEqual([]);
      if (name.startsWith('Donut')) await expect.poll(() => panel.evaluate(outsideHole), { message: name }).toEqual([]);
    });
  });

test("a pie's total stands beside the pie, never over it", async ({ page, request }) => {
  await answerWith(page, { Used: 70, Free: 30, Total: 100 });
  const panels = await seedRound(request, ['Used', 'Free', 'Total'], { Pie: { type: 'pie', style: 'pie' }, Donut: { type: 'pie' } });
  await openRound(page, panels, async (panel, name) => {
    await expect.poll(() => panel.evaluate(node => {
      const [pie, total] = ['.studio-chart-round', '.studio-chart-numbers'].map(part => node.querySelector(part).getBoundingClientRect());
      return total.left >= pie.right || total.right <= pie.left || total.top >= pie.bottom || total.bottom <= pie.top;
    }), { message: name }).toBe(true);
  });
});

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
