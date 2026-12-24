import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const upstreamListPath = 'scripts/upstream-unchanged.json';

export const allowedDirectives = [
  { file: 'homepage/src/components/resolvedicon.test.jsx', text: '// eslint-disable-next-line @next/next/no-img-element' },
  { file: 'homepage/src/components/studio/content-editor.jsx', text: '// eslint-disable-next-line @next/next/no-img-element' },
  { file: 'homepage/src/components/studio/fillers.jsx', text: '/* eslint-disable-next-line @next/next/no-img-element */' },
  { file: 'homepage/src/components/studio/icon-chooser.jsx', text: '/* eslint-disable-next-line @next/next/no-img-element */' },
  { file: 'homepage/src/utils/config/service-helpers.js', text: '/* c8 ignore next 3 */' },
  { file: 'homepage/src/widgets/qnap/proxy.js', text: '/* eslint no-underscore-dangle: ["error", { "allow": ["_text", "_cdata"] }] */' },
];

const directiveNote = 'a tool directive needs an entry in allowedDirectives in scripts/check-comments.mjs and a written justification in VERIFICATION.md';
const unknownKindNote = 'give it a scanner in kindsByExtension or list it in outOfScope in scripts/check-comments.mjs';
const directivePattern = /^(?:\/\/|\/\*+|#)\s*(?:eslint|c8\b|v8\b|istanbul\b|prettier-ignore|biome-|@ts-|@vitest-|@jest-|[@#]__PURE__|webpack[A-Z]|@vite-ignore|turbopack|stylelint-|noqa|type:\s*ignore|pragma:|pylint:|ruff:|mypy:|fmt:|isort:|shellcheck\b|hadolint\b|yamllint\b|syntax=|escape=|check=|-\*-)/;

export const outOfScope = {
  folders: ['third-party/', 'docs/', 'homepage/docs/', 'homepage/public/studio-icons/mdi/', 'homepage/public/studio-icons/si/'],
  files: ['portainer-compose.yml', 'portainer-swarm.yml', 'portainer.env.example'],
  names: ['LICENSE', 'COPYING', 'NOTICE', 'CODEOWNERS', 'VERSION', '.python-version', '.nvmrc', 'package-lock.json', 'pnpm-lock.yaml', 'uv.lock'],
  extensions: [
    '.md', '.txt', '.webp', '.png', '.apng', '.jpg', '.jpeg', '.gif', '.avif', '.bmp', '.tif', '.tiff', '.heic', '.ico', '.icns',
    '.woff', '.woff2', '.ttf', '.otf', '.eot', '.pdf', '.mp3', '.mp4', '.webm', '.wasm', '.tar', '.zip', '.gz', '.pem', '.key',
  ],
};
const kindsByExtension = {
  '.js': 'script', '.jsx': 'script', '.mjs': 'script', '.cjs': 'script', '.ts': 'script', '.tsx': 'script', '.mts': 'script', '.cts': 'script',
  '.css': 'css', '.py': 'python', '.sh': 'shell', '.bash': 'shell', '.yml': 'yaml', '.yaml': 'yaml', '.toml': 'toml',
  '.json': 'json', '.jsonc': 'json', '.html': 'markup', '.svg': 'markup', '.xml': 'markup', '.sql': 'sql',
};

export class ParserUnavailableError extends Error {}

let loadedTypescript;
function typescript() {
  if (loadedTypescript) return loadedTypescript;
  try {
    loadedTypescript = createRequire(import.meta.url)(path.join(repositoryRoot, 'homepage/node_modules/typescript'));
  } catch (error) {
    throw new ParserUnavailableError(`The comment check needs the typescript package from homepage/node_modules. Install it with "pnpm --dir homepage install --frozen-lockfile". (${error.code || error.message})`);
  }
  return loadedTypescript;
}

let loadedHtmlParser;
function htmlParser() {
  if (loadedHtmlParser) return loadedHtmlParser;
  try {
    const jsdom = createRequire(fs.realpathSync(path.join(repositoryRoot, 'homepage/node_modules/jsdom/package.json')));
    loadedHtmlParser = jsdom(jsdom.resolve('parse5'));
  } catch (error) {
    throw new ParserUnavailableError(`The comment check needs the parse5 package that jsdom brings into homepage/node_modules. Install it with "pnpm --dir homepage install --frozen-lockfile". (${error.code || error.message})`);
  }
  return loadedHtmlParser;
}

const extensionOf = name => path.posix.extname(name).toLowerCase();

function isOutOfScope(file) {
  const name = path.posix.basename(file);
  return outOfScope.folders.some(folder => file.startsWith(folder)) || outOfScope.files.includes(file)
    || outOfScope.names.includes(name) || outOfScope.extensions.includes(extensionOf(name))
    || (/^LICEN[CS]E(?:[.-]|$)/.test(name) && !Object.hasOwn(kindsByExtension, extensionOf(name)));
}

function interpreterKind(text) {
  const [line] = /^#!.*/.exec(text) || [''];
  if (/\bpython/.test(line)) return 'python';
  if (/\bnode\b/.test(line)) return 'script';
  return /\b(?:ba|da|k|z)?sh\b/.test(line) ? 'shell' : null;
}

export function fileKind(file, text = '') {
  if (isOutOfScope(file)) return null;
  const name = path.posix.basename(file);
  if (/^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/.test(name) && !name.endsWith('.dockerignore')) return 'dockerfile';
  if (/^\..*ignore$/.test(name) || name.endsWith('.dockerignore') || name === '.gitattributes') return 'ignore';
  if (name === '.editorconfig') return 'editorconfig';
  if (name === '.all-contributorsrc') return 'json';
  return kindsByExtension[extensionOf(name)] || interpreterKind(text);
}

function matchRanges(text, pattern, isComment) {
  const ranges = [];
  for (const match of text.matchAll(pattern)) {
    if (isComment(match[0])) ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

function scriptRanges(text, file, before = 0) {
  const ts = typescript();
  const kind = /\.[mc]?ts$/i.test(file) ? ts.ScriptKind.TS : /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  if (source.parseDiagnostics.length) {
    const [problem] = source.parseDiagnostics;
    const position = source.getLineAndCharacterOfPosition(problem.start);
    throw new Error(`${file}:${position.line + 1 + before}: cannot be parsed: ${ts.flattenDiagnosticMessageText(problem.messageText, ' ')}`);
  }
  const found = new Map();
  const add = ranges => { for (const range of ranges || []) found.set(range.pos, range.end); };
  const isJsxParent = node => ts.isJsxElement(node) || ts.isJsxFragment(node);
  const textFollows = token => {
    const { parent } = token;
    if (token.kind === ts.SyntaxKind.CloseBraceToken) return ts.isJsxExpression(parent) && isJsxParent(parent.parent);
    if (token.kind !== ts.SyntaxKind.GreaterThanToken) return false;
    if (ts.isJsxOpeningFragment(parent)) return true;
    if (ts.isJsxOpeningElement(parent)) return token.end === parent.end;
    if (ts.isJsxClosingElement(parent) || ts.isJsxClosingFragment(parent)) return isJsxParent(parent.parent.parent);
    return ts.isJsxSelfClosingElement(parent) && token.end === parent.end && isJsxParent(parent.parent);
  };
  const shebang = ts.getShebang(text);
  if (shebang) found.set(0, shebang.length);
  const visit = node => {
    if (ts.isJSDoc(node)) return;
    if (!ts.isTokenKind(node.kind)) {
      for (const child of node.getChildren(source)) visit(child);
      return;
    }
    if (node.pos === node.end || node.kind === ts.SyntaxKind.JsxText) return;
    add(ts.getLeadingCommentRanges(text, node.pos === 0 && shebang ? shebang.length : node.pos));
    if (!textFollows(node)) add(ts.getTrailingCommentRanges(text, node.end));
  };
  visit(source);
  return [...found];
}

function cssRanges(text) {
  return matchRanges(text, /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|(?<![\w-])url\(\s*(?!["'\s])[^)]*\)/gi, value => value.startsWith('/*'));
}

function tomlRanges(text) {
  return matchRanges(text, /"""(?:\\[\s\S]|[^\\])*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#.*/g, value => value.startsWith('#'));
}

function jsonRanges(text) {
  return matchRanges(text, /"\/\/"\s*:(?:\s*"(?:\\.|[^"\\\n])*")?|"(?:\\.|[^"\\\n])*"|\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/g, value => /^(?:\/|"\/\/"\s*:)/.test(value));
}

const blank = text => text.replace(/[^\n]/g, ' ');

function htmlMarks(code, file) {
  const ts = typescript();
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  const marks = [];
  const visit = node => {
    const start = node.getStart(source);
    if (node.kind === ts.SyntaxKind.LessThanToken && code.startsWith('<!--', start)) marks.push([start, code.indexOf('\n', start) < 0 ? code.length : code.indexOf('\n', start)]);
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return marks;
}

function htmlScriptRanges(code, type, marked, file, before) {
  if (/json|^(?:importmap|speculationrules)$/i.test(type)) return jsonRanges(code);
  if (type && !/^(?:module|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i.test(type)) return marked;
  try { return [...scriptRanges(code, file, before), ...htmlMarks(code, file)]; }
  catch (error) {
    if (error instanceof ParserUnavailableError || !marked.length) throw error;
    const rest = marked.reduce((left, [start, end]) => left.slice(0, start) + blank(left.slice(start, end)) + left.slice(end), code);
    return [...marked, ...scriptRanges(rest, file, before)];
  }
}

function foreignText(raw, parseFragment) {
  let code = '';
  const map = [];
  let last = 0;
  const keep = piece => { for (let index = 0; index < piece.length; index += 1) map.push(last + index); code += piece; };
  for (const match of raw.matchAll(/<!\[CDATA\[([\s\S]*?)(\]\]>|$)|&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);?/gi)) {
    keep(raw.slice(last, match.index));
    last = match.index;
    if (match[0].startsWith('<')) keep(blank('<![CDATA[') + match[1] + blank(match[2]));
    else { const decoded = parseFragment(match[0]).childNodes[0]?.value ?? ''; for (let index = 0; index < decoded.length; index += 1) map.push(match.index); code += decoded; }
    last = match.index + match[0].length;
  }
  keep(raw.slice(last));
  map.push(raw.length);
  return { code, place: ranges => ranges.map(([start, end]) => [map[start], map[end]]) };
}

function htmlRanges(text, file, inScript, isComment) {
  const { parse, parseFragment, html } = htmlParser();
  const inStyle = /\/\*[\s\S]*?(?:\*\/|$)|<!--[\s\S]*?(?:-->|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g;
  const ranges = [];
  const placed = (found, from) => found.map(([start, end]) => [start + from, end + from]);
  const visit = node => {
    const location = node.sourceCodeLocation;
    if (node.nodeName === '#comment' && location) {
      const value = text.slice(location.startOffset, location.endOffset);
      if (isComment(value)) ranges.push([location.startOffset, location.endOffset]);
      else ranges.push(...placed(matchRanges(value, /<!--[\s\S]*?(?:-->|$)/g, () => true), location.startOffset));
    }
    const kind = ['script', 'style'].includes(node.tagName) && location?.startTag ? node.tagName : null;
    if (kind && node.namespaceURI === html.NS.HTML) {
      const from = location.startTag.endOffset;
      const code = ` ${text.slice(from, location.endTag?.startOffset ?? text.length)}`;
      if (kind === 'style') ranges.push(...placed([...cssRanges(code), ...matchRanges(code, inStyle, isComment)], from - 1));
      else {
        const type = node.attrs.find(({ name }) => name === 'type')?.value.trim() ?? '';
        ranges.push(...placed(htmlScriptRanges(code, type, matchRanges(code, inScript, isComment), file, location.startTag.endLine - 1), from - 1));
      }
      return;
    }
    for (const child of node.childNodes ?? []) {
      if (kind && child.nodeName === '#text' && child.sourceCodeLocation) {
        const { startOffset, endOffset, startLine } = child.sourceCodeLocation;
        const { code, place } = foreignText(text.slice(startOffset, endOffset), parseFragment);
        const type = node.attrs.find(({ name }) => name === 'type')?.value.trim() ?? '';
        ranges.push(...placed(place(kind === 'style' ? cssRanges(code) : htmlScriptRanges(code, type, matchRanges(code, inScript, isComment), file, startLine - 1)), startOffset));
      }
      visit(child);
    }
    if (node.content) visit(node.content);
  };
  visit(parse(text, { sourceCodeLocationInfo: true, scriptingEnabled: false }));
  return ranges;
}

function markupRanges(text, file) {
  const isComment = value => value.startsWith('<!--');
  const inScript = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?(?:-->|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^\\`])*`/g;
  const ranges = [];
  if (/\.html$/i.test(file)) return htmlRanges(text, file, inScript, isComment);
  for (const { 0: value, index } of text.matchAll(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?(?:-->|$)|<script\b[^>]*(?<!\/)>[\s\S]*?<\/script/gi)) {
    if (isComment(value)) ranges.push([index, index + value.length]);
    if (/^<script/i.test(value)) ranges.push(...matchRanges(value, inScript, isComment).map(([start, end]) => [start + index, end + index]));
  }
  return ranges;
}

function sqlRanges(text) {
  return matchRanges(text, /'[^']*'|"[^"]*"|(?<![\w$])\$((?:[A-Za-z_]\w*)?)\$[\s\S]*?\$\1\$|--.*|\/\*[\s\S]*?(?:\*\/|$)/g, value => /^(?:--|\/\*)/.test(value));
}

function lineRanges(text) {
  return matchRanges(text, /'[^'\n]*'|"(?:\\.|[^"\\\n])*"|(?<=^|\s)#.*/gm, value => value.startsWith('#'));
}

function ignoreRanges(text) {
  return matchRanges(text, /(?<=^|\s)#.*/gm, () => true);
}

function editorconfigRanges(text) {
  return matchRanges(text, /(?<=^|\s)[#;].*/gm, () => true);
}

const pythonBlocks = new Set(['async', 'case', 'class', 'def', 'elif', 'else', 'except', 'finally', 'for', 'if', 'match', 'try', 'while', 'with']);

function pythonRanges(text) {
  const ranges = [];
  const tokens = [];
  const pattern = /(?<comment>#.*)|(?<string>(?<![\w])[rbuft]{0,2}(?:"""(?:\\[\s\S]|[^\\])*?"""|'''(?:\\[\s\S]|[^\\])*?'''|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'))|(?<joined>\\\n)|(?<newline>\n)|(?<word>[\p{L}\p{N}_]+)|(?<mark>[^\s])/giu;
  let depth = 0;
  for (const match of text.matchAll(pattern)) {
    const [type] = Object.entries(match.groups).find(([, value]) => value !== undefined);
    const start = match.index;
    const end = start + match[0].length;
    if (type === 'comment') ranges.push([start, end]);
    if (type === 'comment' || type === 'joined') continue;
    if (type === 'mark' && ')]}'.includes(match[0])) depth = Math.max(0, depth - 1);
    if (type !== 'newline' || depth === 0) tokens.push({ type, value: match[0], start, end, depth });
    if (type === 'mark' && '([{'.includes(match[0])) depth += 1;
  }
  const endsStatement = token => !token || token.type === 'newline' || (token.value === ';' && token.depth === 0);
  let index = 0;
  while (index < tokens.length) {
    if (tokens[index].type === 'newline') { index += 1; continue; }
    let after = index;
    while (tokens[after]?.value === '(') after += 1;
    if (tokens[after]?.type === 'string') {
      let open = after - index;
      while (tokens[after]?.type === 'string') after += 1;
      while (open && tokens[after]?.value === ')') { after += 1; open -= 1; }
      if (!open && endsStatement(tokens[after])) ranges.push([tokens[index].start, tokens[after - 1].end]);
    }
    const header = pythonBlocks.has(tokens[index].value);
    let opensBody = false;
    while (!opensBody && !endsStatement(tokens[index])) {
      opensBody = header && tokens[index].value === ':' && tokens[index].depth === 0;
      index += 1;
    }
    if (!opensBody) index += 1;
  }
  return ranges;
}

function skipHeredocs(text, newline, pending) {
  let position = newline + 1;
  for (const { word, tabs } of pending) {
    let cursor = position;
    while (cursor < text.length) {
      const end = text.indexOf('\n', cursor) < 0 ? text.length : text.indexOf('\n', cursor);
      const line = text.slice(cursor, end);
      cursor = end + 1;
      if ((tabs ? line.replace(/^\t+/, '') : line) === word) { position = cursor; break; }
    }
  }
  return position;
}

function shellRanges(text) {
  const ranges = [];
  const stack = ['code'];
  let pending = [];
  let balanced = true;
  let index = 0;
  while (index < text.length) {
    const context = stack.at(-1);
    const character = text[index];
    const pair = text.slice(index, index + 2);
    if (character === '\\') { index += 2; continue; }
    if (pair === '$(' || pair === '${') { stack.push(pair === '$(' ? 'group' : 'brace'); index += 2; continue; }
    if (pair === '$#') { index += 2; continue; }
    if (character === '`') {
      if (stack.includes('backtick')) while (stack.pop() !== 'backtick');
      else stack.push('backtick');
      index += 1;
      continue;
    }
    if (character === '"') {
      if (context === 'quote') stack.pop();
      else stack.push('quote');
      index += 1;
      continue;
    }
    if (context === 'quote') { index += 1; continue; }
    if (context === 'brace' && character === '}') { stack.pop(); index += 1; continue; }
    if (character === "'" && !(context === 'brace' && stack.at(-2) === 'quote')) {
      const literal = text[index - 1] === '$' ? /'(?:\\[\s\S]|[^'\\])*'/y : /'[^']*'/y;
      literal.lastIndex = index;
      if (literal.test(text)) index = literal.lastIndex;
      else { balanced = false; index += 1; }
      continue;
    }
    if (context === 'brace') { index += 1; continue; }
    if (character === '(') stack.push('group');
    if (character === ')' && context === 'group') stack.pop();
    if (pair === '<<') {
      if (text[index + 2] === '<') { index += 3; continue; }
      const opening = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w.-]*))/y;
      opening.lastIndex = index;
      const match = opening.exec(text);
      if (match) pending.push({ word: match[2] || match[3] || match[4], tabs: match[1] === '-' });
      index = match ? opening.lastIndex : index + 2;
      continue;
    }
    if (character === '\n' && pending.length) {
      index = skipHeredocs(text, index, pending);
      pending = [];
      continue;
    }
    if (character === '#' && (index === 0 || /[\s;&|()]/.test(text[index - 1]))) {
      const end = text.indexOf('\n', index) < 0 ? text.length : text.indexOf('\n', index);
      ranges.push([index, end]);
      index = end;
      continue;
    }
    index += 1;
  }
  if (balanced && stack.length === 1) return ranges;
  const known = new Set(ranges.map(([start]) => start));
  return [...ranges, ...lineRanges(text).filter(([start]) => !known.has(start))];
}

function splitLines(text) {
  let offset = 0;
  return text.split('\n').map(line => {
    const start = offset;
    offset += line.length + 1;
    return { line, start };
  });
}

function dockerfileRanges(text) {
  const ranges = [];
  const lines = splitLines(text);
  const shift = (found, offset) => { for (const [start, end] of found) ranges.push([start + offset, end + offset]); };
  let index = 0;
  while (index < lines.length) {
    const begin = lines[index].start;
    let instruction = '';
    let open = true;
    while (open && index < lines.length) {
      const { line, start } = lines[index];
      index += 1;
      if (/^\s*#/.test(line)) {
        ranges.push([start + line.indexOf('#'), start + line.length]);
        instruction += `${' '.repeat(line.length)}\n`;
      } else {
        instruction += `${line}\n`;
        open = instruction.trim() !== '' && (/\\[ \t]*$/.test(line) || line.trim() === '');
      }
    }
    shift(shellRanges(instruction), begin);
    if (!/^\s*(?:RUN|COPY|ADD)\s/i.test(instruction)) continue;
    for (const match of instruction.matchAll(/(?<!<)<<(-?)(["']?)([A-Za-z_][\w.-]*)\2/g)) {
      const close = lines.findIndex(({ line }, at) => at >= index && (match[1] ? line.replace(/^\t+/, '') : line) === match[3]);
      if (close < 0) continue;
      if (/^\s*RUN\s/i.test(instruction) && index < lines.length) shift(shellRanges(text.slice(lines[index].start, lines[close].start)), lines[index].start);
      index = close + 1;
    }
  }
  return ranges;
}

function yamlRanges(text) {
  const ranges = [];
  const lines = splitLines(text);
  let quote = null;
  let flow = 0;
  for (let number = 0; number < lines.length; number += 1) {
    const { line, start } = lines[number];
    let ready = true;
    let block = false;
    let index = 0;
    while (index < line.length) {
      const character = line[index];
      if (quote) {
        if (quote === '"' && character === '\\') index += 1;
        else if (quote === "'" && line.startsWith("''", index)) index += 1;
        else if (character === quote) quote = null;
        index += 1;
        continue;
      }
      const spaced = index === 0 || /\s/.test(line[index - 1]);
      const delimits = index + 1 === line.length || /\s/.test(line[index + 1]);
      if (character === '#' && spaced) { ranges.push([start + index, start + line.length]); break; }
      if (/\s/.test(character)) { index += 1; continue; }
      if (ready && (character === '"' || character === "'")) { quote = character; ready = false; index += 1; continue; }
      if (ready && (character === '[' || character === '{')) { flow += 1; index += 1; continue; }
      if (flow && (character === ']' || character === '}')) { flow -= 1; ready = false; index += 1; continue; }
      if (ready && !flow && /^[|>][-+0-9]*(?:\s|$)/.test(line.slice(index))) { block = true; ready = false; index += 1; continue; }
      if (ready && (character === '&' || character === '!')) { index += /^\S+/.exec(line.slice(index))[0].length; continue; }
      if (character === ':' && (delimits || (flow && /["']/.test(line[index - 1])))) ready = true;
      else if (flow && character === ',') ready = true;
      else if (!(ready && delimits && (character === '-' || character === '?'))) ready = false;
      index += 1;
    }
    if (!block) continue;
    const prefix = /^\s*(?:[-?]\s+)*/.exec(line)[0];
    const parent = /^(?:[&!]\S*\s+)*[|>]/.test(line.slice(prefix.length)) ? Math.max(prefix.lastIndexOf('-'), prefix.lastIndexOf('?')) : prefix.length;
    const width = value => /^ */.exec(value)[0].length;
    let last = number + 1;
    while (last < lines.length && (lines[last].line.trim() === '' || width(lines[last].line) > parent)) last += 1;
    if (last === number + 1) continue;
    const offset = lines[number + 1].start;
    const end = last < lines.length ? lines[last].start : text.length;
    for (const [from, to] of blockRanges(text.slice(offset, end))) ranges.push([from + offset, to + offset]);
    number = last - 1;
  }
  return ranges;
}

function blockRanges(content) {
  const lines = content.split('\n');
  const indent = Math.min(...lines.filter(line => line.trim()).map(line => /^ */.exec(line)[0].length));
  if (!Number.isFinite(indent)) return [];
  const plain = lines.map(line => line.slice(indent)).join('\n');
  const starts = splitLines(plain);
  const originals = splitLines(content);
  const locate = position => {
    let row = starts.length - 1;
    while (starts[row].start > position) row -= 1;
    return originals[row].start + indent + position - starts[row].start;
  };
  return shellRanges(plain).map(([start, end]) => [locate(start), locate(end)]);
}

const scanners = {
  script: scriptRanges, css: cssRanges, python: pythonRanges, shell: shellRanges, yaml: yamlRanges,
  toml: tomlRanges, dockerfile: dockerfileRanges, ignore: ignoreRanges, editorconfig: editorconfigRanges,
  json: jsonRanges, markup: markupRanges, sql: sqlRanges,
};

export function findComments(file, source) {
  const kind = fileKind(file, source);
  if (!kind) return [];
  const text = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const ranges = scanners[kind](text, file).sort((left, right) => left[0] - right[0]);
  if (kind !== 'script' && text.startsWith('#!') && !ranges.some(([start]) => start === 0)) ranges.unshift([0, text.split('\n')[0].length]);
  let line = 1;
  let position = 0;
  return ranges.map(([start, end]) => {
    line += text.slice(position, start).split('\n').length - 1;
    position = start;
    return { file, line, text: text.slice(start, end).trimEnd(), kind, start };
  });
}

function isAllowed(comment, executable, directives) {
  const { kind, line, text, start } = comment;
  if (start === 0 && text.startsWith('#!')) return executable;
  const prefix = kind === 'script' ? '//' : ['css', 'json', 'markup', 'sql'].includes(kind) ? null : '#';
  if (prefix && start === 0 && /^ SPDX-License-Identifier: (?:AGPL-3\.0-or-later|GPL-3\.0-or-later|GPL-3\.0-only|MIT)$/.test(text.slice(prefix.length)) && text.startsWith(prefix)) return true;
  if (kind === 'script' && line === 1 && start === 0 && /^\/\/ @vitest-environment (?:jsdom|node|happy-dom|edge-runtime)$/.test(text)) return true;
  if (kind === 'dockerfile' && line === 1 && start === 0 && /^# syntax=docker\/dockerfile:\d+(?:\.\d+)*(?:-labs)?(?:@sha256:[a-f0-9]{64})?$/.test(text)) return true;
  const entry = directives.findIndex(directive => directive.file === comment.file && directive.text === text);
  if (entry < 0) return false;
  directives.splice(entry, 1);
  return true;
}

export function trackedFiles(root) {
  const output = execFileSync('git', ['ls-files', '-s', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const files = new Map();
  for (const entry of output.split('\0').filter(Boolean)) {
    const mode = entry.slice(0, 6);
    const file = entry.slice(entry.indexOf('\t') + 1);
    if (mode.startsWith('100')) files.set(file, { file, executable: mode === '100755' });
  }
  return [...files.values()];
}

export function readUpstreamList(root) {
  const location = path.join(root, upstreamListPath);
  return fs.existsSync(location) ? JSON.parse(fs.readFileSync(location, 'utf8')) : {};
}

export function inspectTree({ root = repositoryRoot, files = trackedFiles(root), upstream = readUpstreamList(root) } = {}) {
  const result = { checked: 0, skipped: 0, findings: [] };
  for (const item of files) {
    const file = typeof item === 'string' ? item : item.file;
    const location = path.join(root, file);
    if (isOutOfScope(file) || !fs.existsSync(location)) continue;
    const bytes = fs.readFileSync(location);
    if (!fileKind(file, bytes.toString('utf8'))) {
      result.findings.push({ file, line: 1, text: 'unknown kind of file', note: unknownKindNote });
      continue;
    }
    if (Object.hasOwn(upstream, file) && createHash('sha256').update(bytes).digest('hex') === upstream[file]) {
      result.skipped += 1;
      continue;
    }
    result.checked += 1;
    const executable = item.executable ?? (fs.statSync(location).mode & 0o100) !== 0;
    const directives = allowedDirectives.filter(directive => directive.file === file);
    for (const comment of findComments(file, bytes.toString('utf8'))) {
      if (isAllowed(comment, executable, directives)) continue;
      const finding = { file, line: comment.line, text: comment.text };
      if (directivePattern.test(comment.text)) finding.note = directiveNote;
      result.findings.push(finding);
    }
  }
  return result;
}

export function checkTree(options) {
  return inspectTree(options).findings;
}

function main() {
  try {
    const { checked, skipped, findings } = inspectTree();
    for (const { file, line, text, note } of findings) {
      console.log(`${file}:${line}: ${text.replace(/\s*\n\s*/g, ' ')}${note ? ` (${note})` : ''}`);
    }
    if (findings.length) process.exitCode = 1;
    else console.log(`No comments found: ${checked} files checked, ${skipped} skipped as unchanged since the import of upstream Homepage.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
