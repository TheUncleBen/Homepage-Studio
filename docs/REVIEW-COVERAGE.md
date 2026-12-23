# Review coverage

A review loop (audit, fix, review again) is finished only when every surface
below has been reviewed at the current code and two clean rounds have run back
to back. A round is clean when every check is green and no fixable finding is
confirmed. When a fix touches a surface, that surface and every surface that
depends on it are reviewed again.

This page is the list of surfaces. It does not record runs: each loop's
coverage record (which surface was reviewed at which commit, and with what
result) is kept in the owner's private project record, as
[AGENTS.md](../AGENTS.md#review-loops-fixes-and-attribution) explains. Add a
surface here in the same change that adds it to the product, and remove it in
the change that removes it.

## People-facing surfaces

| Area | Surfaces |
| --- | --- |
| Dashboards | Live dashboard at every window size (phone 320 px to wide desktop), stacks and stack transport, page dots, search and web search, card status, the Investigate button on cards, bookmarks, information widgets, service widgets |
| Editor | Arrange, add, resize and move on desktop, tablet and phone layouts; widget dialog and live preview; stacks; pages; a new page over the 20-page limit, held in the tab until a page is deleted; Undo and Redo; Done and autosave; saved widgets library; image library |
| Dashboards page | Create, duplicate, rename or change address, archive, restore, permanent delete after retention; **Set as default for others** (people and groups) |
| Dashboard settings | Appearance (mode, accent, base colours, backgrounds, card styles), logo, layout, search engine, custom CSS and JavaScript, raw files, import and export |
| Administration | Each section as it appears on screen: **People** (invitations, roles, devices, sign-in methods), **Groups** (including identity-provider groups), **Dashboard access**, **Session policies**, **Sign-in settings** (deployment name, sign-in methods, single sign-on), **Appearance** (default look, platform CSS), **Saved items**, **Trusted certificates**, **Monitoring and logs** (shown when Operations is available), **Backups** (create, download, restore), **Activity** |
| Account | Profile, password, passkeys, authenticator app and backup codes, linked sign-in, devices, default dashboard, preferences |
| Sign-in | First administrator setup, password, passkey, authenticator, backup codes, single sign-on, recovery command, step-up confirmation |
| Operations | Monitors, incidents, metrics, log search and the Investigate sheet, notifications, per-dashboard isolation |
| When something is wrong | Not-ready and unavailable pages (including an upgrade the data refuses), sign-in errors, not found, Operations needing sign-in |
| Email | Every template in `server/auth/mail.mjs` (invitation, sign-in reset, password reset, sign-in code, monitoring notification, security alert) |
| Public documentation | README, every page under `docs/`, the two Portainer templates (`portainer-swarm.yml`, `portainer-compose.yml`), `portainer.env.example`, the bundle's READ-ME-FIRST text, CHANGELOG |

## Backend surfaces

| Area | Surfaces |
| --- | --- |
| Access control | `server/auth/access.mjs` levels, every `/studio/` and `/studio/auth/` endpoint, sign-in off behaviour |
| Dashboard data | Registry, nine native files, board and layouts, revisions, journal, snapshots, history, import and export, backups |
| Icons | `/studio-icons/` for every set: included copies and their manifest, the server's download of a missing icon (name, source, size and content checks, limits, who may start one), kept copies in the state volume, response headers |
| Native workers | Worker start, idle, drain, crash recovery, per-dashboard request context and cookies, readiness endpoints |
| Observability | Checks, monitors, maintenance, metrics, log intake (HTTPS and syslog), redaction, query worker, notifications, storage and retention |
| Upgrades | Data versioning, automatic migrations, pre-upgrade backup, in-place update from the previous candidate |
| Packaging and release | Dockerfile, deployment templates, candidate delivery, promotion, release guard, private-term check, pinned-action check, no-comments check |

## Hostile data

Every surface that shows text an administrator, an import or an integration
supplies is checked with hostile values: very long unbroken text, right-to-left
and bidirectional override text, emoji and combining marks, and markup or script
text. The value must show as plain text, never run, and never widen the page.
`browser/specs/hostile-data.spec.mjs` covers dashboard names, service and
widget text, and `javascript:` and `data:` service and bookmark links on the
dashboard, the editor and the Dashboards page; other
surfaces are covered by review until they have a test.
