# Controlled Homepage fork

This directory is maintained as source in Homepage Studio. Root `Dockerfile`
builds the application directly; deployment uses one Studio image/container.
The public Node controller and native Next.js workers share that image and
lifecycle. Each active dashboard has an isolated native process and configuration
directory. There is no separately updated public Homepage container.

## Provenance and license

The upstream baseline is [gethomepage/homepage](https://github.com/gethomepage/homepage)
v2.7.0, commit
[`2e5f10134ae3961bb936d3e7c441f9a1f4a4bf4f`](https://github.com/gethomepage/homepage/tree/2e5f10134ae3961bb936d3e7c441f9a1f4a4bf4f).
`../upstream.lock.json` records it with its dependency input hashes, the earlier
v2.6.0 baseline it was merged onto, and the pinned build toolchain. `LICENSE` retains Homepage's GPL terms.
Original Studio additions use the root AGPL-3.0-or-later license; root
`third-party/` retains attribution, prior grants and source notices. Upstream
names, copyright notices and relevant dependency licenses remain intact.

The initial controlled tree incorporates the previously reviewed Studio board,
native bridges, appearance and compatibility repairs. These include the
follow-redirects security update (now 1.16.2), current-request Kubernetes configuration,
sanitized native data with configuration-revision checks, and preserved native
widget hosts. Independent-dashboard routes/storage, worker context and Studio
management are maintained directly in this source.

Dependency and security corrections made since then:

- `next` `~16.4.5` (locked 16.4.6) for GHSA-mfr8-8qww-v76h,
  GHSA-vc7v-qv4w-wrv8, GHSA-7qx7-33qx-rqx2, GHSA-f3mh-rxg3-f5g2,
  GHSA-pc58-hwjq-p385, GHSA-rhh4-g77r-r9qj and GHSA-vvgp-ww4w-46vf (earlier
  16.4.2, from 16.3.8, for GHSA-2464-fhr4-w9xw, GHSA-673q-mjm6-r5xr and
  GHSA-p3m5-59mp-jv5r). The tilde keeps it on the 16.4 line. `eslint-config-next`
  stays at 16.3.3; it is development-only and has no advisory.
- `ws` `^8.23.0` (locked 8.23.2) for GHSA-37g9-w4hg-h9qr.
- `pnpm-workspace.yaml` overrides `fast-xml-parser` to `^5.12.1` (through
  `gamedig`), `protobufjs` to `^7.6.6` (through `dockerode`) and `semver` 6 to
  `^6.3.2` (through `next` > `styled-jsx` > `@babel/core`) for
  GHSA-7cfw-w2rf-f3jc, GHSA-vr58-973w-rrxh, GHSA-85hq-9rm8-3w8q and
  GHSA-rfgr-cjwv-66j6.
- An `ip-address` `^10.7.4` override in `pnpm-workspace.yaml` (locked 10.7.4)
  for GHSA-rxp7-6hxx-x8q5, reached through `@kubernetes/client-node` > `socks`.
- An `undici` `^8.12.2` override in `pnpm-workspace.yaml` (locked 8.12.3) for
  GHSA-xjj6-f33q-929c, GHSA-4qv8-2p9j-2685 and GHSA-f72v-6w45-q472, reached
  through `@kubernetes/client-node`.
- An `es-toolkit` `~1.53.1` override in `pnpm-workspace.yaml` (locked 1.53.2)
  for GHSA-mc5p-3gj7-h877, reached through `recharts`.
- `allowBuilds` in `pnpm-workspace.yaml` is the only build-script policy and
  keeps the `protobufjs` install script disabled.
- The TrueNAS and APC UPS proxies sanitize connection and RPC errors to a fixed
  set of codes and messages; the TrueNAS WebSocket limits messages to 32 MiB.

Upstream CI and standalone Docker/development-cluster deployment definitions
are excluded from the active fork to avoid competing application lifecycles.
The root project owns build, verification, packaging and deployment. Native
source, public assets, tests, documentation, dependency locks and notices remain
available as corresponding source. Runtime configuration, dependencies and
generated build trees are not committed.

## Curated update process

1. Start from the exact accepted Studio commit and record the proposed upstream
   commit/release. Read its source and release/security changes.
2. Review and merge applicable native changes into this directory. Preserve
   Studio routing, stable native hosts, native proxy semantics, configuration
   sanitization/revision pairing and independently configured workers.
3. Update lockfiles and provenance when dependency or baseline inputs change.
   Do not apply floating package upgrades or overwrite Studio customizations
   with an unreviewed upstream tree.
4. Run the complete native/controller/tooling tests, lint and dependency checks,
   production browser and isolation cases, and both architecture/container
   qualification gates specified by the root project.
5. Publish a unique engineering candidate with exact corresponding source and
   image digests. Official dated promotion requires acceptance of those exact
   bytes; promoting an accepted candidate never rebuilds it.

Historical `upstream.lock.json` baseline hashes describe the source from which
this fork began. The current Git commit/tree and committed lockfile are the
authority for the source that is built and distributed.

## Divergence from upstream

The fork's divergence from the baseline is the Git difference between upstream
commit `2e5f10134ae3961bb936d3e7c441f9a1f4a4bf4f` and this directory; it is
not recorded in a separate manifest. The earlier overlay manifests
(`studio-overlay.json`, `studio-source.json`) described a generated overlay
applied to a downloaded upstream archive. Nothing read them once the fork
became tracked source, so they were removed rather than kept as a second,
unverified record. Review upstream changes against the Git history instead.
