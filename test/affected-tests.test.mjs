import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { main } from '../scripts/affected-tests.mjs';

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
  assert.deepEqual(all.selected.controller, ['server/b.test.mjs', 'server/c.test.mjs']);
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
