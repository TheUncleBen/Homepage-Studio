# Release and artifact policy

Official versions use `YYYY.MM.DD`, the UTC date of the approved publication. A second official release on the same UTC day is `YYYY.MM.DD.1`, the next `YYYY.MM.DD.2`, and so on; promotion refuses a `.N` whose predecessor does not exist yet. Readiness and owner acceptance determine when a version ships. Every version tag is immutable and is never overwritten.

The `main` branch is the release branch: it always holds the newest accepted stable release. Development, candidates and the promotion run live on `implementation/native-dashboard`. That is the default branch until the first official release; after it, the owner makes `main` the default branch (see [Making main the default branch](#making-main-the-default-branch)). The workflows name `implementation/native-dashboard` directly, so they work with either default. Earlier releases stay reachable through their version tags.

The public Git repository contains source and build definitions. OCI images belong in GHCR and are associated with the repository through their source labels. The sole application image is `ghcr.io/theuncleben/homepage-studio`. The repository name alone is not evidence of a published package. GitHub documents image storage, repository linkage, digest pulls and package visibility in its [Container registry guide](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry). A public repository does not automatically make a new GHCR package public.

## Three distinct stages

1. **Source qualification.** Ordinary `implementation/native-dashboard` pushes and pull requests run the full two-architecture validation. A required native source checks job (audit, lint, unit tests, redirect check) gates both architecture image builds, and the complete application image runs in disposable CI. Ordinary source changes create no image publication, official date tags or releases.
2. **A candidate for human testing.** An explicit `[deliver-candidate]` marker in a trusted `implementation/native-dashboard` head commit, or a deliberate manual candidate dispatch, requests retention of the tested images. The complete set includes source commit, both architectures' immutable image identities, deployment assets, corresponding source, verification evidence, rollback instructions and a concise human checklist. Candidate delivery requires no owner-only workflow initiation or candidate environment approval. Images go directly to the project GHCR package with unique source/run tags. There is no moving preview channel.
3. **Owner-approved official promotion.** After human testing and approval identify the exact candidate and official version (`YYYY.MM.DD`, or `YYYY.MM.DD.N` for a later release the same UTC day), apply the version tag to those existing artifacts, publish the reviewed release assets, then point the `latest` image tag and the `main` branch at that release. Do not rebuild the images after approval. The in-image version stays the immutable build/source identity; an external release manifest associates it with the approved date, including when acceptance occurs on a later day.

The active definitions are `.github/workflows/candidate-approved.yml` and `.github/workflows/promote-approved.yml`. [Candidate delivery](CANDIDATES.md) covers complete native qualification, direct GHCR image retention, actual anonymous access and the Portainer handoff. First-use package visibility is a one-time account setting if needed; it does not require approving each build or rebuilding the images. A completed image build is distinct from a verified public handoff.

GitHub lists a manually dispatched workflow only when it exists on the [default branch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow); the run itself uses the branch chosen under **Use workflow from**, which must be `implementation/native-dashboard`. The official promotion operation retains its protected environment and exact owner approval; the engineering candidate operation does not use that environment.

## The offline manifest tool

`release-manifest.example.json` is intentionally unapproved and cannot be materialized. A real manifest records:

- The full accepted source commit and pinned Homepage commit.
- The GHCR application image index digest, its build revision and `linux/amd64` plus `linux/arm64` coverage.
- Hashes of automated verification evidence and the owner's human acceptance record.
- The exact `YYYY.MM.DD` or `YYYY.MM.DD.N` version, owner identity, timezone-qualified approval timestamp, and a fingerprint binding the source, images, version and verification set.

`scripts/release-manifest.mjs` validates that these fields are mutually consistent. It checks that the version's date is the UTC date of the owner's approval, rejects missing approval/testing fields, tags such as `latest`, a missing architecture or changed build/image identity, and refuses to overwrite an existing release-output directory. It can then generate Portainer templates with the application image pinned by digest:

```sh
node scripts/release-manifest.mjs validate path/to/accepted-release-manifest.json
node scripts/release-manifest.mjs materialize path/to/accepted-release-manifest.json release-dist/YYYY.MM.DD
```

This is an offline consistency check. A JSON field saying “owner-approved” is not authenticated authorization, an image digest is not proof it was tested, and a generated template is not a publication. The release operator must verify the actual approval record, image identities, complete test evidence, architecture manifests, corresponding source and license notices before executing a separately authorized promotion. No publishing commands or credentials are present in the manifest tool.

## Controlled official promotion

`.github/workflows/promote-approved.yml` takes the exact candidate manifest, owner-accepted release manifest and original `verification.json` as dispatch data. JSON is passed through environment variables and parsed as data; it is never interpolated into shell commands. The read-only review job prints a statement binding the candidate fingerprint, release fingerprint and official date.

The `official-release` environment must have `TheUncleBen` as a required reviewer with self-review permitted. The owner approves using that exact statement. `scripts/release-guard.mjs` then reads GitHub's actual repository, run, environment and [review history](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run). It verifies the initiating and approving owner, fresh manual run, reviewed `implementation/native-dashboard` workflow, configured reviewer and exact approval comment. Bypassing the environment, supplying a JSON approval field, rerunning an old approval or substituting another candidate does not pass.

The promotion script verifies the public application image index, runtime architecture manifests, configuration digests and source/build labels against the accepted candidate. It then anonymously streams and verifies the SHA-256 and byte count of every unique runtime layer within each image repository, across both architectures, using the same verifier as candidate delivery. This complete public check must pass before any Git tag, image tag or release is written; metadata access or an earlier delivery receipt alone is insufficient. It also verifies source archives, engineering report, Git commit/tree and rendered deployment assets. The report must identify the exact candidate workflow run; a live API read must show that the trusted `implementation/native-dashboard` candidate's first attempt completed successfully for the accepted source and reviewed candidate workflow. A candidate may originate from a requested push or a manual dispatch; its initiating actor need not be the owner. The pinned artifact download action retrieves `candidate-<source-commit>-<run-id>` from that exact run and rejects a download digest mismatch. The accepted candidate manifest, report, the original source archive and both rendered templates must match the downloaded bundle byte for byte. A passing run alone cannot authenticate a replacement hand-written report or different image set. Missing/expired artifacts and mismatches stop promotion. The original source archive is reused without reconstruction, and the application image is not rebuilt.

Only after those checks does it reserve a new Git date tag, copy each existing image index to its unused date tag, create a draft release and upload the complete asset set. A [single existing index source](https://docs.docker.com/reference/cli/docker/buildx/imagetools/create/) is copied without rebuilding, annotations or platform filtering; raw registry readback must retain its exact digest. Every uploaded asset must return the expected size and SHA-256. The script rechecks live approval, the UTC publication date and source tag before publishing the draft, marks it as the latest release, then verifies all assets and the final Git ref. Only then does it copy the same image index to the `latest` tag (readback must match the digest) and fast-forward `main` to the accepted source commit. Before the first write it proves that `main` is absent or an ancestor of the accepted source, so `main` is never forced or moved backwards. The version tag and `main` are written with the release credential (next section); if a branch update still fails, the release stays published and the run fails with the exact step left: fast-forward `main` to the new version tag.

The official asset set is the candidate and release manifests, digest-pinned Compose and Swarm templates, environment example, the complete application corresponding-source archive, original engineering report and `SHA256SUMS`. The application image and both architectures remain one accepted set.

The workflow serializes official publication and rejects existing Git tags, image date tags and release names. It never deletes, replaces or automatically retries a partially published set. A failure after reservation leaves the concrete tag/image/draft state for owner review; it is not an approved reason to overwrite a date. GitHub's optional immutable-release feature can add protection, but this implementation does not invent an administration credential or treat that feature as the authorization gate.

Before the candidate meant for the first official release is built, update the sentences that say no release exists yet (README **Status**, the opening of [VERSIONS.md](VERSIONS.md) and the CHANGELOG), because that candidate's commit becomes the release and `main`.

## The release credential

GitHub refuses the workflow's own token (`GITHUB_TOKEN`) any tag or branch move that changes files under `.github/workflows`. This was tested on 16 Dec 2026 in this repository: with `contents: write`, a fast-forward that added a workflow file was refused with HTTP 403 (`Resource not accessible by integration`), and the same move without a net workflow change succeeded. A new tag at a commit whose workflow files were new was refused the same way. GitHub's token reference lists [Contents and Workflows write](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) for creating and updating references, and the [`permissions` key](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) of a workflow has no `workflows` entry, so the workflow token cannot be given that permission.

Promotion therefore writes the version tag and `main` with a separate release credential, and uses the workflow token for everything else. It stops before the first write if the credential is missing, cannot read this repository, or sees a different `main`. Set one of these up once, in **Settings → Environments → official-release** (environment secrets and variables are only given to the approved promotion job):

1. **A GitHub App.** Create an app under **Settings → Developer settings → GitHub Apps** with repository permissions **Contents: Read and write** and **Workflows: Read and write** (Metadata read-only is added automatically), no webhook, installable only on this account. Install it on `Homepage-Studio` only. Generate a private key. Add the app's **Client ID** as the environment variable `STUDIO_RELEASE_APP_CLIENT_ID` and the whole private key file as the environment secret `STUDIO_RELEASE_APP_PRIVATE_KEY`. Each run creates a one-hour token limited to Contents and Workflows write on this repository, with the [GitHub-owned action](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/making-authenticated-api-requests-with-a-github-app-in-a-github-actions-workflow); the step fails before any write if the app lacks either permission. Nothing expires.
2. **A fine-grained personal access token.** Create it under **Settings → Developer settings → Personal access tokens → Fine-grained tokens**, resource owner `TheUncleBen`, **Only select repositories** → `Homepage-Studio`, repository permissions **Contents: Read and write** and **Workflows: Read and write**. Add it as the environment secret `STUDIO_RELEASE_TOKEN`. When it expires, promotion stops before writing until it is renewed. Promotion can check that it reads this repository, but GitHub offers no read-only way to confirm the Workflows permission, so a token created without it is only found when the tag or `main` is refused.

When the app variable is set, the app is used and the token secret is ignored.

## Making main the default branch

After the first official release exists, change **Settings → General → Default branch** to `main`. Candidate delivery and promotion keep running on `implementation/native-dashboard`; start promotion from **Actions → Promote an exact owner-approved release → Run workflow** with **Use workflow from** set to `implementation/native-dashboard`. Pull requests for development target `implementation/native-dashboard`, not `main`.

## Required promotion checks

Before enabling or executing an official promotion:

- Verify the owner approved this source commit, exact image/asset set and official date. Ensure the test candidate and promoted bytes are identical.
- Confirm the candidate was delivered to the declared project GHCR packages and actual anonymous access was verified for its exact images.
- Confirm both real architecture builds and deployment acceptance results, native browser/device results, recovery/restore checks, and the owner's target-host testing. Unrun gates must remain visible.
- Inspect the actual image indexes and child manifests. Verify their digests, architectures, source labels and native protocol/build identities against the manifest.
- Preserve the complete corresponding source and build scripts, upstream GPL license, original Studio AGPL-3.0-or-later license, prior applicable grants and dependency notices in the release artifact set.
- Confirm the date tag and release do not already exist. Never move an official Git tag, replace an existing release artifact, or reuse a GHCR date tag for new content. Keep installation templates pinned by digest because package tags are not a substitute for immutable content identity.
- Use the manually initiated, owner-reviewed official publication operation with the least required permissions. Record successful registry digests, release assets and approval evidence in the project handoff.

Ordinary validation remains nonpublishing. Explicitly requested engineering candidates may retain tested images without an owner review step. Official date tags and GitHub releases remain restricted to the exact owner-approved promotion operation.
