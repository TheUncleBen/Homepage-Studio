# Release and artifact policy

Official versions use `YYYY.MM.DD`, the UTC date of the approved publication. A second official release on the same UTC day is `YYYY.MM.DD.1`, the next `YYYY.MM.DD.2`, and so on; promotion refuses a `.N` whose predecessor does not exist yet. Readiness and owner acceptance determine when a version ships. Every version tag is immutable and is never overwritten.

The `main` branch is the release branch: it always holds the newest accepted stable release. Development and candidates live on the default branch `implementation/native-dashboard`; promotion refuses to run when the default branch is `main`. Earlier releases stay reachable through their version tags.

The public Git repository contains source and build definitions. OCI images belong in GHCR and are associated with the repository through their source labels. The sole application image is `ghcr.io/theuncleben/homepage-studio`. The repository name alone is not evidence of a published package. GitHub documents image storage, repository linkage, digest pulls and package visibility in its [Container registry guide](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry). A public repository does not automatically make a new GHCR package public.

## Three distinct stages

1. **Source qualification.** Ordinary default-branch pushes and pull requests run the full two-architecture validation. A required native source checks job (audit, lint, unit tests, redirect check) gates both architecture image builds, and the complete application image runs in disposable CI. Ordinary source changes create no image publication, official date tags or releases.
2. **A candidate for human testing.** An explicit `[deliver-candidate]` marker in a trusted default-branch head commit, or a deliberate manual candidate dispatch, requests retention of the tested images. The complete set includes source commit, both architectures' immutable image identities, deployment assets, corresponding source, verification evidence, rollback instructions and a concise human checklist. Candidate delivery requires no owner-only workflow initiation or candidate environment approval. Images go directly to the project GHCR package with unique source/run tags. There is no moving preview channel.
3. **Owner-approved official promotion.** After human testing and approval identify the exact candidate and official version (`YYYY.MM.DD`, or `YYYY.MM.DD.N` for a later release the same UTC day), apply the version tag to those existing artifacts, publish the reviewed release assets, then point the `latest` image tag and the `main` branch at that release. Do not rebuild the images after approval. The in-image version stays the immutable build/source identity; an external release manifest associates it with the approved date, including when acceptance occurs on a later day.

The active definitions are `.github/workflows/candidate-approved.yml` and `.github/workflows/promote-approved.yml`. [Candidate delivery](CANDIDATES.md) covers complete native qualification, direct GHCR image retention, actual anonymous access and the Portainer handoff. First-use package visibility is a one-time account setting if needed; it does not require approving each build or rebuilding the images. A completed image build is distinct from a verified public handoff.

GitHub requires a manually dispatched workflow to exist on the [default branch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow). The official promotion operation retains its protected environment and exact owner approval; the engineering candidate operation does not use that environment.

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

The `official-release` environment must have `TheUncleBen` as a required reviewer with self-review permitted. The owner approves using that exact statement. `scripts/release-guard.mjs` then reads GitHub's actual repository, run, environment and [review history](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run). It verifies the initiating and approving owner, fresh manual run, reviewed default-branch workflow, configured reviewer and exact approval comment. Bypassing the environment, supplying a JSON approval field, rerunning an old approval or substituting another candidate does not pass.

The promotion script verifies the public application image index, runtime architecture manifests, configuration digests and source/build labels against the accepted candidate. It then anonymously streams and verifies the SHA-256 and byte count of every unique runtime layer within each image repository, across both architectures, using the same verifier as candidate delivery. This complete public check must pass before any Git tag, image tag or release is written; metadata access or an earlier delivery receipt alone is insufficient. It also verifies source archives, engineering report, Git commit/tree and rendered deployment assets. The report must identify the exact candidate workflow run; a live API read must show that the trusted default-branch candidate's first attempt completed successfully for the accepted source and reviewed candidate workflow. A candidate may originate from a requested push or a manual dispatch; its initiating actor need not be the owner. The pinned artifact download action retrieves `candidate-<source-commit>-<run-id>` from that exact run and rejects a download digest mismatch. The accepted candidate manifest, report, the original source archive and both rendered templates must match the downloaded bundle byte for byte. A passing run alone cannot authenticate a replacement hand-written report or different image set. Missing/expired artifacts and mismatches stop promotion. The original source archive is reused without reconstruction, and the application image is not rebuilt.

Only after those checks does it reserve a new Git date tag, copy each existing image index to its unused date tag, create a draft release and upload the complete asset set. A [single existing index source](https://docs.docker.com/reference/cli/docker/buildx/imagetools/create/) is copied without rebuilding, annotations or platform filtering; raw registry readback must retain its exact digest. Every uploaded asset must return the expected size and SHA-256. The script rechecks live approval, the UTC publication date and source tag before publishing the draft, marks it as the latest release, then verifies all assets and the final Git ref. Only then does it copy the same image index to the `latest` tag (readback must match the digest) and fast-forward `main` to the accepted source commit. Before the first write it proves that `main` is absent or an ancestor of the accepted source, so `main` is never forced or moved backwards. If GitHub refuses the branch update (for example because the default workflow token may not move a branch whose workflow files changed), the release stays published and the run fails with the exact step left: fast-forward `main` to the new version tag with an owner credential.

The official asset set is the candidate and release manifests, digest-pinned Compose and Swarm templates, environment example, the complete application corresponding-source archive, original engineering report and `SHA256SUMS`. The application image and both architectures remain one accepted set.

The workflow serializes official publication and rejects existing Git tags, image date tags and release names. It never deletes, replaces or automatically retries a partially published set. A failure after reservation leaves the concrete tag/image/draft state for owner review; it is not an approved reason to overwrite a date. GitHub's optional immutable-release feature can add protection, but this implementation does not invent an administration credential or treat that feature as the authorization gate.

Before the candidate meant for the first official release is built, update the sentences that say no release exists yet (README **Status**, the opening of [VERSIONS.md](VERSIONS.md) and the CHANGELOG), because that candidate's commit becomes the release and `main`.

GitHub may require additional workflow-write authorization when tagging source whose workflow tree differs from the current default branch. The publisher checks this before writing and stops rather than assuming a broader token. Keeping the candidate and promotion definitions in the reviewed source before freezing a candidate avoids an unnecessary workflow-tree difference. No credential expansion is automatic. Moving `main` across commits that changed `.github/workflows` may need the same authorization; GitHub's documentation does not say, so this is not checked before writing. If GitHub refuses, the release stays published and the run names the step left: fast-forward `main` to the version tag with an owner credential.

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
