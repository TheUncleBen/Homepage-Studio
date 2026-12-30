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

function cutNames(panel, selector = '.studio-value-label, .studio-bar-label, .studio-chart-name, .studio-chart-hole .studio-chart-centre') {
  const names = [...panel.querySelectorAll(selector)];
  const drawn = names.filter(name => name.checkVisibility());
  const hidden = names.filter(name => !drawn.includes(name) && !name.closest('.studio-chart-legend') && !drawn.some(other => other.textContent === name.textContent));
  return [...hidden.map(name => `${name.textContent}: not drawn`), ...drawn.flatMap(name => {
    const range = document.createRange();
    range.selectNodeContents(name);
    const lines = [...range.getClientRects()];
    const style = getComputedStyle(name);
    const size = Number.parseFloat(style.fontSize);
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = `${style.fontStyle} ${style.fontWeight} 100px ${style.fontFamily}`;
    const ink = pen.measureText(style.textTransform === 'uppercase' ? name.textContent.toUpperCase() : name.textContent);
    const above = ((ink.fontBoundingBoxDescent - ink.actualBoundingBoxDescent) * size) / 100;
    const problems = size < 10 ? [`${name.textContent}: under 10 px`] : [];
    if (!lines.length) problems.push(`${name.textContent}: not drawn`);
    for (let node = name; node && node !== panel.parentElement; node = node.parentElement) {
      if (node !== panel && getComputedStyle(node).overflow === 'visible') continue;
      const box = node.getBoundingClientRect();
      const under = Math.max(...lines.map(line => line.bottom - above - box.bottom));
      if (lines.some(line => line.left < box.left - 1 || line.right > box.right + 1 || line.top < box.top - 2) || under > 0.5)
        problems.push(`${name.textContent}: cut by ${node.className}${under > 0.5 ? ` (${under.toFixed(2)} px of ink)` : ''}`);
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

async function showsInFull(page, request, label, wait = {}) {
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
      if (wait.timeout) await panel.evaluate(node => node.scrollIntoView({ block: 'center' }));
      else await panel.scrollIntoViewIfNeeded();
      await expect(panel.getByText(label, { exact: true }).first()).toBeVisible(wait);
      if (viewport.width > 390) expect((await panel.boundingBox()).width, `${name} is about 240 px wide`).toBeLessThanOrEqual(260);
      await expect.poll(() => panel.evaluate(cutNames), { message: `${name} at ${viewport.width} px`, ...wait }).toEqual([]);
    }
  }
}

test(`a value's name shows in full in every arrangement: words`, ({ page, request }) => showsInFull(page, request, WORDS));
test(`a value's name shows in full in every arrangement: one word`, { tag: '@cross-engine' }, ({ page, request }) => showsInFull(page, request, WORD));
test(`a value's name shows in full in every arrangement: a very long label`, ({ page, request }) => {
  test.setTimeout(600000);
  return showsInFull(page, request, LONG, { timeout: 120000 });
});

function splitNames(panel) {
  return [...panel.querySelectorAll('.studio-value-label')].filter(name => {
    if (!name.checkVisibility() || Number.parseFloat(getComputedStyle(name).fontSize) <= 10) return false;
    const { overflowWrap, wordBreak } = name.style;
    name.style.overflowWrap = 'normal';
    name.style.wordBreak = 'normal';
    const range = document.createRange();
    range.selectNodeContents(name);
    const box = name.getBoundingClientRect();
    const split = [...range.getClientRects()].some(line => line.right > box.right + 1);
    Object.assign(name.style, { overflowWrap, wordBreak });
    return split;
  }).map(name => name.textContent);
}

test('a name is not split inside a word when the values arrive long after the page', { tag: '@cross-engine' }, async ({ page, request }) => {
  const labels = ['Up', 'Latency', 'Checks'];
  await page.route('**/api/services/proxy?**', async route => {
    await new Promise(resolve => setTimeout(resolve, 3000));
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"a":99,"b":182,"c":1440}' });
  });
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Late: [{ Late: { widget: {
      type: 'customapi', url: 'https://metrics.example.test/',
      mappings: labels.map((text, index) => ({ field: 'abc'[index], label: text, format: 'number' })),
    } } }] }]),
  }, board => {
    board.panels[0].rect = { x: 0, y: 0, w: 8, h: 5 };
    board.panels[0].look = { blocks: [{ id: 'b1', type: 'numbers', arrange: 'list', values: labels }] };
  });
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/dashboard');
    const panel = page.locator('.studio-panel').first();
    await expect(panel.getByText('1,440', { exact: true })).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1000);
    expect(await panel.evaluate(splitNames), `${width} px`).toEqual([]);
  }
});

test('a Row card too small to keep its value names whole uses the automatic arrangement', async ({ page, request }) => {
  const labels = ['Up', 'Latency', 'Checks'];
  await page.route('**/api/services/proxy?**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"a":99,"b":182,"c":1440}' }));
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Small: [{ Small: { widget: {
      type: 'customapi', url: 'https://metrics.example.test/',
      mappings: labels.map((text, index) => ({ field: 'abc'[index], label: text, format: 'number' })),
    } } }] }]),
  }, board => {
    board.panels[0].rect = { x: 0, y: 0, w: 3, h: 3 };
    board.panels[0].look = { blocks: [{ id: 'b1', type: 'numbers', arrange: 'row', values: labels }] };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/dashboard');
  const panel = page.locator('.studio-panel').first();
  await expect(panel.getByText('1,440', { exact: true })).toBeVisible();
  expect(Math.abs((await panel.boundingBox()).width - 160), 'the card is about 160 px wide').toBeLessThanOrEqual(8);
  await page.waitForTimeout(1000);
  expect(await panel.evaluate(splitNames)).toEqual([]);
});

test('a card that grows for a long name is never shown at the smallest text size first', async ({ page, request }) => {
  await answerWith(page, { Up: 99, [LONG]: 182, Checks: 1440 });
  await page.addInitScript(() => {
    window.__scales = [];
    const look = () => {
      const card = document.querySelector('.studio-panel .studio-card');
      if (card?.querySelector('.studio-value-label')) window.__scales.push(Number(card.style.getPropertyValue('--s')));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Long: [{ Long: { widget: {
      type: 'customapi', url: 'https://metrics.example.test/',
      mappings: ['Up', LONG, 'Checks'].map((text, index) => ({ field: 'abc'[index], label: text, format: 'number' })),
    } } }] }]),
  }, board => {
    board.panels[0].rect = { x: 0, y: 0, w: 4, h: 3 };
    board.panels[0].look = { blocks: [{ id: 'b1', type: 'numbers', arrange: 'list' }] };
  });
  await page.setViewportSize({ width: 1440, height: 844 });
  for (const address of ['/dashboard', '/dashboard/studio/edit']) {
    await page.goto(address);
    await expect(page.locator('.studio-panel').first().getByText('1,440', { exact: true })).toBeVisible();
    await page.waitForTimeout(1500);
    const smallest = await page.evaluate(() => Math.min(...window.__scales));
    expect(smallest, address).toBeGreaterThan(0.6);
  }
});

const OWN = '.studio-card-name strong, .studio-card-name small, .studio-card-note, .studio-filler-heading .studio-filler-text';
const NAME = `Media server in the cellar rack ${'with the long description of what it does '.repeat(5)}`.slice(0, 200).trim();
const DESCRIPTION = `Films, series and music ${'for every room of the house and the garden '.repeat(5)}`.slice(0, 200).trim();

function ownTextProblems(panel, selector) {
  const problems = [];
  for (const node of panel.querySelectorAll(selector)) {
    const style = getComputedStyle(node);
    const lines = Math.round(node.getBoundingClientRect().height / Number.parseFloat(style.lineHeight));
    const card = node.closest('.studio-card');
    const smallest = card ? Number.parseFloat(card.style.getPropertyValue('--s')) <= 0.7 : Boolean(node.closest('[data-wrap]')?.style.getPropertyValue('--studio-heading-size'));
    if (style.webkitLineClamp && style.webkitLineClamp !== 'none') problems.push(`${node.textContent.slice(0, 20)}: line clamp`);
    if (lines > 2 && !smallest) problems.push(`${node.textContent.slice(0, 20)}: ${lines} lines above the smallest size`);
    const kept = node.style.overflowWrap;
    node.style.overflowWrap = 'normal';
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = node.getBoundingClientRect();
    const split = [...range.getClientRects()].some(line => line.right > box.right + 1);
    node.style.overflowWrap = kept;
    if (split && !smallest && !/\S{30}/.test(node.textContent)) problems.push(`${node.textContent.slice(0, 20)}: word split above the smallest size`);
  }
  return problems;
}

for (const [kind, name] of Object.entries({ words: NAME, 'one word': 'W'.repeat(40) }))
  test(`card names, descriptions and headings show in full: ${kind}`, async ({ page, request }) => {
    await page.route('**/api/services/proxy?**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"a":99}' }));
    await seedNative(request, {
      servicesYaml: JSON.stringify([{ Own: [
        { [`Service ${name}`]: { href: 'https://media.example.test/', description: DESCRIPTION } },
        { [`Widget ${name}`]: { description: DESCRIPTION, widget: { type: 'customapi', url: 'https://metrics.example.test/', mappings: [{ field: 'a', label: 'Up', format: 'number' }] } } },
      ] }]),
      bookmarksYaml: JSON.stringify([{ Links: [{ [`Bookmark ${name}`]: [{ href: 'https://docs.example.test/', description: DESCRIPTION }] }] }]),
      widgetsYaml: JSON.stringify([{ heading: { text: `Heading ${name}` } }]),
    }, board => {
      board.panels.forEach((panel, index) => {
        panel.rect = panel.nativeLocator?.type === 'heading' ? { x: 0, y: 0, w: 24, h: 1 } : { x: (index % 4) * 6, y: 2, w: 6, h: 2 };
      });
    });
    for (const viewport of [{ width: 1440, height: 1080 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/dashboard');
      for (const label of ['Service', 'Widget', 'Bookmark', 'Heading']) {
        const panel = page.locator('.studio-panel').filter({ has: page.getByText(`${label} ${name}`, { exact: true }) }).first();
        await panel.scrollIntoViewIfNeeded();
        await expect(panel.getByText(`${label} ${name}`, { exact: true })).toBeVisible();
        const where = `${label} at ${viewport.width} px`;
        const drawn = label === 'Heading' && !(await panel.locator('.studio-filler-heading[data-wrap]').count()) ? '.studio-filler-heading:not(*)' : OWN;
        if (drawn !== OWN) expect(await panel.locator('.studio-filler-text').evaluate(node => node.scrollWidth <= node.clientWidth + 1), `${where}: one line in full`).toBe(true);
        await expect.poll(() => panel.evaluate(cutNames, drawn), { message: where }).toEqual([]);
        await expect.poll(() => panel.evaluate(ownTextProblems, OWN), { message: where }).toEqual([]);
        if (label === 'Bookmark') await expect(panel.getByText(DESCRIPTION, { exact: true }), where).toBeVisible();
      }
    }
  });

const LISTED = '.studio-icon-option span, .studio-icon-value, .studio-background-name, .studio-select-text, .studio-select-list > li, .studio-find-text strong, .studio-find-text small';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('names show in full in the icon chooser, images, page list, search and dropdowns', async ({ page, request }) => {
  const garden = 'Garden and greenhouse sensors, east side';
  const image = 'Holiday photograph of the harbour at sunset, summer 2026, final edit number three.png';
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Own: [{ [NAME]: { href: 'https://media.example.test/', description: DESCRIPTION } }] }]),
  }, board => {
    board.pages = [{ id: 'home', name: 'Home' }, { id: 'p2', name: garden }, { id: 'p3', name: 'Workshop and garage cameras, north side.' }];
    for (const panel of board.panels) panel.pageId = 'home';
  });
  const shown = async (where, root) => {
    await expect(root.locator(LISTED).first(), where).toBeVisible();
    await expect.poll(() => root.evaluate(cutNames, LISTED), { message: where }).toEqual([]);
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/dashboard');
  await page.locator('.studio-search-bar').click();
  await page.keyboard.type('cellar rack');
  await shown('search', page.getByRole('listbox', { name: 'Results' }));
  await page.keyboard.press('Escape');

  await page.goto('/dashboard/studio/settings');
  const settings = page.locator('dialog[open]');
  await settings.getByRole('button', { name: /^Images/ }).click();
  await settings.locator('input[type=file]').first().setInputFiles({ name: image, mimeType: 'image/png', buffer: PIXEL });
  await expect(settings.locator('.studio-background-name').filter({ hasText: 'Holiday photograph' }).first()).toBeVisible();
  await shown('images', settings);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/studio/edit');
  await page.locator('.studio-page-select').nth(1).click();
  await page.locator('.studio-page-menu-button').click();
  await page.getByRole('menuitem', { name: 'Icon…' }).click();
  const icons = page.locator('dialog[open]');
  await icons.getByRole('searchbox').or(icons.getByRole('textbox')).first().fill('abacus');
  await expect(icons.locator('.studio-icon-option').first()).toBeVisible();
  await shown('icon chooser', icons);
  await page.keyboard.press('Escape');
  await page.locator('.studio-page-select').nth(0).click();
  await page.locator('.studio-page-menu-button').click();
  await page.getByRole('menuitem', { name: 'Delete page…' }).click();
  const remove = page.locator('dialog[open]');
  await remove.locator('.studio-select-button').click();
  await expect(page.locator('.studio-select-list > li').first()).toBeVisible();
  await shown('Delete page list', page.locator('body'));
  await page.getByRole('option', { name: garden }).click();
  await shown('Delete page choice', remove);
});

const FITS = 'Network and storage for the house';

function headingDrawings(texts) {
  return texts.map(text => {
    const line = [...document.querySelectorAll('.studio-filler-heading .studio-filler-text')].find(node => node.textContent === text);
    const box = line.closest('.studio-filler-heading');
    return {
      wrapped: box.hasAttribute('data-wrap'),
      inFull: line.scrollWidth <= line.clientWidth + 1,
      size: getComputedStyle(line).fontSize,
      height: Math.round(line.closest('.studio-panel').getBoundingClientRect().height),
      lines: Math.round(line.clientHeight / Number.parseFloat(getComputedStyle(line).lineHeight)),
    };
  });
}

test('a one-row Heading that fits on one line keeps its one-line drawing on every load and after a resize', async ({ page, request }) => {
  await seedNative(request, {
    servicesYaml: JSON.stringify([{ Own: [{ 'Media server': { href: 'https://media.example.test/', description: 'Films and series' } }] }]),
    widgetsYaml: JSON.stringify([{ heading: { text: FITS } }, { heading: { text: 'Lab' } }]),
  }, board => {
    for (const panel of board.panels)
      panel.rect = panel.nativeLocator?.type !== 'heading' ? { x: 0, y: 3, w: 6, h: 2 } : { x: 0, y: board.panels.indexOf(panel) % 2, w: 8, h: 1 };
  });
  await page.setViewportSize({ width: 1440, height: 1080 });
  const texts = [FITS, 'Lab'];
  const same = async where => {
    await expect(page.getByText(FITS, { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(headingDrawings, texts).then(([long, short]) => ({ ...long, size: long.size === short.size, height: long.height === short.height })), { message: where })
      .toEqual({ wrapped: false, inFull: true, size: true, height: true, lines: 1 });
    await page.waitForTimeout(500);
    const [long, short] = await page.evaluate(headingDrawings, texts);
    expect(long, where).toEqual({ ...short, inFull: true });
    return long;
  };
  for (let load = 1; load <= 6; load += 1) {
    await page.goto('/dashboard');
    await same(`load ${load}`);
  }
  await page.goto('/dashboard/studio/edit');
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeEnabled();
  const fresh = await same('editor');
  const move = page.locator('.studio-panel').filter({ has: page.getByText(FITS, { exact: true }) }).getByRole('button', { name: /^Move .*Use arrow keys/ });
  await move.press('Shift+ArrowDown');
  await expect.poll(() => page.evaluate(headingDrawings, texts).then(([long, short]) => long.height > short.height)).toBe(true);
  await move.press('Shift+ArrowUp');
  expect(await same('taller, then one row again')).toEqual(fresh);
});

for (const [width, text] of [[390, FITS], [1440, 'Network, storage, backups and power for the house and the lab, too']]) {
  test(`a one-row Heading wraps at the same size in the editor as on the page: ${width} px`, async ({ page, request }) => {
    await seedNative(request, {
      servicesYaml: JSON.stringify([{ Own: [{ 'Media server': { href: 'https://media.example.test/', description: 'Films and series' } }] }]),
      widgetsYaml: JSON.stringify([{ heading: { text } }]),
    }, board => {
      for (const panel of board.panels)
        panel.rect = panel.nativeLocator?.type === 'heading' ? { x: 0, y: 0, w: 8, h: 1 } : { x: 0, y: 1, w: 6, h: 2 };
    });
    await page.setViewportSize({ width, height: 1080 });
    const drawing = async () => {
      await expect(page.getByText(text, { exact: true })).toBeVisible();
      await page.waitForTimeout(500);
      const [heading] = await page.evaluate(headingDrawings, [text]);
      return { wrapped: heading.wrapped, inFull: heading.inFull, size: heading.size, lines: heading.lines };
    };
    await page.goto('/dashboard');
    const shown = await drawing();
    expect(shown).toMatchObject({ wrapped: true, inFull: true, lines: 2 });
    await page.goto('/dashboard/studio/edit');
    await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeEnabled();
    expect(await drawing()).toEqual(shown);
  });
}
