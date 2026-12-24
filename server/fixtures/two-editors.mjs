import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createStudioServer, NATIVE_PROTOCOL, UPSTREAM_COMMIT } from '../index.mjs';
import { base32Decode, hotp, totpStep } from '../auth/primitives.mjs';

const HOST = 'localhost:3001';
const ORIGIN = `http://${HOST}`;
const PASSWORD = 'correct horse battery staple';
const ROOT = new URL('../..', import.meta.url);
const SERVICES = '- Lab:\n    - App:\n        href: https://app.example.test\n        widget:\n          type: pfsense\n          url: https://app.example.test\n    - Second:\n        href: https://second.example.test\n';
const DISCOVERED_ID = 'discovered-service-0123456789abcdef0123456789abcdef';
const DISCOVERED = { id: DISCOVERED_ID, kind: 'service', title: 'Found', group: 'Lab', nativeLocator: { discovered: true, discoveryId: DISCOVERED_ID, serviceId: DISCOVERED_ID, groupPath: ['Lab'], name: 'Found', origin: 'docker' } };

const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
const PUNCTUATORS = ['===', '!==', '...', '**=', '<<=', '>>=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**'];
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
const EQUALS = new Set(['===', '!==', '==', '!=']);
const BLOCKS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function']);

export function lex(text) {
  const tokens = [];
  let at = 0;
  const regexAllowed = () => {
    const prev = tokens.at(-1);
    if (!prev) return true;
    if (prev.type === 'name') return REGEX_AFTER.has(prev.value);
    if (prev.type !== 'punct') return false;
    return ![')', ']', '}'].includes(prev.value);
  };
  const read = inner => {
    let depth = 0;
    while (at < text.length) {
      const c = text[at];
      if (/\s/.test(c)) { at += 1; continue; }
      if (c === '/' && text[at + 1] === '/') { at = text.indexOf('\n', at) === -1 ? text.length : text.indexOf('\n', at); continue; }
      if (c === '/' && text[at + 1] === '*') { at = text.indexOf('*/', at + 2) === -1 ? text.length : text.indexOf('*/', at + 2) + 2; continue; }
      const start = at;
      if (c === "'" || c === '"') {
        let value = '';
        at += 1;
        while (at < text.length && text[at] !== c) {
          if (text[at] === '\\') { value += ESCAPES[text[at + 1]] ?? text[at + 1]; at += 2; } else value += text[at++];
        }
        at += 1;
        tokens.push({ type: 'str', value, at: start });
        continue;
      }
      if (c === '`') {
        const token = { type: 'str', value: '', at: start };
        tokens.push(token);
        at += 1;
        while (at < text.length && text[at] !== '`') {
          if (text[at] === '\\') { if (token.type === 'str') token.value += ESCAPES[text[at + 1]] ?? text[at + 1]; at += 2; }
          else if (text[at] === '$' && text[at + 1] === '{') { token.type = 'tpl'; at += 2; read(true); }
          else { if (token.type === 'str') token.value += text[at]; at += 1; }
        }
        at += 1;
        continue;
      }
      if (c === '/' && regexAllowed()) {
        let inClass = false;
        at += 1;
        while (at < text.length && (text[at] !== '/' || inClass)) {
          if (text[at] === '\\') at += 1;
          else if (text[at] === '[') inClass = true;
          else if (text[at] === ']') inClass = false;
          at += 1;
        }
        const value = text.slice(start + 1, at);
        at += 1;
        while (/[a-z]/.test(text[at] ?? '')) at += 1;
        tokens.push({ type: 'regex', value, at: start });
        continue;
      }
      const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(at, at + 200));
      if (word) { tokens.push({ type: 'name', value: word[0], at: start }); at += word[0].length; continue; }
      const number = /^\d[\w.]*/.exec(text.slice(at, at + 50));
      if (number) { tokens.push({ type: 'num', value: number[0], at: start }); at += number[0].length; continue; }
      if (inner && c === '}' && depth === 0) { at += 1; return; }
      if (inner && c === '{') depth += 1;
      if (inner && c === '}') depth -= 1;
      const punct = PUNCTUATORS.find(item => text.startsWith(item, at)) ?? c;
      tokens.push({ type: 'punct', value: punct, at: start });
      at += punct.length;
    }
  };
  read(false);
  const open = [];
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'punct') continue;
    if (['(', '[', '{'].includes(token.value)) open.push(index);
    else if ([')', ']', '}'].includes(token.value) && open.length) { const from = open.pop(); tokens[from].match = index; token.match = from; }
  }
  const named = [];
  for (const [index, token] of tokens.entries()) {
    while (named.length && named.at(-1).end < index) named.pop();
    token.within = named.at(-1)?.name ?? null;
    if (token.value !== '{' || token.type !== 'punct' || token.match === undefined) continue;
    const prev = tokens[index - 1];
    let name = null;
    if (prev?.value === ')' && prev.match !== undefined) {
      const before = tokens[prev.match - 1];
      if (before?.type === 'name' && !BLOCKS.has(before.value)) name = before.value;
    } else if (prev?.value === '=>') {
      let head = index - 2;
      if (tokens[head]?.value === ')' && tokens[head].match !== undefined) head = tokens[head].match;
      head -= 1;
      if (tokens[head]?.value === 'async') head -= 1;
      if (['=', ':'].includes(tokens[head]?.value) && tokens[head - 1]?.type === 'name') name = tokens[head - 1].value;
    }
    if (name) named.push({ name, end: token.match });
  }
  return tokens;
}

function literalAt(tokens, index) {
  if (!['str', 'tpl'].includes(tokens[index]?.type) || tokens[index - 1]?.value === '+') return null;
  let value = '', end = index;
  while (true) {
    value += tokens[end].value;
    if (tokens[end].type === 'tpl') return { value: null, prefix: value, end };
    if (tokens[end + 1]?.value !== '+') return { value, prefix: value, end };
    if (!['str', 'tpl'].includes(tokens[end + 2]?.type)) return { value: null, prefix: value, end };
    end += 2;
  }
}

export function regexPrefix(source) {
  let out = source.startsWith('^') ? '' : null;
  if (out === null) return null;
  for (let index = 1; index < source.length; index += 1) {
    const c = source[index];
    if (c === '\\' && /[^A-Za-z0-9]/.test(source[index + 1] ?? '')) { out += source[index + 1]; index += 1; continue; }
    if (c === '$' && index === source.length - 1) return { value: out, prefix: out };
    if ('\\()[]{}?*+|$^.'.includes(c)) return { value: null, prefix: out };
    out += c;
  }
  return { value: out, prefix: out };
}

const snippet = (tokens, from, to) => tokens.slice(Math.max(0, from), to).map(token => (token.type === 'str' ? JSON.stringify(token.value) : token.type === 'regex' ? `/${token.value}/` : token.type === 'tpl' ? '`…`' : token.value)).join(' ');
const memberStart = (tokens, index) => { let at = index; while (['.', '?.'].includes(tokens[at - 1]?.value) && tokens[at - 2]?.type === 'name') at -= 2; return at; };

export function readRoutes(file, text, { variables = ['path', 'route'], prefix = {} } = {}) {
  const tokens = lex(text);
  const routes = new Set(), guards = [], unresolved = [];
  const add = (value, index, guard) => {
    const clean = value.split(/[?#\s]/)[0];
    if (!clean.startsWith('/studio/')) return;
    routes.add(clean);
    if (guard) guards.push({ index, route: clean });
  };
  const declared = name => tokens.some((token, index) => token.value === name && ['const', 'let', 'var'].includes(tokens[index - 1]?.value) && tokens[index + 1]?.value === '=');
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'str' || token.type === 'tpl') {
      const literal = literalAt(tokens, index);
      if (literal) add(literal.value ?? literal.prefix, index, tokens[literal.end + 1]?.value === ':' && literal.value !== null);
    }
    if (token.type === 'regex') { const read = regexPrefix(token.value); if (read) add(read.prefix, index, false); }
    if (token.type !== 'name' || !variables.includes(token.value) || ['.', '?.'].includes(tokens[index - 1]?.value)) continue;
    const base = prefix[token.value] ?? '';
    const resolvedAt = at => { const literal = literalAt(tokens, at); return literal && literal.value !== null ? literal.value : null; };
    const guard = value => add(base + value, index, true);
    const fail = (from, to) => unresolved.push(`${file}: ${snippet(tokens, from, to)}`);
    const next = tokens[index + 1], prev = tokens[index - 1];
    if (EQUALS.has(next?.value)) {
      const value = resolvedAt(index + 2);
      if (value === null) fail(index, index + 3); else guard(value);
    } else if (EQUALS.has(prev?.value)) {
      const before = tokens[index - 2];
      if (before?.type === 'str' && tokens[index - 3]?.value !== '+') guard(before.value); else fail(index - 2, index + 1);
    } else if (next?.value === '.' && ['startsWith', 'endsWith', 'includes', 'indexOf', 'match', 'search', 'localeCompare'].includes(tokens[index + 2]?.value) && tokens[index + 3]?.value === '(') {
      const value = resolvedAt(index + 4);
      if (value === null || tokens[index + 2].value !== 'startsWith') fail(index, index + 6); else guard(value);
    } else if (prev?.value === '(' && ['exec', 'test', 'match'].includes(tokens[index - 2]?.value) && tokens[index - 3]?.value === '.') {
      const receiver = tokens[index - 4];
      const read = receiver?.type === 'regex' ? regexPrefix(receiver.value) : null;
      if (!read) fail(index - 4, index + 1);
      else { const value = read.prefix; if (base || value.startsWith('/studio/')) { routes.add(base + value); guards.push({ index, route: base + value }); } }
    } else if (prev?.value === '[' && tokens[index + 1]?.value === ']') {
      if (!(tokens[index - 2]?.type === 'name' && declared(tokens[index - 2].value))) fail(index - 2, index + 2);
    } else if (prev?.value === '(' && ['has', 'get', 'includes'].includes(tokens[index - 2]?.value) && tokens[index - 3]?.value === '.') {
      const receiver = tokens[index - 4];
      if (!(receiver?.value === ']' || (receiver?.type === 'name' && declared(receiver.value)))) fail(index - 4, index + 2);
    } else if (prev?.value === '(' && tokens[index - 2]?.value === 'switch') fail(index - 2, index + 2);
  }
  return { tokens, routes, guards, unresolved };
}

export function readActions(file, tokens, guards = []) {
  const found = [], unresolved = [];
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'name' || token.value !== 'action') continue;
    const start = memberStart(tokens, index);
    if (tokens[start - 1]?.value === 'typeof' || tokens[index + 1]?.value === ':' || tokens[index + 1]?.value === '(') continue;
    const values = [];
    if (EQUALS.has(tokens[index + 1]?.value)) {
      const literal = literalAt(tokens, index + 2);
      if (literal?.value != null) values.push(literal.value); else unresolved.push(`${file}: ${snippet(tokens, start, index + 3)}`);
    } else if (EQUALS.has(tokens[start - 1]?.value)) {
      if (tokens[start - 2]?.type === 'str') values.push(tokens[start - 2].value); else unresolved.push(`${file}: ${snippet(tokens, start - 2, index + 1)}`);
    } else if (tokens[start - 1]?.value === '(' && tokens[start - 2]?.value === 'includes' && tokens[start - 4]?.value === ']') {
      const list = tokens.slice(tokens[start - 4].match + 1, start - 4);
      if (list.every(item => item.type === 'str' || item.value === ',')) values.push(...list.filter(item => item.type === 'str').map(item => item.value));
      else unresolved.push(`${file}: ${snippet(tokens, tokens[start - 4].match, index + 1)}`);
    } else if (tokens[start - 1]?.value === 'case' || (tokens[start - 1]?.value === '(' && tokens[start - 2]?.value === 'switch') || (tokens[start - 1]?.value === ',' && tokens[start - 3]?.value === 'hasOwn')) unresolved.push(`${file}: ${snippet(tokens, start - 3, index + 2)}`);
    if (!values.length) continue;
    const within = token.within;
    const range = within ? tokens.findLastIndex((item, at) => at < index && item.value === '{' && item.match > index && tokens[at - 1] && (tokens[tokens[at - 1].match - 1]?.value === within || tokens[at - 1].value === '=>')) : 0;
    const guard = guards.filter(item => item.index < index && item.index > range).at(-1);
    const owner = guard ? guard.route : `${file}#${within ?? '(top level)'}`;
    for (const value of values) found.push({ owner, action: value });
  }
  return { found, unresolved };
}

export function discoverEndpoints() {
  const read = file => readFileSync(new URL(file, ROOT), 'utf8');
  const endpoints = new Set(), unresolved = [], actions = new Map();
  const dispatch = {};
  for (const [file, options] of Object.entries({ 'server/index.mjs': {}, 'server/auth/routes.mjs': {}, 'server/observability/controller.mjs': { prefix: { route: '/studio/api/ops/' } } })) {
    const result = readRoutes(file, read(file), options);
    for (const route of result.routes) endpoints.add(route);
    unresolved.push(...result.unresolved);
    dispatch[file] = result;
  }
  const sources = readdirSync(new URL('server/', ROOT), { recursive: true }).map(name => 'server/' + name.split(path.sep).join('/')).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs') && !name.startsWith('server/fixtures/'));
  for (const file of sources.sort()) {
    const tokens = dispatch[file]?.tokens ?? lex(read(file));
    const result = readActions(file, tokens, dispatch[file]?.guards);
    unresolved.push(...result.unresolved);
    for (const { owner, action } of result.found) { if (!actions.has(owner)) actions.set(owner, new Set()); actions.get(owner).add(action); }
  }
  const ops = read('server/observability/controller.mjs');
  const kinds = ops.slice(ops.indexOf('const KINDS'), ops.indexOf('async function audit'));
  const opsKinds = new Set([...kinds.matchAll(/^ {4}(\w+): \{ list:/gm), ...kinds.matchAll(/kind === '(\w+)'/g)].map(match => match[1]));
  const registry = read('server/dashboards.mjs').match(/const fields = \{([^}]+)\}/)[1];
  const registryActions = new Set([...registry.matchAll(/(\w+): \[/g)].map(match => match[1]));
  return { endpoints, opsKinds, registryActions, unresolved, actions };
}

async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; }

export async function startStudio(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-save-reread-'));
  const configDir = path.join(root, 'config'), stateDir = path.join(root, 'state'), rendererDir = path.join(root, 'renderer');
  await fs.mkdir(configDir);
  for (const name of ['.next/static', 'public']) await fs.mkdir(path.join(rendererDir, name), { recursive: true });
  for (const name of ['server.js', '.next/BUILD_ID', '.next/build-manifest.json']) await fs.writeFile(path.join(rendererDir, name), 'fixture');
  for (const [name, text] of [['services.yaml', SERVICES], ['widgets.yaml', '[]\n'], ['settings.yaml', 'title: Save check\n'], ['bookmarks.yaml', '[]\n'], ['docker.yaml', '{}\n'], ['kubernetes.yaml', '{}\n'], ['proxmox.yaml', '{}\n']]) await fs.writeFile(path.join(configDir, name), text);
  const natives = new Map();
  const answerNative = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/studio/sources') return res.end(JSON.stringify({ protocolVersion: NATIVE_PROTOCOL, upstreamCommit: UPSTREAM_COMMIT, sources: [DISCOVERED], warnings: [] }));
    if (req.url === '/api/studio/collect') return res.end(JSON.stringify({ results: Object.fromEntries(JSON.parse(body).panels.map(panel => [panel.id, { values: [] }])) }));
    if (req.url === '/api/studio/status-targets') return res.end(JSON.stringify({ targets: {} }));
    res.end('{}');
  };
  const rendererPool = {
    async acquire(entry) {
      if (!natives.has(entry.id)) natives.set(entry.id, (async () => { const server = http.createServer(answerNative); return { server, port: await listen(server) }; })());
      const { port } = await natives.get(entry.id);
      return { origin: new URL(`http://127.0.0.1:${port}`), release() {} };
    },
    async drain() {}, async drainAll() {}, async close() {},
  };
  const app = createStudioServer({ configDir, stateDir, rendererDir, rendererPool, allowedHosts: HOST, publicOrigin: ORIGIN, auth: 'on', collectMs: 0, archiveSweepMs: 0 });
  const port = await listen(app.server);
  t.after(async () => {
    app.server.closeAllConnections();
    await app.shutdown({ graceMs: 0 });
    for (const pending of natives.values()) { const { server } = await pending; server.closeAllConnections(); await new Promise(done => server.close(done)); }
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (target, { method = 'GET', headers = {}, body, cookie } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, agent: false, headers: { host: HOST, ...(cookie ? { cookie } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const buffer = Buffer.concat(chunks), text = buffer.toString('utf8'); let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, buffer, text, json }); });
    });
    req.on('error', reject);
    req.end(body);
  });
  const post = (target, value, cookie) => request(target, { method: 'POST', cookie, body: JSON.stringify(value), headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-studio-request': '1' } });
  const cookieOf = response => [].concat(response.headers['set-cookie'] ?? []).map(value => value.split(';')[0]).find(value => /^studio_session=./.test(value));
  const enroll = async started => {
    assert.equal(started.status, 200, started.text);
    const { token } = started.json;
    const totp = await post('/studio/auth/enroll/totp/start', { token });
    await post('/studio/auth/enroll/totp/confirm', { token, code: hotp(base32Decode(totp.json.secret), totpStep()) });
    const finished = await post('/studio/auth/enroll/finish', { token });
    assert.equal(finished.status, 200, finished.text);
    secrets.push(totp.json.secret);
    return cookieOf(finished);
  };
  const secrets = [];
  const a = await enroll(await post('/studio/auth/setup/start', { username: 'ada', displayName: 'Ada', password: PASSWORD }));
  const registry = (await request('/studio/api/dashboards', { cookie: a })).json;
  assert.equal((await post('/studio/api/dashboards', { revision: registry.revision, action: 'update', id: 'default', name: 'Main dashboard', slug: 'home' }, a)).status, 200);
  const invited = await post('/studio/auth/admin/invite', { username: 'bea', displayName: 'Bea', role: 'admin' }, a);
  assert.equal(invited.status, 200, invited.text);
  const b = await enroll(await post('/studio/auth/invite/start', { invite: new URL(invited.json.link).hash.slice(1), password: PASSWORD }));
  const again = async () => {
    const first = await post('/studio/auth/password', { username: 'ada', password: PASSWORD });
    assert.equal(first.json?.next, 'second-factor', first.text);
    const done = await post('/studio/auth/second-factor', { token: first.json.token, method: 'totp', code: hotp(base32Decode(secrets[0]), totpStep() + 1) });
    assert.equal(done.status, 200, done.text);
    return cookieOf(done);
  };
  return { app, root, configDir, stateDir, request, post, a, b, bId: invited.json.user.id, again };
}
