import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const needsEslint = { skip: false };
let ESLint;
try { ({ ESLint } = createRequire(fs.realpathSync(path.join(root, 'homepage/node_modules/eslint/package.json')))('eslint')); }
catch { needsEslint.skip = 'homepage/node_modules is not installed'; }

const rules = async (file, code) => {
  const [result] = await new ESLint({ cwd: root }).lintText(code, { filePath: path.join(root, file) });
  return result.messages.map(({ ruleId }) => ruleId);
};

test('the code check covers the controller, scripts, tests and browser specs', needsEslint, async () => {
  const eslint = new ESLint({ cwd: root });
  for (const file of ['server/index.mjs', 'server/auth/ui/app.js', 'scripts/check-comments.mjs', 'test/code-check.test.mjs', 'browser/specs/dashboard.spec.mjs', 'eslint.config.mjs']) {
    assert.equal(await eslint.isPathIgnored(path.join(root, file)), false, file);
  }
  assert.equal(await eslint.isPathIgnored(path.join(root, 'homepage/src/pages/index.jsx')), true);
});

test('the code check finds planted faults', needsEslint, async () => {
  assert.deepEqual(await rules('server/planted.mjs', 'export const a = () => { const b = 1; return c; };\n'), ['no-unused-vars', 'no-undef']);
  assert.deepEqual(await rules('scripts/planted.mjs', 'export const a = b => { if (b == NaN) return 1; return 2; };\n'), ['use-isnan']);
  assert.deepEqual(await rules('server/auth/ui/planted.js', 'document.title = process.title;\n'), ['no-undef']);
  assert.deepEqual(await rules('test/planted.test.mjs', 'try { run(); } catch {}\nif (a) {}\n'), ['no-undef', 'no-undef', 'no-empty']);
});

test('the code check refuses silencing directives in code', needsEslint, async () => {
  assert.deepEqual(await rules('server/planted.mjs', 'export const a = 1;\n/* eslint-disable no-undef */\nb();\n'), [null, 'no-undef']);
});

const exportedNames = text => [
  ...[...text.matchAll(/^export (?:async )?(?:function\*?|const|let|var|class) (\w+)/gm)].map(match => [match[1], 1]),
  ...[...text.matchAll(/^export \{([^}]*)\}(?!\s*from)/gm)].flatMap(match => match[1].split(',').map(item => item.trim().split(/\s+as\s+/)).filter(([name]) => name).map(names => [names.at(-1), 3 - names.length])),
];
const unusedExports = texts => Object.entries(texts).filter(([file]) => !/\.test\.mjs$/.test(file)).flatMap(([file, text]) => exportedNames(text)
  .filter(([name, definitions]) => text.match(new RegExp(`\\b${name}\\b`, 'g')).length === definitions && Object.entries(texts).every(([other, body]) => other === file || !new RegExp(`\\b${name}\\b`).test(body)))
  .map(([name]) => `${file}: ${name}`));

test('every named export of the controller, scripts, tests and browser specs appears by name in another file or again in its own', () => {
  const files = execFileSync('git', ['ls-files', 'server', 'scripts', 'test', 'browser'], { cwd: root, encoding: 'utf8' }).split('\n').filter(file => /\.m?js$/.test(file));
  const texts = Object.fromEntries(files.map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
  assert.ok(Object.keys(texts).length > 100);
  assert.deepEqual(unusedExports(texts), []);
  assert.deepEqual(unusedExports({ 'server/a.mjs': 'export function a() {}\nexport const b = 1;\nexport async function c() {}\nc();\nexport var e = 1;\nconst f = 1, g = 2;\nexport { f, g as h, b as i };\n', 'server/a.test.mjs': 'b;\ni;\nexport const d = 1;\n' }), ['server/a.mjs: a', 'server/a.mjs: e', 'server/a.mjs: f', 'server/a.mjs: h']);
});
