import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { ICON_CACHE_DIR, ICON_LIMITS, ICON_SETS, SVG_POLICY, createIconFiles, isSafeSvg } from './icon-files.mjs';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>Home</title><path d="M10,20V14H14"/></svg>';
const webp = (size = 40, mark = 0) => { const bytes = Buffer.alloc(size, mark); bytes.write('RIFF', 0); bytes.write('WEBP', 8); return bytes; };
const CDN = 'https://cdn.jsdelivr.net/';

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); });
  return server.address().port;
}

async function fixture(t, { answer = (req, res) => { res.writeHead(404); res.end(); }, limits, offline = false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-icon-files-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const rendererDir = path.join(root, 'renderer'), stateRoot = path.join(root, 'state');
  await fs.mkdir(path.join(rendererDir, 'public/studio-icons/mdi'), { recursive: true });
  await fs.mkdir(path.join(rendererDir, 'public/studio-icons/webp'), { recursive: true });
  await fs.mkdir(stateRoot);
  await fs.writeFile(path.join(rendererDir, 'public/studio-icons/mdi/home.svg'), SVG);
  await fs.writeFile(path.join(rendererDir, 'public/studio-icons/webp/sonarr.webp'), webp());
  await fs.writeFile(path.join(root, 'secret.svg'), SVG);
  const asked = [], sourceRequests = [], warnings = [];
  const clock = { now: 1_000_000, offline };
  const source = await listen(t, (req, res) => { sourceRequests.push({ url: req.url, headers: req.headers }); answer(req, res); });
  const make = () => createIconFiles({
    rendererDir, stateRoot, limits, now: () => clock.now,
    fetch: async (url, init) => {
      asked.push({ url: String(url), init });
      if (clock.offline) throw new TypeError('fetch failed');
      return fetch(String(url).replace(CDN, `http://127.0.0.1:${source}/`), init);
    },
  });
  let icons = make();
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  let mayDownload = true;
  const port = await listen(t, (req, res) => {
    res.setHeader('content-security-policy', "frame-ancestors 'self'");
    icons.serve(req, res, { mayDownload }).catch(error => { res.writeHead(error.status || 500); res.end(); });
  });
  const get = (target, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, headers, agent: false }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, policies: res.headersDistinct['content-security-policy'], bytes: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end();
  });
  return { root, stateRoot, rendererDir, asked, sourceRequests, warnings, clock, get, kept: path.join(stateRoot, ICON_CACHE_DIR), restart() { icons = make(); }, allow(value) { mayDownload = value; }, get icons() { return icons; } };
}
const sending = (body, status = 200, headers = {}) => (req, res) => { res.writeHead(status, headers); res.end(body); };

test('an included icon is served from Studio alone, with headers that let an SVG run nothing', async t => {
  const f = await fixture(t);
  const svg = await f.get('/studio-icons/mdi/home.svg');
  assert.equal(svg.status, 200);
  assert.equal(svg.bytes.toString(), SVG);
  assert.equal(svg.headers['content-type'], 'image/svg+xml');
  assert.deepEqual(svg.policies, ["frame-ancestors 'self'", SVG_POLICY]);
  assert.equal(SVG_POLICY, "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  const logo = await f.get('/studio-icons/webp/sonarr.webp');
  assert.equal(logo.headers['content-type'], 'image/webp');
  assert.deepEqual(logo.policies, ["frame-ancestors 'self'"]);
  for (const { headers } of [svg, logo]) {
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(headers['cache-control'], 'public, max-age=604800');
  }
  assert.equal((await f.get('/studio-icons/webp/sonarr.webp', { headers: { 'if-none-match': logo.headers.etag } })).status, 304);
  const head = await f.get('/studio-icons/webp/sonarr.webp', { method: 'HEAD' });
  assert.deepEqual([head.status, head.bytes.length, head.headers['content-length']], [200, 0, '40']);
  assert.equal((await f.get('/studio-icons/webp/sonarr.webp', { method: 'POST' })).status, 405);
  assert.deepEqual(f.asked, []);
});

test('an icon without an included copy is downloaded once from its fixed source, kept and served from then on', async t => {
  const f = await fixture(t, { answer: (req, res) => sending(req.url.endsWith('.svg') ? SVG : webp())(req, res) });
  const wanted = {
    '/studio-icons/webp/newapp.webp': 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/webp/newapp.webp',
    '/studio-icons/mdi/new-icon.svg': 'https://cdn.jsdelivr.net/npm/@mdi/svg@latest/svg/new-icon.svg',
    '/studio-icons/si/newbrand.svg': 'https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/newbrand.svg',
    '/studio-icons/sh/new.app-light.webp': 'https://cdn.jsdelivr.net/gh/selfhst/icons@main/webp/new.app-light.webp',
  };
  for (const target of Object.keys(wanted)) assert.equal((await f.get(target)).status, 200, target);
  assert.deepEqual(f.asked.map(item => item.url), Object.values(wanted));
  for (const { init } of f.asked) assert.deepEqual([init.method, init.redirect, init.credentials], ['GET', 'error', 'omit']);
  for (const { headers } of f.sourceRequests) {
    assert.equal(headers['user-agent'], 'Homepage-Studio');
    for (const name of ['cookie', 'authorization', 'referer', 'origin']) assert.equal(headers[name], undefined, name);
  }
  f.clock.offline = true;
  f.restart();
  f.allow(false);
  for (const target of Object.keys(wanted)) {
    const again = await f.get(target);
    assert.equal(again.status, 200, target);
    assert.equal(again.headers['cross-origin-resource-policy'], 'same-origin');
    if (target.endsWith('.svg')) assert.equal(again.policies.at(-1), SVG_POLICY);
  }
  assert.equal(f.asked.length, 4);
  assert.equal((await fs.stat(path.join(f.kept, 'mdi/new-icon.svg'))).mode & 0o777, 0o640);
  assert.equal((await fs.stat(f.kept)).mode & 0o777, 0o750);
  assert.deepEqual(await fs.readdir(path.join(f.kept, 'mdi')), ['new-icon.svg']);
});

test('callers who want the same icon at once share one download', async t => {
  const f = await fixture(t, { answer: async (req, res) => { await wait(60); sending(webp())(req, res); } });
  const answers = await Promise.all(Array.from({ length: 12 }, () => f.get('/studio-icons/sh/shared.webp')));
  assert.deepEqual(new Set(answers.map(item => item.status)), new Set([200]));
  assert.equal(f.asked.length, 1);
});

test('at most four downloads run at once and the others wait their turn', async t => {
  let running = 0, most = 0;
  const f = await fixture(t, { answer: async (req, res) => { most = Math.max(most, ++running); await wait(30); running--; sending(webp())(req, res); } });
  const answers = await Promise.all(Array.from({ length: 13 }, (_, index) => f.get(`/studio-icons/sh/app${index}.webp`)));
  assert.ok(answers.every(item => item.status === 200));
  assert.equal(most, 4);
});

test('a name that is not a plain icon name is a clean 404 without touching disk or network', async t => {
  const f = await fixture(t, { answer: sending(SVG) });
  const reads = t.mock.method(fs, 'open');
  const names = ['Home', 'a..b', '..', '.hidden', '-a', '_a', 'a%2Fb', '..%2f..%2f..%2fsecret', 'a%00', 'a%0d%0ab', 'a%20b', 'a%3Fb', 'a%23b', 'a@latest', 'a%5cb', 'é', 'x'.repeat(101), '%zz', ''].map(encodeURI).map(name => name.replaceAll('%25', '%'));
  for (const target of [...names.map(name => `/studio-icons/mdi/${name}.svg`), '/studio-icons/mdi/home.webp', '/studio-icons/webp/sonarr.svg', '/studio-icons/webp/sonarr.png', '/studio-icons/other/home.svg', '/studio-icons/constructor/home.svg', '/studio-icons/mdi/home', '/studio-icons/index.json', '/studio-icons/sets.json', '/studio-icons/mdi/x/home.svg']) {
    const answer = await f.get(target);
    assert.equal(answer.status, 404, target);
    assert.equal(answer.bytes.length, 0, target);
    assert.equal(answer.headers['cache-control'], 'no-store');
  }
  assert.equal(reads.mock.callCount(), 0);
  assert.deepEqual(f.asked, []);
  assert.equal((await f.get(`/studio-icons/mdi/${'x'.repeat(100)}.svg`)).status, 200);
});

test('a download over its size limit is stopped while it arrives and not kept', async t => {
  let sent = 0;
  const f = await fixture(t, { answer: async (req, res) => {
    res.writeHead(200);
    res.write(req.url.endsWith('.svg') ? SVG.slice(0, -6) : webp());
    for (let index = 0; index < 400 && !res.destroyed; index++) { res.write(Buffer.alloc(16 * 1024, 32)); sent++; await wait(1); }
    res.end();
  } });
  for (const [target, limit] of [['/studio-icons/webp/big.webp', 256], ['/studio-icons/mdi/big.svg', 64]]) {
    sent = 0;
    assert.equal(ICON_SETS[target.split('/')[2]].limit, limit * 1024);
    assert.equal((await f.get(target)).status, 404, target);
    assert.ok(sent < 390, `${sent} parts were sent`);
  }
  assert.deepEqual(f.warnings, ['Icon download failed (too large): webp/big', 'Icon download failed (too large): mdi/big']);
  assert.deepEqual(await fs.readdir(path.join(f.kept, 'webp')), []);
});

test('the bytes decide what a file is, whatever the source calls it', async t => {
  const bodies = { 'html.webp': '<html></html>', 'svg.webp': SVG, 'png.webp': Buffer.from('\x89PNG\r\n\x1a\n0000000000', 'latin1'), 'webp.svg': webp(), 'json.svg': '{}', 'empty.svg': '' };
  const f = await fixture(t, { answer: (req, res) => { const name = req.url.split('/').pop(); sending(bodies[name] ?? SVG, 200, { 'content-type': name.endsWith('.webp') ? 'image/webp' : 'image/svg+xml' })(req, res); } });
  for (const name of Object.keys(bodies)) assert.equal((await f.get(`/studio-icons/${name.endsWith('.webp') ? 'sh' : 'si'}/${name}`)).status, 404, name);
  assert.ok(f.warnings.every(line => line.includes('(wrong type)')) && f.warnings.length === 6, f.warnings.join('\n'));
  for (const set of ['sh', 'si']) assert.deepEqual(await fs.readdir(path.join(f.kept, set)), []);
});

const inside = content => `<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`;
const REFUSED = {
  'a script': inside('<script>alert(1)</script>'),
  'a script in capitals': inside('<SCRIPT>alert(1)</SCRIPT>'),
  'a script with a prefix': '<svg xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>',
  'an event attribute': '<svg onload="alert(1)"></svg>',
  'an event attribute in capitals': inside("<path OnClick='alert(1)'/>"),
  'an embedded page': inside('<foreignObject><p>x</p></foreignObject>'),
  'a javascript address': inside('<a href="javascript:alert(1)"/>'),
  'a javascript address in references': inside('<a href="&#106;ava&#x73;cript&#58;alert(1)"/>'),
  'a javascript address split by a tab': inside('<a href="java&#9;script:alert(1)"/>'),
  'a javascript address set by an animation': inside('<a href="#a"><set attributeName="href" to="#b"/></a>'),
  'a data address': inside('<image href="data:image/png;base64,AAAA"/>'),
  'an outside link': inside('<a href="https://example.com/"/>'),
  'an outside link through xlink': '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="//example.com/a.svg#b"/></svg>',
  'a link to another file here': inside('<use href="/studio/api/state#a"/>'),
  'an outside url()': inside('<rect fill="url(https://example.com/a)"/>'),
  'an outside url() with quotes': inside('<rect style="fill: url( \'//example.com/a\')"/>'),
  'an outside url() in a style': inside('<style>rect { fill: url(https://example.com/a) }</style>'),
  'an import in a style': inside('<style>@import "https://example.com/a.css";</style>'),
  'an escaped url() in a style': inside('<style>rect { fill: \\75rl(https://example.com/a) }</style>'),
  'a url() hidden by a style comment': inside('<style>rect { fill: u/**/rl(https://example.com/a) }</style>'),
  'an entity': `<!DOCTYPE svg [<!ENTITY a "b">]>${inside('')}`,
  'a doctype': `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${inside('')}`,
  'an unknown entity': inside('<title>&nbsp;</title>'),
  'a style sheet instruction': `<?xml-stylesheet href="https://example.com/a.css"?>${inside('')}`,
  'raw text': inside('<![CDATA[<script>alert(1)</script>]]>'),
  'another encoding': `<?xml version="1.0" encoding="iso-2022-jp"?>${inside('')}`,
  'bytes that are not UTF-8': Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe]), Buffer.from('</svg>')]),
  'a second root': `${inside('')}${inside('')}`,
  'text after the root': `${inside('')}hello`,
  'another root': '<html><svg></svg></html>',
  'an open element': '<svg><g></svg>',
  'a cut-off file': SVG.slice(0, -4),
  'an attribute without quotes': '<svg width=24></svg>',
  'an attribute given twice': '<svg width="1" width="2"></svg>',
  'an open comment': '<svg><!-- </svg>',
};
for (const [name, content] of Object.entries(REFUSED)) {
  test(`an SVG with ${name} is refused and not kept`, async t => {
    const f = await fixture(t, { answer: sending(content) });
    assert.equal((await f.get('/studio-icons/si/bad.svg')).status, 404);
    assert.deepEqual(f.warnings, ['Icon download failed (wrong type): si/bad']);
    assert.deepEqual(await fs.readdir(path.join(f.kept, 'si')), []);
  });
}

test('an ordinary SVG is accepted, with gradients, styles and links inside itself', () => {
  for (const content of [
    SVG,
    `\ufeff<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!-- made by hand -->\n${SVG}\n`,
    inside('<defs><linearGradient id="a"><stop offset="0" stop-color="#fff"/></linearGradient></defs><style>.b{fill:url(#a)}</style><g fill="url(\'#a\')"><use href="#c"/></g>'),
    inside('<title>AT&amp;T &#174; one</title><path d=\'M0 0\' style="opacity:.5"/>'),
  ]) assert.equal(isSafeSvg(Buffer.from(content)), true, content);
});

test('a source that redirects is refused, and the other address is never asked', async t => {
  let elsewhere = 0;
  const other = await listen(t, (req, res) => { elsewhere++; res.end(webp()); });
  const f = await fixture(t, { answer: sending('', 302, { location: `http://127.0.0.1:${other}/a.webp` }) });
  assert.equal((await f.get('/studio-icons/sh/moved.webp')).status, 404);
  assert.equal(elsewhere, 0);
  assert.deepEqual(f.warnings, ['Icon download failed (redirected): sh/moved']);
});

test('a source that is too slow is given up on, before and during its answer', async t => {
  assert.equal(ICON_LIMITS.timeoutMs, 10000);
  const f = await fixture(t, { limits: { timeoutMs: 80 }, answer: (req, res) => { if (req.url.includes('started')) { res.writeHead(200); res.write(webp()); } } });
  assert.equal((await f.get('/studio-icons/sh/silent.webp')).status, 404);
  f.clock.now += ICON_LIMITS.unreachableMs;
  assert.equal((await f.get('/studio-icons/sh/started.webp')).status, 404);
  assert.deepEqual(f.warnings, ['Icon download failed (unreachable): sh/silent', 'Icon download failed (unreachable): sh/started']);
});

test('without internet the included and kept icons still show, a missing one is a 404, and it appears once the internet is back', async t => {
  const f = await fixture(t, { answer: sending(webp()), offline: true });
  assert.equal((await f.get('/studio-icons/sh/late.webp')).status, 404);
  assert.equal((await f.get('/studio-icons/sh/other.webp')).status, 404);
  assert.equal((await f.get('/studio-icons/mdi/home.svg')).status, 200);
  assert.equal(f.asked.length, 1, 'an unreachable source is left alone for a minute, for every name');
  f.clock.offline = false;
  f.clock.now += 59_999;
  assert.equal((await f.get('/studio-icons/sh/late.webp')).status, 404);
  f.clock.now += 1;
  assert.equal((await f.get('/studio-icons/sh/late.webp')).status, 200);
  assert.deepEqual(f.warnings, ['Icon download failed (unreachable): sh/late']);
});

test('a missing name is asked for once an hour and logged once', async t => {
  const f = await fixture(t);
  for (let index = 0; index < 5; index++) assert.equal((await f.get('/studio-icons/mdi/nothing.svg')).status, 404);
  assert.equal(f.asked.length, 1);
  f.clock.now += 60 * 60 * 1000 - 1;
  await f.get('/studio-icons/mdi/nothing.svg');
  assert.equal(f.asked.length, 1);
  f.clock.now += 1;
  await f.get('/studio-icons/mdi/nothing.svg');
  assert.equal(f.asked.length, 2);
  assert.deepEqual(f.warnings, ['Icon download failed (not found): mdi/nothing']);
});

test('the list of remembered names is bounded and drops the oldest first', async t => {
  assert.equal(ICON_LIMITS.remembered, 5000);
  const f = await fixture(t, { limits: { remembered: 3 }, answer: sending('', 500) });
  for (const name of ['a', 'b', 'c', 'd']) await f.get(`/studio-icons/mdi/${name}.svg`);
  assert.equal(f.icons.rememberedNames, 3);
  await f.get('/studio-icons/mdi/d.svg');
  assert.equal(f.asked.length, 4);
  await f.get('/studio-icons/mdi/a.svg');
  assert.equal(f.asked.length, 5);
});

test('at most 60 new downloads start in a minute', async t => {
  const f = await fixture(t);
  for (let index = 0; index < 70; index++) await f.get(`/studio-icons/mdi/none${index}.svg`);
  assert.equal(f.asked.length, 60);
  assert.equal((await f.get('/studio-icons/mdi/home.svg')).status, 200);
  f.clock.now += 60_000;
  await f.get('/studio-icons/mdi/none69.svg');
  assert.equal(f.asked.length, 61);
});

test('once the kept icons reach their limit nothing more is downloaded, also after a restart, and kept ones still show', async t => {
  assert.equal(ICON_LIMITS.keptBytes, 64 * 1024 * 1024);
  const f = await fixture(t, { limits: { keptBytes: 256 * 1024 + 100 }, answer: sending(webp(101)) });
  assert.equal((await f.get('/studio-icons/sh/first.webp')).status, 200);
  assert.equal((await f.get('/studio-icons/sh/second.webp')).status, 404);
  f.restart();
  assert.equal((await f.get('/studio-icons/sh/third.webp')).status, 404);
  assert.equal((await f.get('/studio-icons/sh/first.webp')).status, 200);
  assert.equal(f.asked.length, 1);
});

test('a caller who may not download gets included and kept icons only', async t => {
  const f = await fixture(t, { answer: sending(webp()) });
  f.allow(false);
  assert.equal((await f.get('/studio-icons/sh/app.webp')).status, 404);
  assert.equal((await f.get('/studio-icons/webp/sonarr.webp')).status, 200);
  assert.deepEqual(f.asked, []);
});

test('links in the kept folder are never followed, for reading or for writing', async t => {
  const f = await fixture(t, { answer: sending(SVG) });
  const outside = path.join(f.root, 'outside');
  await fs.mkdir(outside);
  await fs.mkdir(path.join(f.kept, 'mdi'), { recursive: true });
  await fs.symlink(path.join(f.root, 'secret.svg'), path.join(f.kept, 'mdi/linked.svg'));
  f.allow(false);
  assert.equal((await f.get('/studio-icons/mdi/linked.svg')).status, 404);
  await fs.symlink(outside, path.join(f.kept, 'si'));
  await fs.writeFile(path.join(outside, 'there.svg'), SVG);
  assert.equal((await f.get('/studio-icons/si/there.svg')).status, 404);
  f.allow(true);
  assert.equal((await f.get('/studio-icons/si/new.svg')).status, 404);
  assert.deepEqual(await fs.readdir(outside), ['there.svg']);
});

test('a kept file that is no longer a safe icon is not served', async t => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.kept, 'mdi'), { recursive: true });
  await fs.writeFile(path.join(f.kept, 'mdi/changed.svg'), REFUSED['a script']);
  assert.equal((await f.get('/studio-icons/mdi/changed.svg')).status, 404);
});
