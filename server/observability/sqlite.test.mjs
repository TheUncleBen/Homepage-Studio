import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hasFts5, openDatabase } from './sqlite.mjs';

test('only sqlite.mjs loads node:sqlite', t => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seen = join(dir, 'seen'), preload = join(dir, 'preload.mjs'), entry = join(dir, 'entry.mjs');
  writeFileSync(preload, `
    import { appendFileSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    import { threadId } from 'node:worker_threads';
    const note = (name, by) => { if (/^(node:)?sqlite$/.test(name)) appendFileSync(${JSON.stringify(seen)}, threadId + ' ' + by + '\\n'); };
    registerHooks({ resolve(name, context, next) { note(name, context.parentURL); return next(name, context); } });
    const load = process.getBuiltinModule;
    process.getBuiltinModule = name => { note(name, new Error().stack.split('\\n')[2].match(/file:[^)]*?\\.m?js/)?.[0]); return load.call(process, name); };
  `);
  writeFileSync(entry, `
    const { createEngineHost, createQueryHost } = await import(${JSON.stringify(new URL('./host.mjs', import.meta.url).href)});
    const dir = ${JSON.stringify(join(dir, 'observability'))};
    const engine = createEngineHost({ dir, stateRoot: ${JSON.stringify(dir)} }), queries = createQueryHost({ dir });
    engine.start();
    const { storage } = await engine.call('health');
    queries.start();
    await queries.call('search', { from: 0, to: Date.now(), scopes: null });
    await Promise.all([engine.stop(), queries.stop()]);
    process.stdout.write(storage);
  `);
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, entry], { encoding: 'utf8', timeout: 30000 });
  assert.deepEqual([status, stdout], [0, 'ok'], stderr);
  const loads = readFileSync(seen, 'utf8').trim().split('\n').map(line => line.split(' '));
  assert.equal(new Set(loads.map(([thread]) => thread)).size, 2, 'in the engine and in the log search');
  assert.deepEqual([...new Set(loads.map(([, by]) => by))], [new URL('./sqlite.mjs', import.meta.url).href]);
  const server = fileURLToPath(new URL('../', import.meta.url));
  const files = readdirSync(server, { recursive: true }).filter(name => /\.m?js$/.test(name) && !/\.test\.mjs$/.test(name) && !name.includes('node_modules'));
  assert.ok(files.length > 20);
  assert.deepEqual(files.filter(name => /(?:from|import|require)\s*\(?\s*['"]node:sqlite['"]/.test(readFileSync(join(server, name), 'utf8'))), [join('observability', 'sqlite.mjs')]);
});

test('a database opens under either name the module gives its class', async t => {
  const sqlite = createRequire(import.meta.url)('node:sqlite');
  const { DatabaseSync, Database } = sqlite;
  const Real = Database ?? DatabaseSync;
  const restore = () => { for (const [name, value] of Object.entries({ DatabaseSync, Database })) if (value) sqlite[name] = value; else delete sqlite[name]; };
  t.after(restore);
  for (const [name, other] of [['DatabaseSync', 'Database'], ['Database', 'DatabaseSync']]) {
    delete sqlite[other];
    sqlite[name] = Real;
    const db = openDatabase(':memory:', { journal: 'DELETE' });
    assert.equal(db.get('SELECT 1 AS n').n, 1, name);
    db.close();
  }
});

test('loading the database module prints no experimental warning, and every other warning still shows', () => {
  const script = `
    import Module from 'node:module';
    const load = Module.prototype.require;
    Module.prototype.require = function (id) { if (id === 'node:sqlite') process.emitWarning('another warning during the load'); return load.call(this, id); };
    const { openDatabase } = await import(${JSON.stringify(new URL('./sqlite.mjs', import.meta.url).href)});
    openDatabase(':memory:', { journal: 'DELETE' }).close();
    process.emitWarning('another warning after the load');
  `;
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_NO_WARNINGS;
  const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /SQLite is an experimental feature/);
  assert.match(stderr, /another warning during the load/);
  assert.match(stderr, /another warning after the load/);
});

test('every connection has a bounded page cache, no memory map, temporary tables on disk and a five-second busy wait', t => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a.db');
  for (const options of [{}, { journal: 'DELETE' }, { readOnly: true }]) {
    const db = openDatabase(file, options);
    const value = name => Object.values(db.get(`PRAGMA ${name}`) ?? { none: 0 })[0];
    assert.deepEqual(['cache_size', 'mmap_size', 'temp_store', 'busy_timeout'].map(value), [-8192, 0, 1, 5000], JSON.stringify(options));
    db.close();
  }
});

test('a transaction inside another joins it: both are saved together or not at all', () => {
  const db = openDatabase(':memory:', { journal: 'DELETE' });
  try {
    db.exec('CREATE TABLE item (name TEXT)');
    const add = name => db.run('INSERT INTO item VALUES (?)', name);
    const names = () => db.all('SELECT name FROM item').map(row => row.name);
    db.transaction(() => { add('outer'); db.transaction(() => add('inner')); add('after'); });
    assert.deepEqual(names(), ['outer', 'inner', 'after']);
    assert.throws(() => db.transaction(() => { add('lost'); db.transaction(() => { add('lost too'); throw new Error('refused'); }); }), /refused/);
    assert.deepEqual(names(), ['outer', 'inner', 'after']);
  } finally { db.close(); }
});

test('the runtime has the full-text search that log search needs', () => { assert.equal(hasFts5(), true); });
