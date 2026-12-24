import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as commentCheck from '../scripts/check-comments.mjs';

const { allowedDirectives, checkTree, readUpstreamList, trackedFiles } = commentCheck;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/check-comments.mjs');
const HOMEPAGE_IMPORT = '308771961057db5e38985a1055b395eedd9d2c19';
const needsTypescript = { skip: false };
try { createRequire(import.meta.url).resolve(path.join(root, 'homepage/node_modules/typescript')); }
catch { needsTypescript.skip = 'homepage/node_modules is not installed'; }
const needsHtmlParser = { skip: false };
try { createRequire(fsSync.realpathSync(path.join(root, 'homepage/node_modules/jsdom/package.json'))).resolve('parse5'); }
catch { needsHtmlParser.skip = 'homepage/node_modules is not installed'; }
const needs = (file, script) => ({ skip: (script && needsTypescript.skip) || (/\.html$/i.test(file) && needsHtmlParser.skip) });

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
  'Python strings that stand alone in the middle of code': ['a.py', 'x = 1\n\'\'\'one\'\'\'\ny = 2; "two"\n\ndef f():\n    z = 3\n    "three" "four"\n    if z: "five"\n    else:\n        f"six"\n    return z\n', [[2, "'''one'''"], [3, '"two"'], [7, '"three" "four"'], [8, '"five"'], [10, 'f"six"']]],
  'JSON comments': ['a.json', '{\n  // one\n  "a": "b", /* two */\n  "c": 1 // three\n}\n', [[2, '// one'], [3, '/* two */'], [4, '// three']]],
  'HTML comments': ['a.html', '<p>\n<!-- one\n--> text <!-- two --></p>\n', [[2, '<!-- one\n-->'], [3, '<!-- two -->']]],
  'a comment in HTML beside a script string that holds a comment mark': ['a.html', '<script>const a = "<!-- one -->";</script>\n<!-- two -->\n<script src="a.js"></script><!-- three -->\n', [[2, '<!-- two -->'], [3, '<!-- three -->']], true],
  'script comments in HTML': ['a.html', '<p>text</p>\n<script>\n// one\nconst a = "// text"; /* two */\n</script>\n<SCRIPT type="module" data-a="b>c">run(); // three\n</SCRIPT>\n', [[3, '// one'], [4, '/* two */'], [6, '// three']], true],
  'style comments in HTML': ['a.html', '<style>\n/* one */\na { content: "/* text */"; }\n<!-- two -->\n</style>\n<style media="print">a { color: red; /* three */ }</style>\n', [[2, '/* one */'], [4, '<!-- two -->'], [6, '/* three */']]],
  'an HTML comment inside a script, also after a pattern that holds a quote': ['a.html', '<script>\n<!-- one -->\nrun(); // two\n</script>\n', [[2, '<!-- one -->'], [3, '// two']], true],
  'an HTML comment mark in a script that still parses': ['a.html', '<script>\nvar x = 1\n<!-- y\n</script>\n<script>run() <!-- note\n</script>\n', [[3, '<!-- y'], [5, '<!-- note']], true],
  'comments in HTML beside script and style tags in attribute values': ['a.html', '<p title="<script>">// text</p><script>run(); // one\n</script>\n<p title=\'<style>\' lang=en>/* text */</p><style>/* two */</style>\n<p title=it\'s><!-- three --></p><script>// don\'t\n</script>\n', [[1, '// one'], [3, '/* two */'], [4, '<!-- three -->'], [4, "// don't"]], true],
  'an HTML comment after an unquoted value that holds a quote': ['a.html', '<a b=c="><!-- real --><p title="x">y</p>\n', [[1, '<!-- real -->']]],
  'an HTML comment after a space character that HTML does not count as a space': ['a.html', '<a\u00a0b="><!-- c -->">\n', [[1, '<!-- c -->']]],
  'an HTML comment after a bogus end tag that holds a tag opening': ['a.html', '</<a b="><!-- c -->">\n', [[1, '<!-- c -->']]],
  'an HTML comment in a data section outside SVG': ['a.html', '<![CDATA[ > <!-- c --> ]]>\n', [[1, '<!-- c -->']]],
  'an HTML comment mark inside a comment that opens with another mark': ['a.html', '<? <!-- c -->\n<!x <!-- d -->\n</ <!-- e -->\n<![x <!-- f -->\n', [[1, '<!-- c -->'], [2, '<!-- d -->'], [3, '<!-- e -->'], [4, '<!-- f -->']]],
  'a style comment after an end tag that only starts like the closing one': ['a.html', '<style>a::before { content: "</styles>"; } /* one */</style>\n<p>x</p><style>/* two */</style >\n', [[1, '/* one */'], [2, '/* two */']]],
  'script comments inside SVG and MathML in HTML': ['a.html', '<svg><script>let a; // one\n</script></svg>\n<math><script><![CDATA[run(); /* two */]]> // three\n</script></math>\n', [[1, '// one'], [3, '/* two */'], [3, '// three']], true],
  'script comments inside SVG after character references in HTML': ['a.html', '<svg><script>if (a &lt; b &amp;&amp; c &#x3E; d) run(); // one\n</script><style>a &gt; b { color: red; } /* two */</style></svg>\n', [[1, '// one'], [2, '/* two */']], true],
  'a script comment inside SVG after character references above U+FFFF in HTML': ['a.html', '<svg><script>var s = "&#x1F600;&Afr;"; // one\n</script></svg>\n', [[1, '// one']], true],
  'a style comment in a style that is never closed in HTML': ['a.html', '<p>x</p>\n<style>a { color: red; } /* one */\n', [[2, '/* one */']]],
  'a script comment in a script that is never closed in HTML': ['a.html', '<p>x</p>\n<script>run(); // one\n', [[2, '// one']], true],
  'comments in JSON data in HTML': ['a.html', '<script type="application/json">{ "a": "// text" } // one\n</script>\n', [[1, '// one']]],
  'comments in files with capital endings': ['A.YML', 'a: b # one\n', [[1, '# one']]],
  'comments in a script with a capital ending': ['A.TS', 'export const a = <T,>(b: T) => b; // one\n', [[1, '// one']], true],
  'comments in HTML with a capital ending': ['A.HTML', '<style>/* one */</style>\n', [[1, '/* one */']]],
  'a JSON key that is a comment mark': ['a.json', '{\n  "//": "one",\n  "a": { "//" : ["two"] }\n}\n', [[2, '"//": "one"'], [3, '"//" :']]],
  'Python strings in brackets that stand alone': ['a.py', 'x = 1\n("one")\n((\n    "two"\n    "three"\n))\nif x: ("four")\n', [[2, '("one")'], [3, '((\n    "two"\n    "three"\n))'], [7, '("four")']]],
  'SQL comments around a dollar-quoted string': ['a.sql', 'SELECT $$ -- one $$; -- two\nSELECT $1, $2; -- three\n', [[1, '-- two'], [2, '-- three']]],
  'SVG comments': ['a.svg', '<svg xmlns="http://www.w3.org/2000/svg"><!-- one --></svg>\n', [[1, '<!-- one -->']]],
  'SQL comments': ['a.sql', '-- one\nSELECT 1; -- two\n/* three\n*/\n', [[1, '-- one'], [2, '-- two'], [3, '/* three\n*/']]],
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
  test(`fails on ${name}`, needs(file, script), async t => {
    assert.deepEqual(brief(await check(t, { [file]: text })), expected);
  });
}

const slowShapes = {
  'unclosed tags, attributes and marks': [[...[' b="c"', ' b=c', ' b', ' ', ' b=c="', ' b = ', 'b', '='].map(part => ['<a', part]), ...['<a ', '<a b="c" ', '<!--', '</', '"', '<![CDATA['].map(part => ['', part])], needs('a.html')],
  'inline scripts': [['<script></script>', '<script>\n</script>\n', '<p><script>a()</script></p>\n\n\n'].map(part => ['', part]), needs('a.html', true)],
};
for (const [name, [shapes, options]] of Object.entries(slowShapes)) test(`finishes within two seconds on 200 KB of ${name}`, options, async t => {
  for (const [start, part] of shapes) {
    const text = start + part.repeat(Math.ceil(200 * 1024 / part.length));
    const directory = await fixture(t, { 'a.html': text });
    const code = `import { checkTree } from ${JSON.stringify(pathToFileURL(script).href)}; process.stdout.write(JSON.stringify(checkTree({ root: ${JSON.stringify(directory)}, files: ['a.html'] })));`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 2000 });
    assert.equal(run.error, undefined, JSON.stringify(part));
    assert.equal(run.stdout, JSON.stringify(part === '<!--' ? [{ file: 'a.html', line: 1, text }] : []), `${JSON.stringify(part)} ${run.stderr}`);
  }
});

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
  'Python strings that are part of a statement': ['a.py', 'a = (\n    "b"\n    "c"\n)\nd = {\n    "e": "f",\n    "g": [\n        "h",\n    ],\n}\ncall(\n    "i",\n)\nk = "l" if a else "m"\nn = d["e"]\nfor o in d: "p".join(o)\n("q").join(o)\n("r",)\n("s") + a\nt("u")\n'],
  'comment marks in JSON strings': ['a.json', '{ "a": "https://example.com", "b": ["//", "/* b */"], "//cdn.example": "//", "c": "\\"// d" }\n'],
  'comment marks in SVG data sections': ['a.svg', '<svg><style><![CDATA[a { content: "<!-- b -->" }]]></style></svg>\n'],
  'comment marks in script strings in HTML': ['a.html', '<script type="module">const a = "<!--", b = \'<!-- c -->\', d = `\n<!-- e -->\n`;</script>\n<p>text</p>\n', true],
  'comment marks in script strings and patterns in HTML': ['a.html', '<script>const a = /"/, b = "<!-- c -->", d = `// ${a} /* e */`;</script>\n<style>a::before { content: "/* f */ <!-- g -->"; background: url(https://example.com/*/a.png); }</style>\n', true],
  'script and style tags in attribute values in HTML': ['a.html', '<p title="<script>">// text</p><script>run()</script>\n<p title="<style>">/* text */</p><style>a { color: red; }</style>\n', true],
  'a comment mark after a quote that never closes in HTML': ['a.html', '<p>x</p>\n<a b=\'><!-- c -->\n'],
  'a comment mark in a tag that never closes in HTML': ['a.html', '<p title="x">y</p>\n<i <!-- d --\n'],
  'comment marks in the attribute values of an end tag and of a document type': ['a.html', '<!doctype html "<!-- a -->"><p>x</p b="><!-- c -->">\n'],
  'comment marks in text that HTML does not read as markup': ['a.html', '<title><!-- a --></title><textarea>\n<!-- b -->\n</textarea><xmp><!-- c --></xmp><iframe><!-- d --></iframe><noembed><!-- e --></noembed>\n'],
  'comment marks in a text template in HTML': ['a.html', '<script type="text/x-template"><a href="https://example.com">it // text</a></script>\n'],
  'comment marks in script strings in SVG': ['a.svg', '<svg><script>var a = "<!-- b -->";</script><script><![CDATA[var c = "<!--";]]></script></svg>\n'],
  'comment marks in script strings and data sections inside SVG in HTML': ['a.html', '<svg><script>var a = "// b", d = a[b[c]]>1;</script><script><![CDATA[var c = "<!-- e", f = "]]> // g";</script></svg>\n', true],
  'comment marks after character references inside SVG in HTML': ['a.html', '<svg><script>var a = 1 &lt; 2 &amp;&amp; "&#47;/ b";<![CDATA[ var c = "&lt;!-- d"; ]]></script></svg>\n', true],
  'comment marks in dollar-quoted SQL strings': ['a.sql', 'SELECT $$ -- a \' /* b $$, $tag$ -- c $$ /* d */ $tag$, 1;\n'],
  'comment marks in SQL strings': ['a.sql', 'SELECT \'-- a\', "/* b */", \'it\'\'s -- c\', 3 - 1;\n'],
  'escaped and inner hash marks in an ignore file': ['.gitignore', '\\#a\nb#c\n'],
};

for (const [name, [file, text, script]] of Object.entries(passing)) {
  test(`accepts ${name}`, needs(file, script), async t => {
    assert.deepEqual(await check(t, { [file]: text }), []);
  });
}

test('leaves documentation, licences, lock files, binaries and user settings files alone', async t => {
  assert.deepEqual(commentCheck.outOfScope, {
    folders: ['third-party/', 'docs/', 'homepage/docs/', 'homepage/public/studio-icons/mdi/', 'homepage/public/studio-icons/si/'],
    files: ['portainer-compose.yml', 'portainer-swarm.yml', 'portainer.env.example'],
    names: ['LICENSE', 'COPYING', 'NOTICE', 'CODEOWNERS', 'VERSION', '.python-version', '.nvmrc', 'package-lock.json', 'pnpm-lock.yaml', 'uv.lock'],
    extensions: [
      '.md', '.txt', '.webp', '.png', '.apng', '.jpg', '.jpeg', '.gif', '.avif', '.bmp', '.tif', '.tiff', '.heic', '.ico', '.icns',
      '.woff', '.woff2', '.ttf', '.otf', '.eot', '.pdf', '.mp3', '.mp4', '.webm', '.wasm', '.tar', '.zip', '.gz', '.pem', '.key',
    ],
  });
  const text = '# text\n// text\n/* text */\n';
  const files = ['README.md', 'a.txt', 'a.webp', 'server/a.key', 'LICENSE', 'VERSION', 'homepage/LICENSE', 'homepage/pnpm-lock.yaml', 'package-lock.json', 'browser/package-lock.json', 'homepage/uv.lock', 'third-party/a.js', 'docs/a.yml', 'homepage/docs/a.css', 'homepage/docs/a.html', 'homepage/public/studio-icons/mdi/a.svg', 'homepage/public/studio-icons/si/a.svg', 'portainer-compose.yml', 'portainer-swarm.yml', 'portainer.env.example'];
  assert.deepEqual(await check(t, Object.fromEntries(files.map(file => [file, text]))), []);
  assert.equal((await check(t, { 'test/portainer-compose.yml': '# text\n' })).length, 1);
  assert.equal((await check(t, { 'homepage/public/images/a.svg': '<svg><!-- text --></svg>\n' })).length, 1);
  assert.equal((await check(t, { 'scripts/docs/a.yml': '# text\n' })).length, 1);
});

test('leaves ordinary binary, licence and settings files without comment rules alone', async t => {
  const files = ['a.jpeg', 'a.gif', 'a.avif', 'a.bmp', 'a.tiff', 'a.woff', 'a.otf', 'a.eot', 'a.pdf', 'a.mp4', 'a.webm', 'a.zip', 'a.tar.gz', '.github/CODEOWNERS', 'NOTICE', 'COPYING', '.nvmrc', 'LICENSE.MIT', 'homepage/LICENSE.apache-2.0', 'LICENSE-MIT', 'LICENCE', 'LICENCE.MIT', 'homepage/LICENCE-MIT', 'a.PNG', 'a.JPG', 'a.WebP', 'a.mp3', 'a.tar', 'a.wasm'];
  assert.deepEqual(await check(t, Object.fromEntries(files.map(file => [file, '# text\n']))), []);
  for (const file of ['LICENSE.py', 'LICENSE-check.py', 'LICENSE.PY']) assert.deepEqual(brief(await check(t, { [file]: '# note\n' })), [[1, '# note']], file);
});

test('reads a script without an extension by its interpreter line', needsTypescript, async t => {
  const contents = { 'bin/a': '#!/bin/sh\n# one\n', 'bin/b': '#!/usr/bin/env python3\n# two\n', 'bin/c': '#!/usr/bin/env node\n// three\n', 'bin/d': '#!/usr/bin/env bash\necho "# four"\n' };
  assert.deepEqual((await check(t, contents, Object.keys(contents))).map(({ file, line, text }) => [file, line, text]), [['bin/a', 2, '# one'], ['bin/b', 2, '# two'], ['bin/c', 2, '// three']]);
});

test('fails on a file whose kind it does not know', async t => {
  for (const file of ['a.scss', 'a.ini', 'a.csv', 'Makefile', 'bin/a', 'NOTICE.d/a', 'my-LICENSE.a', 'LICENSES', 'a.crt']) {
    const findings = await check(t, { [file]: 'text\n' });
    assert.deepEqual(brief(findings), [[1, 'unknown kind of file']], file);
    assert.match(findings[0].note, /kindsByExtension or list it in outOfScope/);
  }
});

test('accepts a licence line only when it is the whole comment', needsTypescript, async t => {
  assert.deepEqual(await check(t, { 'a.js': '// SPDX-License-Identifier: AGPL-3.0-or-later\n', 'a.py': '# SPDX-License-Identifier: MIT\n' }), []);
  const findings = await check(t, { 'a.js': '// SPDX-License-Identifier: MIT and a note\n/* SPDX-License-Identifier: MIT */\n', 'a.py': '# Note SPDX-License-Identifier: MIT\n' });
  assert.equal(findings.length, 3);
  for (const line of ['// SPDX-License-Identifier: TODO-rewrite-this-later', '// SPDX-License-Identifier: MITnote', 'run(); // SPDX-License-Identifier: MIT']) assert.equal((await check(t, { 'a.js': `${line}\n` })).length, 1, line);
  assert.equal((await check(t, { 'a.js': 'run();\n// SPDX-License-Identifier: MIT\n' })).length, 1);
});

test('accepts a test environment only on line 1', needsTypescript, async t => {
  assert.deepEqual(await check(t, { 'a.test.js': '// @vitest-environment jsdom\nrun();\n' }), []);
  assert.equal((await check(t, { 'a.test.js': '\n// @vitest-environment jsdom\n' })).length, 1);
  assert.equal((await check(t, { 'a.test.js': '// @vitest-environment jsdom because\n' })).length, 1);
  assert.equal((await check(t, { 'a.test.js': '// @vitest-environment note-to-self\n' })).length, 1);
  assert.deepEqual(await check(t, { 'a.test.js': '// @vitest-environment node\n' }), []);
});

test('accepts a syntax line only on line 1 of a Dockerfile', async t => {
  assert.deepEqual(await check(t, { Dockerfile: '# syntax=docker/dockerfile:1\nFROM a\n' }), []);
  assert.equal((await check(t, { Dockerfile: 'FROM a\n# syntax=docker/dockerfile:1\n' })).length, 1);
  for (const line of ['# syntax=any-note', '# syntax=docker/dockerfile:fix-this-later', '# syntax=docker/dockerfile:1-note']) assert.equal((await check(t, { Dockerfile: `${line}\nFROM a\n` })).length, 1, line);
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

test('every listed upstream file has the hash it had when Homepage was brought into this repository', () => {
  const listed = Object.entries(readUpstreamList(root));
  assert.ok(listed.length > 1000);
  assert.equal(spawnSync('git', ['cat-file', '-e', `${HOMEPAGE_IMPORT}^{commit}`], { cwd: root }).status, 0, 'This test needs the full git history: run "git fetch --unshallow", or check out with fetch-depth: 0.');
  const run = spawnSync('git', ['cat-file', '--batch'], { cwd: root, input: listed.map(([file]) => `${HOMEPAGE_IMPORT}:${file}\n`).join(''), maxBuffer: 256 * 1024 * 1024 });
  assert.equal(run.status, 0, String(run.stderr));
  let position = 0;
  const wrong = listed.filter(([, hash]) => {
    const end = run.stdout.indexOf('\n', position);
    const [, type, size] = run.stdout.toString('utf8', position, end).split(' ');
    position = end + 1;
    if (type !== 'blob') return true;
    const bytes = run.stdout.subarray(position, position + Number(size));
    position += bytes.length + 1;
    return createHash('sha256').update(bytes).digest('hex') !== hash;
  });
  assert.deepEqual(wrong.map(([file]) => file), []);
});

test('no file of Studio\'s own is on the upstream list', () => {
  const studio = file => /(?:^|[/._-])studio(?:[/._-]|$)/i.test(file);
  assert.ok(studio('homepage/src/components/studio/dashboard-path.mjs'));
  assert.deepEqual(Object.keys(readUpstreamList(root)).filter(studio), []);
});

test('no listed upstream file has been changed since', () => {
  const listed = readUpstreamList(root);
  const changed = execFileSync('git', ['diff', '--name-only', '-z', HOMEPAGE_IMPORT, '--', 'homepage'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  assert.deepEqual(changed.split('\0').filter(file => Object.hasOwn(listed, file)), []);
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
  assert.match(clean.stdout, /^No comments found: 2 files checked, 0 skipped as unchanged since the import of upstream Homepage\.\n$/);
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
  git('rm', '-q', '--cached', 'b.mjs');
  await fs.writeFile(path.join(directory, 'c.html'), '<p>x</p>\n');
  git('add', 'c.html');
  const noHtmlParser = run();
  assert.equal(noHtmlParser.status, 2);
  assert.match(noHtmlParser.stderr, /needs the parse5 package/);
});

test('stops on a script that cannot be parsed', needsTypescript, async t => {
  await assert.rejects(check(t, { 'a.mjs': 'const = ;\n' }), /a\.mjs:1: cannot be parsed/);
  await assert.rejects(check(t, { 'a.html': '<p>x</p>\n<script>a()</script>\n<script>\nconst = ;\n</script>\n' }), /a\.html:4: cannot be parsed/);
});

test('this repository carries no comments', needsTypescript, () => {
  const files = new Map(trackedFiles(root).map(item => [item.file, item]));
  for (const file of ['scripts/check-comments.mjs', 'test/comment-check.test.mjs']) {
    if (!files.has(file)) files.set(file, { file, executable: false });
  }
  assert.deepEqual(checkTree({ root, files: [...files.values()] }), []);
});
