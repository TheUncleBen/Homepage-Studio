import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICON_SETS, isSafeSvg, isWebp, validIconName } from '../../server/icon-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PACKAGES = {
  mdi: {
    source: 'https://registry.npmjs.org/@mdi/svg/-/svg-7.4.47.tgz', version: '7.4.47', licence: 'Apache-2.0', folder: 'package/svg',
    integrity: 'sha512-WQ2gDll12T9WD34fdRFgQVgO8bag3gavrAgJ0frN4phlwdJARpE6gO1YvLEMJR0KKgoc+/Ea/A0Pp11I00xBvw==',
  },
  si: {
    source: 'https://registry.npmjs.org/simple-icons/-/simple-icons-16.41.0.tgz', version: '16.41.0', licence: 'CC0-1.0', folder: 'package/icons',
    integrity: 'sha512-29nOUWjDlGmcPn2IOPbYRsvDDPnQgtI3WHv2Fm/BD4eVe8rtdf+h07v4rAEco0B/jx9H3vsFjPbKZzrbzs/xbQ==',
  },
};
const SH_COMMIT = 'c459e84eec19880f87eb382a8c60a1594633702c';
const SH = { source: `https://raw.githubusercontent.com/selfhst/icons/${SH_COMMIT}/`, version: SH_COMMIT, licence: 'CC-BY-4.0' };
const SH_SIZE = 128;
const PARALLEL = 4;
const TRIES = 3;
const BETWEEN_MS = 100;

export async function describeFolder(folder) {
  const names = (await fs.readdir(folder)).sort();
  const hash = createHash('sha256');
  let bytes = 0;
  for (const name of names) {
    const content = await fs.readFile(path.join(folder, name));
    bytes += content.length;
    hash.update(`${name}:${createHash('sha256').update(content).digest('hex')}\n`);
  }
  return { files: names.length, bytes, sha256: hash.digest('hex') };
}

async function buildPackage({ source, integrity, folder }, set, target) {
  const response = await fetch(source, { redirect: 'error' });
  if (response.status !== 200) throw new Error(`${source} answered ${response.status}.`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (`sha512-${createHash('sha512').update(archive).digest('base64')}` !== integrity) throw new Error(`${source} does not have its published integrity hash.`);
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-icon-set-'));
  try {
    await fs.writeFile(path.join(temporary, 'package.tgz'), archive);
    execFileSync('tar', ['-xzf', path.join(temporary, 'package.tgz'), '-C', temporary, '--no-same-owner', folder]);
    const files = (await fs.readdir(path.join(temporary, folder))).filter(name => name.endsWith('.svg'));
    for (const name of files) {
      const content = await fs.readFile(path.join(temporary, folder, name));
      if (!validIconName(name.slice(0, -4)) || !isSafeSvg(content)) throw new Error(`${set}/${name} is not a plain icon.`);
      await fs.writeFile(path.join(target, name), content, { mode: 0o644 });
    }
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

export async function downloadSelfhst({ cache, target, fetch: download = fetch, pause = ms => new Promise(done => setTimeout(done, ms)) }) {
  await fs.mkdir(cache, { recursive: true });
  let stopped = null;
  async function get(file) {
    for (let attempt = 1; ; attempt++) {
      if (stopped) throw stopped;
      await pause(BETWEEN_MS);
      if (stopped) throw stopped;
      const answer = await download(SH.source + file, { redirect: 'error', headers: { 'user-agent': 'Homepage-Studio' } })
        .then(async response => ({ status: response.status, headers: response.headers, bytes: response.status === 200 ? Buffer.from(await response.arrayBuffer()) : null }))
        .catch(error => ({ status: 0, error }));
      if (answer.status === 200) return answer.bytes;
      if (answer.status === 404) return null;
      if (answer.status === 429) throw new Error(`The source limits downloads (429). Run this again after ${answer.headers.get('retry-after') ?? 'some'} seconds; finished files are kept in ${cache}.`);
      if (answer.status === 403 || attempt === TRIES) throw new Error(`${SH.source}${file} answered ${answer.status || answer.error.message}. Run this again to go on; finished files are kept in ${cache}.`);
      await pause(1000 * 2 ** attempt);
    }
  }
  const usable = content => content && content.length <= ICON_SETS.sh.limit && isWebp(content);
  const list = await get('index.json');
  if (!list) throw new Error(`${SH.source}index.json answered 404.`);
  const index = JSON.parse(list);
  const names = index.filter(entry => entry.WebP === 'Yes')
    .flatMap(({ Reference, Light, Dark }) => [Reference, ...(Light === 'Yes' ? [`${Reference}-light`] : []), ...(Dark === 'Yes' ? [`${Reference}-dark`] : [])]);
  const skipped = names.filter(name => !validIconName(name));
  const queue = [...new Set(names.filter(validIconName))];
  async function take(name) {
    const file = `${name}.webp`;
    let content = await fs.readFile(path.join(cache, file)).catch(() => null);
    if (!content) {
      content = await get(`webp/${file}`);
      if (usable(content)) {
        await fs.writeFile(path.join(cache, `${file}.part`), content);
        await fs.rename(path.join(cache, `${file}.part`), path.join(cache, file));
      }
    }
    if (usable(content)) await fs.writeFile(path.join(target, file), content, { mode: 0o644 });
    else skipped.push(name);
  }
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (queue.length && !stopped) await take(queue.shift()).catch(error => { stopped ??= error; });
  }));
  if (stopped) throw stopped;
  return skipped.sort();
}

function loadSharp(modules) {
  try { return createRequire(realpathSync(path.join(modules, 'next/package.json')))('sharp'); }
  catch { throw new Error('The picture library sharp could not be loaded, so nothing was written. Install the packages of the homepage folder (pnpm install in homepage), then run this again.'); }
}

async function reducePictures(sharp, folder) {
  let reduced = 0;
  for (const name of await fs.readdir(folder)) {
    const file = path.join(folder, name);
    const content = await fs.readFile(file);
    try {
      const { width, height, pages = 1 } = await sharp(content).metadata();
      if (pages > 1) throw new Error(`it has ${pages} frames, and only still pictures are included.`);
      if (Math.max(width, height) <= SH_SIZE) continue;
      await fs.writeFile(file, await sharp(content).resize(SH_SIZE, SH_SIZE, { fit: 'inside' }).webp({ lossless: true }).toBuffer());
      reduced++;
    } catch (error) { throw new Error(`${name} could not be reduced: ${error.message}`); }
  }
  return reduced;
}

export async function buildSets({ sets = ['mdi', 'si', 'sh'], folder = path.join(root, 'homepage/public/studio-icons'), cache, modules = path.join(root, 'homepage/node_modules') } = {}) {
  const sharp = sets.includes('sh') ? loadSharp(modules) : null;
  const manifestFile = path.join(folder, 'sets.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8').catch(() => '{"sets":{}}'));
  const recorded = manifest.sets.sh?.reduced?.version;
  if (sharp && recorded && recorded !== sharp.versions.sharp) throw new Error(`The sh pictures were reduced with sharp ${recorded} (sets.json), but sharp ${sharp.versions.sharp} is installed, and another version can give other bytes. Nothing was written. Install sharp ${recorded}, then run this again.`);
  for (const set of sets) {
    const target = path.join(folder, `.${set}.tmp`);
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(target);
    try {
      let origin;
      if (set === 'sh') {
        const skipped = await downloadSelfhst({ cache: path.join(cache, SH.version), target });
        console.log(`sh: ${skipped.length} skipped${skipped.length ? `: ${skipped.join(', ')}` : ''}`);
        console.log(`sh: ${await reducePictures(sharp, target)} reduced to ${SH_SIZE} px, the others copied as they are`);
        origin = { ...SH, reduced: { size: SH_SIZE, library: 'sharp', version: sharp.versions.sharp, quality: 'lossless' } };
      } else {
        const { source, version, licence, integrity } = PACKAGES[set];
        await buildPackage(PACKAGES[set], set, target);
        origin = { source, version, licence, integrity };
      }
      manifest.sets[set] = { ...origin, ...await describeFolder(target) };
      await fs.rm(path.join(folder, set), { recursive: true, force: true });
      await fs.rename(target, path.join(folder, set));
    } finally { await fs.rm(target, { recursive: true, force: true }); }
    await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`${set}: ${manifest.sets[set].files} files, ${(manifest.sets[set].bytes / 1e6).toFixed(1)} MB`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cache, ...sets] = process.argv.slice(2);
  if (!cache || sets.some(set => !['mdi', 'si', 'sh'].includes(set))) {
    console.error('Usage: node scripts/icons/build-icon-sets.mjs <cache-folder-outside-the-repository> [mdi] [si] [sh]');
    process.exitCode = 1;
  } else {
    try { await buildSets({ cache: path.resolve(cache), ...(sets.length ? { sets } : {}) }); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
