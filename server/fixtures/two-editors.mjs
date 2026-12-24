import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createStudioServer, NATIVE_PROTOCOL, UPSTREAM_COMMIT } from '../index.mjs';
import { base32Decode, hotp, totpStep } from '../auth/primitives.mjs';

const HOST = 'localhost:3001';
const ORIGIN = `http://${HOST}`;
const PASSWORD = 'correct horse battery staple';
const ROOT = new URL('../..', import.meta.url);
const SERVICES = '- Lab:\n    - App:\n        href: https://app.example.test\n        widget:\n          type: pfsense\n          url: https://app.example.test\n    - Second:\n        href: https://second.example.test\n';
const DISCOVERED_ID = 'discovered-service-0123456789abcdef0123456789abcdef';
const DISCOVERED = { id: DISCOVERED_ID, kind: 'service', title: 'Found', group: 'Lab', nativeLocator: { discovered: true, discoveryId: DISCOVERED_ID, serviceId: DISCOVERED_ID, groupPath: ['Lab'], name: 'Found', origin: 'docker' } };

const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
const PUNCTUATORS = ['===', '!==', '...', '**=', '<<=', '>>=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**'];
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
const EQUALS = new Set(['===', '!==', '==', '!=']);
const BLOCKS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function']);

export function lex(text) {
  const tokens = [];
  let at = 0;
  const regexAllowed = () => {
    const prev = tokens.at(-1);
    if (!prev) return true;
    if (prev.type === 'name') return REGEX_AFTER.has(prev.value);
    if (prev.type !== 'punct') return false;
    return ![')', ']', '}'].includes(prev.value);
  };
  const read = inner => {
    let depth = 0;
    while (at < text.length) {
      const c = text[at];
      if (/\s/.test(c)) { at += 1; continue; }
      if (c === '/' && text[at + 1] === '/') { at = text.indexOf('\n', at) === -1 ? text.length : text.indexOf('\n', at); continue; }
      if (c === '/' && text[at + 1] === '*') { at = text.indexOf('*/', at + 2) === -1 ? text.length : text.indexOf('*/', at + 2) + 2; continue; }
      const start = at;
      if (c === "'" || c === '"') {
        let value = '';
        at += 1;
        while (at < text.length && text[at] !== c) {
          if (text[at] === '\\') { value += ESCAPES[text[at + 1]] ?? text[at + 1]; at += 2; } else value += text[at++];
        }
        at += 1;
        tokens.push({ type: 'str', value, at: start });
        continue;
      }
      if (c === '`') {
        const token = { type: 'str', value: '', at: start };
        tokens.push(token);
        at += 1;
        while (at < text.length && text[at] !== '`') {
          if (text[at] === '\\') { if (token.type === 'str') token.value += ESCAPES[text[at + 1]] ?? text[at + 1]; at += 2; }
          else if (text[at] === '$' && text[at + 1] === '{') { token.type = 'tpl'; at += 2; const from = tokens.length; read(true); for (const inner of tokens.slice(from)) inner.template ??= true; }
          else { if (token.type === 'str') token.value += text[at]; at += 1; }
        }
        at += 1;
        continue;
      }
      if (c === '/' && regexAllowed()) {
        let inClass = false;
        at += 1;
        while (at < text.length && (text[at] !== '/' || inClass)) {
          if (text[at] === '\\') at += 1;
          else if (text[at] === '[') inClass = true;
          else if (text[at] === ']') inClass = false;
          at += 1;
        }
        const value = text.slice(start + 1, at);
        at += 1;
        while (/[a-z]/.test(text[at] ?? '')) at += 1;
        tokens.push({ type: 'regex', value, at: start });
        continue;
      }
      const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(at, at + 200));
      if (word) { tokens.push({ type: 'name', value: word[0], at: start }); at += word[0].length; continue; }
      const number = /^\d[\w.]*/.exec(text.slice(at, at + 50));
      if (number) { tokens.push({ type: 'num', value: number[0], at: start }); at += number[0].length; continue; }
      if (inner && c === '}' && depth === 0) { at += 1; return; }
      if (inner && c === '{') depth += 1;
      if (inner && c === '}') depth -= 1;
      const punct = PUNCTUATORS.find(item => text.startsWith(item, at)) ?? c;
      tokens.push({ type: 'punct', value: punct, at: start });
      at += punct.length;
    }
  };
  read(false);
  const open = [];
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'punct') continue;
    if (['(', '[', '{'].includes(token.value)) open.push(index);
    else if ([')', ']', '}'].includes(token.value) && open.length) { const from = open.pop(); tokens[from].match = index; token.match = from; }
  }
  const named = [];
  for (const [index, token] of tokens.entries()) {
    while (named.length && named.at(-1).end < index) named.pop();
    token.within = named.at(-1)?.name ?? null;
    if (token.value !== '{' || token.type !== 'punct' || token.match === undefined) continue;
    const prev = tokens[index - 1];
    let name = null;
    if (prev?.value === ')' && prev.match !== undefined) {
      const before = tokens[prev.match - 1];
      if (before?.type === 'name' && !BLOCKS.has(before.value)) name = before.value;
    } else if (prev?.value === '=>') {
      let head = index - 2;
      if (tokens[head]?.value === ')' && tokens[head].match !== undefined) head = tokens[head].match;
      head -= 1;
      if (tokens[head]?.value === 'async') head -= 1;
      if (['=', ':'].includes(tokens[head]?.value) && tokens[head - 1]?.type === 'name') name = tokens[head - 1].value;
    }
    if (name) named.push({ name, end: token.match });
  }
  return tokens;
}

function literalAt(tokens, index) {
  if (!['str', 'tpl'].includes(tokens[index]?.type) || tokens[index - 1]?.value === '+') return null;
  let value = '', end = index;
  while (true) {
    value += tokens[end].value;
    if (tokens[end].type === 'tpl') return { value: null, prefix: value, end };
    if (tokens[end + 1]?.value !== '+') return { value, prefix: value, end };
    if (!['str', 'tpl'].includes(tokens[end + 2]?.type)) return { value: null, prefix: value, end };
    end += 2;
  }
}

export function regexPrefix(source) {
  let out = source.startsWith('^') ? '' : null;
  if (out === null) return null;
  for (let index = 1; index < source.length; index += 1) {
    const c = source[index];
    if (c === '\\' && /[^A-Za-z0-9]/.test(source[index + 1] ?? '')) { out += source[index + 1]; index += 1; continue; }
    if (c === '$' && index === source.length - 1) return { value: out, prefix: out };
    if ('\\()[]{}?*+|$^.'.includes(c)) return { value: null, prefix: out };
    out += c;
  }
  return { value: out, prefix: out };
}

const snippet = (tokens, from, to) => tokens.slice(Math.max(0, from), to).map(token => (token.type === 'str' ? JSON.stringify(token.value) : token.type === 'regex' ? `/${token.value}/` : token.type === 'tpl' ? '`…`' : token.value)).join(' ');
const memberStart = (tokens, index) => { let at = index; while (['.', '?.'].includes(tokens[at - 1]?.value) && tokens[at - 2]?.type === 'name') at -= 2; return at; };

const OPENERS = new Set(['(', '[', '{']);
const WRAPPERS = new Set(['String', 'decodeURIComponent']);
const DECLARE = new Set(['const', 'let', 'var']);
const ENDS = new Set([';', ',', ')', '}', ']']);

const chainEnd = (tokens, index) => {
  let end = index;
  for (;;) {
    const next = tokens[end + 1];
    if (['.', '?.'].includes(next?.value) && tokens[end + 2]?.type === 'name') end += 2;
    else if (next?.value === '?.' && ['(', '['].includes(tokens[end + 2]?.value) && tokens[end + 2].match !== undefined) end = tokens[end + 2].match;
    else if (next?.type === 'punct' && ['(', '['].includes(next.value) && next.match !== undefined) end = next.match;
    else return end;
  }
};
const enclosing = (tokens, index) => { for (let at = index - 1; at >= 0; at -= 1) if (tokens[at].type === 'punct' && OPENERS.has(tokens[at].value) && tokens[at].match > index) return at; return -1; };
const scopeOf = (tokens, index) => { const open = enclosing(tokens, index); return open < 0 ? [index, tokens.length] : [index, tokens[open].match]; };
const isParameter = (tokens, index) => {
  if (tokens[index + 1]?.value === '=>') return true;
  const open = enclosing(tokens, index);
  if (tokens[open]?.value !== '(') return false;
  const after = tokens[tokens[open].match + 1]?.value;
  return (after === '=>' || (after === '{' && !BLOCKS.has(tokens[open - 1]?.value ?? '') && !['=', '(', ',', ':', '&&', '||', '?', 'return'].includes(tokens[open - 1]?.value))) && tokens.slice(open + 1, index).every(item => item.type === 'name' || [',', '{', '}', '=', '[', ']', '...'].includes(item.value) || item.type === 'str' || item.type === 'num');
};
const isKey = (tokens, index) => tokens[index + 1]?.value === ':' && ['{', ','].includes(tokens[index - 1]?.value) && tokens[enclosing(tokens, index)]?.value === '{';
const isDestructured = (tokens, index) => { const open = enclosing(tokens, index); return tokens[open]?.value === '{' && tokens[tokens[open].match + 1]?.value === '=' && DECLARE.has(tokens[open - 1]?.value); };
const render = (tokens, from, to) => snippet(tokens, from, Math.min(to, from + 16));

export function describeUse(tokens, start, end, root = start) {
  const prev = tokens[start - 1];
  let head = '';
  if (tokens[start].template && (prev?.type === 'tpl' || !prev?.template)) head = '`${';
  else if (['(', ',', '{', '['].includes(prev?.value)) {
    const open = enclosing(tokens, start);
    head = tokens[open]?.value === '(' && tokens[open - 1]?.type === 'name' ? `${tokens[open - 1].value} (` : tokens[open]?.value ?? '';
    if (prev.value === ',') head += ' …';
  } else if (prev?.value === ':') head = `${tokens[start - 2]?.value} :`;
  else if (prev?.value === '=') head = `${tokens[start - 2]?.value} =`;
  else head = prev?.value ?? '';
  if (end > root && !/\(|\[|\. (?:path|pathname)\b/.test(render(tokens, root, end + 1))) head = '';
  const next = tokens[end + 1]?.value;
  const tail = EQUALS.has(next) ? ` ${render(tokens, end + 1, end + 3)}` : next === '=' ? ' =' : '';
  return `${head} ${render(tokens, start, end + 1)}${tail}`.trim();
}

function fileFacts(tokens) {
  const constants = new Map(), objects = new Map(), declared = new Set(), regexes = new Map();
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'name' || !DECLARE.has(tokens[index - 1]?.value) || tokens[index + 1]?.value !== '=') continue;
    declared.add(token.value);
    if (tokens[index + 2]?.type === 'regex' && ENDS.has(tokens[index + 3]?.value ?? ';')) regexes.set(token.value, tokens[index + 2].value);
    const literal = literalAt(tokens, index + 2);
    if (literal?.value != null && ENDS.has(tokens[literal.end + 1]?.value ?? ';')) constants.set(token.value, literal.value);
    const open = tokens[index + 2];
    if (open?.value === '{' && open.match !== undefined) {
      const keys = [];
      for (let at = index + 3; at < open.match; at += 1) {
        const item = tokens[at];
        if (OPENERS.has(item.value) && item.type === 'punct' && item.match !== undefined) { at = item.match; continue; }
        if (['name', 'str'].includes(item.type) && [',', '{'].includes(tokens[at - 1]?.value) && [':', '(', ',', '}'].includes(tokens[at + 1]?.value)) keys.push(item.value);
      }
      objects.set(token.value, keys);
    }
  }
  const valueAt = (at, measured = false) => {
    const token = tokens[at];
    const after = end => measured ? tokens[end + 1]?.value === '.' && tokens[end + 2]?.value === 'length' : !['.', '?.', '(', '['].includes(tokens[end + 1]?.value);
    if (token?.type === 'name' && constants.has(token.value) && after(at)) return { value: constants.get(token.value), end: at };
    const literal = literalAt(tokens, at);
    return literal?.value != null && after(literal.end) ? { value: literal.value, end: literal.end } : null;
  };
  return { constants, objects, declared, regexes, valueAt };
}

function tracker(tokens, defaults) {
  const entries = defaults.map(name => ({ name, from: 0, to: tokens.length, base: '' }));
  return {
    at: (name, index) => entries.filter(item => item.name === name && item.from <= index && index <= item.to).sort((x, y) => y.from - x.from)[0],
    add: (name, index, base) => { const [from, to] = scopeOf(tokens, index); if (!entries.some(item => item.name === name && item.from === from)) entries.push({ name, from, to, base }); },
  };
}

const assignedName = (tokens, start, end) => (tokens[start - 1]?.value === '=' && tokens[start - 2]?.type === 'name' && !['.', '?.'].includes(tokens[start - 3]?.value) && ENDS.has(tokens[end + 1]?.value ?? ';') ? start - 2 : -1);

export function readRoutes(file, text) {
  const tokens = lex(text);
  const routes = new Set(), guards = [], unresolved = [], patterns = new Set();
  const { declared, regexes, valueAt } = fileFacts(tokens);
  const add = (value, index, guard) => {
    const clean = value.split(/[?#\s]/)[0];
    if (!clean.startsWith('/studio/')) return;
    routes.add(clean);
    if (guard) guards.push({ index, route: clean });
  };
  const requestUrl = index => tokens[index].value === 'req' && !['.', '?.'].includes(tokens[index - 1]?.value) && (tokens[index + 1]?.value === '.' && tokens[index + 2]?.value === 'url' ? index + 2 : tokens[index + 1]?.value === '[' && tokens[index + 1].match === index + 3 && tokens[index + 2].type === 'str' && tokens[index + 2].value === 'url' ? index + 3 : 0);
  const urlFromRequest = index => tokens[index].value === 'url' && isDestructured(tokens, index) && tokens[tokens[enclosing(tokens, index)].match + 2]?.value === 'req' && ENDS.has(tokens[tokens[enclosing(tokens, index)].match + 3]?.value ?? ';');
  const dispatches = tokens.some((token, index) => ((token.type === 'str' || token.type === 'tpl') && token.value.startsWith('/studio/')) || (token.type === 'regex' && token.value.includes('studio\\/')) || requestUrl(index) || urlFromRequest(index));
  const tracked = tracker(tokens, dispatches ? ['path', 'route'] : []);
  const occurrences = [];
  const prefixTest = (head, end) => tokens[head + 1]?.value === '.' && tokens[head + 2]?.value === 'startsWith' && tokens[head + 3]?.value === '(' && tokens[head + 3].match === end && valueAt(head + 4)?.end === end - 1;
  const derivedBase = (head, end, base) => {
    if (base === null) return null;
    const steps = snippet(tokens, head + 1, end + 1);
    if (/^(?:\. (?:path|pathname) ?)?(?:\. split \( "[^"]*" \) \[ 0 \])?$/.test(steps)) return base;
    const sliced = tokens[head + 2]?.value === 'slice' && tokens[head + 3]?.match === end && valueAt(head + 4, true);
    return sliced && sliced.end === end - 3 ? base + sliced.value : null;
  };
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'str' || token.type === 'tpl') {
      const literal = literalAt(tokens, index);
      if (literal) add(literal.value ?? literal.prefix, index, tokens[literal.end + 1]?.value === ':' && literal.value !== null);
    }
    if (token.type === 'regex') {
      const read = regexPrefix(token.value);
      if (read) add(read.prefix, index, false);
      if (token.value.includes('studio\\/')) patterns.add(`/${token.value}/`);
    }
  }
  for (let pass = 0, before = -1; pass < 10 && occurrences.length !== before; pass += 1) {
    before = occurrences.length;
    occurrences.length = 0;
    for (const [index, token] of tokens.entries()) {
      if (token.type !== 'name' || ['.', '?.'].includes(tokens[index - 1]?.value)) continue;
      if (dispatches && requestUrl(index)) { occurrences.push({ start: index, head: requestUrl(index), base: '' }); continue; }
      if (dispatches && urlFromRequest(index)) tracked.add(isKey(tokens, index) ? tokens[index + 2].value : 'url', enclosing(tokens, index), '');
      const entry = tracked.at(token.value, index);
      if (!entry || isKey(tokens, index) || isParameter(tokens, index) || isDestructured(tokens, index)) continue;
      if (DECLARE.has(tokens[index - 1]?.value) && tokens[index + 1]?.value === '=') continue;
      occurrences.push({ start: index, head: index, base: entry.base });
    }
    for (const item of occurrences) {
      const end = chainEnd(tokens, item.head), open = tokens[item.start - 1];
      const close = tokens[end + 1]?.value === ')' ? end + 1 : tokens[end + 1]?.value === '||' && tokens[end + 2]?.type === 'str' && tokens[end + 3]?.value === ')' ? end + 3 : -1;
      if (open?.value === '(' && open.match === close && WRAPPERS.has(tokens[item.start - 2]?.value) && !['.', '?.'].includes(tokens[item.start - 3]?.value)) Object.assign(item, { start: item.start - 2, head: close });
    }
    for (const { start, head, base } of occurrences) {
      const end = chainEnd(tokens, head);
      const target = assignedName(tokens, start, end);
      if (target >= 0 && !prefixTest(head, end)) tracked.add(tokens[target].value, target, derivedBase(head, end, base));
    }
  }
  for (const { start, head, base } of occurrences) {
    const end = chainEnd(tokens, head);
    const next = tokens[end + 1], prev = tokens[start - 1];
    const own = derivedBase(head, end, base);
    const guard = value => add(own + value, head, true);
    if (assignedName(tokens, start, end) >= 0 && own !== null) continue;
    if (own !== null && tokens[start - 1]?.value !== 'typeof') {
      if (EQUALS.has(next?.value) && valueAt(end + 2)) { guard(valueAt(end + 2).value); continue; }
      if (EQUALS.has(prev?.value) && tokens[start - 2]?.type === 'str' && tokens[start - 3]?.value !== '+') { guard(tokens[start - 2].value); continue; }
      if (own === '' && prev?.value === '[' && next?.value === ']' && tokens[start - 2]?.type === 'name' && declared.has(tokens[start - 2].value)) continue;
      if (own === '' && prev?.value === '(' && next?.value === ')' && ['has', 'get', 'includes'].includes(tokens[start - 2]?.value) && tokens[start - 3]?.value === '.' && (tokens[start - 4]?.value === ']' || (tokens[start - 4]?.type === 'name' && declared.has(tokens[start - 4].value)))) continue;
      const receiver = tokens[start - 4];
      const source = receiver?.type === 'regex' ? receiver.value : receiver?.type === 'name' && tokens[start - 5]?.value !== '.' ? regexes.get(receiver.value) : undefined;
      if (prev?.value === '(' && next?.value === ')' && ['exec', 'test'].includes(tokens[start - 2]?.value) && tokens[start - 3]?.value === '.' && source !== undefined) {
        patterns.add(own ? `/${source}/ under ${own}` : `/${source}/`);
        const read = regexPrefix(source);
        if (read && (own || read.prefix.startsWith('/studio/'))) { routes.add(own + read.prefix); guards.push({ index: head, route: own + read.prefix }); }
        continue;
      }
    }
    if (base !== null && prefixTest(head, end)) { add(base + valueAt(head + 4).value, head, true); continue; }
    unresolved.push(`${file}: ${describeUse(tokens, start, end, head)}`);
  }
  return { tokens, routes, guards, unresolved, patterns };
}

export function readActions(file, tokens, guards = []) {
  const found = [], unresolved = [];
  const { objects, valueAt } = fileFacts(tokens);
  const tracked = tracker(tokens, ['action']);
  const uses = [];
  for (let pass = 0, before = -1; pass < 10 && uses.length !== before; pass += 1) {
    before = uses.length;
    uses.length = 0;
    for (const [index, token] of tokens.entries()) {
      const bracket = token.type === 'str' && tokens[index - 1]?.value === '[' && tokens[index - 1].match === index + 1 && tokens[index - 2]?.type === 'name';
      if (token.type !== 'name' && !bracket) continue;
      const member = bracket || ['.', '?.'].includes(tokens[index - 1]?.value);
      if (member ? token.value !== 'action' : !tracked.at(token.value, index)) continue;
      if (!member && (isParameter(tokens, index) || (DECLARE.has(tokens[index - 1]?.value) && tokens[index + 1]?.value === '='))) continue;
      if (!member && isKey(tokens, index)) {
        if (token.value === 'action' && tokens[index + 2]?.type === 'name' && isDestructured(tokens, index)) tracked.add(tokens[index + 2].value, enclosing(tokens, index), '');
        continue;
      }
      if (!member && isDestructured(tokens, index)) continue;
      uses.push({ start: member ? memberStart(tokens, bracket ? index - 2 : index) : index, head: bracket ? index + 1 : index });
    }
    for (const { start, head } of uses) {
      const end = chainEnd(tokens, head);
      const target = assignedName(tokens, start, end);
      if (target >= 0 && end === head) tracked.add(tokens[target].value, target, '');
    }
  }
  for (const { start, head } of uses) {
    const end = chainEnd(tokens, head);
    const next = tokens[end + 1], prev = tokens[start - 1];
    const values = [];
    if (end === head && assignedName(tokens, start, end) >= 0) continue;
    if (tokens[start - 1]?.value === 'typeof') values.length = 0;
    else if (end === head && EQUALS.has(next?.value) && valueAt(end + 2)) values.push(valueAt(end + 2).value);
    else if (end === head && EQUALS.has(prev?.value) && tokens[start - 2]?.type === 'str' && tokens[start - 3]?.value !== '+') values.push(tokens[start - 2].value);
    else if (end === head && next?.value === ')' && prev?.value === '(' && tokens[start - 2]?.value === 'includes' && tokens[start - 3]?.value === '.' && tokens[start - 4]?.value === ']' && tokens.slice(tokens[start - 4].match + 1, start - 4).every(item => item.type === 'str' || item.value === ',')) values.push(...tokens.slice(tokens[start - 4].match + 1, start - 4).filter(item => item.type === 'str').map(item => item.value));
    else if (end === head && next?.value === ']' && prev?.value === '[' && tokens[start - 2]?.type === 'name' && objects.has(tokens[start - 2].value)) values.push(...objects.get(tokens[start - 2].value));
    if (!values.length) { unresolved.push(`${file}: ${describeUse(tokens, start, end, head)}`); continue; }
    const within = tokens[head].within;
    const range = within ? tokens.findLastIndex((item, at) => at < head && item.value === '{' && item.match > head && tokens[at - 1] && (tokens[tokens[at - 1].match - 1]?.value === within || tokens[at - 1].value === '=>')) : 0;
    const guard = guards.filter(item => item.index < head && item.index > range).at(-1);
    const owner = guard ? guard.route : `${file}#${within ?? '(top level)'}`;
    for (const value of values) found.push({ owner, action: value });
  }
  return { found, unresolved };
}

export function discoverEndpoints() {
  const read = file => readFileSync(new URL(file, ROOT), 'utf8');
  const endpoints = new Set(), unresolved = [], actions = new Map(), patterns = new Set();
  const sources = readdirSync(new URL('server/', ROOT), { recursive: true }).map(name => 'server/' + name.split(path.sep).join('/')).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs') && !name.startsWith('server/fixtures/'));
  for (const file of sources.sort()) {
    const result = readRoutes(file, read(file));
    for (const route of result.routes) endpoints.add(route);
    for (const pattern of result.patterns) patterns.add(pattern);
    unresolved.push(...result.unresolved);
    const acted = readActions(file, result.tokens, result.guards);
    unresolved.push(...acted.unresolved);
    for (const { owner, action } of acted.found) { if (!actions.has(owner)) actions.set(owner, new Set()); actions.get(owner).add(action); }
  }
  const ops = read('server/observability/controller.mjs');
  const kinds = ops.slice(ops.indexOf('const KINDS'), ops.indexOf('async function audit'));
  const opsKinds = new Set([...kinds.matchAll(/^ {4}(\w+): \{ list:/gm), ...kinds.matchAll(/kind === '(\w+)'/g)].map(match => match[1]));
  const registry = read('server/dashboards.mjs').match(/const fields = \{([^}]+)\}/)[1];
  const registryActions = new Set([...registry.matchAll(/(\w+): \[/g)].map(match => match[1]));
  return { endpoints, opsKinds, registryActions, unresolved, actions, patterns };
}

async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; }

export async function startStudio(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-save-reread-'));
  const configDir = path.join(root, 'config'), stateDir = path.join(root, 'state'), rendererDir = path.join(root, 'renderer');
  await fs.mkdir(configDir);
  for (const name of ['.next/static', 'public']) await fs.mkdir(path.join(rendererDir, name), { recursive: true });
  for (const name of ['server.js', '.next/BUILD_ID', '.next/build-manifest.json']) await fs.writeFile(path.join(rendererDir, name), 'fixture');
  for (const [name, text] of [['services.yaml', SERVICES], ['widgets.yaml', '[]\n'], ['settings.yaml', 'title: Save check\n'], ['bookmarks.yaml', '[]\n'], ['docker.yaml', '{}\n'], ['kubernetes.yaml', '{}\n'], ['proxmox.yaml', '{}\n']]) await fs.writeFile(path.join(configDir, name), text);
  const natives = new Map();
  const answerNative = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/studio/sources') return res.end(JSON.stringify({ protocolVersion: NATIVE_PROTOCOL, upstreamCommit: UPSTREAM_COMMIT, sources: [DISCOVERED], warnings: [] }));
    if (req.url === '/api/studio/collect') return res.end(JSON.stringify({ results: Object.fromEntries(JSON.parse(body).panels.map(panel => [panel.id, { values: [] }])) }));
    if (req.url === '/api/studio/status-targets') return res.end(JSON.stringify({ targets: {} }));
    res.end('{}');
  };
  const rendererPool = {
    async acquire(entry) {
      if (!natives.has(entry.id)) natives.set(entry.id, (async () => { const server = http.createServer(answerNative); return { server, port: await listen(server) }; })());
      const { port } = await natives.get(entry.id);
      return { origin: new URL(`http://127.0.0.1:${port}`), release() {} };
    },
    async drain() {}, async drainAll() {}, async close() {},
  };
  const app = createStudioServer({ configDir, stateDir, rendererDir, rendererPool, allowedHosts: HOST, publicOrigin: ORIGIN, auth: 'on', collectMs: 0, archiveSweepMs: 0 });
  const port = await listen(app.server);
  t.after(async () => {
    app.server.closeAllConnections();
    await app.shutdown({ graceMs: 0 });
    for (const pending of natives.values()) { const { server } = await pending; server.closeAllConnections(); await new Promise(done => server.close(done)); }
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (target, { method = 'GET', headers = {}, body, cookie } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, agent: false, headers: { host: HOST, ...(cookie ? { cookie } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const buffer = Buffer.concat(chunks), text = buffer.toString('utf8'); let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, buffer, text, json }); });
    });
    req.on('error', reject);
    req.end(body);
  });
  const post = (target, value, cookie) => request(target, { method: 'POST', cookie, body: JSON.stringify(value), headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-studio-request': '1' } });
  const cookieOf = response => [].concat(response.headers['set-cookie'] ?? []).map(value => value.split(';')[0]).find(value => /^studio_session=./.test(value));
  const enroll = async started => {
    assert.equal(started.status, 200, started.text);
    const { token } = started.json;
    const totp = await post('/studio/auth/enroll/totp/start', { token });
    await post('/studio/auth/enroll/totp/confirm', { token, code: hotp(base32Decode(totp.json.secret), totpStep()) });
    const finished = await post('/studio/auth/enroll/finish', { token });
    assert.equal(finished.status, 200, finished.text);
    secrets.push(totp.json.secret);
    return cookieOf(finished);
  };
  const secrets = [];
  const a = await enroll(await post('/studio/auth/setup/start', { username: 'ada', displayName: 'Ada', password: PASSWORD }));
  const registry = (await request('/studio/api/dashboards', { cookie: a })).json;
  assert.equal((await post('/studio/api/dashboards', { revision: registry.revision, action: 'update', id: 'default', name: 'Main dashboard', slug: 'home' }, a)).status, 200);
  const invited = await post('/studio/auth/admin/invite', { username: 'bea', displayName: 'Bea', role: 'admin' }, a);
  assert.equal(invited.status, 200, invited.text);
  const b = await enroll(await post('/studio/auth/invite/start', { invite: new URL(invited.json.link).hash.slice(1), password: PASSWORD }));
  const again = async () => {
    const first = await post('/studio/auth/password', { username: 'ada', password: PASSWORD });
    assert.equal(first.json?.next, 'second-factor', first.text);
    const done = await post('/studio/auth/second-factor', { token: first.json.token, method: 'totp', code: hotp(base32Decode(secrets[0]), totpStep() + 1) });
    assert.equal(done.status, 200, done.text);
    return cookieOf(done);
  };
  return { app, root, configDir, stateDir, request, post, a, b, bId: invited.json.user.id, again };
}
