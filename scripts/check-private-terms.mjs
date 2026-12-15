#!/usr/bin/env node
// Pre-push privacy check (global standard GS-012). The owner's private term list
// lives outside this public repository; this script only reads it from a path you
// pass. It reports where a term matched, never the term or the matching text, so
// its own output cannot leak what it protects.
//
//   node scripts/check-private-terms.mjs --terms /tmp/elsewhere/PRIVATE-TERMS.txt [--base origin/implementation/native-dashboard]
//
// Checks the full tree at HEAD, the lines added since the base, and the commit
// messages since the base. Exit code 0 = clean, 1 = a match, 2 = usage or setup error.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function parseTerms(text) {
  const terms = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    try { terms.push({ number: terms.length + 1, line: index + 1, pattern: new RegExp(line, 'i') }); }
    catch { throw new Error(`Term list line ${index + 1} is not a valid regular expression.`); }
  }
  if (!terms.length) throw new Error('The term list holds no terms.');
  return terms;
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// Every blob at HEAD with its path, read in one batch instead of one git process per file.
function readTree(top) {
  const entries = git(top, ['ls-tree', '-r', '-z', 'HEAD']).split('\0').filter(Boolean).map(entry => {
    const tab = entry.indexOf('\t');
    const [, type, sha] = entry.slice(0, tab).split(' ');
    return { type, sha, file: entry.slice(tab + 1) };
  }).filter(entry => entry.type === 'blob');
  const out = execFileSync('git', ['cat-file', '--batch'], { cwd: top, input: entries.map(entry => entry.sha).join('\n') + '\n', maxBuffer: 2 * 1024 * 1024 * 1024 });
  const files = [];
  let offset = 0;
  for (const entry of entries) {
    const headerEnd = out.indexOf(10, offset);
    const size = Number(out.subarray(offset, headerEnd).toString('utf8').split(' ')[2]);
    files.push({ file: entry.file, bytes: out.subarray(headerEnd + 1, headerEnd + 1 + size) });
    offset = headerEnd + 1 + size + 1;
  }
  return files;
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function scanText(text, terms, where) {
  const hits = [];
  for (const [index, line] of text.split('\n').entries()) {
    for (const term of terms) if (term.pattern.test(line)) hits.push(`${where(index)}: matches term #${term.number}`);
  }
  return hits;
}

export function checkRepository({ cwd, termsFile, base }) {
  const top = fs.realpathSync(git(cwd, ['rev-parse', '--show-toplevel']).trim());
  const termsPath = fs.realpathSync(path.resolve(termsFile));
  if (isInside(termsPath, top)) throw new Error('Keep the term list outside the repository; it must never be committed.');
  const terms = parseTerms(fs.readFileSync(termsPath, 'utf8'));
  const hits = [];
  // 1. Every tracked text file at HEAD, read in one `git cat-file --batch` call.
  for (const { file, bytes } of readTree(top)) {
    hits.push(...scanText(file, terms, () => `tree path ${file}`));
    if (bytes.includes(0)) continue; // binary
    hits.push(...scanText(bytes.toString('utf8'), terms, index => `tree ${file}:${index + 1}`));
  }
  if (base) {
    const mergeBase = git(top, ['merge-base', base, 'HEAD']).trim();
    // 2. Lines added since the base (catches text that a later commit removed again).
    const patch = git(top, ['log', '-p', '--no-color', '--format=commit %H', `${mergeBase}..HEAD`]);
    let commit = '', file = '';
    for (const line of patch.split('\n')) {
      if (line.startsWith('commit ')) { commit = line.slice(7, 19); continue; }
      if (line.startsWith('+++ ')) { file = line.slice(4).replace(/^b\//, ''); continue; }
      if (line.startsWith('+') && !line.startsWith('+++')) hits.push(...scanText(line.slice(1), terms, () => `history ${commit} ${file}`));
    }
    // 3. Commit messages and author identities since the base.
    const messages = git(top, ['log', '--format=%H%x00%an <%ae>%x00%cn <%ce>%x00%B%x1e', `${mergeBase}..HEAD`]);
    for (const entry of messages.split('\x1e').map(item => item.trim()).filter(Boolean)) {
      const [sha, ...rest] = entry.split('\0');
      hits.push(...scanText(rest.join('\n'), terms, () => `commit ${sha.slice(0, 12)} message or identity`));
    }
  }
  return [...new Set(hits)];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = flag => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };
  const termsFile = value('--terms') || process.env.STUDIO_PRIVATE_TERMS_FILE;
  if (!termsFile) { console.error('Usage: node scripts/check-private-terms.mjs --terms <file outside the repository> [--base <ref>]'); process.exit(2); }
  try {
    const hits = checkRepository({ cwd: process.cwd(), termsFile, base: value('--base') });
    if (hits.length) {
      console.error(`Private term check FAILED: ${hits.length} match(es). Remove them before pushing.`);
      for (const hit of hits) console.error(`  ${hit}`);
      process.exit(1);
    }
    console.log('Private term check passed.');
  } catch (error) { console.error(`Private term check could not run: ${error.message}`); process.exit(2); }
}
