import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /\.(?:mjs|cjs|js|jsx|py)$/;
const EXTENSIONS = ['', '.mjs', '.js', '.jsx', '.cjs', '.json', '/index.mjs', '/index.js', '/index.jsx'];
const RUNNERS = {
  controller: 'node --test (from the repository root)',
  tooling: 'node --test (from the repository root)',
  python: 'python3 -m unittest (from the repository root)',
  app: 'npx vitest run (from homepage/)',
  browser: 'Playwright, through scripts/container-acceptance.mjs against a disposable deployment',
};

export function globToRegExp(glob) {
  let out = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      if (glob[index + 2] === '/') { out += '(?:.*/)?'; index += 2; } else { out += '.*'; index += 1; }
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + out + '$');
}
const matches = (globs, file) => globs.some(glob => globToRegExp(glob).test(file));

const git = (root, args, options = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
const lines = text => text.split('\n').filter(Boolean);

export function repositoryFiles(root) {
  return [...new Set([...lines(git(root, ['ls-files', '-z']).replace(/\0/g, '\n')), ...lines(git(root, ['ls-files', '--others', '--exclude-standard', '-z']).replace(/\0/g, '\n'))])].filter(file => existsSync(path.join(root, file)) && statSync(path.join(root, file)).isFile());
}

export function changedFiles(root, base) {
  const since = git(root, ['merge-base', base, 'HEAD']).trim();
  const changed = lines(git(root, ['diff', '--name-only', '--no-renames', since]));
  const untracked = lines(git(root, ['ls-files', '--others', '--exclude-standard']));
  return { since, files: [...new Set([...changed, ...untracked])].filter(file => !existsSync(path.join(root, file)) || statSync(path.join(root, file)).isFile()).sort() };
}

function specifiers(text) {
  const found = [];
  const patterns = [
    /\bimport\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+[^'"`;]*?\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bvi\.mock\(\s*['"]([^'"]+)['"]/g,
  ];
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) found.push(match[1]);
  return found;
}
function literals(text) {
  const found = [];
  for (const match of text.matchAll(/(['"`])((?:\.{1,2}\/|[\w@-]+\/)[^'"`\s${}]*)\1/g)) found.push(match[2]);
  for (const match of text.matchAll(/`((?:\.{1,2}\/|[\w@-]+\/)[^`\s$]*)\$\{/g)) found.push(match[1]);
  for (const match of text.matchAll(/(?:(['"`])[\w.@-]+\1\s*,\s*)+(['"`])[\w.@-]+\2/g)) found.push(match[0].split(',').map(part => part.trim().slice(1, -1)).join('/'));
  return found;
}
const rootNames = text => [...text.matchAll(/(['"`])([\w@-][\w.@-]*\.[\w.-]+)\1/g)].map(match => match[2]);

export function buildGraph(root, config, files = repositoryFiles(root)) {
  const known = new Set(files);
  const directories = new Set();
  for (const file of files) for (let at = file.indexOf('/'); at > 0; at = file.indexOf('/', at + 1)) directories.add(file.slice(0, at));
  const scanned = files.filter(file => CODE.test(file) && config.scanned.some(prefix => file.startsWith(prefix)));
  const edges = new Map();
  const resolveFile = candidate => {
    const clean = path.posix.normalize(candidate).replace(/\/$/, '');
    if (clean.startsWith('../') || clean === '..') return null;
    for (const extension of EXTENSIONS) if (known.has(clean + extension)) return { file: clean + extension };
    if (directories.has(clean)) return { directory: clean + '/' };
    return null;
  };
  for (const file of scanned) {
    const text = readFileSync(path.join(root, file), 'utf8');
    const here = path.posix.dirname(file);
    const targets = new Set();
    const add = target => { if (target) targets.add(target.file ?? target.directory); };
    for (const specifier of specifiers(text)) {
      if (specifier.startsWith('.')) add(resolveFile(path.posix.join(here, specifier)));
      else {
        const [head, ...rest] = specifier.split('/');
        if (config.aliases[head] && file.startsWith('homepage/')) add(resolveFile(path.posix.join(config.aliases[head], ...rest)));
        else if (file.startsWith('homepage/') && directories.has('homepage/src/' + head)) add(resolveFile('homepage/src/' + specifier));
      }
    }
    for (const literal of literals(text)) {
      const bases = literal.startsWith('.') ? [here] : ['', here, 'homepage'];
      for (const base of bases) {
        const target = resolveFile(base ? path.posix.join(base, literal) : literal);
        if (target && (target.file ?? target.directory) !== file) { add(target); break; }
      }
    }
    for (const name of rootNames(text)) if (known.has(name)) targets.add(name);
    targets.delete(file);
    edges.set(file, targets);
  }
  return { files, scanned: new Set(scanned), edges };
}

export function closure(graph, start) {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const next = queue.pop();
    for (const target of graph.edges.get(next) ?? []) {
      if (target.endsWith('/')) { seen.add(target); continue; }
      if (!seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  return seen;
}

export function testFiles(config, files) {
  const groups = {};
  for (const [runner, globs] of Object.entries(config.tests)) groups[runner] = files.filter(file => matches(globs, file)).sort();
  return groups;
}

export function affected({ root, config, changed, files = repositoryFiles(root), all = false }) {
  const groups = testFiles(config, files);
  const everyTest = new Set(Object.values(groups).flat());
  const reasons = [];
  if (all) reasons.push('a full run was asked for');
  for (const file of changed) if (matches(config.everything, file)) reasons.push(`${file} changes how every test runs`);
  const graph = buildGraph(root, config, files);
  const present = new Set(files);
  const reachedBy = new Map();
  for (const test of everyTest) for (const entry of closure(graph, test)) { if (!reachedBy.has(entry)) reachedBy.set(entry, new Set()); reachedBy.get(entry).add(test); }
  const folders = [...reachedBy.keys()].filter(entry => entry.endsWith('/'));
  const testsReaching = file => new Set([...(reachedBy.get(file) ?? []), ...folders.filter(folder => file.startsWith(folder)).flatMap(folder => [...reachedBy.get(folder)])]);
  const chosen = new Set();
  const unmapped = [];
  for (const file of changed) {
    if (matches(config.everything, file)) continue;
    const exists = present.has(file);
    const hits = exists ? [...testsReaching(file)] : [];
    for (const test of hits) chosen.add(test);
    for (const [test, globs] of Object.entries(config.reads ?? {})) if (everyTest.has(test) && matches(globs, file)) chosen.add(test);
    if (!everyTest.has(file)) {
      for (const [pattern, specs] of Object.entries(config.browser)) {
        if (globToRegExp(pattern).test(file)) for (const spec of groups.browser.filter(item => matches(specs, item))) chosen.add(spec);
      }
    }
    if (graph.scanned.has(file) ? reachedBy.has(file) : hits.length || matches(config.none, file)) continue;
    if (!exists) { if (!matches(Object.values(config.tests).flat(), file)) unmapped.push(file); continue; }
    if (graph.scanned.has(file) || !Object.entries(config.browser).some(([pattern]) => globToRegExp(pattern).test(file))) unmapped.push(file);
  }
  for (const file of unmapped) reasons.push(`${file} is not reached by the import map${present.has(file) ? '' : ' (removed)'}`);
  const everything = reasons.length > 0;
  const selected = {};
  for (const [runner, list] of Object.entries(groups)) selected[runner] = everything ? list : list.filter(test => chosen.has(test));
  return { everything, reasons, selected, changed };
}

export function codeState(root) {
  const index = path.join(os.tmpdir(), `affected-tests-index-${process.pid}-${Date.now()}`);
  try {
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(root, ['read-tree', 'HEAD'], { env });
    git(root, ['add', '-A', '--', '.'], { env });
    return git(root, ['write-tree'], { env }).trim();
  } finally { rmSync(index, { force: true }); }
}

const fileHash = (root, file) => createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex');
const INSTALLED = ['node_modules/.package-lock.json', 'homepage/node_modules/.modules.yaml', 'browser/node_modules/.package-lock.json'];
export function runtimeState(root) {
  const hash = createHash('sha256').update(`${process.version} ${process.platform} ${process.arch}\n`);
  for (const file of INSTALLED) hash.update(`${file} ${existsSync(path.join(root, file)) ? fileHash(root, file) : 'absent'}\n`);
  hash.update(git(root, ['ls-files', '--format=%(objectmode) %(path)', '-z']));
  return hash.digest('hex');
}
export const cacheKey = (tree, root, file, runtime = runtimeState(root)) => createHash('sha256').update(`${tree}\n${fileHash(root, file)}\n${runtime}`).digest('hex');
const cachePath = (cache, key) => path.join(cache, key.slice(0, 2), key + '.json');
export function stored(cache, key) {
  try { return JSON.parse(readFileSync(cachePath(cache, key), 'utf8')); } catch { return null; }
}
function store(cache, key, value) {
  mkdirSync(path.dirname(cachePath(cache, key)), { recursive: true });
  writeFileSync(cachePath(cache, key), JSON.stringify(value, null, 2) + '\n');
}

const skipped = output => /^# skip(?:ped)? [1-9]/m.test(output) || /\bskipped=[1-9]/.test(output);
function run(command, args, cwd, extra = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...extra } });
    let output = '';
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-20000); });
    child.stderr.on('data', chunk => { output = (output + chunk).slice(-20000); });
    child.on('error', error => resolve({ code: 127, output: String(error.message), ms: Date.now() - started }));
    child.on('close', code => resolve({ code, output, ms: Date.now() - started }));
  });
}
async function pool(items, size, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index]); }
  }));
  return results;
}

export async function runSelected({ root, selected, cache, env = {}, log = console.log }) {
  const tree = codeState(root);
  const runtime = runtimeState(root);
  const summary = [];
  const passes = [];
  const record = (runner, file, key, result) => {
    const passed = result.code === 0;
    const entry = { runner, file, tree, passed, ms: result.ms, at: new Date().toISOString(), output: passed ? '' : result.output };
    if (passed && !result.skipped) passes.push({ key, entry });
    summary.push({ runner, file, passed, reused: false });
    log(`${passed ? 'pass' : 'FAIL'}  ${runner}  ${file}  (${result.ms} ms)`);
    if (!passed) log(result.output.split('\n').slice(-40).join('\n'));
  };
  const todo = {};
  for (const [runner, list] of Object.entries(selected)) {
    for (const file of list) {
      const key = cacheKey(tree, root, file, runtime);
      const earlier = stored(cache, key);
      if (earlier?.passed) { summary.push({ runner, file, passed: true, reused: true }); log(`pass  ${runner}  ${file}  (stored result for this code state)`); continue; }
      (todo[runner] ??= []).push({ file, key });
    }
  }
  const width = Math.max(1, Math.min(4, Math.floor((os.availableParallelism?.() ?? 2) / 2)));
  for (const runner of ['controller', 'tooling']) {
    await pool(todo[runner] ?? [], width, async ({ file, key }) => { const result = await run(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=120000', '--test-force-exit', file], root, env[file]); record(runner, file, key, { ...result, skipped: skipped(result.output) }); });
  }
  for (const { file, key } of todo.python ?? []) { const result = await run('python3', ['-m', 'unittest', 'discover', '-s', path.dirname(file), '-p', path.basename(file)], root, env[file]); record('python', file, key, { ...result, skipped: skipped(result.output) }); }
  if (todo.app?.length) {
    const report = path.join(os.tmpdir(), `affected-tests-vitest-${process.pid}.json`);
    const result = await run('npx', ['vitest', 'run', '--reporter=json', `--outputFile=${report}`, ...todo.app.map(({ file }) => path.relative('homepage', file))], path.join(root, 'homepage'));
    let parsed = null;
    try { parsed = JSON.parse(readFileSync(report, 'utf8')); } catch {}
    rmSync(report, { force: true });
    for (const { file, key } of todo.app) {
      const entry = parsed?.testResults?.find(item => path.resolve(item.name) === path.join(root, file));
      record('app', file, key, entry ? { code: entry.status === 'passed' ? 0 : 1, output: entry.message || result.output, ms: (entry.endTime ?? 0) - (entry.startTime ?? 0), skipped: (entry.assertionResults ?? []).some(item => ['skipped', 'pending'].includes(item.status)) } : { code: 1, output: result.output, ms: result.ms });
    }
  }
  for (const { file } of todo.browser ?? []) {
    summary.push({ runner: 'browser', file, passed: null, reused: false });
    log(`not run  browser  ${file}  (needs a disposable deployment: run scripts/container-acceptance.mjs)`);
  }
  if (passes.length && codeState(root) === tree && runtimeState(root) === runtime) for (const { key, entry } of passes) store(cache, key, entry);
  return summary;
}

function parseArguments(argv) {
  const options = { base: 'origin/implementation/native-dashboard', run: false, all: false, json: false, cache: process.env.STUDIO_TEST_CACHE || path.join(os.homedir(), '.cache', 'homepage-studio-tests'), root: null };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--run') options.run = true;
    else if (value === '--all') options.all = true;
    else if (value === '--json') options.json = true;
    else if (['--base', '--cache', '--root'].includes(value)) options[value.slice(2)] = argv[++index];
    else if (!value.startsWith('--')) options.base = value;
    else throw new Error(`Unknown option ${value}. Use [base] [--run] [--all] [--json] [--cache dir] [--root dir].`);
  }
  return options;
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const options = parseArguments(argv);
  const root = path.resolve(options.root ?? git(process.cwd(), ['rev-parse', '--show-toplevel']).trim());
  if (options.cache && path.resolve(options.cache).startsWith(root + path.sep)) throw new Error('Keep the result store outside the repository.');
  const config = JSON.parse(readFileSync(path.join(root, 'scripts', 'affected-tests.json'), 'utf8'));
  const { since, files: changed } = changedFiles(root, options.base);
  const result = affected({ root, config, changed, all: options.all });
  if (options.json && !options.run) { log(JSON.stringify({ base: options.base, since, ...result }, null, 2)); return 0; }
  log(`${changed.length} changed file${changed.length === 1 ? '' : 's'} since ${options.base} (${since.slice(0, 12)}):`);
  for (const file of changed) log(`  ${file}`);
  if (result.everything) { log('Run everything:'); for (const reason of result.reasons) log(`  ${reason}`); }
  for (const [runner, list] of Object.entries(result.selected)) {
    if (!list.length) continue;
    log(`\n${runner}: ${RUNNERS[runner]}`);
    for (const file of list) log(`  ${file}`);
  }
  if (!Object.values(result.selected).some(list => list.length)) log('\nNo test depends on these changes.');
  if (!options.run) return 0;
  log('');
  const summary = await runSelected({ root, selected: result.selected, cache: path.resolve(options.cache), env: config.env ?? {}, log });
  const failed = summary.filter(entry => entry.passed === false);
  log(`\n${summary.filter(entry => entry.passed).length} passed (${summary.filter(entry => entry.reused).length} from stored results), ${failed.length} failed, ${summary.filter(entry => entry.passed === null).length} not run.`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 2; });
}
