# Release and artifact policy

Official versions use `YYYY.MM.DD`, the UTC date of the approved publication. A second official release on the same UTC day is `YYYY.MM.DD.1`, the next `YYYY.MM.DD.2`, and so on; promotion refuses a `.N` whose predecessor does not exist yet. Readiness and owner acceptance determine when a version ships. Every version tag is immutable and is never overwritten.

The `main` branch is the release branch: it always holds the newest accepted stable release. Development, candidates and the promotion run live on `implementation/native-dashboard`. That is the default branch until the first official release; after it, the owner makes `main` the default branch (see [Making main the default branch](#making-main-the-default-branch)). The workflows name `implementation/native-dashboard` directly, so they work with either default. Earlier releases stay reachable through their version tags.

The public Git repository contains source and build definitions. OCI images belong in GHCR and are associated with the repository through their source labels. The sole application image is `ghcr.io/theuncleben/homepage-studio`. The repository name alone is not evidence of a published package. GitHub documents image storage, repository linkage, digest pulls and package visibility in its [Container registry guide](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry). A public repository does not automatically make a new GHCR package public.

## Three distinct stages

1. **Source qualification.** Ordinary `implementation/native-dashboard` pushes and pull requests run the full two-architecture validation. A required native source checks job (audit, lint, unit tests, redirect check) must pass: for pull requests it runs beside both architecture image builds and the result job requires all of them, and for pushes and candidates it gates both builds, because those can push the tested image. The complete application image runs in disposable CI. Ordinary source changes create no image publication, official date tags or releases.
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

`.github/workflows/promote-approved.yml` takes the exact candidate manifest, owner-accepted release manifest and original `verification.json` as dispatch data. JSON is passed through environment variables and parsed as data; it is never interpolated into shell commands. The read-only review job checks the pinned GitHub actions against GitHub's security advisories, then prints a statement binding the candidate fingerprint, release fingerprint and official date. If a check fails before promotion, for example because GitHub can't be reached, fix the cause and start the workflow again (**Run workflow**) with the three inputs; a re-run skips both jobs.

The `official-release` environment must have `TheUncleBen` as a required reviewer with self-review permitted. The owner approves using that exact statement. `scripts/release-guard.mjs` then reads GitHub's actual repository, run, environment and [review history](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run). It verifies the initiating and approving owner, fresh manual run, reviewed `implementation/native-dashboard` workflow, configured reviewer and exact approval comment. Bypassing the environment, supplying a JSON approval field, rerunning an old approval or substituting another candidate does not pass.

The promotion script verifies the public application image index, runtime architecture manifests, configuration digests and source/build labels against the accepted candidate. It then anonymously streams and verifies the SHA-256 and byte count of every unique runtime layer within each image repository, across both architectures, using the same verifier as candidate delivery. This complete public check must pass before any Git tag, image tag or release is written; metadata access or an earlier delivery receipt alone is insufficient. It also verifies source archives, engineering report, Git commit/tree and rendered deployment assets. The report must identify the exact candidate workflow run; a live API read must show that the trusted `implementation/native-dashboard` candidate's first attempt completed successfully for the accepted source and reviewed candidate workflow. A candidate may originate from a requested push or a manual dispatch; its initiating actor need not be the owner. The pinned artifact download action retrieves `candidate-<source-commit>-<run-id>` from that exact run and rejects a download digest mismatch. The accepted candidate manifest, report, the original source archive and both rendered templates must match the downloaded bundle byte for byte. A passing run alone cannot authenticate a replacement hand-written report or different image set. Missing/expired artifacts and mismatches stop promotion. The original source archive is reused without reconstruction, and the application image is not rebuilt.

Only after those checks does it reserve a new Git date tag, copy each existing image index to its unused date tag, create a draft release and upload the complete asset set. A [single existing index source](https://docs.docker.com/reference/cli/docker/buildx/imagetools/create/) is copied without rebuilding, annotations or platform filtering; raw registry readback must retain its exact digest. Every uploaded asset must return the expected size and SHA-256. The script rechecks live approval, the UTC publication date and source tag before publishing the draft, marks it as the latest release, then verifies all assets and the final Git ref. Only then does it copy the same image index to the `latest` tag (readback must match the digest) and fast-forward `main` to the accepted source commit. Before the first write it proves that `main` is absent or an ancestor of the accepted source, so `main` is never forced or moved backwards. The version tag and `main` are written with the release credential (next section); if a branch update still fails, the release stays published and the run fails with the exact step left ([If moving latest or main fails](#if-moving-latest-or-main-fails-after-publication)).

The official asset set is the candidate and release manifests, the Compose and Swarm templates exactly as the candidate bundle holds them (the digest pinned as the default of `STUDIO_IMAGE`), environment example, the complete application corresponding-source archive, original engineering report and `SHA256SUMS`. The application image and both architectures remain one accepted set.

The workflow serializes official publication and rejects existing Git tags, image date tags and release names. It never deletes, replaces or automatically retries a partially published set. A failure after reservation leaves the concrete tag/image/draft state for owner review; it is not an approved reason to overwrite a date. GitHub's optional immutable-release feature can add protection, but this implementation does not invent an administration credential or treat that feature as the authorization gate.

Before the candidate meant for the first official release is built, update the sentences that say no release exists yet (README **Status**, the opening of [VERSIONS.md](VERSIONS.md) and the CHANGELOG), because that candidate's commit becomes the release and `main`.

## The release credential

GitHub refuses the workflow's own token (`GITHUB_TOKEN`) any tag or branch move whose change includes files under `.github/workflows`: the request fails with HTTP 403 (`Resource not accessible by integration`), as observed in this repository's Actions, while the same move without a workflow change succeeds. GitHub lists [Contents and Workflows write](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) for creating and updating references and for creating and publishing releases, and a workflow's [`permissions` key](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) has no `workflows` entry, so the workflow token cannot be given that permission.

Promotion therefore creates the version tag, creates and publishes the release, and moves `main` with a separate release credential, and uses the workflow token for everything else (reads, image tags, asset uploads); Docker never receives the release credential. Before its first write it checks that the credential reads this repository and sees the same `main`. It also creates an unreferenced Git tree holding a workflow path, which changes no branch, tag or release: GitHub refused that request to the workflow token in this repository's Actions, but its permission list does not document it, so this check is not relied on alone. If a check fails, or GitHub refuses the version tag, the run stops with nothing written; fix the setup and start a new run. A refusal after the tag exists stops the run and names the step left, as described above; with both permissions set as below, none is expected.

The owner sets this up once, with either of the two credentials below. "Account settings" means your profile picture → **Settings**; "repository settings" means **Settings** on the `Homepage-Studio` repository page.

**GitHub App:**

1. Account settings → **Developer settings** → **GitHub Apps** → **New GitHub App**.
2. **GitHub App name**: any unused name. **Homepage URL**: `https://github.com/TheUncleBen/Homepage-Studio`. Under **Webhook**, clear **Active**.
3. **Repository permissions**: **Contents** → Read and write, **Workflows** → Read and write (Metadata read-only is added by itself). **Where can this GitHub App be installed?** → **Only on this account**. **Create GitHub App**.
4. On the app's page, copy the **Client ID**, then **Generate a private key** (a `.pem` file downloads).
5. **Install App** → **Install** next to your account → **Only select repositories** → `Homepage-Studio` → **Install**.
6. Repository settings → **Environments** → `official-release`: add the environment variable `STUDIO_RELEASE_APP_CLIENT_ID` with the Client ID, and the environment secret `STUDIO_RELEASE_APP_PRIVATE_KEY` with the whole `.pem` file, including its BEGIN and END lines.

Each run then creates a one-hour token limited to Contents and Workflows write on this repository with the [GitHub-owned action](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/making-authenticated-api-requests-with-a-github-app-in-a-github-actions-workflow); that step fails before any write if the app lacks either permission. Nothing expires.

**Fine-grained personal access token:**

1. Account settings → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Any **Token name**. **Expiration**: your choice; once it passes, promotion stops before publishing until a new token replaces the secret. **Resource owner**: `TheUncleBen`. **Repository access**: **Only select repositories** → `Homepage-Studio`.
3. **Permissions** → **Repository permissions**: **Contents** → Read and write, **Workflows** → Read and write. **Generate token** and copy it.
4. Repository settings → **Environments** → `official-release`: add the environment secret `STUDIO_RELEASE_TOKEN` with the token.

When the app variable is set, the app is used and the token secret is ignored.

In either case:

1. In repository settings → **Environments** → `official-release` → **Deployment branches and tags**, choosing **Selected branches and tags** with `implementation/native-dashboard` gives the credential only to promotion runs from that branch. With **No restriction**, any branch's run that passes the owner's approval could receive it.
2. If a ruleset or branch protection is later added for `main` or for tags, the app (or, for the token, your account) must be allowed to bypass it, or the tag or `main` move is refused.

### If moving `latest` or `main` fails after publication

The release is then public and complete, and the same promotion cannot run again for that version, because its tag exists. Finish the step the run names, from a machine signed in as the owner:

```sh
# Point latest at the release image (the run prints the digest)
docker login ghcr.io --username TheUncleBen   # a token with write:packages
docker buildx imagetools create --tag ghcr.io/theuncleben/homepage-studio:latest ghcr.io/theuncleben/homepage-studio@sha256:<digest>

# Fast-forward main to the release tag (refused if it is not a fast-forward)
git fetch origin --tags
git push origin 'refs/tags/YYYY.MM.DD^{commit}:refs/heads/main'
```

## Making main the default branch

After the first official release exists, change repository settings → **General** → **Default branch** to `main`. Candidate delivery and promotion keep running on `implementation/native-dashboard`; start promotion from **Actions → Promote an exact owner-approved release → Run workflow** with **Use workflow from** set to `implementation/native-dashboard`. Pull requests for development target `implementation/native-dashboard`, not `main`.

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
