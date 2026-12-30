import { defineConfig } from '@playwright/test';
import base from './playwright.config.mjs';

export default defineConfig({
  ...base,
  testMatch: ['native-controls.spec.mjs', 'appearance-import.spec.mjs', 'startup-readiness.spec.mjs', 'native-content-state.spec.mjs', 'stack-dots.spec.mjs', 'dashboards.spec.mjs', 'value-names.spec.mjs'],
  grep: /@cross-engine\b/,
  outputDir: '.desktop-results',
  projects: [
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
