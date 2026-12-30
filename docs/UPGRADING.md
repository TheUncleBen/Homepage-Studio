# Updating Homepage Studio

An update is changing the image digest on your stack's `image:` line to the
new bundle's, and deploying. Your values and volumes stay. Studio never
updates itself, and because the templates pin a digest, nothing changes until
you deploy a new one. Once official releases exist you can instead follow
`latest`, which always points at the newest one
([Following latest](#following-latest)).

**What stays as it is:** both volumes (every dashboard, layout and snapshot),
your environment values, your Docker secrets and network, your proxy. **What
changes:** the digest. Only when the new bundle's changelog says its template
changed do you also take its `portainer-swarm.yml` or `portainer-compose.yml`
in place of yours. (A bundle's templates use `STUDIO_IMAGE` only to replace the
pinned digest, for example to follow `latest`, below.)

The oldest version that updates in place is the candidate of 4 November 2026
(source commit `65f724c`). That candidate and every later one update to a newer
version with all their data; you don't need to reinstall. Data from an older
candidate can't be updated in place: after such an update the dashboards may not
open, even though the log says the upgrade was done. Set Studio up as a fresh
install ([DEPLOY.md](DEPLOY.md)), or restore a backup made by the 4 November
candidate or a later one.

## What happens at the first start

Studio records the version of its stored data in the state volume
(`studio-data.json`). When a new image starts on older data:

1. it saves everything (both volumes, without monitoring history) as a backup
   named `studio-backup-…-before-upgrade.json.gz`, listed in
   **Administration → Backups**. The newest three are kept;
2. it converts what has changed, step by step, and records each step;
3. then it starts as usual. The log says what was done
   (`Studio upgrade: data version 0 → 1 …`).

If a step fails, Studio puts the backup back, writes the reason to the log
and stops; on Swarm the update then rolls back to the previous image, which
finds its data as it left it. Monitoring history is kept and brought up to
date the same way.

If the upgrade is cut off part-way, for example because the container is
stopped or the node fails, the next start puts that same backup back before
anything else and, if it is the new image, begins the upgrade again. One
upgrade has one backup however often it is cut off, so no version runs on
half-converted data. (An image from before this release that starts right
after such a cut-off doesn't know this. If the data is from before
10 November 2026 and an image from before that date ran in between, what it
saved is kept as a `…-before-restore` backup when the new image puts the
before-upgrade backup back. Each such start adds one; delete them in
**Administration → Backups** once you have checked them.) If that backup can't be read,
the log says so and the data may be half-converted: restore a backup of your
own (see Going back).

The new version counts as settled once it has kept running for four minutes
(past Swarm's 180-second update monitor). If it converts the data and then
fails its health checks before that, Swarm rolls back to the previous image,
and that image puts the `…-before-upgrade` backup back by itself and starts.
Changes made in those few minutes are lost with it. (This needs the previous
image to have this upgrade support: candidates after 1c3b5bd.) Once settled,
an image older than the data refuses to start and says so in the log (see
Going back), so an old version never misreads newer data.

The backup before an upgrade has the same limit as any backup made in the app
(256 MiB of files, monitoring history not counted). If the volumes are larger,
or the state volume is full, the new version doesn't start and the log says
so; nothing is changed. Free space, or remove large images you no longer use,
and start it again; or go back to the previous image.

## Before you update

1. Get the new bundle and check it ([VERSIONS.md](VERSIONS.md#checking-a-bundle)).
   Read its section in the [CHANGELOG](../CHANGELOG.md) for anything you need
   to do.
2. Note the image digest you're running now (the `image:` line of your current
   stack) and keep your current template. That's what you go back to.
3. Check your environment values for `STUDIO_IMAGE`. If an earlier setup
   left it set, it replaces the digest on the `image:` line, so the update
   would not change the image: remove it unless you follow `latest`.
4. Optional: Studio makes its own backup before converting anything, but a
   [backup of the volumes](OPERATIONS.md#backing-up-the-volumes) is still good
   practice before any change.

### The read-only file system

The templates now make the container's own file system read-only and add an
in-memory `/tmp`. A stack file from before that keeps working with the new
image, but without this protection. To get it, take the new bundle's template,
or add these lines to the `studio` service of your own file.

In `portainer-compose.yml`:

```yaml
services:
  studio:
    read_only: true
    tmpfs:
      - /tmp:size=256m,mode=1777
```

In `portainer-swarm.yml`, where the `/tmp` entry joins the `volumes:` already
there:

```yaml
services:
  studio:
    volumes:
      - type: tmpfs
        target: /tmp
        tmpfs:
          size: 268435456
    read_only: true
```

Add both parts together: with `read_only: true` alone, Studio can't write
to `/tmp`, which large monitoring sorts need. If you set a memory limit, what is
in `/tmp` counts towards it.

### Icons

The browser no longer loads named icons from `cdn.jsdelivr.net`. Studio includes
most of them, and its server downloads any other once, `sh-` icons from
`raw.githubusercontent.com` and all others from `cdn.jsdelivr.net`
([OPERATIONS.md](OPERATIONS.md#downloaded-icons)). Nothing stored changes. If your
server may not reach these addresses, icons newer than Studio show no picture, also
when the viewers' browsers could reach them. The download does not use
a proxy unless the Studio process itself is started with Node's own proxy switch
(`NODE_USE_ENV_PROXY`), which the stack templates do not set.

### Expired sessions

After this update, sessions that expired earlier are removed once and each shows
as "expired" in Activity.

### Services with self-signed certificates

Since candidate 53ebc3b, Studio checks the certificate of every `https://`
service. Earlier candidates accepted any certificate. If you update from one of
those, a service with a self-signed certificate, or one from your own
certificate authority, can turn red after the update. Its card then says *The
certificate isn't trusted*. The update doesn't make exceptions for you. Do one
of these:

- **Trust your authority (recommended).** Open **Administration › Trusted
  certificates › Add certificate**, paste the authority's certificate and choose
  **Trust it**. This covers every service that uses it.
- **Make an exception for one service.** Edit its widget and turn off **Check
  its certificate** under **Connection** (for a plain tile, under **Status**).
  Studio then accepts any certificate from that address, so use this only when
  you can't add the authority.

[Trusted certificates](DEPLOY.md#trusted-certificates) has the details,
including how to supply the authority from the stack instead.

## Update steps

### Portainer (Swarm or standalone)

1. **Stacks → homepage → Editor.**
2. Change the digest on the `image:` line to the new bundle's. (If the
   changelog says the template changed, replace the whole text with the new
   bundle's template instead.) Leave the environment variables as they are,
   unless the changelog says to add one.
3. **Update the stack.**

On Swarm the template updates `stop-first`: the old container stops, then the
new one starts on the same volumes, so the dashboard is briefly unavailable.
If the new task fails during the 180-second monitor window, the template's
`failure_action: rollback` makes Swarm switch the service back to the previous
image by itself.

### Swarm without Portainer

Change the digest on the `image:` line of your `portainer-swarm.yml` (or use
the new bundle's file when its template changed). Load your values into the
shell with the loop in [DEPLOY.md](DEPLOY.md#without-portainer), then:

```bash
docker stack deploy --compose-file portainer-swarm.yml homepage
```

### Docker Compose

Change the digest on the `image:` line of `portainer-compose.yml` (or put the
new bundle's file in its place when its template changed), keep your `.env`
and secrets folder, and:

```bash
docker compose --project-name homepage --file portainer-compose.yml up -d
```

## After updating

```bash
curl -s https://homepage.example.test/studio/application-ready
# {"status":"ready"}
```

To see more, sign in as an administrator and open these addresses in the
browser. (With sign-in off, `curl` shows the same.)

- `/studio/application-ready`: `buildRevision` is the new bundle's source commit.
- `/studio/ready`: the main dashboard and its worker.

Reload any Studio page that was already open before the update. A save from such
a page can be refused with *This page is out of date. Reload it and try again.*

Then open each dashboard you use. The settings dialog shows the build it's
running (*Studio build* and the start of the source commit).

## Following latest

After the first official release, `ghcr.io/theuncleben/homepage-studio:latest`
always points at the newest official release (never at a candidate), and the
`main` branch holds its source. To follow it, deploy an official release's
templates (or the repository's) with one environment value:

```bash
STUDIO_IMAGE=ghcr.io/theuncleben/homepage-studio:latest
```

Leave `STUDIO_IMAGE` unset to run the digest a bundle pins.

Docker doesn't fetch a newer `latest` by itself. To update:

1. Note the version you're running now, for going back: a dashboard's
   settings dialog shows it (*Studio build*), and every release also has its
   own tag, `ghcr.io/theuncleben/homepage-studio:YYYY.MM.DD`.
2. Read the newest release's section in the [CHANGELOG](../CHANGELOG.md).
3. Deploy again with the image pulled fresh:
   - Swarm without Portainer: `docker stack deploy --resolve-image always
     --compose-file portainer-swarm.yml homepage`.
   - Docker Compose: `docker compose --project-name homepage --file
     portainer-compose.yml pull`, then `up -d`.
   - Portainer: **Stacks → homepage → Editor → Update the stack**, and turn on
     re-pulling the image if the confirmation offers it. Whether Portainer CE
     2.45.2, the version this project's tests use, fetches a moved tag here
     has not been checked, so look at the next step.
4. Check that the build changed ([After updating](#after-updating)). If a
   Swarm stack still runs the old build, run this on a manager node; Docker
   looks up the digest `latest` points at now:
   `docker service update --image ghcr.io/theuncleben/homepage-studio:latest homepage_studio`.

The first start converts data exactly as described above. To go back, set
`STUDIO_IMAGE` to the previous release's version tag or digest and follow
Going back.

## Going back

If the update converted data (the log says `Studio upgrade: data version …`),
an older image refuses to start on it, so the older image goes back together
with the backup made at the update:

1. Stage that backup for the next start. On Swarm, from a shell on the node
   that runs Studio:

   ```bash
   docker exec $(docker ps -q -f name=homepage_studio) node server/backups.mjs list
   docker exec $(docker ps -q -f name=homepage_studio) node server/backups.mjs restore <the …-before-upgrade name>
   ```

   With Docker Compose, from the folder with `portainer-compose.yml`:

   ```bash
   docker compose --project-name homepage --file portainer-compose.yml exec studio node server/backups.mjs list
   docker compose --project-name homepage --file portainer-compose.yml exec studio node server/backups.mjs restore <the …-before-upgrade name>
   ```

   (Restoring it in Administration → Backups instead restarts the current
   image, which simply converts it again.)
2. Deploy your previous digest, as in the update steps. It puts the backup
   back before it reads anything, then starts on the data as it was.

Images from before data versioning (candidate 1c3b5bd and earlier) don't
know these backups. To go back to one of them, put back a copy of the volumes
taken before the update ([OPERATIONS.md](OPERATIONS.md#restoring-the-volumes))
with that image.

Changes made after the update are lost with that restore, so export any
dashboard you changed first ([USING.md](USING.md#snapshots-export-and-import)).
If the log shows no conversion, the data didn't change and the previous
digest can simply be deployed again.

Swarm's automatic rollback during an update only switches the image back.
After a failed conversion the data has already been put back; after a
conversion followed by failed health checks the previous image puts the
backup back itself (What happens at the first start, above).

## Never mix versions

Studio's controller and its Homepage fork are built into one image and must
come from the same build. Don't run a separate or independently updated
Homepage image against Studio's volumes, and never point two Studio
containers at the same volumes.
