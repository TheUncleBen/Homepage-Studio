import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DashboardError } from './dashboard-paths.mjs';
import { etagMatches } from './static-assets.mjs';

const CDN = 'https://cdn.jsdelivr.net';
const KIB = 1024;
const MIB = 1024 * KIB;
export const ICON_CACHE_DIR = 'icon-cache';
export const ICON_SETS = Object.freeze({
  webp: { extension: 'webp', type: 'image/webp', limit: 256 * KIB, source: `${CDN}/gh/homarr-labs/dashboard-icons/webp/` },
  mdi: { extension: 'svg', type: 'image/svg+xml', limit: 64 * KIB, source: `${CDN}/npm/@mdi/svg@latest/svg/` },
  si: { extension: 'svg', type: 'image/svg+xml', limit: 64 * KIB, source: `${CDN}/npm/simple-icons@latest/icons/` },
  sh: { extension: 'webp', type: 'image/webp', limit: 256 * KIB, source: 'https://raw.githubusercontent.com/selfhst/icons/main/webp/' },
});
export const ICON_LIMITS = Object.freeze({
  timeoutMs: 10000,
  parallel: 4,
  perMinute: 60,
  rememberMs: 60 * 60 * 1000,
  unreachableMs: 60 * 1000,
  longestPauseMs: 24 * 60 * 60 * 1000,
  remembered: 5000,
  keptBytes: 64 * MIB,
  servedMs: 60 * 60 * 1000,
});
export const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const ADDRESS = /^\/studio-icons\/(webp|mdi|si|sh)\/([^/]+)\.(webp|svg)$/;
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);
const OPEN_FILE = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;
const MOST_ELEMENTS = 500;
const DEEPEST = 6;

export const validIconName = name => typeof name === 'string' && NAME.test(name) && !name.includes('..');

export function iconAddress(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const [, set, name, extension] = ADDRESS.exec(decoded) ?? [];
  return set && extension === ICON_SETS[set].extension && validIconName(name) ? { set, name } : null;
}

export const isWebp = bytes => bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function plainText(text) {
  if (/&(?!(?:#\d{1,7}|#x[0-9a-f]{1,6}|amp|lt|gt|quot|apos);)/i.test(text)) return null;
  try {
    return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (_, hex, decimal, name) => (name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal))));
  } catch { return null; }
}
function safeText(text) {
  const plain = plainText(text);
  if (plain === null || CONTROL.test(plain) || plain.includes('\\') || plain.includes('/*')) return false;
  const joined = plain.replace(/[\u0000-\u0020]/g, '');
  return !/(?:javascript|vbscript|data):|@import|url\(|image-set\(|src\(|expression\(|w3\.org\/1999\/xhtml/i.test(joined);
}

const PLAIN_ELEMENT = /^(?:svg|title|desc|g|defs|path|circle|ellipse|rect|line|polyline|polygon)$/;
const PLAIN_ATTRIBUTE = /^(?:xmlns|viewBox|width|height|role|aria-[a-z]+|id|d|cx|cy|r|rx|ry|x|y|x1|y1|x2|y2|points|transform|fill|fill-rule|fill-opacity|clip-rule|opacity)$/;

export function isSafeSvg(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return false; }
  if (CONTROL.test(text)) return false;
  let position = /^\s*(?:<\?xml\s+version\s*=\s*["']1\.\d["'](?:\s+encoding\s*=\s*["']utf-8["'])?(?:\s+standalone\s*=\s*["'](?:yes|no)["'])?\s*\?>)?/i.exec(text)[0].length;
  const open = [];
  let finished = false, elements = 0;
  while (position < text.length) {
    if (text.startsWith('<!--', position)) {
      const end = text.indexOf('-->', position + 4);
      if (end < 0) return false;
      position = end + 3;
      continue;
    }
    if (text[position] !== '<') {
      const end = text.indexOf('<', position);
      const content = text.slice(position, end < 0 ? text.length : end);
      if (open.length ? !safeText(content) : content.trim()) return false;
      position += content.length;
      continue;
    }
    const closing = /<\/([A-Za-z_][\w:.-]*)\s*>/y;
    closing.lastIndex = position;
    const closed = closing.exec(text);
    if (closed) {
      if (open.pop() !== closed[1]) return false;
      finished = !open.length;
      position = closing.lastIndex;
      continue;
    }
    const opening = /<([A-Za-z_][\w:.-]*)/y;
    opening.lastIndex = position;
    const name = opening.exec(text)?.[1];
    if (!name || finished || (!open.length && name !== 'svg') || !PLAIN_ELEMENT.test(name)) return false;
    if (++elements > MOST_ELEMENTS || open.length >= DEEPEST) return false;
    position = opening.lastIndex;
    const seen = new Set();
    const attribute = /\s+([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
    for (;;) {
      attribute.lastIndex = position;
      const found = attribute.exec(text);
      if (!found) break;
      position = attribute.lastIndex;
      if (seen.has(found[1]) || !PLAIN_ATTRIBUTE.test(found[1]) || !safeText(found[2] ?? found[3])) return false;
      seen.add(found[1]);
    }
    const ending = /\s*(\/?)>/y;
    ending.lastIndex = position;
    const end = ending.exec(text);
    if (!end) return false;
    position = ending.lastIndex;
    if (!end[1]) open.push(name);
    else if (!open.length) finished = true;
  }
  return finished;
}

const acceptable = (set, bytes) => bytes.length <= ICON_SETS[set].limit && (ICON_SETS[set].extension === 'webp' ? isWebp(bytes) : isSafeSvg(bytes));
const failure = (reason, details) => Object.assign(new Error(reason), { reason, ...details });

export function createIconFiles({ rendererDir, stateRoot, fetch: download = globalThis.fetch, now = Date.now, limits: chosen = {} }) {
  const limits = { ...ICON_LIMITS, ...chosen };
  const bundledRoot = resolve(rendererDir, 'public', 'studio-icons');
  const keptRoot = join(resolve(stateRoot), ICON_CACHE_DIR);
  const pending = new Map();
  const remembered = new Map();
  const logged = new Map();
  const waiting = [];
  let started = [];
  const pausedUntil = new Map();
  let active = 0, keptBytes = 0, reservedBytes = 0, budgetLogged = false, counting = null;

  const remember = (map, key, value) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > limits.remembered) map.delete(map.keys().next().value);
  };
  const host = set => new URL(ICON_SETS[set].source).host;
  const paused = set => now() < (pausedUntil.get(host(set)) ?? 0);
  const pause = (set, until) => pausedUntil.set(host(set), Math.max(pausedUntil.get(host(set)) ?? 0, until));
  const keptFile = ({ set, name }) => join(keptRoot, set, `${name}.${ICON_SETS[set].extension}`);
  const markServed = icon => fs.lutimes(keptFile(icon), now() / 1000, now() / 1000).catch(() => {});
  const realFolder = async folder => {
    try { return (await fs.lstat(folder)).isDirectory(); }
    catch (error) { if (ABSENT.has(error.code)) return false; throw error; }
  };
  async function readFile(root, { set, name }, limit) {
    let handle;
    try {
      if (!await realFolder(root) || !await realFolder(join(root, set))) return null;
      handle = await fs.open(join(root, set, `${name}.${ICON_SETS[set].extension}`), OPEN_FILE);
      const stat = await handle.stat();
      return stat.isFile() && stat.size <= limit ? { bytes: await handle.readFile(), served: stat.mtimeMs } : null;
    } catch (error) { if (ABSENT.has(error.code)) return null; throw error; }
    finally { await handle?.close(); }
  }
  async function readBundled(icon) {
    try { return (await readFile(bundledRoot, icon, MIB))?.bytes; }
    catch { throw new DashboardError('Application assets are unavailable. Check the complete image and its filesystem permissions.', 'APPLICATION_ASSET_UNAVAILABLE', 503); }
  }
  async function readKept(icon) {
    const kept = await readFile(keptRoot, icon, ICON_SETS[icon.set].limit).catch(() => null);
    if (!kept || !acceptable(icon.set, kept.bytes)) return null;
    if (now() - kept.served > limits.servedMs) await markServed(icon);
    return kept.bytes;
  }

  async function keptFiles() {
    const files = [];
    for (const set of Object.keys(ICON_SETS)) {
      for (const entry of await fs.readdir(join(keptRoot, set), { withFileTypes: true })) {
        const file = join(keptRoot, set, entry.name);
        const stat = entry.isFile() && !entry.name.endsWith('.tmp') && await fs.lstat(file).catch(() => null);
        if (stat) files.push({ file, size: stat.size, served: stat.mtimeMs });
      }
    }
    return files.sort((a, b) => a.served - b.served);
  }
  async function makeRoom() {
    const full = () => keptBytes + reservedBytes > limits.keptBytes;
    if (!full()) return;
    const files = await keptFiles();
    keptBytes = files.reduce((total, { size }) => total + size, 0);
    if (!full()) return;
    if (!budgetLogged) console.warn(`Icons shown least recently are removed: the kept icons reached their limit of ${limits.keptBytes / MIB} MiB.`);
    budgetLogged = true;
    for (const { file, size } of files) {
      if (!full()) return;
      if (await fs.unlink(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) keptBytes -= size;
    }
    if (full()) throw failure('storage');
  }
  async function countKept() {
    for (const set of Object.keys(ICON_SETS)) {
      for (const name of await fs.readdir(join(keptRoot, set))) if (name.endsWith('.tmp')) await fs.rm(join(keptRoot, set, name), { recursive: true, force: true });
    }
    keptBytes = (await keptFiles()).reduce((total, { size }) => total + size, 0);
  }
  async function prepareKept() {
    for (const folder of [keptRoot, ...Object.keys(ICON_SETS).map(set => join(keptRoot, set))]) {
      await fs.mkdir(folder, { mode: 0o750 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      if (!await realFolder(folder)) throw failure('storage');
    }
    counting ??= countKept().catch(error => { counting = null; throw error; });
    await counting;
  }
  async function keep(icon, bytes) {
    const target = keptFile(icon);
    const temporary = join(keptRoot, icon.set, `.${randomUUID()}.tmp`);
    let handle;
    try {
      const replaced = await fs.lstat(target).then(stat => (stat.isFile() ? stat.size : 0), () => 0);
      handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o640);
      await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null;
      await fs.rename(temporary, target);
      await markServed(icon);
      keptBytes += bytes.length - replaced;
    } finally {
      await handle?.close();
      await fs.rm(temporary, { force: true });
    }
  }

  function pauseFor(retryAfter) {
    const wanted = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now();
    return wanted > 0 ? Math.min(wanted, limits.longestPauseMs) : limits.unreachableMs;
  }
  async function request({ set, name }) {
    const { source, extension, limit } = ICON_SETS[set];
    let response;
    const signal = AbortSignal.timeout(limits.timeoutMs);
    try {
      response = await download(`${source}${encodeURIComponent(name)}.${extension}`, { method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', headers: { 'user-agent': 'Homepage-Studio', accept: ICON_SETS[set].type }, signal });
    } catch (error) { throw failure(/redirect/i.test(`${error?.message} ${error?.cause?.message}`) ? 'redirected' : 'unreachable'); }
    const discard = async (reason, details) => { await response.body?.cancel().catch(() => {}); throw failure(reason, details); };
    if (response.status === 404) await discard('not found');
    if ([429, 503].includes(response.status)) await discard('limited', { pauseMs: pauseFor(response.headers.get('retry-after')), status: response.status });
    if (response.status !== 200) await discard('source error');
    const chunks = [];
    let length = 0;
    const reader = response.body.getReader();
    for (;;) {
      let part;
      try { part = await reader.read(); } catch { throw failure('unreachable'); }
      if (part.done) break;
      length += part.value.length;
      if (length > limit) { await reader.cancel().catch(() => {}); throw failure('too large'); }
      chunks.push(part.value);
    }
    const bytes = Buffer.concat(chunks);
    if (!acceptable(set, bytes)) throw failure('wrong type');
    return bytes;
  }

  async function slot() {
    if (active < limits.parallel) { active += 1; return; }
    await new Promise(go => waiting.push(go));
  }
  function freeSlot() {
    const next = waiting.shift();
    if (next) next(); else active -= 1;
  }
  async function fetchIcon(icon, key) {
    await slot();
    const reserve = ICON_SETS[icon.set].limit;
    let reserved = false;
    try {
      if (paused(icon.set)) return null;
      await prepareKept();
      reservedBytes += reserve; reserved = true;
      await makeRoom();
      const bytes = await request(icon);
      await keep(icon, bytes);
      remembered.delete(key);
      return bytes;
    } catch (error) {
      const reason = error.reason ?? 'storage';
      if (reason === 'limited') {
        if (!paused(icon.set)) console.warn(`Icon downloads from ${host(icon.set)} paused for ${Math.ceil(error.pauseMs / 1000)} seconds: the source limits downloads (${error.status}).`);
        pause(icon.set, now() + error.pauseMs);
        return null;
      }
      if (reason === 'unreachable') pause(icon.set, now() + limits.unreachableMs);
      else remember(remembered, key, now() + limits.rememberMs);
      if (!logged.has(key)) console.warn(`Icon download failed (${reason}): ${key}`);
      remember(logged, key, true);
      return null;
    } finally {
      if (reserved) reservedBytes -= reserve;
      freeSlot();
    }
  }
  function downloadOnce(icon) {
    const key = `${icon.set}/${icon.name}`;
    if (pending.has(key)) return pending.get(key);
    const time = now();
    if (paused(icon.set) || time < (remembered.get(key) ?? 0)) return null;
    started = started.filter(at => time - at < 60000);
    if (started.length >= limits.perMinute) return null;
    started.push(time);
    const result = fetchIcon(icon, key).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  }

  async function serve(req, res, { mayDownload = false } = {}) {
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { allow: 'GET, HEAD', 'cache-control': 'no-store' }); return res.end(); }
    const icon = iconAddress(String(req.url).split('?')[0]);
    const bytes = icon && (await readBundled(icon) ?? await readKept(icon) ?? (mayDownload ? await downloadOnce(icon) : null));
    if (res.destroyed || res.writableEnded) return;
    if (!bytes) { res.writeHead(404, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': 0 }); return res.end(); }
    const { type, extension } = ICON_SETS[icon.set];
    const etag = `"${createHash('sha256').update(bytes).digest('base64url').slice(0, 32)}"`;
    const headers = { 'content-type': type, 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin', 'cache-control': 'public, max-age=604800', etag };
    if (extension === 'svg') headers['content-security-policy'] = [].concat(res.getHeader('content-security-policy') ?? [], SVG_POLICY);
    if (etagMatches(req.headers['if-none-match'], etag)) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'content-length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  return { serve, get rememberedNames() { return remembered.size; } };
}
