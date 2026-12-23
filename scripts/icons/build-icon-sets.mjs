import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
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
const SH = { source: ICON_SETS.sh.source.replace(/webp\/$/, ''), licence: 'CC-BY-4.0' };
const PARALLEL = 4;
const TRIES = 3;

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
      const response = await download(SH.source + file, { redirect: 'error' }).catch(error => ({ status: 0, error }));
      if (response.status === 200) return Buffer.from(await response.arrayBuffer());
      if (response.status === 404) return null;
      if (response.status === 429) {
        stopped = new Error(`The source limits downloads (429). Run this again after ${response.headers.get('retry-after') ?? 'some'} seconds; finished files are kept in ${cache}.`);
        throw stopped;
      }
      if (attempt === TRIES) throw new Error(`${SH.source}${file} answered ${response.status || response.error.message}.`);
      await pause(1000 * 2 ** attempt);
    }
  }
  const index = JSON.parse(await get('index.json'));
  const names = index.filter(entry => entry.WebP === 'Yes' && validIconName(entry.Reference))
    .flatMap(({ Reference, Light, Dark }) => [Reference, ...(Light === 'Yes' ? [`${Reference}-light`] : []), ...(Dark === 'Yes' ? [`${Reference}-dark`] : [])]);
  const skipped = [];
  const queue = [...new Set(names)];
  const workers = await Promise.allSettled(Array.from({ length: PARALLEL }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const file = `${name}.webp`;
      let content = await fs.readFile(path.join(cache, file)).catch(() => null);
      if (!content) {
        content = await get(`webp/${file}`);
        if (content && isWebp(content)) {
          await fs.writeFile(path.join(cache, `${file}.part`), content);
          await fs.rename(path.join(cache, `${file}.part`), path.join(cache, file));
        }
      }
      if (content && isWebp(content)) await fs.writeFile(path.join(target, file), content, { mode: 0o644 });
      else skipped.push(name);
    }
  }));
  const failed = workers.find(worker => worker.status === 'rejected');
  if (failed) throw failed.reason;
  return skipped.sort();
}

export async function buildSets({ sets = ['mdi', 'si', 'sh'], folder = path.join(root, 'homepage/public/studio-icons'), cache } = {}) {
  const manifestFile = path.join(folder, 'sets.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8').catch(() => '{"sets":{}}'));
  for (const set of sets) {
    const target = path.join(folder, `.${set}.tmp`);
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(target);
    try {
      let origin;
      if (set === 'sh') {
        const skipped = await downloadSelfhst({ cache, target });
        console.log(`sh: ${skipped.length} skipped${skipped.length ? `: ${skipped.join(', ')}` : ''}`);
        origin = { source: SH.source, version: `main at ${new Date().toISOString().slice(0, 10)}`, licence: SH.licence };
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
