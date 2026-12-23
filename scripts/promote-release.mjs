#!/usr/bin/env node
// Official release publisher. Requires authenticated approval in the manual workflow.
// Never builds, changes visibility, replaces an asset, or overwrites a version tag.
// After publication it moves only the `latest` image tag and fast-forwards main
// (GS-006): main always holds the latest accepted stable release.
// GitHub refuses the workflow token any tag or branch move that changes
// .github/workflows (HTTP 403, observed 16 Dec 2026), and that token cannot be
// granted the workflows permission. The version tag, the release (whose
// endpoints GitHub also lists under Workflows) and main are therefore written
// with the owner's release credential (STUDIO_RELEASE_REF_TOKEN).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { materializeRelease, previousSameDayVersion, bundleImageLine } from './release-manifest.mjs';
import { IMAGE_REPOSITORIES, CANDIDATE_FILES, TEMPLATE_FILES, sha256, matchCandidateToRelease, validateQualificationReport } from './candidate-manifest.mjs';
import { verifyPublicCandidate } from './candidate-pipeline.mjs';
import { RELEASE_REPOSITORY, RELEASE_OWNER, RELEASE_BRANCH, verifyTrustedApproval, verifyQualifiedCandidateRun, githubApi, boundedResponse } from './release-guard.mjs';
import { publicRegistry } from './ghcr-read.mjs';

// Docker never needs the release credential; it is not passed on.
export const dockerEnvironment = (environment = process.env) => Object.fromEntries(Object.entries(environment).filter(([name]) => name !== 'STUDIO_RELEASE_REF_TOKEN'));

async function runDocker(args, input) {
  await new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'ignore', 'pipe'], env: dockerEnvironment() });
    child.stderr.resume();
    child.on('error', () => reject(new Error('Docker publication command could not start.')));
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`Docker publication command failed (${code}); inspect the runner without retrying publication blindly.`)));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function regularFile(filename) {
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.size > 512 * 1024 * 1024) throw new Error('Release inputs must be bounded regular files.');
  return fs.readFile(filename);
}

export const QUALIFIED_BUNDLE_FILES = Object.freeze(['candidate-manifest.json', ...CANDIDATE_FILES, ...TEMPLATE_FILES]);
export async function loadQualifiedCandidateBundle(directory) {
  return Object.fromEntries(await Promise.all(QUALIFIED_BUNDLE_FILES.map(async name => [name, await regularFile(path.join(directory, name))])));
}

export async function prepareOfficialAssets(candidate, release, candidateDirectory, acceptedSource, outputDirectory) {
  matchCandidateToRelease(candidate, release);
  const files = {};
  for (const name of CANDIDATE_FILES) {
    files[name] = await regularFile(path.join(candidateDirectory, name));
    if (sha256(files[name]) !== candidate.files[name]) throw new Error(`Accepted candidate bytes changed: ${name}`);
  }
  validateQualificationReport(JSON.parse(files['verification.json'].toString('utf8')), candidate);
  for (const [name, expected] of Object.entries(candidate.templates)) if (sha256(await regularFile(path.join(acceptedSource, name))) !== expected) throw new Error('Accepted deployment-template source changed.');
  await materializeRelease(release, outputDirectory, acceptedSource);
  for (const [name, bytes] of Object.entries(files)) await fs.writeFile(path.join(outputDirectory, name), bytes, { flag: 'wx' });
  await fs.writeFile(path.join(outputDirectory, 'candidate-manifest.json'), JSON.stringify(candidate, null, 2) + '\n', { flag: 'wx' });
  const assets = {};
  for (const name of (await fs.readdir(outputDirectory)).sort()) assets[name] = await regularFile(path.join(outputDirectory, name));
  assets.SHA256SUMS = Buffer.from(Object.entries(assets).map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`).join(''));
  await fs.writeFile(path.join(outputDirectory, 'SHA256SUMS'), assets.SHA256SUMS, { flag: 'wx' });
  return assets;
}

export async function promoteRelease(candidate, release, assets, {
  environment = process.env, request, registry, docker = runDocker, upload,
  now, fetcher = fetch, templateSources, qualifiedBundle, refRequest,
} = {}) {
  // The guard performs all its own authenticated reads; no guard receipt input is trusted.
  const api = request || githubApi(environment.GITHUB_TOKEN, fetcher);
  const authorization = await verifyTrustedApproval(candidate, release, { environment, request: api, now: now || new Date() });
  if (!environment.GITHUB_TOKEN) throw new Error('The approved workflow token is required.');
  if (!refRequest && !environment.STUDIO_RELEASE_REF_TOKEN) throw new Error('The release credential is missing: set STUDIO_RELEASE_APP_CLIENT_ID and STUDIO_RELEASE_APP_PRIVATE_KEY, or STUDIO_RELEASE_TOKEN, in the official-release environment (docs/RELEASES.md). Nothing was published.');
  const refApi = refRequest || githubApi(environment.STUDIO_RELEASE_REF_TOKEN, fetcher);
  const expectedAssetNames = ['candidate-manifest.json', 'release-manifest.json', 'portainer-compose.yml', 'portainer-swarm.yml', 'portainer.env.example', ...CANDIDATE_FILES, 'SHA256SUMS'].sort();
  if (!assets || Object.keys(assets).sort().join(',') !== expectedAssetNames.join(',') || Object.values(assets).some(bytes => !Buffer.isBuffer(bytes))) throw new Error('Publish only the complete, prepared official asset allowlist.');
  // The reviewed workflow downloads this exact named artifact from the successful
  // candidate run using a pinned action with digest-mismatch=error. A matching run
  // alone is insufficient: its immutable bundle must contain these accepted bytes.
  if (!qualifiedBundle || Object.keys(qualifiedBundle).sort().join(',') !== [...QUALIFIED_BUNDLE_FILES].sort().join(',') || QUALIFIED_BUNDLE_FILES.some(name => !Buffer.isBuffer(qualifiedBundle[name]) || !qualifiedBundle[name].equals(assets[name]))) throw new Error('Accepted manifests, evidence, source and deployment templates must match the immutable bundle downloaded from the exact candidate run.');
  if (!isDeepStrictEqual(JSON.parse(assets['candidate-manifest.json']), candidate) || !isDeepStrictEqual(JSON.parse(assets['release-manifest.json']), release)) throw new Error('Prepared manifest assets do not identify this promotion.');
  for (const name of CANDIDATE_FILES) if (sha256(assets[name]) !== candidate.files[name]) throw new Error('Prepared corresponding-source or evidence bytes changed.');
  const report = JSON.parse(assets['verification.json'].toString('utf8'));
  validateQualificationReport(report, candidate);
  const qualification = await verifyQualifiedCandidateRun(report, candidate, { environment, request: api });
  for (const [name, expectedHash] of Object.entries(candidate.templates)) {
    const source = templateSources?.[name];
    if (!Buffer.isBuffer(source) || sha256(source) !== expectedHash) throw new Error('Promotion must recheck the exact accepted template source.');
    let rendered = source.toString('utf8');
    for (const [variable, image] of [['STUDIO_IMAGE', 'studio']]) {
      const pattern = new RegExp(`\\$\\{${variable}:\\?[^}]+\\}`, 'g');
      if ([...rendered.matchAll(pattern)].length !== 1) throw new Error('Accepted template image substitution is ambiguous.');
      rendered = rendered.replace(pattern, () => bundleImageLine(candidate.images[image].reference));
    }
    if (!assets[name].equals(Buffer.from(rendered))) throw new Error('Prepared Portainer asset differs from the accepted template and application image.');
  }
  const sums = expectedAssetNames.filter(name => name !== 'SHA256SUMS').map(name => `${sha256(assets[name])}  ${name}\n`).join('');
  if (assets.SHA256SUMS.toString('utf8') !== sums) throw new Error('The official asset checksum list differs from the prepared bytes.');
  const readers = Object.fromEntries(Object.keys(IMAGE_REPOSITORIES).map(name => [name, registry ? registry(name) : publicRegistry(name, fetcher)]));
  // Recheck complete public deployability even if the original delivery receipt
  // predates a package visibility change. Metadata alone cannot prove that its
  // runtime layers are readable; use the same streamed verifier as delivery.
  const publicAccess = await verifyPublicCandidate(candidate, { registry: name => readers[name] });
  if (publicAccess.anonymousAccess !== 'passed') throw new Error('The accepted application image and every runtime layer must be publicly readable before official publication.');
  // All preconditions, including anonymous readback, precede the first write.
  for (const [name, repository] of Object.entries(IMAGE_REPOSITORIES)) {
    const read = readers[name];
    if (await read('manifests', release.version, { absent: true }) !== null) throw new Error(`The official image tag already exists in ${repository}.`);
  }
  if (await api(`/git/ref/tags/${release.version}`, { absent: true }) !== null || await api(`/releases/tags/${release.version}`, { absent: true }) !== null) throw new Error('The official Git tag or release already exists.');
  // GS-007: YYYY.MM.DD.N follows the previous official release of the same UTC day.
  const previous = previousSameDayVersion(release.version);
  if (previous !== null && await api(`/git/ref/tags/${previous}`, { absent: true }) === null) throw new Error(`Release ${release.version} needs ${previous} published first; same-day numbers have no gaps.`);
  // Main may only fast-forward to the accepted source. Prove it before the first write.
  const mainRef = await api(`/git/ref/heads/${RELEASE_BRANCH}`, { absent: true });
  const mainSha = mainRef?.object?.sha;
  if (mainRef !== null && (mainRef.object?.type !== 'commit' || !/^[a-f0-9]{40}$/.test(mainSha || ''))) throw new Error('Cannot verify the current main commit.');
  if (mainRef !== null && mainSha !== candidate.sourceCommit) {
    const comparison = await api(`/compare/${mainSha}...${candidate.sourceCommit}`);
    if (comparison.status !== 'ahead') throw new Error('main has commits that are not in the accepted source; it can only fast-forward to a new release. Nothing was published.');
  }
  // Check the source tree through GitHub, not a hand-written sourceCommit field alone.
  const acceptedCommit = await api(`/git/commits/${candidate.sourceCommit}`);
  if (acceptedCommit.sha !== candidate.sourceCommit || acceptedCommit.tree?.sha !== candidate.sourceTree) throw new Error('GitHub source commit/tree differs from the accepted candidate.');
  // The release credential must reach this repository and see the same main before the first write.
  let credentialRepository, credentialMain;
  try {
    credentialRepository = await refApi('');
    credentialMain = await refApi(`/git/ref/heads/${RELEASE_BRANCH}`, { absent: true });
  } catch (error) { throw new Error(`The release credential cannot read this repository; renew or correct it (docs/RELEASES.md). Nothing was published. (${error.message})`); }
  if (credentialRepository?.full_name !== RELEASE_REPOSITORY || (credentialMain?.object?.sha ?? null) !== (mainSha ?? null)) throw new Error('The release credential does not reach this repository or sees a different main. Nothing was published.');
  // GitHub refused the workflow token (no Workflows write) an unreferenced tree
  // holding a workflow path; GitHub's permission list does not document this, so
  // it is an early check, not the only one. The tree is never referenced.
  // Without it, a missing permission still shows first at the tag, before the
  // release is published.
  let workflowCheck;
  try {
    workflowCheck = await refApi('/git/trees', { method: 'POST', body: { tree: [{ path: '.github/workflows/release-credential-check.yml', mode: '100644', type: 'blob', content: 'name: Release credential check\n' }] } });
  } catch (error) { throw new Error(`The release credential cannot write workflow files; it needs Contents and Workflows write (docs/RELEASES.md). Nothing was published. (${error.message})`); }
  if (!/^[a-f0-9]{40}$/.test(workflowCheck?.sha || '')) throw new Error('The release credential check returned no tree. Nothing was published.');

  // Creating the new ref is an atomic reservation. A partial failure is left for
  // explicit operator recovery; this code never deletes or overwrites anything.
  const createdRef = await refApi('/git/refs', { method: 'POST', body: { ref: `refs/tags/${release.version}`, sha: candidate.sourceCommit } });
  if (createdRef.object?.sha !== candidate.sourceCommit || createdRef.ref !== `refs/tags/${release.version}`) throw new Error('Created tag readback differs from the accepted source.');
  await docker(['login', 'ghcr.io', '--username', RELEASE_OWNER, '--password-stdin'], environment.GITHUB_TOKEN + '\n');
  for (const [name, repository] of Object.entries(IMAGE_REPOSITORIES)) {
    // One existing index input, without annotations/platform filtering, is a carbon copy.
    await docker(['buildx', 'imagetools', 'create', '--tag', `${repository}:${release.version}`, candidate.images[name].reference]);
    const published = await readers[name]('manifests', release.version);
    if (`${repository}@sha256:${sha256(published)}` !== candidate.images[name].reference) throw new Error('Promoted image bytes differ; stop and inspect the partial publication.');
  }
  const guides = `https://github.com/${RELEASE_REPOSITORY}/blob/${release.version}/docs`;
  const draft = await refApi('/releases', { method: 'POST', body: {
    tag_name: release.version, target_commitish: candidate.sourceCommit, name: release.version, draft: true, prerelease: false,
    body: `Owner-approved Homepage Studio ${release.version}\n\nSource: ${candidate.sourceCommit}\nCandidate artifact set: ${candidate.artifactSetSha256}\nRelease artifact set: ${authorization.releaseArtifactSetSha256}\n\nThe application image digest and corresponding source are preserved from the accepted candidate.\n\nTo install, follow [the Docker Swarm guide](${guides}/DEPLOY.md) or [the Docker Compose guide](${guides}/DEPLOY-COMPOSE.md).\n\nTo update, change the image digest on your stack's \`image:\` line to the one in this release's template and deploy. If you follow \`latest\`, deploy again with the image pulled fresh. Your data stays: when its stored format has changed, the first start saves a backup, then converts it. [Updating Homepage Studio](${guides}/UPGRADING.md) has the steps, and how to go back.\n`,
  } });
  if (!Number.isSafeInteger(draft.id) || draft.draft !== true || draft.tag_name !== release.version) throw new Error('Draft release creation did not return the expected identity.');
  const uploadAsset = upload || (async (name, bytes) => {
    const response = await fetcher(`https://uploads.github.com/repos/${RELEASE_REPOSITORY}/releases/${draft.id}/assets?name=${encodeURIComponent(name)}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000),
      headers: { authorization: `Bearer ${environment.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10', 'content-type': 'application/octet-stream', 'content-length': String(bytes.length) }, body: bytes,
    });
    if (!response.ok) throw new Error(`Release asset upload failed (${response.status}); keep the release draft for explicit recovery.`);
    return JSON.parse((await boundedResponse(response)).toString('utf8'));
  });
  for (const name of expectedAssetNames) {
    const asset = await uploadAsset(name, assets[name], draft.id);
    if (asset.name !== name || asset.state !== 'uploaded' || asset.size !== assets[name].length || asset.digest !== `sha256:${sha256(assets[name])}`) throw new Error('Uploaded asset identity differs; the release remains a draft.');
  }
  // A slow upload may cross the Chicago date boundary. Recheck live approval,
  // publication date and the reserved source ref before making the draft public.
  await verifyTrustedApproval(candidate, release, { environment, request: api, now: now || new Date() });
  const reservedRef = await api(`/git/ref/tags/${release.version}`);
  if (reservedRef.object?.sha !== candidate.sourceCommit) throw new Error('Reserved tag changed before publication; leave the release draft.');
  const published = await refApi(`/releases/${draft.id}`, { method: 'PATCH', body: { draft: false, make_latest: 'true' } });
  // GitHub ignores target_commitish when the tag already exists. The actual Git
  // ref, checked before and after publication, is the authoritative source binding.
  if (published.draft !== false || published.tag_name !== release.version) throw new Error('Published release readback differs from the approved date tag.');
  const finalAssets = await api(`/releases/${draft.id}/assets?per_page=100`);
  if (!Array.isArray(finalAssets) || finalAssets.length !== expectedAssetNames.length || expectedAssetNames.some(name => finalAssets.filter(asset => asset.name === name && asset.digest === `sha256:${sha256(assets[name])}` && asset.size === assets[name].length).length !== 1)) throw new Error('Published asset readback differs from the approved artifact set.');
  const finalRef = await api(`/git/ref/tags/${release.version}`);
  if (finalRef.object?.sha !== candidate.sourceCommit) throw new Error('Final tag readback differs from the accepted source.');
  // The release is complete and verified. Point the stable channels at it (GS-006/GS-007).
  for (const [name, repository] of Object.entries(IMAGE_REPOSITORIES)) {
    let latest;
    try {
      await docker(['buildx', 'imagetools', 'create', '--tag', `${repository}:latest`, candidate.images[name].reference]);
      latest = await readers[name]('manifests', 'latest');
    } catch (error) {
      throw new Error(`Release ${release.version} is published and verified, but the latest image tag of ${repository} was not moved or could not be read back, and main was not moved. Point latest at ${candidate.images[name].reference}, then fast-forward main to tag ${release.version}, as an owner (docs/RELEASES.md, If moving latest or main fails); this version cannot be promoted again. (${error.message})`);
    }
    if (`${repository}@sha256:${sha256(latest)}` !== candidate.images[name].reference) throw new Error(`Release ${release.version} is published, but the latest image tag readback differs; inspect before retrying.`);
  }
  const branchFailure = `Release ${release.version} is published and verified, but main was not moved. Fast-forward main to tag ${release.version} as an owner (docs/RELEASES.md, If moving latest or main fails); this version cannot be promoted again.`;
  let mainResult;
  try {
    mainResult = mainRef === null
      ? await refApi('/git/refs', { method: 'POST', body: { ref: `refs/heads/${RELEASE_BRANCH}`, sha: candidate.sourceCommit } })
      : mainSha === candidate.sourceCommit ? mainRef
        : await refApi(`/git/refs/heads/${RELEASE_BRANCH}`, { method: 'PATCH', body: { sha: candidate.sourceCommit, force: false } });
  } catch (error) { throw new Error(`${branchFailure} (${error.message})`); }
  if (mainResult?.object?.sha !== candidate.sourceCommit) throw new Error(branchFailure);
  return { ...authorization, mainBranch: candidate.sourceCommit, candidateRunId: qualification.runId, releaseId: draft.id, releaseUrl: `https://github.com/${RELEASE_REPOSITORY}/releases/tag/${release.version}`, githubImmutable: published.immutable === true, images: Object.fromEntries(Object.entries(candidate.images).map(([name, value]) => [name, value.reference])) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [candidateFile, releaseFile, candidateDirectory, acceptedSource, outputDirectory, ...extra] = process.argv.slice(2);
    if (!outputDirectory || extra.length) throw new Error('Usage: node scripts/promote-release.mjs <candidate-manifest.json> <release-manifest.json> <candidate-input-directory> <accepted-source-directory> <new-release-output-directory>');
    const candidate = JSON.parse(await regularFile(candidateFile));
    const release = JSON.parse(await regularFile(releaseFile));
    // A direct CLI invocation outside the approved workflow fails before even materializing assets.
    await verifyTrustedApproval(candidate, release);
    const qualifiedBundle = await loadQualifiedCandidateBundle(candidateDirectory);
    const assets = await prepareOfficialAssets(candidate, release, candidateDirectory, acceptedSource, outputDirectory);
    const templateSources = Object.fromEntries(await Promise.all(Object.keys(candidate.templates).map(async name => [name, await regularFile(path.join(acceptedSource, name))])));
    console.log(JSON.stringify(await promoteRelease(candidate, release, assets, { templateSources, qualifiedBundle })));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
