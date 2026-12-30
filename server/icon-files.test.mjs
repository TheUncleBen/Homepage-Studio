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
const SOURCE_HOST = /^https:\/\/(?:cdn\.jsdelivr\.net|raw\.githubusercontent\.com)\//;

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
      return fetch(String(url).replace(SOURCE_HOST, `http://127.0.0.1:${source}/`), init);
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
    '/studio-icons/sh/new.app-light.webp': 'https://raw.githubusercontent.com/selfhst/icons/main/webp/new.app-light.webp',
  };
  for (const target of Object.keys(wanted)) assert.equal((await f.get(target)).status, 200, target);
  assert.deepEqual(f.asked.map(item => item.url), Object.values(wanted));
  for (const { init } of f.asked) assert.deepEqual([init.method, init.redirect, init.credentials, init.referrerPolicy], ['GET', 'error', 'omit', 'no-referrer']);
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

test('only selfh.st icons are asked of GitHub, only from their own folder, and every other set stays with jsDelivr', async t => {
  const f = await fixture(t, { answer: (req, res) => sending(req.url.endsWith('.svg') ? SVG : webp())(req, res) });
  const names = ['plain', 'a.b_c-d', 'raw.githubusercontent.com', 'main', '..', '..%2fpng%2fx', '..%2f..%2fother%2fx', '%2e%2e%2fx', 'a%2fb', 'a%3fb', 'a%23b', '@example.com', '%2f%2fexample.com', 'https:%2f%2fraw.githubusercontent.com%2fx', 'a%5c..%5cb'];
  for (const set of Object.keys(ICON_SETS)) for (const name of names) await f.get(`/studio-icons/${set}/${name}.${ICON_SETS[set].extension}`);
  const folders = {
    'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/webp/': 'webp',
    'https://cdn.jsdelivr.net/npm/@mdi/svg@latest/svg/': 'svg',
    'https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/': 'svg',
    'https://raw.githubusercontent.com/selfhst/icons/main/webp/': 'webp',
  };
  assert.deepEqual(f.asked.map(item => item.url), Object.entries(folders).flatMap(([folder, extension]) => names.slice(0, 4).map(name => `${folder}${name}.${extension}`)));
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
  const bodies = { 'html.webp': '<html></html>', 'svg.webp': SVG, 'png.webp': Buffer.from('\x89PNG\r\n\x1a\n0000000000', 'latin1'), 'webp.svg': webp(), 'json.svg': '{}', 'empty.svg': '', 'sound.webp': 'RIFF0000WAVEfmt 0000' };
  const f = await fixture(t, { answer: (req, res) => { const name = req.url.split('/').pop(); sending(bodies[name] ?? SVG, 200, { 'content-type': name.endsWith('.webp') ? 'image/webp' : 'image/svg+xml' })(req, res); } });
  for (const name of Object.keys(bodies)) assert.equal((await f.get(`/studio-icons/${name.endsWith('.webp') ? 'sh' : 'si'}/${name}`)).status, 404, name);
  assert.ok(f.warnings.every(line => line.includes('(wrong type)')) && f.warnings.length === 7, f.warnings.join('\n'));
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
  'a closing tag of another element': '<svg><g></a></svg>',
  'a null byte': `<!-- \u0000 -->${inside('')}`,
  'a null character reference': inside('<title>&#0;</title>'),
  'a javascript address outside a link': inside('<path><set attributeName="fill" to="javascript:alert(1)"/></path>'),
  'a javascript address outside a link split by a tab': inside('<path><set attributeName="fill" to="java&#9;script:alert(1)"/></path>'),
  'a data address outside a link': inside('<path fill="data:x"/>'),
  'an element of a web page': inside('<h:div xmlns:h="http://www.w3.org/1999/xhtml"/>'),
  'an image-set() in a style': inside('<style>rect { fill: image-set("https://example.com/a.png" 1x) }</style>'),
  'an expression() in a style': inside('<rect style="width: expression(alert(1))"/>'),
  'a src() in a style': inside('<style>rect { fill: src("https://example.com/a.png") }</style>'),
  'another base address': inside('<g xml:base="https://example.com/"/>'),
  'a ping address': inside('<a href="#a" ping="https://example.com/"/>'),
  'copies of copies': inside(`<g id="l0"><path d="M0 0"/></g>${[1, 2, 3, 4, 5, 6].map(level => `<g id="l${level}">${`<use href="#l${level - 1}"/>`.repeat(10)}</g>`).join('')}`),
  'more than eight copies': inside('<use href="#a"/>'.repeat(9)),
  'more than eight copies with a prefix': `<svg xmlns:s="http://www.w3.org/2000/svg">${'<s:use href="#a"/>'.repeat(9)}</svg>`,
  'patterns of patterns': inside(`${Array.from({ length: 20 }, (_, level) => `<pattern id="p${level}" width="1" height="1">${`<rect width="1" height="1" fill="${level ? `url(#p${level - 1})` : 'red'}"/>`.repeat(10)}</pattern>`).join('')}<rect fill="url(#p19)"/>`),
  'a pattern its style gives to every shape': inside('<style>rect{fill:url(#a)}</style><pattern id="a"><path d="M0 0"/></pattern><rect/>'),
  'a mask': inside('<mask id="a"><path d="M0 0"/></mask><g mask="url(#a)"/>'),
  'a clip path': inside('<clipPath id="a"><path d="M0 0"/></clipPath><g clip-path="url(#a)"/>'),
  'a marker': inside('<marker id="a"><path d="M0 0"/></marker><path marker-mid="url(#a)" d="M0 0h1v1"/>'),
  'a filter': inside('<filter id="a"><feGaussianBlur stdDeviation="9"/></filter><g filter="url(#a)"/>'),
  'a pattern with a prefix': '<svg xmlns:s="http://www.w3.org/2000/svg"><s:pattern id="a"/></svg>',
  'a blur its style gives to nested groups': inside(`<style>g{filter:blur(9px)}</style>${'<g>'.repeat(100)}<path d="M0 0"/>${'</g>'.repeat(100)}`),
  'an outside url() hidden by a comment in a style': inside('<style>rect{fill:ur<!-- -->l(https://example.com/a)}</style><rect/>'),
  'a style element': inside('<style>path{fill:red}</style>'),
  'a style attribute': inside('<path style="opacity:.5" d="M0 0"/>'),
  'a class': inside('<path class="a" d="M0 0"/>'),
  'a copy without a source': inside('<use/>'),
  'one copy': inside('<path id="a" d="M0 0"/><use href="#a"/>'),
  'a gradient': inside('<linearGradient id="a"/>'),
  'an animation': inside('<path d="M0 0"><animate attributeName="opacity" to="0"/></path>'),
  'an element in other letters': inside('<Path d="M0 0"/>'),
  'a shape with a prefix': '<svg xmlns:s="http://www.w3.org/2000/svg"><s:path d="M0 0"/></svg>',
  'a shape with an undeclared prefix': inside('<x:path d="M0 0"/>'),
  'an element whose name ends in a shape': inside('<notpath d="M0 0"/>'),
  'a shape as its root': '<path d="M0 0"/>',
  'a group as its root': '<g><path d="M0 0"/></g>',
  'a link attribute': inside('<path href="#a" d="M0 0"/>'),
  'a filter attribute': inside('<path filter="blur(9px)" d="M0 0"/>'),
  'a stroke': inside('<path stroke="red" d="M0 0"/>'),
  'dashes too small to draw in time': inside('<path stroke-dasharray=".0001" d="M0 0h24"/>'),
  'a url() inside itself': inside('<path fill="url(#a)" d="M0 0"/>'),
  'an escaped url() in an attribute': inside('<path fill="\\75rl(https://example.com/a)" d="M0 0"/>'),
  'a url() hidden by a style comment in an attribute': inside('<path fill="u/**/rl(https://example.com/a)" d="M0 0"/>'),
  'a url() written with references in an attribute': inside('<path fill="&#117;rl(https://example.com/a)" d="M0 0"/>'),
};
for (const [name, content] of Object.entries(REFUSED)) {
  test(`an SVG with ${name} is refused and not kept`, async t => {
    const f = await fixture(t, { answer: sending(content) });
    assert.equal((await f.get('/studio-icons/si/bad.svg')).status, 404);
    assert.deepEqual(f.warnings, ['Icon download failed (wrong type): si/bad']);
    assert.deepEqual(await fs.readdir(path.join(f.kept, 'si')), []);
  });
}

test('an SVG of plain shapes is accepted', () => {
  for (const content of [
    SVG,
    `\ufeff<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!-- made by hand -->\n${SVG}\n`,
    '<svg xmlns="http://www.w3.org/2000/svg" id="mdi-home" viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="Home"><desc>A house</desc><defs/><path d="M0 0" fill="#fff" fill-rule="evenodd" clip-rule="evenodd" fill-opacity=".5"/></svg>',
    inside('<g opacity=".5" transform="rotate(7)"><circle cx="1" cy="1" r="1"/><ellipse cx="1" cy="1" rx="1" ry="2"/><rect x="1" y="1" width="1" height="1"/><line x1="1" y1="1" x2="2" y2="2"/><polyline points="0 0 1 1"/><polygon points="0 0 1 1 0 1"/></g>'),
    inside('<title>AT&amp;T &#174; one</title><path d=\'M0 0\'/>'),
  ]) assert.equal(isSafeSvg(Buffer.from(content)), true, content);
});

test('a plain attribute with an address, a style rule or a web page in its value refuses the SVG', () => {
  for (const value of ['javascript:a', 'java&#9;script:a', 'vbscript:a', 'data:a', '@import a', 'URL (a)', 'image-set(a)', 'src(a)', 'expression(a)', 'http://www.w3.org/1999/xhtml']) assert.equal(isSafeSvg(Buffer.from(inside(`<path fill="${value}"/>`))), false, value);
});

test('an SVG holds at most 500 elements, at most 6 of them inside each other', () => {
  const shapes = count => inside('<path d="M0 0"/>'.repeat(count - 1));
  const nested = (levels, innermost) => inside(`${'<g>'.repeat(levels - 2)}${innermost}${'</g>'.repeat(levels - 2)}`);
  assert.deepEqual([500, 501].map(count => isSafeSvg(Buffer.from(shapes(count)))), [true, false]);
  for (const innermost of ['<path d="M0 0"/>', '<g></g>']) assert.deepEqual([6, 7].map(levels => isSafeSvg(Buffer.from(nested(levels, innermost)))), [true, false], innermost);
  assert.equal(isSafeSvg(Buffer.from(inside('<g><g><path d="M0 0"/></g></g>'.repeat(100)))), true);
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

test('once the kept icons reach their limit the ones shown least recently make room, also after a restart, and included icons stay', async t => {
  assert.equal(ICON_LIMITS.keptBytes, 64 * 1024 * 1024);
  const f = await fixture(t, { limits: { keptBytes: 256 * 1024 + 250 }, answer: sending(webp(101)) });
  const show = async name => { f.clock.now += 60 * 60 * 1000; return (await f.get(`/studio-icons/sh/${name}.webp`)).status; };
  const keptNow = async () => (await fs.readdir(path.join(f.kept, 'sh'))).sort();
  for (const name of ['first', 'second', 'third']) assert.equal(await show(name), 200, name);
  assert.deepEqual(await keptNow(), ['first.webp', 'second.webp', 'third.webp']);
  assert.deepEqual(f.warnings, []);
  assert.equal(await show('first'), 200);
  f.restart();
  assert.equal(await show('fourth'), 200);
  assert.deepEqual(await keptNow(), ['first.webp', 'fourth.webp', 'third.webp']);
  assert.equal(await show('fifth'), 200);
  assert.deepEqual(await keptNow(), ['fifth.webp', 'first.webp', 'fourth.webp']);
  assert.equal(f.asked.length, 5);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /^Icons shown least recently are removed: the kept icons reached their limit of [\d.]+ MiB\.$/);
  assert.equal((await f.get('/studio-icons/mdi/home.svg')).status, 200);
  assert.equal((await f.get('/studio-icons/webp/sonarr.webp')).status, 200);
});

test('room is made for every download that is running, not only for the newest', async t => {
  let release;
  const held = new Promise(go => { release = go; });
  const f = await fixture(t, { limits: { keptBytes: 512 * 1024 + 50 }, answer: async (req, res) => { if (req.url.includes('slow')) await held; sending(webp(101))(req, res); } });
  const has = name => fs.access(path.join(f.kept, 'sh', `${name}.webp`)).then(() => true, () => false);
  assert.equal((await f.get('/studio-icons/sh/old.webp')).status, 200);
  const slow = f.get('/studio-icons/sh/slow.webp');
  while (f.sourceRequests.length < 2) await wait(5);
  assert.equal(await has('old'), true);
  assert.equal((await f.get('/studio-icons/sh/next.webp')).status, 200);
  assert.equal(await has('old'), false);
  release();
  assert.equal((await slow).status, 200);
});

test('kept icons deleted while Studio runs no longer count, so the next ones stay and downloads go on', async t => {
  for (const [room, size] of [[1024 * 1024, 250 * 1024], [257 * 1024, 2000]]) {
    const f = await fixture(t, { limits: { keptBytes: room }, answer: sending(webp(size)) });
    const show = async name => { f.clock.now += 1000; return (await f.get(`/studio-icons/sh/${name}.webp`)).status; };
    for (const name of ['old1', 'old2', 'old3']) await show(name);
    await fs.rm(f.kept, { recursive: true });
    const logged = f.warnings.length;
    const names = room > 512 * 1024 ? ['new1', 'new2', 'new3'] : ['new1'];
    for (const name of names) assert.equal(await show(name), 200, name);
    assert.deepEqual((await fs.readdir(path.join(f.kept, 'sh'))).sort(), names.map(name => `${name}.webp`));
    assert.equal(f.warnings.length, logged);
    for (const name of ['later1', 'later2']) assert.equal(await show(name), 200, name);
    assert.equal(f.warnings.length, 1);
  }
});

test('showing a kept icon notes the time at most once an hour', async t => {
  const f = await fixture(t, { answer: sending(webp()) });
  const file = path.join(f.kept, 'sh/app.webp');
  const show = async later => { f.clock.now += later; assert.equal((await f.get('/studio-icons/sh/app.webp')).status, 200); return (await fs.stat(file)).mtimeMs; };
  const first = await show(0);
  assert.equal(first, f.clock.now);
  assert.equal(await show(1000), first);
  assert.equal(await show(60 * 60 * 1000 - 1000), first);
  assert.equal(await show(1), f.clock.now);
  f.allow(false);
  const again = f.clock.now;
  assert.equal(await show(1000), again);
});

test('a link put in the place of an icon just kept does not get the time meant for the icon', async t => {
  const f = await fixture(t, { answer: sending(SVG) });
  const outside = path.join(f.root, 'secret.svg');
  const before = (await fs.stat(outside)).mtimeMs;
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (from, to) => { await rename(from, to); await fs.rm(to); await fs.symlink(outside, to); });
  assert.equal((await f.get('/studio-icons/si/new.svg')).status, 200);
  assert.equal((await fs.lstat(path.join(f.kept, 'si/new.svg'))).isSymbolicLink(), true);
  assert.equal((await fs.stat(outside)).mtimeMs, before);
});

test('a file that is still being written is not removed to make room', async t => {
  const f = await fixture(t, { limits: { keptBytes: 512 * 1024 }, answer: sending(webp(101)) });
  assert.equal((await f.get('/studio-icons/sh/old.webp')).status, 200);
  const rename = fs.rename;
  let written, release;
  const waiting = new Promise(go => { written = go; }), held = new Promise(go => { release = go; });
  t.mock.method(fs, 'rename', async (from, to) => { if (to.endsWith('slow.webp')) { written(); await held; } return rename(from, to); });
  const slow = f.get('/studio-icons/sh/slow.webp');
  await waiting;
  assert.equal((await f.get('/studio-icons/sh/next.webp')).status, 200);
  release();
  assert.equal((await slow).status, 200);
  assert.deepEqual((await fs.readdir(path.join(f.kept, 'sh'))).sort(), ['next.webp', 'slow.webp']);
});

test('making room removes files only, never a folder or a link', async t => {
  const f = await fixture(t, { limits: { keptBytes: 256 * 1024 + 50 }, answer: sending(webp(101)) });
  const sh = path.join(f.kept, 'sh');
  await fs.mkdir(path.join(sh, 'folder'), { recursive: true });
  await fs.symlink(path.join(f.root, 'secret.svg'), path.join(sh, 'link'));
  for (const name of ['folder', 'link']) await fs.lutimes(path.join(sh, name), 1, 1);
  for (const name of ['first', 'second']) assert.equal((await f.get(`/studio-icons/sh/${name}.webp`)).status, 200, name);
  assert.deepEqual((await fs.readdir(sh)).sort(), ['folder', 'link', 'second.webp']);
});

test('a download that cannot fit within the limit is not started', async t => {
  const f = await fixture(t, { limits: { keptBytes: 256 * 1024 - 1 }, answer: sending(webp()) });
  assert.equal((await f.get('/studio-icons/sh/app.webp')).status, 404);
  assert.deepEqual(f.asked, []);
  assert.equal(f.warnings.at(-1), 'Icon download failed (storage): sh/app');
});

test('a kept icon that disappears while room is made does not stop the download', async t => {
  const f = await fixture(t, { limits: { keptBytes: 256 * 1024 + 250 }, answer: sending(webp(101)) });
  for (const name of ['first', 'second', 'third']) { f.clock.now += 1000; assert.equal((await f.get(`/studio-icons/sh/${name}.webp`)).status, 200, name); }
  const unlink = fs.unlink;
  t.mock.method(fs, 'unlink', async file => { if (file.endsWith('first.webp')) await unlink(file); return unlink(file); });
  assert.equal((await f.get('/studio-icons/sh/fourth.webp')).status, 200);
  assert.deepEqual((await fs.readdir(path.join(f.kept, 'sh'))).sort(), ['fourth.webp', 'third.webp']);
});

test('a kept file that is replaced counts once', async t => {
  const f = await fixture(t, { limits: { keptBytes: 256 * 1024 + 300 }, answer: sending(webp(101)) });
  await fs.mkdir(path.join(f.kept, 'sh'), { recursive: true });
  await fs.writeFile(path.join(f.kept, 'sh/app.webp'), Buffer.alloc(300));
  for (const name of ['app', 'next']) assert.equal((await f.get(`/studio-icons/sh/${name}.webp`)).status, 200, name);
  assert.deepEqual((await fs.readdir(path.join(f.kept, 'sh'))).sort(), ['app.webp', 'next.webp']);
  assert.deepEqual(f.warnings, []);
});

test('downloads that wait for their turn are not started once the source limits downloads', async t => {
  let arrived = 0, release;
  const held = new Promise(go => { release = go; });
  const f = await fixture(t, { answer: async (req, res) => { if (++arrived === 4) release(); await held; sending('', 429)(req, res); } });
  const answers = await Promise.all(Array.from({ length: 9 }, (_, index) => f.get(`/studio-icons/sh/app${index}.webp`)));
  assert.ok(answers.every(item => item.status === 404));
  assert.equal(f.asked.length, 4);
});

test('a later answer with a shorter pause does not shorten the pause that is running', async t => {
  let release;
  const held = new Promise(go => { release = go; });
  const f = await fixture(t, { answer: async (req, res) => {
    const late = req.url.includes('late');
    if (late) await held;
    sending('', 429, { 'retry-after': late ? '60' : '3600' })(req, res);
  } });
  const late = f.get('/studio-icons/sh/late.webp');
  while (!f.sourceRequests.length) await wait(5);
  await f.get('/studio-icons/sh/first.webp');
  release();
  await late;
  f.clock.now += 3_599_999;
  await f.get('/studio-icons/sh/more.webp');
  assert.equal(f.asked.length, 2);
});

test('a source that limits downloads is left alone for every name, for as long as it says', async t => {
  assert.equal(ICON_LIMITS.longestPauseMs, 24 * 60 * 60 * 1000);
  const day = 24 * 60 * 60;
  for (const [status, retryAfter, seconds] of [[429, () => '120', 120], [503, now => new Date(now + 300_000).toUTCString(), 300], [429, () => '9999999', day], [503, () => undefined, 60], [429, () => 'soon', 60], [429, () => '0', 60]]) {
    let limited = true;
    const f = await fixture(t, { answer: (req, res) => {
      const wait = retryAfter(f.clock.now);
      if (limited) sending('', status, wait === undefined ? {} : { 'retry-after': wait })(req, res);
      else sending(webp())(req, res);
    } });
    await fs.mkdir(path.join(f.kept, 'sh'), { recursive: true });
    await fs.writeFile(path.join(f.kept, 'sh/kept.webp'), webp());
    const before = f.warnings.length;
    assert.equal((await f.get('/studio-icons/sh/one.webp')).status, 404);
    limited = false;
    f.clock.now += seconds * 1000 - 1;
    for (const name of ['one', 'two']) assert.equal((await f.get(`/studio-icons/sh/${name}.webp`)).status, 404, `${status} ${name}`);
    assert.equal(f.asked.length, 1, `${status} ${seconds}`);
    assert.equal((await f.get('/studio-icons/mdi/home.svg')).status, 200);
    assert.equal((await f.get('/studio-icons/sh/kept.webp')).status, 200);
    f.clock.now += 1;
    for (const name of ['one', 'two']) assert.equal((await f.get(`/studio-icons/sh/${name}.webp`)).status, 200, `${status} ${name}`);
    assert.deepEqual(f.warnings.slice(before), [`Icon downloads from raw.githubusercontent.com paused for ${seconds} seconds: the source limits downloads (${status}).`]);
  }
});

test('a source that limits downloads pauses only its own host', async t => {
  for (const [limited, other, otherFile] of [['sh', 'mdi', 'away.svg'], ['mdi', 'sh', 'away.webp']]) {
    const f = await fixture(t, { answer: (req, res) => {
      if (req.url.includes(limited === 'sh' ? '/selfhst/' : '/@mdi/')) return sending('', 429, { 'retry-after': '3600' })(req, res);
      sending(other === 'mdi' ? SVG : webp())(req, res);
    } });
    const limitedFile = limited === 'sh' ? 'first.webp' : 'first.svg';
    assert.equal((await f.get(`/studio-icons/${limited}/${limitedFile}`)).status, 404, limited);
    assert.equal((await f.get(`/studio-icons/${other}/${otherFile}`)).status, 200, `${other} after ${limited} was limited`);
    assert.equal((await f.get(`/studio-icons/${limited}/${limitedFile.replace('first', 'second')}`)).status, 404, `${limited} stays paused`);
    assert.equal(f.asked.length, 2, `${limited} then ${other}`);
  }
});

test('downloads that are limited together log one line, and a source that cannot be reached does not shorten the pause', async t => {
  let arrived = 0, release;
  const held = new Promise(go => { release = go; });
  const f = await fixture(t, { answer: async (req, res) => {
    if (++arrived === 3) release();
    await held;
    if (!req.url.includes('broken')) return sending('', 429, { 'retry-after': '3600' })(req, res);
    await wait(50);
    req.socket.destroy();
  } });
  await Promise.all(['one', 'two', 'broken'].map(name => f.get(`/studio-icons/sh/${name}.webp`)));
  assert.deepEqual(f.warnings, ['Icon downloads from raw.githubusercontent.com paused for 3600 seconds: the source limits downloads (429).', 'Icon download failed (unreachable): sh/broken']);
  f.clock.now += 3_599_999;
  await f.get('/studio-icons/sh/later.webp');
  assert.equal(f.asked.length, 3);
});

test('an answer other than 200 is refused and not kept, whatever it holds', async t => {
  const f = await fixture(t, { answer: (req, res) => sending(webp(), Number(/(\d+)\.webp$/.exec(req.url)[1]))(req, res) });
  for (const status of [201, 206, 403, 500]) assert.equal((await f.get(`/studio-icons/sh/answer-${status}.webp`)).status, 404, String(status));
  assert.deepEqual(await fs.readdir(path.join(f.kept, 'sh')), []);
  assert.deepEqual(f.warnings, [201, 206, 403, 500].map(status => `Icon download failed (source error): sh/answer-${status}`));
});

test('the included copy of an icon wins over a kept one of the same name', async t => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.kept, 'mdi'), { recursive: true });
  await fs.writeFile(path.join(f.kept, 'mdi/home.svg'), SVG.replace('Home', 'Kept'));
  assert.equal((await f.get('/studio-icons/mdi/home.svg')).bytes.toString(), SVG);
});

test('an unchanged SVG and a missing icon keep their protective headers', async t => {
  const f = await fixture(t);
  const { headers: { etag } } = await f.get('/studio-icons/mdi/home.svg');
  const unchanged = await f.get('/studio-icons/mdi/home.svg', { headers: { 'if-none-match': etag } });
  assert.equal(unchanged.status, 304);
  assert.deepEqual(unchanged.policies, ["frame-ancestors 'self'", SVG_POLICY]);
  const missing = await f.get('/studio-icons/mdi/nothing.svg');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers['x-content-type-options'], 'nosniff');
});

test('temporary files left from before a restart are removed, and a download appears only once it is whole', async t => {
  const f = await fixture(t, { answer: sending(webp(5000)) });
  await fs.mkdir(path.join(f.kept, 'sh'), { recursive: true });
  await fs.writeFile(path.join(f.kept, 'sh/.left.tmp'), 'half');
  const rename = fs.rename, seen = [];
  t.mock.method(fs, 'rename', async (from, to) => {
    seen.push([(await fs.stat(from)).size, await fs.access(to).then(() => true, () => false), path.basename(to)]);
    return rename(from, to);
  });
  assert.equal((await f.get('/studio-icons/sh/whole.webp')).status, 200);
  assert.deepEqual(seen, [[5000, false, 'whole.webp']]);
  assert.deepEqual(await fs.readdir(path.join(f.kept, 'sh')), ['whole.webp']);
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
