#!/usr/bin/env node
// Local artifact consistency, never authorization or publication.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPSTREAM_COMMIT } from './healthcheck.mjs';
import { validateReleaseManifest, bundleEnvExample, bundleImageLine } from './release-manifest.mjs';

export const IMAGE_REPOSITORIES = Object.freeze({
  studio: 'ghcr.io/theuncleben/homepage-studio',
});
export const PLATFORMS = Object.freeze(['linux/amd64', 'linux/arm64']);
export const CANDIDATE_FILES = Object.freeze(['studio-source.tar.gz', 'verification.json']);
export const TEMPLATE_FILES = Object.freeze(['portainer-compose.yml', 'portainer-swarm.yml']);
export const QUALIFICATION_CHECKS = Object.freeze(['controller', 'packaging', 'native', 'dependencies', 'browser', 'desktopFirefox', 'desktopWebKit', 'hiddenDocument', 'compose', 'swarm', 'portainerCompose', 'portainerSwarm']);
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
export const isCommit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => object(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const digest = value => typeof value === 'string' && value.startsWith('sha256:') && isHash(value.slice(7));
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

export function candidateFingerprint(manifest) {
  const { artifactSetSha256, ...content } = manifest;
  return sha256(JSON.stringify(canonical(content)));
}

export function validateCandidateManifest(manifest) {
  if (!exactKeys(manifest, ['schemaVersion', 'status', 'sourceCommit', 'sourceTree', 'upstreamCommit', 'images', 'verification', 'files', 'templates', 'artifactSetSha256']) || manifest.schemaVersion !== 1 || manifest.status !== 'engineering-qualified') throw new Error('Expected an engineering-qualified candidate, without official approval or a date version.');
  if (!isCommit(manifest.sourceCommit) || !isCommit(manifest.sourceTree)) throw new Error('A candidate requires the actual full build commit and source tree.');
  if (manifest.upstreamCommit !== UPSTREAM_COMMIT) throw new Error('Candidate upstream pin does not match this build definition.');
  if (!exactKeys(manifest.images, Object.keys(IMAGE_REPOSITORIES))) throw new Error('A candidate contains only the complete application image.');
  for (const [name, repository] of Object.entries(IMAGE_REPOSITORIES)) {
    const image = manifest.images[name];
    const prefix = `${repository}@sha256:`;
    if (!exactKeys(image, ['reference', 'buildRevision', 'platforms', 'manifests']) || typeof image.reference !== 'string' || !image.reference.startsWith(prefix) || !isHash(image.reference.slice(prefix.length))) throw new Error('Candidate images require the expected repository and exact index digest.');
    if (image.buildRevision !== manifest.sourceCommit) throw new Error('Each image must identify the actual candidate build commit.');
    if (!Array.isArray(image.platforms) || [...image.platforms].sort().join(',') !== PLATFORMS.join(',') || !exactKeys(image.manifests, PLATFORMS)) throw new Error('Both architectures must be present exactly once in each image.');
    for (const platform of PLATFORMS) {
      const child = image.manifests[platform];
      if (!exactKeys(child, ['digest', 'configDigest']) || !digest(child.digest) || !digest(child.configDigest)) throw new Error('Each architecture needs its immutable manifest and tested image configuration digest.');
    }
  }
  if (!exactKeys(manifest.verification, ['automated', 'human', 'reportSha256']) || manifest.verification.automated !== 'passed' || manifest.verification.human !== 'pending' || !isHash(manifest.verification.reportSha256)) throw new Error('Candidates require engineering evidence and must leave human acceptance pending.');
  if (!exactKeys(manifest.files, CANDIDATE_FILES) || CANDIDATE_FILES.some(name => !isHash(manifest.files[name])) || manifest.files['verification.json'] !== manifest.verification.reportSha256) throw new Error('Candidate evidence and the corresponding-source archive require exact hashes.');
  if (!exactKeys(manifest.templates, TEMPLATE_FILES) || TEMPLATE_FILES.some(name => !isHash(manifest.templates[name]))) throw new Error('Candidate deployment template inputs must be bound by hash.');
  const fingerprint = candidateFingerprint(manifest);
  if (manifest.artifactSetSha256 !== fingerprint) throw new Error('Candidate fingerprint does not match its exact artifact set.');
  return { sourceCommit: manifest.sourceCommit, artifactSetSha256: fingerprint };
}

export function validateQualificationReport(report, manifest) {
  validateCandidateManifest(manifest);
  if (!object(report) || report.schemaVersion !== 1 || report.sourceCommit !== manifest.sourceCommit || report.sourceTree !== manifest.sourceTree || report.upstreamCommit !== manifest.upstreamCommit || !exactKeys(report.targets, PLATFORMS)) throw new Error('Qualification evidence must identify the actual candidate source and both native architecture targets.');
  if (!exactKeys(report.workflowRun, ['repository', 'runId', 'attempt']) || report.workflowRun.repository !== 'TheUncleBen/Homepage-Studio' || !/^[1-9][0-9]*$/.test(report.workflowRun.runId || '') || typeof report.workflowRun.runId !== 'string' || report.workflowRun.attempt !== 1) throw new Error('Qualification evidence must bind the exact candidate workflow run and first attempt.');
  for (const platform of PLATFORMS) {
    const target = report.targets[platform];
    if (!object(target) || target.runnerPlatform !== platform || !exactKeys(target.images, Object.keys(IMAGE_REPOSITORIES)) || !exactKeys(target.checks, QUALIFICATION_CHECKS) || QUALIFICATION_CHECKS.some(name => target.checks[name] !== 'passed')) throw new Error('Every required engineering check must pass on each advertised native architecture.');
    for (const name of Object.keys(IMAGE_REPOSITORIES)) {
      if (target.images[name] !== manifest.images[name].manifests[platform].configDigest) throw new Error('The tested local image configuration must equal the published architecture configuration.');
    }
  }
}

export function matchCandidateToRelease(candidate, release) {
  validateCandidateManifest(candidate);
  validateReleaseManifest(release);
  if (release.sourceCommit !== candidate.sourceCommit || release.upstreamCommit !== candidate.upstreamCommit || release.verification.reportSha256 !== candidate.verification.reportSha256) throw new Error('Official approval must retain the candidate source and engineering evidence.');
  for (const name of Object.keys(IMAGE_REPOSITORIES)) {
    const before = candidate.images[name];
    const after = release.images[name];
    if (before.reference !== after.reference || before.buildRevision !== after.buildRevision || [...after.platforms].sort().join(',') !== [...before.platforms].sort().join(',')) throw new Error('Official promotion must preserve the candidate image index digest and build identities.');
  }
}

async function readRegular(filename, maximum = 512 * 1024 * 1024) {
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.size > maximum) throw new Error('Candidate inputs must be bounded regular files, not links.');
  const bytes = await fs.readFile(filename);
  if (bytes.length > maximum) throw new Error('Candidate input exceeds its size limit.');
  return bytes;
}

export async function materializeCandidate(manifest, inputDirectory, sourceRoot, outputDirectory) {
  const result = validateCandidateManifest(manifest);
  const files = new Map();
  for (const name of CANDIDATE_FILES) {
    const bytes = await readRegular(path.join(inputDirectory, name));
    if (sha256(bytes) !== manifest.files[name]) throw new Error(`Candidate input hash differs: ${name}`);
    files.set(name, bytes);
  }
  validateQualificationReport(JSON.parse(files.get('verification.json').toString('utf8')), manifest);
  for (const name of TEMPLATE_FILES) {
    const bytes = await readRegular(path.join(sourceRoot, name), 1024 * 1024);
    if (sha256(bytes) !== manifest.templates[name]) throw new Error(`Deployment template input hash differs: ${name}`);
    let contents = bytes.toString('utf8');
    for (const [variable, image] of [['STUDIO_IMAGE', 'studio']]) {
      const expression = new RegExp(`\\$\\{${variable}:\\?[^}]+\\}`, 'g');
      if ([...contents.matchAll(expression)].length !== 1) throw new Error('Each deployment template needs exactly one substitution for each image.');
      contents = contents.replace(expression, () => bundleImageLine(manifest.images[image].reference));
    }
    files.set(name, Buffer.from(contents));
  }
  files.set('candidate-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  files.set('portainer.env.example', Buffer.from(await bundleEnvExample(sourceRoot)));
  const docs = `https://github.com/TheUncleBen/Homepage-Studio/blob/${manifest.sourceCommit}/docs`;
  files.set('READ-ME-FIRST.txt', Buffer.from(`Homepage Studio human-test candidate

Source: ${manifest.sourceCommit}
Artifact set: ${result.artifactSetSha256}
Human acceptance: pending. No official version is assigned.

Before you deploy, open delivery-receipt.json. If its status is
package-access-pending, the image can't be pulled without signing in yet.

Guides for this build:
  Docker Swarm:    ${docs}/DEPLOY.md
  Docker Compose:  ${docs}/DEPLOY-COMPOSE.md
  Updating:        ${docs}/UPGRADING.md

New deployment
Follow the guide for Swarm or Compose. In short:
1. Create the network Studio shares with your HTTPS reverse proxy
   (homepage-studio, or your own name in STUDIO_NETWORK_NAME).
   Studio is reached only through that proxy.
2. Create the four secrets studio_auth_key, studio_oidc_client_secret,
   studio_smtp_password and studio_admin_password: Docker secrets on Swarm,
   files in one folder with Compose. All four must exist; put the word off in
   the last three for what you don't use. Keep a copy of studio_auth_key.
3. Copy portainer.env.example and set STUDIO_PUBLIC_ORIGIN, the https://
   address people type, and STUDIO_NODE (Swarm) or STUDIO_SECRETS_DIR
   (Compose). No secrets go in this file.
4. Deploy portainer-swarm.yml or portainer-compose.yml with those values.
   The image line already holds this build's exact digest, so leave
   STUDIO_IMAGE unset.

Existing deployment
Update it in place: your dashboards, accounts, values, secrets and network
stay. Follow the updating guide, and first note the image digest you run now.
If the new version has to convert your data, it saves a backup first. To go
back, follow "Going back" in the same guide: the previous image and the backup
that matches it go back together.

Please check
Touch and scrolling on your phone, stacks, the theme and readability on your
displays, widgets with your real services and credentials, and access and
storage on your own host. Record findings against the artifact set above.
`));
  files.set('SHA256SUMS', Buffer.from([...files.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`).join('')));
  const output = path.resolve(outputDirectory);
  await fs.mkdir(path.dirname(output), { recursive: true });
  // Exclusive directory creation prevents concurrent invocations overwriting a bundle.
  await fs.mkdir(output);
  try {
    for (const [name, bytes] of files) await fs.writeFile(path.join(output, name), bytes, { flag: 'wx', mode: 0o644 });
  } catch (error) {
    await fs.rm(output, { recursive: true, force: true });
    throw error;
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, filename, inputDirectory, sourceRoot, outputDirectory, ...extra] = process.argv.slice(2);
    if (extra.length || !filename || !['validate', 'materialize'].includes(command) || (command === 'materialize' && (!inputDirectory || !sourceRoot || !outputDirectory)) || (command === 'validate' && inputDirectory)) throw new Error('Usage: node scripts/candidate-manifest.mjs validate <manifest.json> | materialize <manifest.json> <candidate-inputs> <accepted-source-directory> <new-output-directory>');
    const manifest = JSON.parse(await fs.readFile(filename, 'utf8'));
    console.log(JSON.stringify(command === 'validate' ? validateCandidateManifest(manifest) : await materializeCandidate(manifest, inputDirectory, sourceRoot, outputDirectory)));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
