import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { main } from '../scripts/check-action-pins.mjs';

const pin = 'a'.repeat(40);

async function run(t, workflows, { args = [], fetcher = () => assert.fail('no request expected') } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-action-pins-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(workflows)) await fs.writeFile(path.join(directory, name), text);
  const lines = [];
  const code = await main({ args, directory, fetcher, environment: { GITHUB_TOKEN: 'synthetic-token' }, log: { log: line => lines.push(line), error: line => lines.push(line) } });
  return { code, lines };
}

function github({ tags = {}, advisories = {} }) {
  const requests = [];
  const fetcher = async (target, options) => {
    const url = new URL(target);
    requests.push({ url, options });
    if (url.pathname === '/advisories') return Response.json(advisories[url.searchParams.get('affects')] || []);
    const all = tags[url.pathname.match(/^\/repos\/(.+)\/tags$/)[1]] || [];
    const page = Number(url.searchParams.get('page'));
    return Response.json(all.slice((page - 1) * 100, page * 100).map(([name, sha]) => ({ name, commit: { sha } })));
  };
  return { fetcher, requests };
}

const step = reference => `jobs:\n  one:\n    steps:\n      - uses: ${reference}\n`;
const online = (t, reference, answers) => {
  const { fetcher, requests } = github(answers);
  return run(t, { 'a.yml': step(reference) }, { args: ['--advisories'], fetcher }).then(result => ({ ...result, requests }));
};

test('commit pins and the repository\'s own actions pass without a request', async t => {
  const result = await run(t, { 'a.yml': step(`actions/checkout@${pin}`), 'b.yaml': step(`"example/tools/.github/workflows/x.yml@${pin}"`) + '      - uses: ./.github/actions/own\n' });
  assert.deepEqual(result, { code: 0, lines: ['2 outside actions are pinned to a full commit.'] });
});

for (const reference of ['actions/checkout@v4', 'actions/checkout@main', 'actions/checkout', `actions/checkout@${'a'.repeat(39)}`, `actions/checkout@${'a'.repeat(41)}`, 'docker://alpine:3']) {
  test(`${reference.slice(0, 40)} (${reference.length} characters) is refused and named`, async t => {
    for (const text of [step(reference), step(`'${reference}'`), `jobs: { one: { steps: [{ uses: ${reference} }] } }\n`]) {
      const result = await run(t, { 'fine.yml': step(`actions/checkout@${pin}`), 'loose.yml': text }, { args: ['--advisories'] });
      assert.deepEqual(result, { code: 1, lines: [`${reference} (loose.yml) is not pinned to a full 40-character commit.`] });
    }
  });
}

test('a pinned release without an advisory passes, with the token sent only to GitHub', async t => {
  const others = Array.from({ length: 130 }, (_, index) => [`v1.0.${index}`, 'b'.repeat(40)]);
  const result = await online(t, `actions/checkout@${pin}`, { tags: { 'actions/checkout': [['v4', pin], ...others, ['v4.2.2', pin]] } });
  assert.deepEqual([result.code, result.lines], [0, ['1 outside actions are pinned to a full commit and have no known advisory.']]);
  assert.deepEqual(result.requests.map(({ url }) => url.pathname), ['/repos/actions/checkout/tags', '/repos/actions/checkout/tags', '/advisories']);
  const query = result.requests.at(-1).url.searchParams;
  assert.equal(query.get('ecosystem'), 'actions');
  assert.equal(query.get('affects'), 'actions/checkout@4.2.2');
  for (const { url, options } of result.requests) {
    assert.equal(url.origin, 'https://api.github.com');
    assert.equal(options.headers.authorization, 'Bearer synthetic-token');
  }
});

test('an affected version fails with the action and the advisory; a withdrawn advisory does not', async t => {
  const answers = withdrawn_at => ({
    tags: { 'example/changed': [['v45.0.7', pin]] },
    advisories: { 'example/changed@45.0.7,example/changed/sub@45.0.7': [{ ghsa_id: 'GHSA-aaaa-bbbb-cccc', summary: 'Leaks secrets', withdrawn_at }] },
  });
  const affected = await online(t, `example/changed/sub@${pin}`, answers(null));
  assert.deepEqual([affected.code, affected.lines], [1, [`example/changed/sub@${pin} (45.0.7) is affected by GHSA-aaaa-bbbb-cccc: Leaks secrets`]]);
  assert.equal((await online(t, `example/changed/sub@${pin}`, answers('2026-01-01T00:00:00Z'))).code, 0);
});

test('a commit that no release tag points at fails', async t => {
  const result = await online(t, `actions/checkout@${pin}`, { tags: { 'actions/checkout': [['v4', pin], ['v4.2.2', 'b'.repeat(40)]] } });
  assert.deepEqual([result.code, result.lines], [1, [`actions/checkout@${pin} matches no release tag, so its version cannot be checked.`]]);
});

test('a request that fails is named, with what to do about a stopped promotion', async t => {
  const route = '/repos/actions/checkout/tags?per_page=100&page=1';
  const broken = new Response(new ReadableStream({ pull(controller) { controller.error(new Error('synthetic cut-off')); } }));
  for (const [fetcher, problem] of [
    [async () => { throw new TypeError('fetch failed'); }, `The request to GitHub for ${route} failed: fetch failed.`],
    [async () => broken, `The request to GitHub for ${route} failed: synthetic cut-off.`],
    [async () => new Response('{}', { status: 503 }), `GitHub answered 503 for ${route}.`],
    [async () => Response.json({ message: 'no' }), `GitHub sent an unexpected answer for ${route}.`],
  ]) {
    const error = await run(t, { 'a.yml': step(`actions/checkout@${pin}`) }, { args: ['--advisories'], fetcher }).then(() => assert.fail('passed'), reason => reason);
    assert.equal(error.message, `${problem} If this stopped a promotion, start the workflow again with the same inputs: a re-run skips its jobs.`);
  }
});

test('a refused or unexpected GitHub answer fails instead of passing', async t => {
  for (const answer of [() => new Response('{}', { status: 403 }), () => Response.json({ message: 'no' })]) {
    await assert.rejects(run(t, { 'a.yml': step(`actions/checkout@${pin}`) }, { args: ['--advisories'], fetcher: async () => answer() }), /GitHub (?:answered 403|sent an unexpected answer)/);
  }
  await assert.rejects(run(t, {}, { args: ['--online'] }), /Usage/);
});
