import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/prepare-local-machine.sh', import.meta.url));
const TOOLS = ['bash', 'cat', 'chmod', 'cut', 'dirname', 'env', 'grep', 'head', 'ls', 'mktemp', 'readlink', 'sed', 'sort', 'tr', 'wc'];
const STUBS = {
  node: 'echo "$STUDIO_NODE"',
  id: 'echo 1000',
  rm: 'exit 0',
  uname: 'echo x86_64',
  curl: 'echo "sum node-v9.9.9-linux-x64.tar.xz" > "$3"',
  sha256sum: 'cat > /dev/null',
  'dpkg-query': 'exit 1',
  sudo: `echo "$*" >> "$STUDIO_LOG"
case "$*" in
  tar*) exit "$STUDIO_TAR" ;;
  tee*) cat > "$STUDIO_HIDDEN" ;;
  *install*fontconfig*) printf '#!/usr/bin/env bash\\ncase "$*" in *file*) echo "/fonts/A & B <1>.ttf" ;; *) echo "A family" ;; esac\\n' > "$STUDIO_BIN/fc-list"; chmod +x "$STUDIO_BIN/fc-list" ;;
esac`,
};

async function prepare(t, { node = 'v9.9.9', tar = '0' } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-prepare-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  for (const folder of ['bin', 'scripts', '.github/workflows', 'browser/node_modules/@playwright/test']) await fs.mkdir(path.join(root, folder), { recursive: true });
  await fs.copyFile(script, path.join(root, 'scripts/prepare-local-machine.sh'));
  await fs.writeFile(path.join(root, '.github/workflows/a.yml'), '          node-version: 9.9.9\n');
  await fs.writeFile(path.join(root, 'browser/node_modules/@playwright/test/cli.js'), '');
  for (const tool of TOOLS) await fs.symlink(execFileSync('bash', ['-c', `type -P ${tool}`], { encoding: 'utf8' }).trim(), path.join(bin, tool));
  for (const [name, body] of Object.entries(STUBS)) await fs.writeFile(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const log = path.join(root, 'log'), hidden = path.join(root, 'hidden.conf');
  await fs.writeFile(log, '');
  const run = spawnSync(path.join(bin, 'bash'), [path.join(root, 'scripts/prepare-local-machine.sh')], { encoding: 'utf8', env: { PATH: bin, HOME: root, TMPDIR: root, STUDIO_BIN: bin, STUDIO_LOG: log, STUDIO_HIDDEN: hidden, STUDIO_NODE: node, STUDIO_TAR: tar } });
  return { status: run.status, output: run.stdout + run.stderr, asked: (await fs.readFile(log, 'utf8')).trim().split('\n'), hidden: await fs.readFile(hidden, 'utf8').catch(() => null) };
}

test('a machine without fontconfig gets it, and its other fonts are hidden with their names written as XML', async t => {
  const result = await prepare(t);
  assert.equal(result.status, 0, result.output);
  assert.match(result.asked.join('\n'), /apt-get install .*\bfontconfig\b/);
  assert.match(result.hidden, /<glob>\/fonts\/A &amp; B &lt;1>\.ttf<\/glob>/);
});

test('a Node download that stops while it is unpacked is not taken for a whole one later', async t => {
  const target = '/opt/node-v9.9.9-linux-x64';
  const stopped = await prepare(t, { node: 'v1.0.0', tar: '2' });
  assert.equal(stopped.status, 2, stopped.output);
  assert.ok(stopped.asked.some(line => line.startsWith('tar ')), stopped.asked.join('\n'));
  assert.ok(!stopped.asked.some(line => line.split(' ').includes(target) && !line.startsWith('rm ')), stopped.asked.join('\n'));
  const whole = await prepare(t, { node: 'v1.0.0' });
  assert.ok(whole.asked.some(line => line.startsWith('mv ') && line.endsWith(` ${target}`)), whole.asked.join('\n'));
});
