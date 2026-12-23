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
  });
  const skipped = entries.filter(entry => entry.type !== 'blob').map(entry => entry.file);
  const blobs = entries.filter(entry => entry.type === 'blob');
  const out = execFileSync('git', ['cat-file', '--batch'], { cwd: top, input: blobs.map(entry => entry.sha).join('\n') + '\n', maxBuffer: 2 * 1024 * 1024 * 1024 });
  const files = [];
  let offset = 0;
  for (const entry of blobs) {
    const headerEnd = out.indexOf(10, offset);
    const [sha, type, rawSize] = out.subarray(offset, headerEnd).toString('utf8').split(' ');
    const size = Number(rawSize);
    if (sha !== entry.sha || type !== 'blob' || !Number.isSafeInteger(size)) throw new Error('git cat-file returned an unexpected object; nothing was skipped silently.');
    files.push({ file: entry.file, bytes: out.subarray(headerEnd + 1, headerEnd + 1 + size) });
    offset = headerEnd + 1 + size + 1;
  }
  return { files, skipped };
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// Whitespace runs, non-breaking spaces included, count as one plain space.
const flatten = text => text.replace(/\s+/g, ' ');
function matching(line, terms) {
  const flat = /[^\S ]| {2}/.test(line) ? flatten(line) : null;
  return terms.filter(term => term.pattern.test(line) || (flat !== null && term.pattern.test(flat)));
}
// A term split over two lines, also behind a quote or comment marker. A match
// that lies in the second line alone belongs to that line, not to the pair.
function wrapped(line, next, terms) {
  const rest = next.replace(/^[\s>#*/|;-]+/, '');
  if (!line || !rest) return [];
  const pair = flatten(`${line} ${rest}`);
  return terms.filter(term => term.pattern.test(pair) && ![line, next, rest].some(part => matching(part, [term]).length));
}

export function scanText(text, terms, where) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const found = [...matching(line, terms), ...wrapped(line, lines[index + 1] ?? '', terms)];
    for (const term of found) hits.push(`${where(index)}: matches term #${term.number}`);
  }
  return hits;
}

// A path is itself text: when it matches, print where to find it, never the path.
function pathLabel(file, terms, hidden) {
  return matching(file, terms).length ? hidden : file;
}

// Text with NUL bytes is binary unless it carries a UTF-16 byte-order mark.
const isBinary = bytes => bytes.includes(0) && !(bytes[0] === 0xff && bytes[1] === 0xfe) && !(bytes[0] === 0xfe && bytes[1] === 0xff);
// From a binary file only runs of readable characters are kept, one per line
// (image metadata, UTF-16 without a mark), so that compressed bytes do not
// match short terms by chance.
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2)).swap16().toString('utf16le');
  const text = bytes.toString('utf8');
  if (!isBinary(bytes)) return text.replace(/^\ufeff/, '');
  const wide = text.match(/(?:[^\0-\x1f\x7f\ufffd]\0){5,}[^\0-\x1f\x7f\ufffd]?/g) ?? [];
  return [...text.match(/[^\0-\x1f\x7f\ufffd]{6,}/g) ?? [], ...wide.map(run => run.replaceAll('\0', ''))].join('\n');
}

// Scans a `git log -p` patch. Header lines (diff --git, index, ---, +++) come
// only before a file's first hunk; inside hunks every '+' line is added text,
// even one that itself starts with "++ ". UTF-16 text shows up with NUL bytes.
function scanPatch(patch, terms) {
  const hits = [];
  let commit = '', file = '', inHunk = false, previous = null;
  for (const line of patch.split('\n')) {
    if (line.startsWith('commit ')) { commit = line.slice(7, 19); inHunk = false; continue; }
    if (line.startsWith('diff --git ')) { inHunk = false; file = ''; continue; }
    if (!inHunk) {
      if (line.startsWith('+++ ')) file = line.slice(4).replace(/^b\/|\t$/g, '');
      if (line.startsWith('@@')) { inHunk = true; previous = null; }
      continue;
    }
    if (line.startsWith('@@')) { previous = null; continue; }
    const added = line.startsWith('+');
    if (!added && !line.startsWith(' ')) continue;
    const text = line.slice(1).replaceAll('\0', '').replace(/^[\ufeff\ufffd]+|\r$/g, '');
    const found = [...added ? matching(text, terms) : [], ...previous && (added || previous.added) ? wrapped(previous.text, text, terms) : []];
    for (const term of found) hits.push(`history ${commit} ${pathLabel(file, terms, '(a file whose path matches; see its path hits)')}: matches term #${term.number}`);
    previous = { text, added };
  }
  return hits;
}

export function checkRepository({ cwd, termsFile, base }) {
  const top = fs.realpathSync(git(cwd, ['rev-parse', '--show-toplevel']).trim());
  const termsPath = fs.realpathSync(path.resolve(termsFile));
  if (isInside(termsPath, top)) throw new Error('Keep the term list outside the repository; it must never be committed.');
  const terms = parseTerms(fs.readFileSync(termsPath, 'utf8'));
  const hits = [];
  const notes = [];
  const binaries = [];
  // 1. Every tracked file at HEAD, read in one `git cat-file --batch` call.
  const { files, skipped } = readTree(top);
  for (const [index, { file, bytes }] of files.entries()) {
    hits.push(...scanText(file, terms, () => `tree path of entry ${index + 1} (git ls-tree -r HEAD)`));
    const binary = isBinary(bytes);
    if (binary) binaries.push(pathLabel(file, terms, `tree entry ${index + 1}`));
    hits.push(...scanText(decode(bytes), terms, line => `tree ${pathLabel(file, terms, `entry ${index + 1}`)}${binary ? ' (binary)' : `:${line + 1}`}`));
  }
  for (const file of skipped) notes.push(`not scanned (submodule): ${pathLabel(file, terms, 'a submodule whose path matches')}`);
  if (base) {
    const mergeBase = git(top, ['merge-base', base, 'HEAD']).trim();
    const range = `${mergeBase}..HEAD`;
    if (!git(top, ['rev-list', range]).trim()) notes.push('no commits since the base: only the tree was checked');
    // 2. Lines added since the base (catches text that a later commit removed
    // again). -m also shows each merge against each parent, so text added while
    // resolving a merge is scanned too.
    hits.push(...scanPatch(git(top, ['-c', 'core.quotePath=false', 'log', '-p', '-m', '--no-color', '--no-ext-diff', '--text', '--format=commit %H', range]), terms));
    // 3. Every path added, renamed or kept in a commit since the base, including merges.
    const names = git(top, ['log', '-m', '--no-renames', '--name-only', '-z', '--format=%x01%H', range]);
    for (const block of names.split('\x01').filter(Boolean)) {
      const [header, ...paths] = block.split('\0');
      const sha = header.trim().slice(0, 12);
      for (const file of paths.map(item => item.replace(/^\n/, '')).filter(Boolean)) hits.push(...scanText(file, terms, () => `history ${sha} file path`));
    }
    // 4. Commit messages and author identities since the base.
    const messages = git(top, ['log', '--format=%H%x00%an <%ae>%x00%cn <%ce>%x00%B%x1e', range]);
    for (const entry of messages.split('\x1e').map(item => item.trim()).filter(Boolean)) {
      const [sha, ...rest] = entry.split('\0');
      hits.push(...scanText(rest.join('\n'), terms, () => `commit ${sha.slice(0, 12)} message or identity`));
    }
  } else notes.push('no --base: only the tree was checked, not history, commit messages or identities');
  const result = [...new Set(hits)];
  if (binaries.length) notes.unshift(`${binaries.length} binary file(s): only their readable text was scanned, not compressed content (list them with --list-binary)`);
  Object.defineProperty(result, 'notes', { value: notes });
  Object.defineProperty(result, 'binaries', { value: binaries });
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = flag => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };
  const termsFile = value('--terms') || process.env.STUDIO_PRIVATE_TERMS_FILE;
  if (!termsFile) { console.error('Usage: node scripts/check-private-terms.mjs --terms <file outside the repository> [--base <ref>] [--list-binary]'); process.exit(2); }
  try {
    const hits = checkRepository({ cwd: process.cwd(), termsFile, base: value('--base') });
    if (hits.length) {
      console.error(`Private term check FAILED: ${hits.length} match(es). Remove them before pushing.`);
      for (const hit of hits) console.error(`  ${hit}`);
      for (const note of hits.notes) console.error(`Note: ${note}`);
      process.exit(1);
    }
    for (const note of hits.notes) console.log(`Note: ${note}`);
    if (args.includes('--list-binary')) for (const file of hits.binaries) console.log(`  binary, readable text only: ${file}`);
    console.log(hits.notes.some(note => note.includes('only the tree')) ? 'Private term check passed for the tree only.' : 'Private term check passed.');
  } catch (error) { console.error(`Private term check could not run: ${error.message}`); process.exit(2); }
}
