import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { allowedDirectives, checkTree, trackedFiles } from '../scripts/check-comments.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/check-comments.mjs');
const needsTypescript = { skip: false };
try { createRequire(import.meta.url).resolve(path.join(root, 'homepage/node_modules/typescript')); }
catch { needsTypescript.skip = 'homepage/node_modules is not installed'; }

async function fixture(t, contents, executable = []) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-comments-')));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(contents)) {
    await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true });
    await fs.writeFile(path.join(directory, file), text, { mode: executable.includes(file) ? 0o755 : 0o644 });
  }
  return directory;
}

async function check(t, contents, executable) {
  const directory = await fixture(t, contents, executable);
  return checkTree({ root: directory, files: Object.keys(contents) });
}

function brief(findings) {
  return findings.map(({ line, text }) => [line, text]);
}

const failing = {
  'a line comment in a script': ['a.js', 'const a = 1;\n// note\n', [[2, '// note']], true],
  'a trailing line comment': ['a.mjs', 'const a = 1; // note\n', [[1, '// note']], true],
  'a block comment': ['a.mjs', 'const a = /* one */ 1;\n/**\n * two\n */\nexport default a;\n', [[1, '/* one */'], [2, '/**\n * two\n */']], true],
  'a comment at the end of a script': ['a.mjs', '\n\n// last', [[3, '// last']], true],
  'a JSX comment': ['a.jsx', 'export const A = () => (\n  <p>\n    text {/* note */} more\n  </p>\n);\n', [[3, '/* note */']], true],
  'comments among JSX attributes and expressions': ['a.jsx', 'export const A = () => <p\n  // one\n  id="x" /* two */>{value /* three */}</p>; // four\n', [[2, '// one'], [3, '/* two */'], [3, '/* three */'], [3, '// four']], true],
  'a comment inside a template expression': ['a.mjs', 'export const a = `// text ${b /* note */} // text`;\n', [[1, '/* note */']], true],
  'a stylesheet comment': ['a.css', 'a { color: red; /* one */ }\n/* two\n*/\n', [[1, '/* one */'], [2, '/* two\n*/']]],
  'a comment after an unquoted address in a stylesheet': ['a.css', 'a { background: url(a.png) /* one */; }\n', [[1, '/* one */']]],
  'Python comments': ['a.py', '# one\na = 1  # two\n', [[1, '# one'], [2, '# two']]],
  'Python docstrings': ['a.py', '"""Module."""\n\nclass A(B):\n    \'\'\'Class\n    text.\'\'\'\n\n    @wraps(x)\n    async def f(self, a: int = {1: 2}[1]) -> "A":\n        r"Method."\n        return 1\n\ndef g(): "short"\n', [[1, '"""Module."""'], [4, "'''Class\n    text.'''"], [9, 'r"Method."'], [12, '"short"']]],
  'shell comments': ['a.sh', 'echo a # one\n# two\nif true; then echo "$(date # three\n)"; fi;# four\n', [[1, '# one'], [2, '# two'], [3, '# three'], [4, '# four']]],
  'YAML comments': ['a.yml', '# one\na: b # two\nc:\n  - "x" # three\n', [[1, '# one'], [2, '# two'], [4, '# three']]],
  'a shell comment inside a workflow script': ['.github/workflows/a.yml', 'jobs:\n  a:\n    steps:\n      - run: |\n          echo "x # y"\n          # one\n          echo z # two\n      - run: echo # three\n', [[6, '# one'], [7, '# two'], [8, '# three']]],
  'a comment after a block scalar indicator': ['a.yaml', 'a: |- # one\n  text\nb: c # two\n', [[1, '# one'], [3, '# two']]],
  'a comment in block text with an apostrophe': ['a.yaml', "a: |\n  it doesn't matter\n  # one\n", [[3, '# one']]],
  'TOML comments': ['a.toml', '# one\na = "b" # two\n', [[1, '# one'], [2, '# two']]],
  'Dockerfile comments': ['Dockerfile', 'FROM a\n# one\nRUN b \\\n  # two\n  && c # three\nRUN <<END\n# four\nd\nEND\n', [[2, '# one'], [4, '# two'], [5, '# three'], [7, '# four']]],
  'ignore file comments': ['.gitignore', '# one\nnode_modules # two\n', [[1, '# one'], [2, '# two']]],
  'Docker ignore file comments': ['.dockerignore', 'a\n# one\n', [[2, '# one']]],
  'editor settings comments': ['.editorconfig', '# one\nroot = true\n; two\n', [[1, '# one'], [3, '; two']]],
  'comments in a file with Windows line endings': ['a.yml', 'a: b\r\n# one\r\n', [[2, '# one']]],
};

for (const [name, [file, text, expected, script]] of Object.entries(failing)) {
  test(`fails on ${name}`, script ? needsTypescript : {}, async t => {
    assert.deepEqual(brief(await check(t, { [file]: text })), expected);
  });
}

const passing = {
  'comment marks in script strings, patterns and templates': ['a.mjs', 'export const a = ["https://example.com", \'/* x */\', `// ${b} /* y */ // z`, /\\/\\/[/*]*/g, 4 / 2 / 1];\n', true],
  'comment marks in JSX text and attributes': ['a.jsx', 'export const A = () => (\n  <>// one\n    <a href="https://example.com">https://example.com /* two */</a>// three\n    <br />// four\n    {value}// five\n    <><b>// six</b>// seven</>// eight\n  </>\n);\n', true],
  'comment marks in stylesheet strings and addresses': ['a.css', 'a::before { content: "/* x */"; background: url(https://example.com/*/a.png); mask: url("/*b*/"); }\n'],
  'hash marks in Python strings': ['a.py', 'a = "#fff"\nb = \'x # y\'\nc = f"""\n# text\n"""\nd = r"\\\\"  "# z"\n\ndef f():\n    a = "text"\n    return "text"\n\ndef g():\n    "a".join(b)\n'],
  'hash marks in shell text': ['a.sh', 'echo "$#" $# ${#var} ${var#prefix} "${var## *}" \'# a\' "b # c" a#b \\# https://example.com/#d\necho "$(printf "%s" "e # f")" "${x:-don\'t}" $\'it\\\'s # g\'\ncat <<END\n# data\nEND\n'],
  'hash marks in YAML values': ['a.yml', 'a: "#fff"\nb: \'x # y\'\nc: https://example.com/#d\ne: {f: "# g", \'h\':"# i"}\nj: ["# k", "l # m"]\nn: "one\n  # two\n  three"\n"o": "it\'s # p"\n'],
  'hash marks in workflow scripts': ['a.yml', 'steps:\n  - run: |\n      test "$#" = ${#var} && echo "# a" \'# b\' ${var#c} "${{ github.sha }} # d"\n  - name: "e # f"\n'],
  'hash marks in TOML strings': ['a.toml', 'a = "#fff"\nb = \'x # y\'\nc = """\n# text\n"""\n'],
  'hash marks in a Dockerfile': ['Dockerfile', 'FROM a\nLABEL b="# c"\nRUN test "$#" = 0 \\\n  && echo \'# d\' ${e#f}\n'],
  'escaped and inner hash marks in an ignore file': ['.gitignore', '\\#a\nb#c\n'],
};

for (const [name, [file, text, script]] of Object.entries(passing)) {
  test(`accepts ${name}`, script ? needsTypescript : {}, async t => {
    assert.deepEqual(await check(t, { [file]: text }), []);
  });
}

test('leaves prose, data, lock files, notices and user settings files alone', async t => {
  const text = '# text\n// text\n/* text */\n';
  const files = ['README.md', 'a.json', 'a.txt', 'a.svg', 'LICENSE', 'homepage/LICENSE', 'homepage/pnpm-lock.yaml', 'package-lock.json', 'third-party/a.js', 'docs/a.yml', 'homepage/docs/a.css', 'portainer-compose.yml', 'portainer-swarm.yml', 'portainer.env.example'];
  assert.deepEqual(await check(t, Object.fromEntries(files.map(file => [file, text]))), []);
  assert.equal((await check(t, { 'test/portainer-compose.yml': '# text\n' })).length, 1);
});

test('accepts a licence line only when it is the whole comment', needsTypescript, async t => {
  assert.deepEqual(await check(t, { 'a.js': '// SPDX-License-Identifier: AGPL-3.0-or-later\n', 'a.py': '# SPDX-License-Identifier: MIT\n' }), []);
  const findings = await check(t, { 'a.js': '// SPDX-License-Identifier: MIT and a note\n/* SPDX-License-Identifier: MIT */\n', 'a.py': '# Note SPDX-License-Identifier: MIT\n' });
  assert.equal(findings.length, 3);
});

test('accepts a test environment only on line 1', needsTypescript, async t => {
  assert.deepEqual(await check(t, { 'a.test.js': '// @vitest-environment jsdom\nrun();\n' }), []);
  assert.equal((await check(t, { 'a.test.js': '\n// @vitest-environment jsdom\n' })).length, 1);
  assert.equal((await check(t, { 'a.test.js': '// @vitest-environment jsdom because\n' })).length, 1);
});

test('accepts a syntax line only on line 1 of a Dockerfile', async t => {
  assert.deepEqual(await check(t, { Dockerfile: '# syntax=docker/dockerfile:1\nFROM a\n' }), []);
  assert.equal((await check(t, { Dockerfile: 'FROM a\n# syntax=docker/dockerfile:1\n' })).length, 1);
  assert.equal((await check(t, { 'a.yml': '# syntax=docker/dockerfile:1\n' })).length, 1);
});

test('accepts an interpreter line only on line 1 of an executable file', needsTypescript, async t => {
  const contents = { 'a.sh': '#!/bin/sh\nexit 0\n', 'a.mjs': '#!/usr/bin/env node\nrun();\n', 'a.py': '#!/usr/bin/env python3\na = 1\n' };
  assert.deepEqual(await check(t, contents, Object.keys(contents)), []);
  assert.deepEqual((await check(t, contents)).map(({ file, line }) => [file, line]), [['a.sh', 1], ['a.mjs', 1], ['a.py', 1]]);
  assert.equal((await check(t, { 'a.sh': '\n#!/bin/sh\n' }, ['a.sh'])).length, 1);
});

test('accepts each listed directive once, at its listed path only', needsTypescript, async t => {
  assert.equal(allowedDirectives.length, 6);
  for (const { file, text } of allowedDirectives) {
    const inJsx = file.includes('/studio/') && text.startsWith('/*');
    const source = inJsx ? `export const A = () => <p>{${text}}</p>;\n` : `${text}\nrun();\n`;
    assert.deepEqual(await check(t, { [file]: source }), [], file);
    const elsewhere = await check(t, { [`homepage/src/other${path.extname(file)}`]: source });
    assert.deepEqual(elsewhere.map(finding => finding.text), [text]);
    assert.match(elsewhere[0].note, /needs an entry in allowedDirectives .* written justification/);
    assert.equal((await check(t, { [file]: `${text}\n${text}\nrun();\n` })).length, 1);
  }
});

test('skips an upstream file only while its bytes are unchanged', async t => {
  const text = 'a: b # upstream note\n';
  const directory = await fixture(t, {
    'homepage/a.yml': text,
    'scripts/upstream-unchanged.json': JSON.stringify({ 'homepage/a.yml': createHash('sha256').update(text).digest('hex') }),
  });
  assert.deepEqual(checkTree({ root: directory, files: ['homepage/a.yml'] }), []);
  await fs.writeFile(path.join(directory, 'homepage/a.yml'), text.replace('b', 'c'));
  assert.deepEqual(brief(checkTree({ root: directory, files: ['homepage/a.yml'] })), [[1, '# upstream note']]);
});

test('the command scans tracked files and reports through its exit code', async t => {
  const directory = await fixture(t, { 'a.yml': 'a: b\n', 'run.sh': '#!/bin/sh\n', 'untracked.yml': '# note\n' });
  await fs.mkdir(path.join(directory, 'scripts'));
  await fs.copyFile(script, path.join(directory, 'scripts/check-comments.mjs'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  const run = () => spawnSync(process.execPath, [path.join(directory, 'scripts/check-comments.mjs')], { encoding: 'utf8' });
  git('init', '-q');
  git('add', 'a.yml', 'run.sh');
  git('update-index', '--chmod=+x', 'run.sh');
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /^No comments found: 2 files checked, 0 skipped[^\n]*\n$/);
  await fs.writeFile(path.join(directory, 'a.yml'), 'a: b\nc: d # noqa\n');
  git('update-index', '--chmod=-x', 'run.sh');
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /^a\.yml:2: # noqa \(a tool directive needs an entry[^\n]*\)\nrun\.sh:1: #!\/bin\/sh\n$/);
  await fs.writeFile(path.join(directory, 'b.mjs'), 'run();\n');
  git('add', 'b.mjs');
  const unavailable = run();
  assert.equal(unavailable.status, 2);
  assert.match(unavailable.stderr, /needs the typescript package/);
});

test('stops on a script that cannot be parsed', needsTypescript, async t => {
  await assert.rejects(check(t, { 'a.mjs': 'const = ;\n' }), /a\.mjs:1: cannot be parsed/);
});

test('this repository carries no comments', needsTypescript, () => {
  const files = new Map(trackedFiles(root).map(item => [item.file, item]));
  for (const file of ['scripts/check-comments.mjs', 'test/comment-check.test.mjs']) {
    if (!files.has(file)) files.set(file, { file, executable: false });
  }
  assert.deepEqual(checkTree({ root, files: [...files.values()] }), []);
});
