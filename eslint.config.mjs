import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const installed = path.join(path.dirname(fileURLToPath(import.meta.url)), 'homepage/node_modules');
const from = name => createRequire(fs.realpathSync(path.join(installed, name, 'package.json')));
const js = from('eslint')('@eslint/js');
const globals = from('eslint-config-next')('globals');

export default [
  { ignores: ['homepage/', 'third-party/', '**/node_modules/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-irregular-whitespace': ['error', { skipRegExps: true }],
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
  { files: ['**/*.mjs'], languageOptions: { globals: globals.node } },
  { files: ['browser/**/*.mjs'], languageOptions: { globals: globals.browser } },
  { files: ['server/auth/ui/*.js'], languageOptions: { sourceType: 'script', globals: globals.browser } },
  { files: ['server/auth/ui/app.js'], rules: { 'no-setter-return': 'off' } },
  { files: ['scripts/container-acceptance.mjs', 'scripts/portainer-acceptance.mjs', 'test/renderer-process-probe.test.mjs'], rules: { 'no-unsafe-finally': 'off' } },
  { files: ['server/auth/auth-units.test.mjs', 'test/release-readiness.test.mjs'], rules: { 'no-regex-spaces': 'off' } },
  {
    files: [
      'scripts/check-private-terms.mjs', 'server/auth/config.mjs', 'server/auth/mail.mjs', 'server/auth/mail.test.mjs', 'server/auth/service.mjs',
      'server/auth/ui/app.js', 'server/board.mjs', 'server/branding.mjs', 'server/config.mjs', 'server/connections.mjs', 'server/dashboard-paths.mjs',
      'server/dashboards.mjs', 'server/discovery.mjs', 'server/icon-files.mjs', 'server/image-library.mjs', 'server/library.mjs',
      'server/observability/controller.mjs', 'server/observability/definitions.mjs', 'server/observability/model.mjs',
      'server/observability/redact.mjs', 'server/personal.mjs',
    ],
    rules: { 'no-control-regex': 'off' },
  },
];
