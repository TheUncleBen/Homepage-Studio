import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkRepository, parseTerms } from '../scripts/check-private-terms.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/check-private-terms.mjs');
// Synthetic terms only. They stand for nothing real.
const TERMS = '# comment\nexample-private-host\nnode-[0-9]+\\.internal\n';

async function repository(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-terms-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo');
  await fs.mkdir(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' } });
  git('init', '-q', '-b', 'base');
  await fs.writeFile(path.join(repo, 'README.md'), 'Clean text on example.com\n');
  git('add', '.'); git('commit', '-q', '-m', 'Base');
  git('checkout', '-q', '-b', 'work');
  const terms = path.join(temp, 'PRIVATE-TERMS.txt');
  await fs.writeFile(terms, TERMS);
  return { temp, repo, git, terms };
}

test('term lists skip comments and reject empty or invalid lists', () => {
  assert.equal(parseTerms(TERMS).length, 2);
  assert.throws(() => parseTerms('# only a comment\n'), /no terms/);
  assert.throws(() => parseTerms('bad[\n'), /line 1/);
});

test('a clean branch passes', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'docs.md'), 'Use https://dash.example.com as the origin.\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Clean docs');
  assert.deepEqual(checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' }), []);
});

test('matches in the tree, in removed history and in commit messages fail without printing the term', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'config.md'), 'origin: https://example-private-host/\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Deploy to NODE-7.internal');
  await fs.writeFile(path.join(r.repo, 'config.md'), 'origin: https://dash.example.com/\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Clean it again');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' });
  assert.ok(hits.some(hit => hit.startsWith('history ') && hit.includes('config.md')), 'text removed later is still in history');
  assert.ok(hits.some(hit => hit.includes('message or identity') && hit.includes('term #2')), 'case-insensitive message match');
  assert.ok(!hits.some(hit => hit.startsWith('tree ')), 'the current tree is clean');
  const run = spawnSync(process.execPath, [script, '--terms', r.terms, '--base', 'base'], { cwd: r.repo, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stdout + run.stderr, /example-private-host|node-\[0-9\]|NODE-7/i, 'output never reveals a term or the matching text');
});

test('the current tree is scanned even without a base', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'notes.txt'), 'see example-private-host\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Notes');
  assert.deepEqual(checkRepository({ cwd: r.repo, termsFile: r.terms }), ['tree notes.txt:1: matches term #1']);
});

test('a term list inside the repository is refused, and a missing list is a usage error', async t => {
  const r = await repository(t);
  const inside = path.join(r.repo, 'terms.txt');
  await fs.writeFile(inside, TERMS);
  assert.throws(() => checkRepository({ cwd: r.repo, termsFile: inside }), /outside the repository/);
  const run = spawnSync(process.execPath, [script], { cwd: r.repo, encoding: 'utf8', env: { ...process.env, STUDIO_PRIVATE_TERMS_FILE: '' } });
  assert.equal(run.status, 2);
});
