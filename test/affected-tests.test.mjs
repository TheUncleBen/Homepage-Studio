import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { cacheKey, globToRegExp, main, repositoryFiles, runtimeState } from '../scripts/affected-tests.mjs';

const CONFIG = new URL('../scripts/affected-tests.json', import.meta.url);
const FILES = {
  'package.json': '{ "type": "module" }\n',
  'server/a.mjs': 'export const a = 1;\n',
  'server/b.mjs': "import { a } from './a.mjs';\nexport const b = a + 1;\n",
  'server/b.test.mjs': "import test from 'node:test';\nimport { b } from './b.mjs';\ntest('b', () => { if (b !== 2) throw new Error('b'); });\n",
  'server/c.test.mjs': "import test from 'node:test';\ntest('c', () => {});\n",
  'server/data.yaml': 'value: 1\n',
  'test/reads.test.mjs': "import test from 'node:test';\nimport { readFileSync } from 'node:fs';\ntest('reads', () => readFileSync(new URL('../server/data.yaml', import.meta.url)));\n",
  'homepage/src/utils/x.js': 'export default 1;\n',
  'homepage/src/components/y.test.jsx': "import x from 'utils/x';\n",
  'docs/GUIDE.md': '# Guide\n',
  'docs/SETTINGS.md': '# Settings\n',
  'test/docs.test.mjs': "import test from 'node:test';\nimport { readFileSync } from 'node:fs';\ntest('docs', () => readFileSync(new URL('../docs/SETTINGS.md', import.meta.url)));\n",
  'server/d.mjs': 'export const d = 1;\n',
  'server/d-state.txt': 'start\n',
  'server/d.test.mjs': "import test from 'node:test';\nimport { writeFileSync } from 'node:fs';\nimport { d } from './d.mjs';\ntest('d', () => { writeFileSync(new URL('./d-state.txt', import.meta.url), 'changed during the run\\n'); if (d !== 1) throw new Error('d'); });\n",
  'server/e.mjs': 'export const e = 1;\n',
  'server/e.test.mjs': "import test from 'node:test';\nimport { e } from './e.mjs';\ntest('e', { skip: e === 1 }, () => {});\n",
  '.gitignore': 'node_modules/\n',
};

async function repository(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'affected-tests-'));
  const cache = await fs.mkdtemp(path.join(os.tmpdir(), 'affected-tests-cache-'));
  t.after(() => Promise.all([fs.rm(root, { recursive: true, force: true }), fs.rm(cache, { recursive: true, force: true })]));
  for (const [file, text] of Object.entries(FILES)) {
    await fs.mkdir(path.join(root, path.dirname(file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text);
  }
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.copyFile(CONFIG, path.join(root, 'scripts/affected-tests.json'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'init.defaultBranch=main', ...args], { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  git('branch', 'base');
  const report = async (...extra) => {
    const lines = [];
    const code = await main(['base', '--root', root, '--cache', cache, ...extra], line => lines.push(String(line)));
    return { code, text: lines.join('\n') };
  };
  const chosen = async () => JSON.parse((await report('--json')).text);
  return { root, cache, git, report, chosen, write: (file, text) => fs.writeFile(path.join(root, file), text) };
}

test('a change to a planted dependency lists the tests that import it, and only those', async t => {
  const repo = await repository(t);
  await repo.write('server/a.mjs', 'export const a = 1;\nexport const planted = true;\n');
  const result = await repo.chosen();
  assert.equal(result.everything, false, result.reasons.join('; '));
  assert.deepEqual(result.selected.controller, ['server/b.test.mjs']);
  assert.deepEqual(result.selected.tooling, []);
  assert.deepEqual(result.selected.app, []);
  assert.deepEqual(result.selected.browser, []);
});

test('files a test reads by path and app aliases are on the map', async t => {
  const repo = await repository(t);
  await repo.write('server/data.yaml', 'value: 2\n');
  await repo.write('homepage/src/utils/x.js', 'export default 2;\n');
  const result = await repo.chosen();
  assert.deepEqual(result.selected.tooling, ['test/reads.test.mjs']);
  assert.deepEqual(result.selected.app, ['homepage/src/components/y.test.jsx']);
});

test('package files and unknown files mean run everything, documentation means nothing', async t => {
  const repo = await repository(t);
  await repo.write('docs/GUIDE.md', '# Guide, changed\n');
  const quiet = await repo.chosen();
  assert.equal(quiet.everything, false);
  assert.deepEqual(Object.values(quiet.selected).flat(), []);
  await repo.write('package.json', '{ "type": "module", "private": true }\n');
  const all = await repo.chosen();
  assert.equal(all.everything, true);
  assert.deepEqual(all.selected.controller, ['server/b.test.mjs', 'server/c.test.mjs', 'server/d.test.mjs', 'server/e.test.mjs']);
  await repo.git('checkout', '-q', 'package.json');
  await repo.write('misc.bin', 'unknown\n');
  const unknown = await repo.chosen();
  assert.equal(unknown.everything, true);
  assert.match(unknown.reasons.join('\n'), /misc\.bin is not reached by the import map/);
});

test('a stored pass is reused for the same code state and not after a change', async t => {
  const repo = await repository(t);
  await repo.write('server/a.mjs', 'export const a = 1;\nexport const planted = true;\n');
  const first = await repo.report('--run');
  assert.equal(first.code, 0, first.text);
  assert.match(first.text, /pass {2}controller {2}server\/b\.test\.mjs {2}\(\d+ ms\)/);
  const second = await repo.report('--run');
  assert.match(second.text, /pass {2}controller {2}server\/b\.test\.mjs {2}\(stored result for this code state\)/);
  await repo.write('server/a.mjs', 'export const a = 2;\n');
  const broken = await repo.report('--run');
  assert.equal(broken.code, 1, broken.text);
  assert.match(broken.text, /FAIL {2}controller {2}server\/b\.test\.mjs/);
  const again = await repo.report('--run');
  assert.match(again.text, /FAIL {2}controller {2}server\/b\.test\.mjs/, 'a failure is never stored as a pass');
});

test('the result store stays outside the repository', async t => {
  const repo = await repository(t);
  await assert.rejects(main(['base', '--root', repo.root, '--cache', path.join(repo.root, '.cache')], () => {}), /outside the repository/);
});

test('a changed document that a test reads selects that test', async t => {
  const repo = await repository(t);
  await repo.write('docs/SETTINGS.md', '');
  const result = await repo.chosen();
  assert.equal(result.everything, false, result.reasons.join('; '));
  assert.deepEqual(result.selected.tooling, ['test/docs.test.mjs']);
});

test('a pass is not stored when the code changed while the test ran', async t => {
  const repo = await repository(t);
  await repo.write('server/d.mjs', 'export const d = 1;\nexport const planted = true;\n');
  const first = await repo.report('--run');
  assert.match(first.text, /pass {2}controller {2}server\/d\.test\.mjs {2}\(\d+ ms\)/, first.text);
  await repo.write('server/d-state.txt', 'start\n');
  const second = await repo.report('--run');
  assert.doesNotMatch(second.text, /stored result for this code state/, second.text);
});

test('a stored pass is not reused under another Node version, platform or installed packages', async t => {
  const repo = await repository(t);
  await repo.write('server/a.mjs', 'export const a = 1;\nexport const planted = true;\n');
  assert.equal((await repo.report('--run')).code, 0);
  assert.match((await repo.report('--run')).text, /stored result for this code state/);
  for (const [name, value] of [['version', 'v0.0.1'], ['platform', 'planted'], ['arch', 'planted']]) {
    const real = Object.getOwnPropertyDescriptor(process, name);
    Object.defineProperty(process, name, { ...real, value });
    try { assert.doesNotMatch((await repo.report('--run')).text, /stored result for this code state/, `another ${name}`); } finally { Object.defineProperty(process, name, real); }
  }
  assert.match((await repo.report('--run')).text, /stored result for this code state/);
  await fs.mkdir(path.join(repo.root, 'node_modules'));
  await repo.write('node_modules/.package-lock.json', '{ "planted": true }\n');
  const installed = await repo.report('--run');
  assert.doesNotMatch(installed.text, /stored result for this code state/, 'after an install');
  assert.notEqual(runtimeState(repo.root), runtimeState(path.join(repo.root, 'server')));
  assert.notEqual(cacheKey('tree', repo.root, 'server/a.mjs', 'one'), cacheKey('tree', repo.root, 'server/a.mjs', 'two'));
});

test('a run that skipped tests is not stored as a pass', async t => {
  const repo = await repository(t);
  await repo.write('server/e.mjs', 'export const e = 1;\nexport const planted = true;\n');
  const first = await repo.report('--run');
  assert.match(first.text, /pass {2}controller {2}server\/e\.test\.mjs {2}\(\d+ ms\)/, first.text);
  assert.doesNotMatch((await repo.report('--run')).text, /stored result for this code state/);
});

test('every test file the workflows run is on the test lists, with the settings it runs with', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const files = repositoryFiles(root);
  const listed = Object.values(config.tests).flat();
  const missing = [];
  for (const name of readdirSync(path.join(root, '.github/workflows'))) {
    for (const match of readFileSync(path.join(root, '.github/workflows', name), 'utf8').matchAll(/^\s*(?:run:\s*)?((?:[A-Z_]+=\S+\s+)*)node --test\s+([^\n]+)/gm)) {
      const env = Object.fromEntries([...match[1].matchAll(/([A-Z_]+)=(\S+)/g)].map(item => [item[1], item[2]]));
      for (const glob of match[2].split(/\s+/).filter(item => item && !item.startsWith('-'))) {
        const chosen = files.filter(file => globToRegExp(glob).test(file));
        assert.ok(chosen.length, `${name}: ${glob} names no file`);
        for (const file of chosen) {
          if (!listed.some(item => globToRegExp(item).test(file))) missing.push(`${name}: ${file}`);
          for (const [key, value] of Object.entries(env)) if (config.env?.[file]?.[key] !== value) missing.push(`${name}: ${file} runs with ${key}=${value}`);
        }
      }
    }
  }
  assert.deepEqual(missing, []);
});
