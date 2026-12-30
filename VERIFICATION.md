# Verification

This page explains how to verify a Homepage Studio build and what the automated
gates cover. It does not record individual runs. The status of a specific
candidate comes from its workflow run, verification report and delivery receipt;
see [candidate delivery](docs/CANDIDATES.md).

## Local checks

Run these from a clean checkout. Node 22.16 or later is supported (monitoring and logs use `node:sqlite`); CI uses Node 24.

```sh
npm ci --ignore-scripts
npm audit --omit=dev
npm test                                          # controller (server/*.test.mjs)
node --test test/*.test.mjs                       # packaging, provenance and release tooling
python3 -m unittest discover -s test -p 'test_*.py'
node --test test/swarm-parser.mjs                 # real Docker CLI Swarm parser; no daemon needed
python3 scripts/pack-candidate-source.py --source . --commit "$(git rev-parse HEAD)" --check
```

To make a Linux machine (Ubuntu 24.04, as on GitHub) match the GitHub runner
before browser or picture tests, run `scripts/prepare-local-machine.sh` (it
uses `sudo` when not run as root, and needs `browser/node_modules`). It downloads
and checks the Node version the workflows name into `/opt/node-v<version>-linux-<arch>`
and says what to put on `PATH`; installs the fonts that GitHub's `ubuntu-24.04`
image lists (`fonts-noto-color-emoji`, with `fonts-dejavu-core` and
`fonts-dejavu-mono`), `fontconfig` where it is missing, and the fonts
Playwright installs there for Chromium, Firefox and WebKit; installs the three
browsers with their system packages, as CI does; and hides from fontconfig every
other font file on the machine (for example Inter, which otherwise becomes the
`sans-serif` and `system-ui` font). `scripts/prepare-local-machine.sh --restore`
shows the hidden fonts again. It prints Node, the font families and the
installed browsers before and after. GitHub's runner list does not name every
package of the base image, so a font that the base image has but does not list
would also be hidden.

Before every push, check the branch against the owner's private term list, kept
outside the repository (exit code 0 passes, 1 means a term matched, 2 is an
error). It checks the tree, every line and file path added since the base
(merges included), and commit messages and identities. Only locations and term
numbers are printed; a path that itself matches is shown by its position, not
its text. In a binary file only runs of readable text are scanned, such as
image metadata; very short runs are skipped. Compressed content can't be
read, for example inside archives, fonts or image data: check such files
yourself (`--list-binary` lists every binary file). A run without `--base` says
that it checked the tree only:

```sh
node scripts/check-private-terms.mjs --terms /path/outside/repo/PRIVATE-TERMS.txt \
  --base origin/implementation/native-dashboard
```

Know what the check can't see:

- Each line of the list is a regular expression, matched without regard to
  case. Put a backslash before characters such as `+`, `?`, `*`, `(`, `)` and
  `[` when you mean the character itself, or the term can be missed.
- A term is also found when it wraps onto the next line, but not when it is
  spread over three lines or two table rows, or split by a hyphen.
- UTF-16 text with a byte-order mark is scanned in the tree. Without a mark,
  and in lines that were added and later removed, only UTF-16 text in
  unaccented Latin letters (ASCII) is found. In other encodings, such as
  Latin-1, a term with an accented letter is missed.
- A term that starts with `^` or ends with `$` is matched against one line at a
  time. In a file whose lines end with a carriage return only, the whole file
  counts as one line, so such a term is missed.
- Encoded forms of a term (base64, percent-encoding) are not recognised.
- The messages of annotated tags and git notes are not read.

Native Homepage checks run from `homepage/` with the pinned pnpm version from
`upstream.lock.json`:

```sh
node scripts/install-pinned-pnpm.mjs upstream.lock.json
pnpm --dir homepage install --frozen-lockfile
STUDIO_NATIVE_SOURCE=homepage node --test test/native-redirect-security.mjs
cd homepage
pnpm audit --prod
pnpm lint
pnpm test
pnpm run build
```

The same ESLint checks the rest of the code (`server/`, `scripts/`, `test/`,
`browser/` and `eslint.config.mjs`) from the repository root, with ESLint's
recommended rules only and no style rules (exit code 0 passes):

```sh
homepage/node_modules/.bin/eslint .
```

`eslint.config.mjs` takes ESLint's recommended rules and the `globals` list from
`homepage/node_modules`, so nothing new is installed. Directives inside code are
refused; every exception is in that file: empty `catch` blocks, irregular
spaces inside regular expressions and unused properties left out of a rest
object are allowed; browser names are known in `browser/` (page scripts) and in
`server/auth/ui/`; control characters in regular expressions are allowed in the
listed files that match them on purpose; a `throw` in `finally` is allowed in
the three listed acceptance and test files, which throw there only when nothing
failed before; the two listed tests match runs of spaces in text; and the
sign-in page's setter written as a short arrow is allowed.
`test/code-check.test.mjs` proves that the check covers these folders and finds
planted faults.

### Tests a change can affect

Between review rounds, run only the tests that a fix can affect; a full run of
every suite above closes each round.

```sh
node scripts/affected-tests.mjs                   # list them, against origin/implementation/native-dashboard
node scripts/affected-tests.mjs <commit> --run    # against another base, and run them
node scripts/affected-tests.mjs --all --run       # everything
node scripts/affected-tests.mjs --json            # the same list for other tools
```

The script takes the files changed since the merge base with the given branch
or commit, uncommitted and new files included. It reads the static `import`,
`export … from`, `import()`, `require()` and `vi.mock()` lines of `server/`,
`scripts/`, `test/`, `browser/` and `homepage/src/` (with the app's `utils/`,
`components/` and other aliases), and also every quoted path a file names that
exists in the repository, such as a fixture or a file a test reads. A file in
the root folder counts by its bare name, and a path given in quoted parts
(`'ui', 'app.js'`) as if joined; a quoted folder covers every file in it. A test
that lists a repository folder, or asks git which files are tracked, names no
file, so `reads` in `scripts/affected-tests.json` says what it covers;
`test/affected-tests.test.mjs` fails when such a test has neither an entry there
nor a logged exemption. The script then prints, by runner, every test file
whose imports reach a changed file: controller and tooling tests
(`node --test`), Python tests, native app tests (`npx vitest run` from
`homepage/`) and browser specs. Browser specs are chosen from
`scripts/affected-tests.json`, which maps controller and app source to them;
they only run against a disposable deployment, so `--run` lists them as not run.

The same file lists what means "run everything": workflows, package files and
lockfiles, the Dockerfile, test runner configuration and the map itself. So
does a changed code file (in the folders read above) that no test imports or
names by path, also when a test lists or names its folder; any other changed
file that nothing reaches; and any removed file that is not a test. One
exception: a changed file that is not code, in `server/`, `homepage/src/`,
`homepage/public/` or `public/`, and that no test reaches, selects only the
tests that list its folder and the browser specs mapped to it, which `--run`
does not run. Changed documentation runs only the tests that read it.

With `--run`, each passing result is stored in `~/.cache/homepage-studio-tests`
(or `STUDIO_TEST_CACHE`, never inside the repository), keyed by the code state,
the test file's own hash, which files git tracks and which of them are marked
executable, the Node version, platform and architecture, and the installed
package markers (`node_modules/.package-lock.json`,
`homepage/node_modules/.modules.yaml`, `browser/node_modules/.package-lock.json`).
The code state is the tree hash of the working copy, which is
`git rev-parse HEAD^{tree}` on a clean checkout. A test that passed for the same
key is not run again. A failure is never stored, nor a run that skipped tests,
nor any pass when the code state changed while the tests ran.

### Saving, rereading and two editors

`server/save-reread.test.mjs` reads every server file except tests and
fixtures as tokens. Every `/studio/` string in them (any quote kind, a template's
fixed start, or joined strings) counts as a route, and every regular expression
that holds a `/studio/` address or is matched against a route must be on the
list of route patterns by its whole source. In a file that handles requests (it
holds a `/studio/` address or reads `req.url`), every use of `req.url` (also
written `req['url']` or taken from `req` by destructuring), `path`, `route`, and
of a name given one of them, must either be read as a route (compared with a
string, tested with `startsWith` or a listed pattern, or, when the name holds
the whole address, looked up in a table of that file) or be on the written list
of other uses, with a reason and the number of times it occurs. In every server
file, each use of `action`, `.action` or `['action']`, and of a name given it,
must likewise be read as an action (compared with a string, found in a list of
strings, or looked up in an object of that file whose keys are the actions) or
be on that list. Any other use fails the check. The reader also finds every
Operations kind, and ties actions compared in the functions an endpoint hands
the request to back to that endpoint. Limits: a route handed to a function is
followed only when that function names its parameter `path` or `route` in a
file that handles requests; every such hand-over is on the list, and its reason
says where it goes. A value returned by a function (such as `pathOf(req)`) is
not followed, nor is `req` given another name, nor `req?.url`, nor a bracket
form after `?.` or after anything but a plain name (`x?.['action']`,
`x[0]['action']`), nor a destructuring that is an assignment, has a computed
key, or whose right side is more than the bare `req`, nor a value reached
through `Object.values` or a spread copy. A `/` right after `++` or `--` is read as the
start of a regular expression.

Each route and action either has an entry that saves a change, reads it back
and compares it field by field, then lets two editors save different changes
from the same revision, or is on its written list of exemptions with a reason.
A new endpoint with neither fails the check. The second editor's save must be
refused with the documented conflict answer and change nothing, or be merged
with nothing lost; when both change the same field, it must be refused or
reported. Endpoints listed as read-only must refuse a save. For a known fault,
named in the test, only the one step it breaks runs as `todo` and must fail with
that step's message; every other step of that entry is an ordinary assertion.

### Pinned GitHub actions

Every action from outside this repository is pinned to a full commit in the
workflows. Run this from the repository root (exit code 0 passes, 1 means a
problem or an error):

```sh
node scripts/check-action-pins.mjs                 # every action is pinned; no network needed
GITHUB_TOKEN=<token> node scripts/check-action-pins.mjs --advisories
```

With `--advisories` it also finds the release version of each pinned commit and
looks it up in GitHub's reviewed security advisories. It fails when an advisory
applies, when a commit matches no full version tag, and when GitHub refuses or
can't be reached. The token is optional; without one GitHub allows fewer
requests. `node --test test/*.test.mjs` covers the script with made-up answers
and checks the pins, but asks GitHub nothing.

### No comments in code

Code in this repository carries no comments; explanations belong in the docs.
With the native dependencies installed, run this from the repository root (exit
code 0 passes, 1 means a comment was found, 2 is an error):

```sh
node scripts/check-comments.mjs
```

It checks every tracked script, stylesheet, Python, shell, YAML, TOML, JSON,
HTML, SVG, XML, SQL, Docker, ignore and editor settings file, including Python
docstrings, Python strings that stand alone as a statement, JSON keys named
`"//"`, shell text in workflows, `<script>` and `<style>` content in HTML, and
scripts without an extension (read by their `#!` line). HTML is read with the
HTML parser parse5 (the copy jsdom brings into `homepage/node_modules`), so it
sees the same comments, `<script>` and `<style>` content and plain text (for
example in `<title>` and `<textarea>`) as a browser. Scripts are read with the
TypeScript parser and stylesheets, also inside `<style>`, with patterns. Where
`homepage/node_modules` is not installed, the check stops with exit code 2, and
the tests that need either parser are skipped. What it
leaves out is listed in `outOfScope` in the script and pinned by a test:
documentation (`docs/`, `homepage/docs/`, Markdown and text files), licenses and notices,
`third-party/`, the included SVG icon sets (`homepage/public/studio-icons/mdi/` and
`si/`), lock files, `CODEOWNERS`, version files, images, fonts, PDF, audio, video,
archive and WebAssembly files, keys and certificates, and the
Portainer templates and example environment file, whose comments are
instructions for the user. A tracked file of any other kind fails the check
until it gets a scanner or an entry there. Not seen: comments inside a script or
stylesheet that is itself text in another file, such as a heredoc in a workflow,
a `<script>` or `<style>` element in an SVG or XML file (there only `<!-- -->`
comments are read; inside HTML they are read too) or a `$$` string in SQL,
comments in an HTML attribute (`onclick`, `style`, `href="javascript:…"`), and JSON keys with another
name, such as `comment`.

A file listed in `scripts/upstream-unchanged.json` is skipped only while its
bytes match its listed hash. `test/comment-check.test.mjs` compares every hash
with the file in commit `3087719`, which brought Homepage into this repository,
and fails when a listed file has changed since; it needs the full git history.
That commit is not an untouched copy of upstream (it already held Studio's
changes), so the list proves that a file is unchanged since the import, not that
it equals upstream. Files that came or changed with the v2.7.0 merge are not
listed. Only these comments are allowed:

- a `#!` line at the top of an executable file;
- `SPDX-License-Identifier: <id>` as the whole first line, with `AGPL-3.0-or-later`,
  `GPL-3.0-or-later`, `GPL-3.0-only` or `MIT`;
- `// @vitest-environment` with `jsdom`, `node`, `happy-dom` or `edge-runtime` on
  line 1;
- `# syntax=docker/dockerfile:<version>` on line 1 of a Dockerfile;
- the tool directives listed in `allowedDirectives` in the script, each at its
  listed path only. A new one needs an entry there and a written justification
  in this section.

The root `Dockerfile` installs the frozen lockfile with the verified pinned pnpm,
builds and compresses. It does not repeat the audit, redirect check, lint or unit
tests, so an image build needs no registry access for an audit and is not
blocked by a newly published advisory. Those checks are required CI gates
instead (see below). Build the image with:

```sh
docker build --build-arg STUDIO_BUILD_REVISION="$(git rev-parse HEAD)" \
  --tag homepage-studio-ci:application .
```

Browser and container acceptance needs a Docker daemon:

```sh
npm ci --prefix browser --ignore-scripts
STUDIO_TEST_CONTAINERS=1 STUDIO_BROWSER_TESTS=1 \
  STUDIO_IMAGE=homepage-studio-ci:application \
  STUDIO_EXPECTED_REVISION="$(git rev-parse HEAD)" \
  node scripts/container-acceptance.mjs
STUDIO_TEST_CONTAINERS=1 STUDIO_IMAGE=homepage-studio-ci:application \
  STUDIO_EXPECTED_REVISION="$(git rev-parse HEAD)" \
  node scripts/upgrade-acceptance.mjs
STUDIO_TEST_CONTAINERS=1 STUDIO_PORTAINER_TESTS=1 \
  STUDIO_IMAGE=homepage-studio-ci:application \
  STUDIO_EXPECTED_REVISION="$(git rev-parse HEAD)" \
  node scripts/portainer-acceptance.mjs
```

## What CI checks

[`validate.yml`](.github/workflows/validate.yml) runs on pull requests and on
demand. It publishes nothing. A required **native source checks** job runs once
on linux/amd64:

- the verified pinned pnpm and frozen native install;
- the native redirect security regression check against the installed source;
- the blocking production dependency audit (`pnpm audit --prod`);
- native lint, the same ESLint over the controller, scripts, tests and browser
  specs, the [no-comments check](#no-comments-in-code), the
  [pinned-action check](#pinned-github-actions) with GitHub's advisories, and the
  complete native unit test suite;
- a guard that the Firefox/WebKit selection still lists exactly the ten
  `@cross-engine` scenarios in each engine, and that the sign-in suite's WebKit
  project still selects exactly one test that is not skipped.

These checks do not depend on the CPU architecture. The two architecture jobs
(linux/amd64 and linux/arm64), the slowest, start at the same time as that job
and do not wait for it, so a lint failure no longer hides the container results.
The **Validation result** job waits for all three and passes only when every one
passed, so the source checks stay required. Inside each job, a check runs and
reports even after an earlier, independent check failed; only a step that needs
an earlier one (for example the acceptance runs, which need the image build) is
skipped when that one failed. Each architecture job runs natively:

- the controller dependency audit, controller, tooling and Python tests, the
  Swarm parser check and the Docker-input and corresponding-source guard;
- the complete image build (frozen install, production build, compression);
- container acceptance on that image: fresh volumes, edits, snapshots, restarts,
  container replacement, standalone Compose, a one-node Swarm, Chromium, Firefox
  and WebKit, and real hidden-document timing;
- an in-place update: the previous delivered candidate named in
  `test/acceptance/upgrade-from.json` runs with seeded dashboards, is replaced
  by this image on the same volumes, and must keep every dashboard, reach the
  current data version (with its pre-upgrade backup when the version changed)
  and survive a restart;
- both deployment templates through a pinned Portainer CE;
- the same image with Studio sign-in on: dashboards locked behind
  first-administrator setup, the Docker health check still healthy, the
  sign-in assets and recovery command present, and Chromium with a virtual
  passkey creating the administrator, signing out and signing back in.

The templates publish no port and need an external proxy network and four
secrets. The suites create a disposable network and synthetic secrets (a
random key, `off` for the others) as a deployment would. To reach Studio
without a proxy, the Compose and Swarm suites add a port with the test-only
override files in `test/acceptance/`, and the Portainer suite, which stores
the templates unchanged, forwards through a small relay container on the
stack's network.

Both templates set a read-only container file system with an in-memory `/tmp`,
and the suites use them as they are, so every one of these runs has it.

The editing and browser qualification above runs with `STUDIO_AUTH=off`;
sign-in itself is covered by `server/auth/*.test.mjs` (in `npm test`), the
editor gating test in the native suite, and the sign-in phase.

[`candidate-approved.yml`](.github/workflows/candidate-approved.yml) runs the same
qualification, including the required native source checks job, on `implementation/native-dashboard`
pushes and for an explicitly requested candidate. There the architecture jobs
still wait for the source checks, because they can push the tested image to the
registry; inside each job, independent checks also report after a failure. It then keeps the tested
images under unique build tags, assembles the multi-architecture image, and
saves the digest-pinned templates, corresponding source and verification report.
[`promote-approved.yml`](.github/workflows/promote-approved.yml) promotes an
owner-approved candidate without rebuilding it, after the same pinned-action check
with GitHub's advisories. See [releases](docs/RELEASES.md).

### What the acceptance fixtures cover

Container acceptance and Portainer qualification run against the complete
image on each native architecture, through direct Compose and Swarm and a
pinned Portainer CE 2.45.2. The runtime fixture covers a fresh nine-file
configuration, adopting existing root data and snapshots from real volumes,
keeping an `/admin` address and the root redirect, independent dashboards,
layouts and stacks, duplication and divergence, rename, archive, restore and
import, rejecting another dashboard's snapshot, persistence across restart and
container replacement, the real worker UID and loopback listeners, recovery
after a worker is killed, isolation of a broken default dashboard, and exact
snapshot retention. The Portainer tests deploy the unchanged templates through
its real API and check image identity, replacement, retained data and cleanup.
Their temporary loopback registry and Docker socket belong to the disposable
test setup only and never become product mounts.

Chromium runs the full production suite, including scoped dashboards, touch
holds and swipes on panel bodies, stack page dots, and hostile names and text
(long unbroken, right-to-left, emoji and markup) on the dashboard, editor and
Dashboards page at desktop width, and on the dashboard and Dashboards page at
320 px; it also follows `javascript:` and `data:` service and bookmark links
and checks that nothing runs.
Which surfaces each review must cover, and when a review loop ends, are listed
in [review coverage](docs/REVIEW-COVERAGE.md).
Firefox and WebKit run the `@cross-engine` desktop scenarios. The sign-in suite
also runs one page test in WebKit, chosen by its title; the guard above fails
when a rename or a skip would leave WebKit with no test. A headed browser
checks real hidden-document timer suspension. The full suite has a 15-minute
aggregate budget and a 16-minute parent deadline; the sign-in suite has 10 and 11
minutes. Individual test and action bounds are unchanged, and retries are zero.
A cleanup failure fails qualification. No real external integrations or owner host deployment are
implied by these fixtures.

## Image build

The root `Dockerfile` copies the controlled `homepage/` tree directly. It uses
the pinned Node image, verifies the pinned pnpm package integrity, installs
the frozen lockfile and produces a production standalone build. Eligible
immutable Next.js build assets are precompressed as Brotli/gzip when smaller;
the controller streams them with representation-specific validators and does
not compress configuration or integration responses at request time. The final
image holds the controller, the native runtime and assets, the shared
configuration helpers, and the GPL/AGPL, font, icon (Apache-2.0, CC0-1.0 and
CC BY 4.0) and dependency notices; it excludes controller tests and fixtures. The
included selfh.st icons are copies reduced to at most 128 px. Where
`homepage/node_modules` is not installed, the tests that reduce pictures are skipped.

The source guard rejects modified tracked source and ignored or untracked
inputs within every Docker-copied subtree. Docker-excluded generated
dependencies and build outputs are allowed locally and excluded from the
corresponding source. One deterministic `studio-source.tar.gz` binds the
complete source and licenses to the exact candidate commit; see
[native source](docs/NATIVE-SOURCE.md).

### OS packages

The runtime layer refreshes the inherited `perl-base` alongside its other
packages, because the pinned Node base predates Debian's Bookworm
`5.36.0-7+deb12u4` security update. The build doesn't change distribution or
run a blanket upgrade. Confirm the installed version in each qualified image
rather than treating the Dockerfile line as proof; see
[Debian's Perl security record](https://security-tracker.debian.org/tracker/source-package/perl).

OS advisory review is separate from the npm/pnpm production audits. Record the
exact architecture child and config digests, scanner provenance, database
time, package inventory, fixed and unfixed findings, and vendor applicability
decisions in the candidate's qualification evidence. A remote image scan
inspects packages without executing that architecture; it doesn't replace
container acceptance or prove that a residual advisory is unreachable. A new
image needs its own scan.

## Current limitations

- The in-place update test starts from the previous delivered candidate only,
  not from every earlier release, and runs with sign-in off, so accounts,
  sessions, dashboard access and monitoring data are not carried through it;
  their migrations are covered by the unit tests and by review.
- A local process run is not container acceptance, and a YAML parse is not
  Portainer execution. Container, Swarm, Portainer, Firefox/WebKit and arm64
  results come only from the hosted workflows.
- Synthetic integrations do not cover every native widget against a live
  service. Gesture feel on physical devices, visual preference, real
  credentials and the intended host, network and storage need human review.
- The image's Debian base carries upstream OS advisories that have no fixed
  version. An OS advisory scan is separate from the npm/pnpm audits; see
  [OS packages](#os-packages).
- The templates drop all capabilities. The Compose template also sets
  `no-new-privileges`, which `docker stack deploy` does not support.
- Both templates set a read-only root file system. Tried locally, without a
  container: a production build run as UID 1000 with everything but the two
  volumes read-only. Starting, dashboard pages, saving through the editor's API,
  snapshots, restore, readiness and the health check worked, with sign-in off;
  with sign-in on, starting, the setup page, monitoring storage, the recovery
  command's account list and the health check. Studio tried to write nowhere
  else; only a large monitoring sort needs `/tmp`. Both templates were also
  parsed by the real Docker CLI. Only the hosted container jobs prove it in a
  real container, under Compose, Swarm and Portainer. `ping`, email, single
  sign-on, syslog and signed-in Operations pages were not tried this way, and the
  256 MB size of `/tmp` has not been measured with a large monitoring database.
- Studio sign-in decides access, enforced in the controller with default deny; see [architecture](docs/ARCHITECTURE.md#address-and-trust-model) and [AUTHENTICATION.md](docs/AUTHENTICATION.md).
- Monitoring and logs are covered by controller tests (`server/observability/*.test.mjs`: engine restarts, checks, availability, maintenance, incidents, the signed webhook, redaction, search, per-dashboard isolation, the sign-in-off lockdown) and native tests for the Investigate sheet and card status. Notification channels other than the signed webhook, Docker through a real socket proxy, and syslog from real devices need human testing.
- Deleting an archived dashboard, by hand or after its retention time, removes
  its files, snapshots, saved widgets and sharing for good. Only a
  whole-deployment backup taken before then can bring it back.
