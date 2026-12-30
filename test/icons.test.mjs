import assert from 'node:assert/strict';
import { test } from 'node:test';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIGHT_VARIANTS } from '../homepage/src/components/studio/icon-variants.mjs';
import { buildSets, describeFolder, downloadSelfhst } from '../scripts/icons/build-icon-sets.mjs';
import { ICON_SETS, isSafeSvg, isWebp, validIconName } from '../server/icon-files.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const folder = path.join(root, 'homepage/public/studio-icons');
const index = JSON.parse(await readFile(path.join(folder, 'index.json'), 'utf8'));
const needsSharp = { skip: false };
let sharp;
try { sharp = createRequire(realpathSync(path.join(root, 'homepage/node_modules/next/package.json')))('sharp'); }
catch { needsSharp.skip = 'homepage/node_modules is not installed'; }
const picture = (width, height) => sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: { create: { width: width / 2, height, channels: 4, background: '#e04020' } }, left: 0, top: 0 }]).webp({ lossless: true }).toBuffer();

function longSide(bytes) {
  const kind = bytes.toString('latin1', 12, 16);
  if (kind === 'VP8X') return Math.max(bytes.readUIntLE(24, 3), bytes.readUIntLE(27, 3)) + 1;
  if (kind === 'VP8L') { const size = bytes.readUInt32LE(21); return Math.max(size & 0x3fff, (size >>> 14) & 0x3fff) + 1; }
  assert.equal(kind, 'VP8 ');
  return Math.max(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
}

test('every logo in the index and every light version is packaged with the app, at most 128 pixels on its long side', async () => {
  const wanted = [...new Set([...index.icons.map(([name]) => name), ...Object.values(LIGHT_VARIANTS)])].sort();
  const files = (await readdir(path.join(folder, 'webp'))).sort();
  assert.ok(wanted.length > 2000);
  assert.deepEqual(files, wanted.map(name => `${name}.webp`).sort());
  const large = [];
  for (const file of files) if (longSide(await readFile(path.join(folder, 'webp', file))) > 128) large.push(file);
  assert.deepEqual(large, []);
});

test('the logo index comes from the Dashboard Icons commit the generator pins', async () => {
  const generator = await readFile(path.join(root, 'scripts/icons/build-icon-index.py'), 'utf8');
  assert.match(index.commit, /^[a-f0-9]{40}$/);
  assert.equal(generator.match(/^ICONS_COMMIT = "([^"]+)"$/m)[1], index.commit);
});

test('every included icon set is whole, as its manifest lists it, and holds plain icons only', async () => {
  const { sets } = JSON.parse(await readFile(path.join(folder, 'sets.json'), 'utf8'));
  const folders = (await readdir(folder, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name !== 'webp').map(entry => entry.name);
  assert.deepEqual(Object.keys(sets).sort(), folders.sort());
  for (const set of ['mdi', 'si', 'sh']) assert.ok(sets[set]?.files > 3000, set);
  for (const [set, { files, bytes, sha256 }] of Object.entries(sets)) {
    assert.deepEqual(await describeFolder(path.join(folder, set)), { files, bytes, sha256 }, set);
    const { extension, limit } = ICON_SETS[set];
    const bad = [];
    for (const file of await readdir(path.join(folder, set))) {
      const content = await readFile(path.join(folder, set, file));
      if (path.extname(file) !== `.${extension}` || !validIconName(path.basename(file, `.${extension}`)) || content.length > limit || !(extension === 'svg' ? isSafeSvg : isWebp)(content) || (set === 'sh' && longSide(content) > 128)) bad.push(file);
    }
    assert.deepEqual(bad, [], set);
  }
});

test('the selfh.st set takes the WebP files with their light and dark versions, and stops at once when the source limits downloads', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-selfhst-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'sh'), cache = path.join(root, 'cache');
  await mkdir(target);
  const index = [{ Reference: 'one', WebP: 'Yes', Light: 'Yes', Dark: 'Yes' }, { Reference: 'two', WebP: 'Yes', Light: 'No', Dark: 'No' }, { Reference: 'three', WebP: 'No' }, { Reference: '../four', WebP: 'Yes' }, { Reference: 'five', WebP: 'Yes' }];
  let limited = true;
  const asked = [];
  const answer = async url => {
    const name = url.split('/').pop();
    asked.push(name);
    if (name === 'index.json') return Response.json(index);
    if (name === 'two.webp') return limited ? new Response('', { status: 429, headers: { 'retry-after': '90' } }) : new Response('RIFF0000WEBPtwo');
    return new Response(name === 'five.webp' ? '<html>' : 'RIFF0000WEBPxx');
  };
  const run = () => downloadSelfhst({ cache, target, fetch: answer, pause: async () => {} });
  await assert.rejects(run(), /limits downloads \(429\)\. Run this again after 90 seconds/);
  assert.equal(asked.filter(name => name === 'two.webp').length, 1);
  limited = false;
  assert.deepEqual(await run(), ['../four', 'five']);
  assert.deepEqual((await readdir(target)).sort(), ['one-dark.webp', 'one-light.webp', 'one.webp', 'two.webp']);
  assert.equal(asked.filter(name => name === 'one.webp').length, 1, 'a finished file is not asked for again');
});

async function selfhst(t, names, answer) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-selfhst-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'sh'), cache = path.join(root, 'cache'), events = [];
  await mkdir(target);
  const source = async (url, init) => {
    const name = url.split('/').pop();
    events.push({ name, agent: new Headers(init.headers).get('user-agent') });
    return name === 'index.json' && names ? Response.json(names.map(Reference => ({ Reference, WebP: 'Yes' }))) : answer(name);
  };
  return { events, cache, asked: () => events.filter(event => event.name).map(event => event.name), kept: async () => (await readdir(target)).sort(), run: () => downloadSelfhst({ cache, target, fetch: source, pause: async ms => { events.push({ pause: ms }); } }) };
}

test('the selfh.st download waits before each request and names itself', async t => {
  const f = await selfhst(t, ['one', 'two', 'three'], () => new Response('RIFF0000WEBPxx'));
  await f.run();
  const requests = f.events.filter(event => event.name);
  assert.equal(requests.length, 4);
  assert.deepEqual(new Set(requests.map(event => event.agent)), new Set(['Homepage-Studio']));
  assert.equal(f.events.filter(event => event.pause > 0).length, 4);
  assert.ok(f.events[0].pause > 0);
});

test('a selfh.st file over the size the server accepts, or one the source does not have, is skipped and listed', async t => {
  const file = size => { const bytes = Buffer.alloc(size); bytes.write('RIFF0000WEBP'); return new Response(bytes); };
  const f = await selfhst(t, ['absent', 'fits', 'large'], name => (name === 'absent.webp' ? new Response('', { status: 404 }) : file(ICON_SETS.sh.limit + (name === 'large.webp' ? 1 : 0))));
  assert.deepEqual(await f.run(), ['absent', 'large']);
  assert.deepEqual(await f.kept(), ['fits.webp']);
});

test('any other failure of the selfh.st source stops the whole download, and the next run goes on where it stopped', async t => {
  const names = Array.from({ length: 40 }, (_, index) => `icon${index}`);
  const broken = () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('cut off')); } }));
  for (const [failing, message, tries] of [[() => new Response('', { status: 403 }), /icon2\.webp answered 403\. Run this again to go on; finished files are kept in /, 1], [() => { throw new Error('fetch failed'); }, /icon2\.webp answered fetch failed\./, 3], [broken, /icon2\.webp answered cut off\./, 3]]) {
    let working = false;
    const f = await selfhst(t, names, name => (name === 'icon2.webp' && !working ? failing() : new Response('RIFF0000WEBPxx')));
    await assert.rejects(f.run(), message);
    const before = f.asked();
    assert.equal(before.filter(name => name === 'icon2.webp').length, tries);
    assert.ok(before.length < 30, `${before.length} requests`);
    working = true;
    assert.deepEqual(await f.run(), []);
    assert.equal((await f.kept()).length, 40);
    for (const name of await readdir(f.cache)) assert.equal(f.asked().filter(asked => asked === name).length, name === 'icon2.webp' ? tries + 1 : 1, name);
  }
});

test('a selfh.st source without its list stops the download with a plain reason', async t => {
  const f = await selfhst(t, null, () => new Response('', { status: 404 }));
  await assert.rejects(f.run(), /index\.json answered 404\./);
});

async function shSet(t, pictures) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-selfhst-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cache = path.join(root, 'cache'), set = path.join(root, 'icons'), asked = [];
  await mkdir(cache);
  await mkdir(set);
  t.mock.method(globalThis, 'fetch', async url => {
    asked.push(String(url));
    const name = path.basename(String(url), '.webp');
    return name === 'index.json' ? Response.json(Object.keys(pictures).map(Reference => ({ Reference, WebP: 'Yes' }))) : new Response(pictures[name]);
  });
  t.mock.method(console, 'log', () => {});
  return {
    cache, set, asked,
    build: options => buildSets({ sets: ['sh'], folder: set, cache, ...options }),
    file: name => readFile(path.join(set, 'sh', `${name}.webp`)),
    manifest: async () => JSON.parse(await readFile(path.join(set, 'sets.json'), 'utf8')).sets.sh,
  };
}

test('the selfh.st set comes from one exact commit, which its manifest names, and never takes files kept from another one', needsSharp, async t => {
  const one = await picture(96, 96);
  const f = await shSet(t, { one, 'one-dark': one });
  await writeFile(path.join(f.cache, 'one.webp'), await picture(64, 64));
  await f.build();
  const sh = await f.manifest();
  assert.match(sh.version, /^[a-f0-9]{40}$/);
  assert.equal(sh.source, `https://raw.githubusercontent.com/selfhst/icons/${sh.version}/`);
  assert.equal(sh.licence, 'CC-BY-4.0');
  assert.deepEqual(f.asked.sort(), ['index.json', 'webp/one-dark.webp', 'webp/one.webp'].map(file => sh.source + file));
  assert.deepEqual(await f.file('one'), one);
  const { sets } = JSON.parse(await readFile(path.join(folder, 'sets.json'), 'utf8'));
  assert.deepEqual([sets.sh.source, sets.sh.version], [sh.source, sh.version]);
});

test('included selfh.st pictures are reduced to 128 pixels with their shape and transparency, smaller ones stay as they are', needsSharp, async t => {
  const pictures = { large: await picture(512, 512), wide: await picture(512, 256), tall: await picture(200, 400), small: await picture(96, 96), exact: await picture(128, 64) };
  const f = await shSet(t, pictures);
  await f.build();
  for (const [name, width, height] of [['large', 128, 128], ['wide', 128, 64], ['tall', 64, 128]]) {
    const content = await f.file(name);
    assert.ok(isWebp(content), name);
    const { data, info } = await sharp(content).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [width, height], name);
    const row = width * Math.floor(height / 2);
    const [red, green, blue, alpha] = data.subarray((row + width / 4) * 4);
    assert.ok(Math.abs(red - 0xe0) < 8 && Math.abs(green - 0x40) < 8 && Math.abs(blue - 0x20) < 8 && alpha === 255, `${name}: ${[red, green, blue, alpha]}`);
    assert.equal(data[(row + width * 3 / 4) * 4 + 3], 0, `${name} stays transparent`);
  }
  for (const name of ['small', 'exact']) assert.deepEqual(await f.file(name), pictures[name], name);
  const before = await f.manifest();
  assert.deepEqual(before.reduced, { size: 128, library: 'sharp', version: sharp.versions.sharp, quality: 'lossless' });
  const asked = f.asked.length;
  await f.build();
  assert.deepEqual(await f.manifest(), before, 'a second run gives the same bytes');
  assert.deepEqual(f.asked.slice(asked).map(url => path.basename(url)), ['index.json'], 'the originals stay in the cache');
  const { sets } = JSON.parse(await readFile(path.join(folder, 'sets.json'), 'utf8'));
  assert.deepEqual([sets.sh.reduced.size, sets.sh.reduced.library, sets.sh.reduced.quality], [128, 'sharp', 'lossless']);
});

test('without the picture library the selfh.st set is not built, and nothing is downloaded or written', async t => {
  const f = await shSet(t, { one: 'RIFF0000WEBPxx' });
  await assert.rejects(f.build({ sets: ['mdi', 'sh'], modules: path.join(f.set, 'none') }), {
    message: 'The picture library sharp could not be loaded, so nothing was written. Install the packages of the homepage folder (pnpm install in homepage), then run this again.',
  });
  assert.deepEqual([f.asked, await readdir(f.set), await readdir(f.cache)], [[], [], []]);
});

test('a selfh.st picture that cannot be read stops the set, and the folder is left as it was', needsSharp, async t => {
  const f = await shSet(t, { one: 'RIFF0000WEBPxx' });
  await assert.rejects(f.build(), /^Error: one\.webp could not be reduced: /);
  assert.deepEqual(await readdir(f.set), []);
});

test('the selfh.st set is not rebuilt with another sharp version than the one its manifest records', needsSharp, async t => {
  const f = await shSet(t, { one: await picture(512, 512) });
  await writeFile(path.join(f.set, 'sets.json'), JSON.stringify({ sets: { sh: { reduced: { size: 128, library: 'sharp', version: '0.0.1', quality: 'lossless' } } } }));
  await assert.rejects(f.build(), { message: `The sh pictures were reduced with sharp 0.0.1 (sets.json), but sharp ${sharp.versions.sharp} is installed, and another version can give other bytes. Nothing was written. Install sharp 0.0.1, then run this again.` });
  assert.deepEqual([f.asked, await readdir(f.set)], [[], ['sets.json']]);
  const { sets } = JSON.parse(await readFile(path.join(folder, 'sets.json'), 'utf8'));
  assert.equal(sets.sh.reduced.version, sharp.versions.sharp, 'the included set was reduced with the installed sharp');
});

test('an animated selfh.st picture stops the set instead of being flattened', needsSharp, async t => {
  const frame = background => sharp({ create: { width: 32, height: 32, channels: 4, background } }).png().toBuffer();
  const moving = await sharp([await frame('#e04020'), await frame('#2040e0')], { join: { animated: true } }).webp({ lossless: true }).toBuffer();
  const f = await shSet(t, { one: await picture(96, 96), moving });
  await assert.rejects(f.build(), { message: 'moving.webp could not be reduced: it has 2 frames, and only still pictures are included.' });
  assert.deepEqual(await readdir(f.set), []);
});

const OUTSIDE_HOSTS = [
  'jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'esm.sh', 'esm.run', 'skypack.dev', 'jspm.io', 'jspm.dev', 'bootstrapcdn.com', 'staticfile.org', 'bootcdn.net',
  'githubusercontent.com', 'github.io', 'githack.com', 'gitcdn.link', 'statically.io',
  'gstatic.com', 'fonts.googleapis.com', 'ajax.googleapis.com', 'fonts.bunny.net', 'typekit.net',
  'simpleicons.org', 'iconify.design', 'fontawesome.com', 'materialdesignicons.com', 'pictogrammers.com', 'dashboardicons.com', 'selfh.st', 'icons8.com', 'flaticon.com', 'iconfinder.com', 'icon.horse',
];
const outsideAddress = new RegExp(`(?:https?:)?//(?:[\\w-]+\\.)*(?:${OUTSIDE_HOSTS.map(host => host.replaceAll('.', '\\.')).join('|')})(?![\\w.-])`, 'i');

test('only the module that downloads icons holds an address of a public file or icon host', async () => {
  for (const host of OUTSIDE_HOSTS) for (const address of [`https://${host}/a.svg`, `HTTP://CDN.${host.toUpperCase()}/a.svg`, `//${host}`]) assert.match(address, outsideAddress);
  for (const address of ['https://example.com/unpkg.com', 'https://notunpkg.com/a', 'https://unpkg.com.example.com/a']) assert.doesNotMatch(address, outsideAddress);
  const found = [];
  for (const start of ['homepage/src', 'server']) {
    for (const entry of await readdir(path.join(root, start), { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (!entry.isFile() || /\.test\.\w+$/.test(entry.name)) continue;
      const content = await readFile(file, 'utf8');
      if (/jsdelivr|githubusercontent/.test(content) || outsideAddress.test(content)) found.push(path.relative(root, file));
    }
  }
  assert.deepEqual(found, ['server/icon-files.mjs']);
  assert.deepEqual(Object.fromEntries(Object.entries(ICON_SETS).map(([set, { source }]) => [set, new URL(source).origin])), {
    webp: 'https://cdn.jsdelivr.net', mdi: 'https://cdn.jsdelivr.net', si: 'https://cdn.jsdelivr.net', sh: 'https://raw.githubusercontent.com',
  });
});
