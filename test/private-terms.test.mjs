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

test('the tree is read in one batch: every file and line is attributed correctly, binaries are skipped', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'a.bin'), Buffer.from([0, 1, 2, 0x0a, 0x65, 0, 0x0a]));
  await fs.writeFile(path.join(r.repo, 'b.md'), 'one\ntwo\nthree example-private-host\n');
  await fs.writeFile(path.join(r.repo, 'c.md'), '');
  await fs.mkdir(path.join(r.repo, 'node-9.internal'));
  await fs.writeFile(path.join(r.repo, 'node-9.internal', 'd.txt'), 'clean\n');
  await fs.writeFile(path.join(r.repo, 'e.md'), 'x\nNODE-3.internal\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Mixed files');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms }).filter(hit => hit.startsWith('tree'));
  assert.deepEqual(hits.sort(), ['tree b.md:3: matches term #1', 'tree e.md:2: matches term #2', 'tree path of entry 6 (git ls-tree -r HEAD): matches term #2'].sort());
});

test('a large tree is checked quickly enough to run before every push', async t => {
  const r = await repository(t);
  for (let index = 0; index < 2000; index += 1) await fs.writeFile(path.join(r.repo, `f${index}.txt`), `line ${index}\n`);
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Many files');
  const started = Date.now();
  assert.deepEqual(checkRepository({ cwd: r.repo, termsFile: r.terms }), []);
  // One git process per file took about 30 ms each in CI-like containers (about 60 s for 2,000 files).
  assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
});

test('a path that held a term and was removed again is still found in history', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'example-private-host.md'), 'clean\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Add');
  r.git('rm', '-q', 'example-private-host.md'); r.git('commit', '-q', '-m', 'Remove');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' });
  assert.ok(hits.some(hit => hit.includes('file path') && hit.includes('term #1')), hits.join('\n'));
});

test('text added only while resolving a merge, and removed later, is found', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'a.md'), 'one\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'A');
  r.git('checkout', '-q', '-b', 'side', 'base');
  await fs.writeFile(path.join(r.repo, 'b.md'), 'two\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'B');
  r.git('checkout', '-q', 'work');
  r.git('merge', '-q', '--no-commit', '--no-ff', 'side');
  await fs.writeFile(path.join(r.repo, 'a.md'), 'one\nexample-private-host\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Merge side');
  await fs.writeFile(path.join(r.repo, 'a.md'), 'one\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Clean');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' });
  assert.ok(hits.some(hit => hit.startsWith('history ') && hit.includes('a.md') && hit.includes('term #1')), hits.join('\n'));
});

test('an added line that starts with "++ " is scanned, not taken for a file header', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'notes.md'), '++ example-private-host\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Notes');
  await fs.writeFile(path.join(r.repo, 'notes.md'), 'clean\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Clean');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' });
  assert.ok(hits.some(hit => hit.startsWith('history ') && hit.includes('notes.md') && hit.includes('term #1')), hits.join('\n'));
});

test('output never prints a path that itself matches', async t => {
  const r = await repository(t);
  await fs.mkdir(path.join(r.repo, 'example-private-host'));
  await fs.writeFile(path.join(r.repo, 'example-private-host', 'notes.md'), 'NODE-1.internal\n');
  await fs.writeFile(path.join(r.repo, 'NODE-2.internal.bin'), Buffer.from([0, 1]));
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Notes');
  const run = spawnSync(process.execPath, [script, '--terms', r.terms, '--base', 'base'], { cwd: r.repo, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stdout + run.stderr, /example-private-host|NODE-\d/i);
});

test('UTF-16 text is scanned, and binary files and a tree-only run are reported, not passed silently', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'wide.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('see example-private-host\n', 'utf16le')]));
  await fs.writeFile(path.join(r.repo, 'image.bin'), Buffer.from([0, 1, 2]));
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Files');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms });
  assert.deepEqual([...hits], ['tree wide.txt:1: matches term #1']);
  assert.deepEqual(hits.binaries, ['image.bin']);
  assert.ok(hits.notes.some(note => note.includes('1 binary file(s): only their readable text was scanned')));
  assert.ok(hits.notes.some(note => note.includes('only the tree')));
  await fs.writeFile(path.join(r.repo, 'wide.txt'), 'clean\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Clean');
  const run = spawnSync(process.execPath, [script, '--terms', r.terms, '--list-binary'], { cwd: r.repo, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /passed for the tree only/);
  assert.match(run.stdout, /Note: 1 binary file\(s\): only their readable text was scanned/);
  assert.match(run.stdout, /binary, readable text only: image\.bin/);
});

test('a multi-word term is found when wrapped over two lines or written with a non-breaking space', async t => {
  const r = await repository(t);
  await fs.writeFile(r.terms, 'Zanzo Quibble\n');
  await fs.writeFile(path.join(r.repo, 'a.md'), 'one\nwritten by Zanzo\nQuibble in spring\n');
  await fs.writeFile(path.join(r.repo, 'b.mjs'), '// written by Zanzo\r\n// Quibble\r\n');
  await fs.writeFile(path.join(r.repo, 'c.md'), 'by Zanzo\u00a0Quibble\n');
  await fs.writeFile(path.join(r.repo, 'd.md'), 'by Zanzo\nZanzo  Quibble\n');
  await fs.writeFile(path.join(r.repo, 'e.md'), 'by Zanzo\n\nQuibble\n');
  await fs.writeFile(path.join(r.repo, 'f\u00a0Zanzo\u00a0Quibble.md'), 'Zanzo Quibble\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Notes by Zanzo\nQuibble');
  await fs.writeFile(path.join(r.repo, 'a.md'), 'one\nwritten by Zanzo\n');
  await fs.writeFile(path.join(r.repo, 'g.md'), 'by Zanzo\nend\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Shorten');
  await fs.writeFile(path.join(r.repo, 'g.md'), 'by Zanzo\nQuibble\nend\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Lengthen');
  await fs.writeFile(path.join(r.repo, 'g.md'), 'end\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Clean');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' });
  assert.deepEqual(hits.filter(hit => hit.startsWith('tree')).sort(), [
    'tree b.mjs:1: matches term #1', 'tree c.md:1: matches term #1', 'tree d.md:2: matches term #1',
    'tree entry 7:1: matches term #1', 'tree path of entry 7 (git ls-tree -r HEAD): matches term #1',
  ].sort());
  assert.ok(hits.some(hit => /^history \w+ a\.md: /.test(hit)), 'both lines added, one removed later');
  assert.ok(hits.some(hit => /^history \w+ g\.md: /.test(hit)), 'the second line added below an existing one');
  assert.ok(hits.some(hit => hit.includes('message or identity')), 'a wrapped commit message');
  assert.doesNotMatch(hits.join('\n'), /Zanzo|Quibble/, 'output never reveals the term');
});

test('readable text in binary files and UTF-16 without a mark is scanned, chance matches in short runs are not', async t => {
  const r = await repository(t);
  const wide = Buffer.from('see example-private-host\n', 'utf16le');
  await fs.writeFile(path.join(r.repo, 'photo.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), Buffer.from('Author\0example-private-host'), Buffer.from([0, 0xff])]));
  await fs.writeFile(path.join(r.repo, 'le.txt'), wide);
  await fs.writeFile(path.join(r.repo, 'be.txt'), Buffer.from(wide).swap16());
  await fs.writeFile(path.join(r.repo, 'noise.bin'), Buffer.from('\0\x01qzx\x02\0', 'latin1'));
  await fs.writeFile(r.terms, 'example-private-host\nqzx\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Files');
  assert.deepEqual([...checkRepository({ cwd: r.repo, termsFile: r.terms })].sort(), ['be.txt', 'le.txt', 'photo.png'].map(file => `tree ${file} (binary): matches term #1`));
});

test('UTF-16 text that was added and removed again is found in history', async t => {
  const r = await repository(t);
  await fs.writeFile(path.join(r.repo, 'wide.txt'), Buffer.from('\ufeffsee example-private-host\n', 'utf16le'));
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Add');
  r.git('rm', '-q', 'wide.txt'); r.git('commit', '-q', '-m', 'Remove');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' });
  assert.ok(hits.some(hit => /^history \w+ wide\.txt: matches term #1$/.test(hit)), hits.join('\n'));
});

test('anchored terms match in CRLF files and after a UTF-8 byte-order mark, in the tree and in history', async t => {
  const r = await repository(t);
  await fs.writeFile(r.terms, '^anchored-example$\n');
  await fs.writeFile(path.join(r.repo, 'crlf.txt'), 'one\r\nanchored-example\r\n');
  await fs.writeFile(path.join(r.repo, 'mark.txt'), '\ufeffanchored-example\n');
  r.git('add', '.'); r.git('commit', '-q', '-m', 'Files');
  assert.deepEqual([...checkRepository({ cwd: r.repo, termsFile: r.terms })].sort(), ['tree crlf.txt:2: matches term #1', 'tree mark.txt:1: matches term #1']);
  r.git('rm', '-q', 'crlf.txt', 'mark.txt'); r.git('commit', '-q', '-m', 'Remove');
  const hits = checkRepository({ cwd: r.repo, termsFile: r.terms, base: 'base' });
  for (const file of ['crlf.txt', 'mark.txt']) assert.ok(hits.some(hit => hit.startsWith('history ') && hit.includes(file)), file);
});
