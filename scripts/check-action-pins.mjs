import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAG_PAGES = 50;
const START_AGAIN = 'If this stopped a promotion, start the workflow again with the same inputs: a re-run skips its jobs.';

export async function outsideActions(directory = path.join(repositoryRoot, '.github/workflows')) {
  const actions = new Map();
  for (const name of (await fs.readdir(directory)).filter(file => /\.ya?ml$/.test(file)).sort()) {
    const text = await fs.readFile(path.join(directory, name), 'utf8');
    for (const [, reference] of text.matchAll(/(?:^|[\s{,])["']?uses["']?\s*:\s*["']?([^\s"',}]+)/g)) {
      if (reference.startsWith('./')) continue;
      actions.set(reference, new Set([...(actions.get(reference) || []), name]));
    }
  }
  return [...actions].map(([reference, files]) => ({ reference, files: [...files] }));
}

export function unpinnedActions(actions) {
  return actions.filter(({ reference }) => !/^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[a-f0-9]{40}$/.test(reference))
    .map(({ reference, files }) => `${reference} (${files.join(', ')}) is not pinned to a full 40-character commit.`);
}

export async function actionAdvisories(actions, { token, fetcher = fetch } = {}) {
  const api = async route => {
    let response;
    let value;
    try {
      response = await fetcher(`https://api.github.com${route}`, {
        redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
      if (response.ok) value = await response.json();
    } catch (error) {
      throw new Error(`The request to GitHub for ${route} failed: ${error.message.replace(/\.$/, '')}. ${START_AGAIN}`);
    }
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${route}. ${START_AGAIN}`);
    if (!Array.isArray(value)) throw new Error(`GitHub sent an unexpected answer for ${route}. ${START_AGAIN}`);
    return value;
  };
  const versionsAt = async (repository, commit) => {
    const versions = [];
    for (let page = 1; ; page += 1) {
      if (page > TAG_PAGES) throw new Error(`${repository} has too many tags to search.`);
      const tags = await api(`/repos/${repository}/tags?per_page=100&page=${page}`);
      for (const tag of tags) {
        const version = tag.commit?.sha === commit && tag.name.match(/^v?(\d+\.\d+\.\d+\S*)$/)?.[1];
        if (version) versions.push(version);
      }
      if (tags.length < 100) return versions;
    }
  };
  const problems = [];
  for (const { reference } of actions) {
    const [name, commit] = reference.split('@');
    const repository = name.split('/').slice(0, 2).join('/');
    const versions = await versionsAt(repository, commit);
    if (!versions.length) problems.push(`${reference} matches no release tag, so its version cannot be checked.`);
    for (const version of versions) {
      const affects = [...new Set([repository, name])].map(item => `${item}@${version}`).join(',');
      const advisories = await api(`/advisories?${new URLSearchParams({ ecosystem: 'actions', affects, per_page: '100' })}`);
      for (const advisory of advisories.filter(item => !item.withdrawn_at)) problems.push(`${reference} (${version}) is affected by ${advisory.ghsa_id}: ${advisory.summary}`);
    }
  }
  return problems;
}

export async function main({ args = process.argv.slice(2), environment = process.env, directory, fetcher, log = console } = {}) {
  if (args.some(item => item !== '--advisories')) throw new Error('Usage: check-action-pins.mjs [--advisories]');
  const actions = await outsideActions(directory);
  let problems = unpinnedActions(actions);
  if (!problems.length && args.includes('--advisories')) problems = await actionAdvisories(actions, { token: environment.GITHUB_TOKEN, fetcher });
  for (const problem of problems) log.error(problem);
  if (!problems.length) log.log(`${actions.length} outside actions are pinned to a full commit${args.includes('--advisories') ? ' and have no known advisory' : ''}.`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
}
