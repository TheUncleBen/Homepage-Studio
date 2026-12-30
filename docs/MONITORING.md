# Monitoring

Studio checks your services itself: no Uptime Kuma, Prometheus or other
platform to run beside it. Results, incidents and response times live in
Studio's state volume and show in **Operations** (the name menu at the top
left, then Operations).

Monitoring and logs need Studio sign-in. With `STUDIO_AUTH=off` cards still
take their status from monitors, but Operations, its API, log intake and
log export are switched off, so nobody can reach them from the network. The
check-in addresses of push monitors made while sign-in was on keep working.

Logs are described in [LOGS.md](LOGS.md).

## Contents

- [Who sees what](#who-sees-what)
- [Card monitors](#card-monitors)
- [Other monitors](#other-monitors)
- [How a monitor decides it is down](#how-a-monitor-decides-it-is-down)
- [Incidents and notifications](#incidents-and-notifications)
- [Maintenance](#maintenance)
- [Docker](#docker)
- [Investigate from a widget](#investigate-from-a-widget)
- [Storage and retention](#storage-and-retention)

## Who sees what

- **Administrators** see every dashboard's monitors and change all settings.
- Anyone else sees a dashboard's monitors only when an administrator turns
  on **Monitoring** for them (or a group they belong to) in Administration ›
  Dashboard access, under that dashboard. **Logs** is a separate switch.
- Each dashboard is separate. Someone with Monitoring on one dashboard never
  sees another dashboard's monitors, even when both show the same service.
- **Studio only** monitors are for administrators.

## Card monitors

Every card whose **Status** is web address or ping gets a monitor of its own,
named after the card. It checks the same address the card would (its
`siteMonitor` or `ping`, or the service's own address), every 30 seconds,
and goes down after one failed check. The card's status dot then shows the
monitor's answer, so every browser sees the same status. If monitoring is not
running, the card checks for itself as before. A web check checks the address's
certificate like the card does, unless the card's **Check its certificate**
is off.

Card monitors follow the card: change its address or Status, archive or
delete the dashboard, and the monitor follows within a minute. Their only
settings are which channels to notify and whether to pause them (the
monitor's **Notifications** button); a maintenance window can cover them like
any other monitor.

## Other monitors

Administrators add monitors in Operations › Monitors › **New monitor**:

| Type | Checks |
| --- | --- |
| Web address | An HTTP(S) answer, its status code, optional words that must (or must not) appear, an optional JSON value, a time limit and the certificate. Headers are kept secret once saved |
| Port | That a TCP port accepts a connection |
| Ping | ICMP echo |
| DNS record | That a name resolves, optionally to a given answer, optionally from a given server |
| Certificate | Days until a TLS certificate expires; a warning before it does |
| Push (heartbeat) | That a job calls its private address at least every so often. The address is shown once; make a new one if it leaks |
| Docker container | A container's or Swarm service's state, health check, restarts and memory (see [Docker](#docker)) |
| Group | Down when any (or all) of its monitors are down |

When a dashboard is deleted, the monitors you added for it are paused and
listed under *Removed dashboard*. To keep one, open it, choose another
**Dashboard** for it and press **Resume**, or move it before you delete the
dashboard.

**Test now** runs the check once before you save. Trusted certificates from
Administration count for web and certificate checks.

A push monitor's address works like this:

```sh
curl -fsS -m 10 --retry 3 https://homepage.example.test/studio/push/<address-token>
curl -fsS "https://homepage.example.test/studio/push/<address-token>?status=down&msg=Backup%20failed"
```

## How a monitor decides it is down

A failed check first shows as **Failing** and is tried again sooner (Check
again after a failure). After **Failed checks before down** failures in a row
it is **Down** and an incident opens. One good check closes it. A failed DNS
lookup is a failed check like any other. **Can’t check** means the monitor
this one depends on (its parent) is down, so Studio can't tell whether this
service is down too.

Status always shows as a shape and a word as well as a colour: a circle for
up, a triangle for down, a diamond for failing or can't check, a square for
maintenance or paused.

Availability is up time divided by up plus down time. Maintenance and time
when nothing was checked are left out.

## Incidents and notifications

Every time a monitor goes down an incident opens with a timeline: when it
went down, who was told, notes, and when it came back. **I’m on it** tells
others someone is looking. Unacknowledged incidents are reminded about when
a monitor sets **Remind every**.

Notification channels are set up in Administration › Monitoring and logs:
email (Studio's own email settings), webhook (JSON, optionally signed with
HMAC-SHA256 in `x-studio-signature`), ntfy, Gotify, Discord, Slack, Microsoft
Teams, Telegram, Pushover, Matrix, Home Assistant and Apprise. Keys and
addresses are never shown again after saving. **Send a test** checks a
channel with a notice titled *Test from* and the deployment's name; Discord
shows every notice under that name. A channel that keeps failing shows under Overview › Needs attention.

## Maintenance

Operations › Monitors › **Maintenance** adds a window now (for so many
minutes), every day or every week, covering chosen monitors or every monitor
with a tag. A daily or weekly window needs different **From** and **To** times.
A window added for now, or a one-off window, leaves the list a day after it
ends. Monitors in maintenance are not counted as down and send nothing.
If a monitor was reported down before the window and is up when it ends, the
"up again" notice is sent then. A push monitor counts from the end of a window
or pause: it goes down only when no ping arrives within **Expect a ping every**
and **Then wait** from then. One that never checked in shows *Not checked yet*
after it.
Daily and weekly times are in the server's time zone: the stack's `TIMEZONE`
(UTC unless you set it; [DEPLOY.md](DEPLOY.md)). The maintenance list names it.

## Docker

Docker monitors read from the Docker servers in the dashboard's
`docker.yaml`, the same ones Homepage's Docker widgets use. Studio only reads:
it never starts, stops or changes containers.

Do not give Studio the Docker socket itself. Point `docker.yaml` at a
read-only socket proxy that allows only what Studio reads: containers,
events, info and version, plus services and tasks on Swarm. Turn off POST
and every other write method on the proxy, so nothing that reaches it can
start, stop or change containers. Any proxy that can do this works; check
its own documentation for the exact settings, pin its image, and keep it on
a network only Studio can reach. For example,
`docker.yaml`:

```yaml
my-docker:
  host: docker-socket-proxy
  port: 2375
```

A Docker monitor can also keep the container's output in the dashboard's
logs (**Keep its logs**), with secrets masked.

## Investigate from a widget

On a dashboard, people with Monitoring or Logs on it (and administrators)
press the **Investigate** button on a card, or right-click or long-press the
widget and choose **Investigate**. The sheet shows the card's status check and
its latest log entries, with a link into Operations. Other viewers do not see
the button.

## Storage and retention

Everything lives in `/app/state/observability/` on the state volume:
monitor history, incidents, metrics and logs in SQLite files. It is not part
of Studio backups, and a restore leaves it as it is. Administration ›
Monitoring and logs › Storage sets how long logs, sign-in and audit events
and metrics are kept, and a disk budget (default 2 GB); when the budget is
reached the oldest log files go first. Hourly check summaries are
kept for 90 days and daily ones for 730 days.

While the disk is full, Overview shows it under Needs attention and
monitoring goes on: notices and reminders are still sent, and incidents are
recorded once there is space. If Studio starts on a full disk, it tries every
five minutes to use the history folder again. A damaged history database is
moved, with the log files, to a `set-aside-…` folder inside the history folder;
history starts fresh and Overview says so until you delete that folder. When only
a log file is damaged, that file alone is moved there as soon as Studio meets
the damage: when it writes, searches or cleans up the logs, or removes a person's
name from them. Every search over that file's time, the first one and the later
ones, says that some results are missing, until you delete the folder.
Searches cover the other files, and when the file was the one being
written, the next event starts a new one. Overview says so until you delete
that folder. An export that meets
the damage is cut off; the next one covers the other files.

Checks run in their own worker thread, so a slow check never slows a
dashboard. If that worker stops, Studio starts it again after a short pause
and Overview › Studio shows what happened.
