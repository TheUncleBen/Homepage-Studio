import assert from 'node:assert/strict';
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
