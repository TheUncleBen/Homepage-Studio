# Changelog

Notable changes for people who run or use Homepage Studio. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Official releases
are named by UTC date, `YYYY.MM.DD` (`YYYY.MM.DD.1`, `.2` for later releases
the same day), and exist only once the owner has approved
an exact candidate; until then, changes are listed under **Unreleased** and a
build is identified by its source commit and image digest
([docs/VERSIONS.md](docs/VERSIONS.md)).

## [Unreleased]

### Upgrade notes

- **Take the new template.** Both stack templates changed: they now make the
  container's own file system read-only and add an in-memory `/tmp` of up to
  256 MB. Replace your `portainer-swarm.yml` or `portainer-compose.yml` with the
  new bundle's, and set again anything you changed in it. A new image on the old
  template still runs, but without the read-only file system. Or add the lines to
  your own file ([docs/UPGRADING.md](docs/UPGRADING.md#the-read-only-file-system)).
- **Reload open Studio pages after the update.** A save from a page opened
  before it can be refused with *This page is out of date. Reload it and try
  again.* A script of your own that posts such changes (sign-in settings, people,
  groups and their order, session policies, access lists, profile and
  preferences, Storage or Syslog, Operations items, a dashboard's logo, saved
  connections, widgets, looks and items) gets the same answer until it sends the
  loaded values too.
- **The oldest version that updates in place** is the candidate of 4 November
  2026 (`65f724c`). Older data needs a fresh install or a restore
  ([docs/UPGRADING.md](docs/UPGRADING.md)).

### First save wins, names in full, a read-only container

**Sign-in and administration**

- **When two administrators change the same setting, the first save stays.** The
  later save leaves that one setting out, saves the rest, shows the other
  person's value and says so in a notice that stays until you close it. This
  covers sign-in settings, people, groups and their order, session policies,
  Storage and Syslog, a dashboard's access list, your own profile and
  preferences, and saved items. It also covers monitors, maintenance windows,
  notification channels, saved searches, log sources, log alerts and a card
  monitor's notifications in Operations, and a dashboard's logo, saved
  connections, saved widgets and saved looks in the editor. A save from an older
  view never un-pauses a monitor. Where only one value is saved, such as a logo,
  a name or the group order, nothing is saved and the notice says so. Before, the
  later save won without a word
  ([docs/AUTHENTICATION.md](docs/AUTHENTICATION.md#in-studio)).
- **Saved connections need a recent sign-in.** Adding, changing, renaming or
  deleting one, or using one in a widget, asks you to confirm it's you if you
  signed in a while ago. What you typed stays.
- **Reset sign-in** has its own email, which says that your sign-in was reset; it
  used to read like an invitation.
- An emailed sign-in code is no longer in the email's subject.
- When the mail server's answer repeats the mail account's user name or password,
  they are left out of Activity, the log and the message on screen.
- An authenticator app can always be replaced, also when you have a passkey.
- Before you link accounts, Studio says when your name will change. The security
  alert says so too.
- When Studio refuses a change to the administrator or allowed groups because no
  administrator would be left, it says how to change them safely, and no longer
  asks you to sign in again after listing the group.
- **Activity** also lists devices Studio signed out, with the reason, and backups
  created, downloaded, uploaded, deleted and restored, and certificates trusted
  and removed. A restore no longer replaces Activity with the backup's copy.
- **Activity** also lists changes to dashboards, the archive retention, the
  default look, the platform CSS and saved items, snapshot restores, and a
  dashboard's saved connections added, changed or deleted. Entries say which
  fields changed and name the group, policy or dashboard
  ([docs/AUTHENTICATION.md](docs/AUTHENTICATION.md#activity-log)).
- **A missing `auth.json` keeps setup closed.** On a deployment where sign-in
  once started, first-administrator setup stays closed when `auth.json` is
  gone, also after restoring a backup made while sign-in was off. A new install,
  or sign-in turned on for the first time, still opens it
  ([docs/AUTHENTICATION.md](docs/AUTHENTICATION.md#lost-access-command-line-recovery)).
- A Studio page that can't load, for example while sign-in storage is
  unavailable, shows **Studio can't load right now** in a browser, instead of
  raw text or the dashboard's message.
- A save on a full disk says *The disk is full. Free space on the configuration
  or state volume, then try again.* instead of pointing to permissions.
- A person whose sign-in was reset reads **Reset link expired**, and a new link
  for them asks **New reset link?**; both used to speak of an invitation.
- Text typed in a person's, monitor's or source's dialog stays when an action
  such as **Unlink** or **Make a new token** leaves the dialog's subject in
  place. With nothing typed, the dialog closes as before.
- Unlinking your own single sign-on account in Administration ends that
  session, as My account does.
- In Safari, the notice after **Set as default for others** is no longer left
  under the dialog's buttons.
- Selects in settings rows show their arrow again. A dashboard's address draws
  one box round its prefix and its field.
- Fields and pills in dialogs have a slightly darker edge in Slate's light mode,
  and pills in coloured notices a slightly lighter edge in dark mode. A very
  light accent colour you type gets an edge on the main button, switches and
  checkboxes in light mode.
- **Sign out** asks first when something isn't saved yet. So do the dialogs on
  Studio's own pages before they close with something typed in them.
- When an account's email address changes, the old address gets the security alert
  too.
- A password reset link no longer works while local sign-in is off.
- Failed sign-in attempts are forgotten after 15 minutes without a new one.
- **A damaged list of current sign-ins no longer closes Studio.** The file is set
  aside and everyone signs in again
  ([docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#sign-in)).
- One name for each thing: **Session policy** and **Devices**, on every page and
  in Logs.
- Options that can't apply are hidden, such as **Sign out other devices** with
  only one device.
- You choose your own default dashboard on the Dashboards page. My account shows
  the choice, with a button that goes there.
- Each Studio page and Administration section has its own browser tab title.
- <kbd>Enter</kbd> saves in Storage, Syslog and the dialogs in Operations and
  Monitoring and logs.
- With sign-in on, `robots.txt` no longer names any dashboard's address.
- Administrators set the default dashboard for other people and groups on the
  Dashboards page (**⋯**, **Set as default for others**), on any dashboard that is
  not archived and for every person and group. People with the same name are told
  apart, and a save that stops half way shows what was saved. The person and group
  dialogs show the default, and can remove one that is archived. A row says
  *Unsaved* as soon as you switch it.
- Saving the administrator groups changes the role of people already signed in at
  once; before, it took until their next sign-in or provider check.
- Expired devices disappear from **Devices** and from the device count within the
  hour, also when their browser never returns.
- **Activity** lists a device signed out by **Devices at once** or by the
  5,000-device limit, with the reason `device-limit`.
- Buttons, row details, group titles, long names, addresses and log messages wrap
  on Studio pages and in Operations instead of being cut off.
- Leaving the page from a person's or group's dialog with unsaved changes asks
  first. So does leaving My account with an unsaved **Profile**. So does leaving
  with something typed and unsaved in **Sign-in settings**, **Storage**,
  **Syslog**, **Invite a person**, **New group** or a session policy.
- **Sign out** on My account, in Administration and in the editor no longer asks
  about unsaved changes after it has already signed you out.
- A notice about someone else's change stays when another setting with the same
  name is left out.
- <kbd>Enter</kbd> in Profile or the site's name with nothing changed no longer
  says it was saved.
- A person's dialog no longer shows an empty **Sign-in** heading.

**Editor and dashboards**

- A card that grows to show a long value name is drawn at its readable size
  from the start in the editor too, not first at the smallest size. Only the
  widget you are resizing keeps its current height while you drag.
- The lowest line of a value name no longer loses the tails of g, p, y and
  similar letters at the card's edge.
- **What someone else saved first stays.** When a change of yours no longer fits,
  it is left out, and a message above the board names each widget, stack or page
  to check. It stays until you close it. Before, some changes were dropped
  without a word ([docs/USING.md](docs/USING.md#saving-undo-and-redo)).
- **Edit**, **Size** and **Stack** pressed while something is being saved open
  once the save is in; they used to do nothing.
- One-click changes soon after someone else's save, such as **Duplicate page**,
  deleting widgets, placing a saved widget or restoring a hidden widget from the
  picker, go ahead on the newer dashboard. A delete changes nothing when the
  other person changed what it would remove.
- A new integration widget whose name is taken says which name it was saved
  under, for example *“Plex” is already in use. This widget was saved as
  “Plex 2”.*
- A damaged snapshot is listed in **Snapshots & restore**, and can't be chosen,
  restored or downloaded; before, it was hidden.
- A Redo that is no longer possible says the step can no longer be redone; it
  said undone.
- On a card too small to keep a value's name whole in the chosen arrangement,
  such as **Row**, an Auto arrangement that keeps it whole is used there.
- The small pictures of the other sizes beside **Desktop**, **Tablet** and
  **Phone** show the widgets' shapes without their names.
- **Icons come from Studio itself.** The Material Design (`mdi-`), Simple Icons
  (`si-`) and selfh.st (`sh-`) sets now ship with Studio, beside the built-in
  logos. Any other icon name, such as an icon newer than Studio, is downloaded once
  by the Studio server, kept and shown from there. Before, each viewer's
  browser fetched these from an outside address. `sh-` names ending in `.svg` or
  `.png` show the WebP picture. The included `sh-` icons are reduced to at most
  128 px; one downloaded later keeps its author's size
  ([docs/USING.md](docs/USING.md#icons)).
- A new page over the 20-page limit, and the widgets on it, stay in your tab until
  a page is deleted; everything else is saved. A stack taken apart onto that page
  that someone else moves is named in the notice.
- When the save before **Delete page** with its widgets fails, the dialog no longer
  stays on *Deleting…*; **Cancel** and **Delete page** work again.
- **Size**, **Create stack** and **Edit stack** no longer undo what someone else
  just saved without saying so. There is no message when both people made the same
  change to a stack.
- **Look**, **Size**, **Duplicate** and **Delete** for several widgets, pressed
  while the docked dialog saves, happen once it is saved.
- **An Investigate button on each card**, next to its status dot, for people with
  Monitoring or Logs on the dashboard.
- **Names are shown in full.** Card names, descriptions, headings and the names of
  values, bars and legends wrap instead of ending in an ellipsis, and the card
  grows if it must. A value's name gets smaller, down to 10 px, before a word in
  it is split. A dialog's title shows
  the whole name. So do a dashboard's top bar and its menus, which wrap long
  dashboard, page and account names like the bar on Studio's own pages. On a
  tablet the search bar stays in the middle where the names leave room, and moves
  aside only as far as they need.
- The editing bar no longer keeps saying *Not saved* after **Reload current
  configuration**.
- A value marked by a Homepage `highlight` rule on a **Solid** card sits on a
  plain plate with a strip in the level's colour, so it can be read. So does a
  value past one of its own **Rules**.
- A **Solid** card in your own colour stays readable while it shows an alert.
- Values and names on **Solid** cards in a Grid are easier to read; some **Strong**
  colours are slightly darker or lighter for it in light mode. On light **Medium**
  cards the description and value names stay softer than the values. In dark mode,
  the number that put a **Plain** or **Tint** card in alert is a lighter red.
- **Glass** cards no longer show when the page background is **None**.
- The name under a gauge and in a donut is shown in full; a donut with its legend
  off shows a long name under it. A pie's or donut's total stands beside it, not
  over it. The percentage inside a small donut is never smaller than 10 px.
- A gauge past a warning or problem level keeps its coloured arc.
- A card with only a name and the logo set above is drawn at normal size.
- *Last value* on a card uses the dashboard's language and your clock.
- Taking a widget's choice of values out shows its usual set in the preview at
  once.
- Status text is darker in light mode. Page dots, Play/Pause and other small
  controls have a larger touch area.
- An address a widget can't work without is marked *(required)*, and saving waits
  for it. Hoarder, Jellyseerr, Overseerr and Pi.Alert now have an address field.
- Changing a widget's `type` in its YAML is refused; before, the save went
  through and changed nothing. A widget update sent by hand, for a service or an
  information widget, can no longer change the type either.
- `true`, `false` and numbers typed in a new name and value row are saved as on,
  off and numbers.
- **Edit widget stack** offers to configure only the widgets you may edit.
- **Export dashboard** is under **Snapshots & restore**, beside the import.
- A size follows **All sizes** again once you set its values back; **Use All sizes
  here** is gone.
- **None** turns off the administrator's page background for one dashboard.
- More dialogs ask before they drop unsaved choices, and removing your own saved
  image or connection asks first. More dialogs save with <kbd>Enter</kbd>.
- **Change** on another saved connection asks before it drops what you typed.
- A page icon is a built-in or uploaded image, or a name from an icon set. A new
  outside address is refused; one already stored stays, and **No icon** on such a
  page no longer shows an error.
- Pages whose names give the same address are each linked by their own id, so a
  link keeps opening the same page after you reorder them.
- <kbd>Space</kbd> scrolls the live dashboard; it no longer opens search.
- A card's uptime shows up to two decimals, and 100% only when it is exact.
- Values with long or unusual names can be styled and charted.
- A dashboard whose saved look is empty opens with the default look. A snapshot
  with an unknown action no longer stops the snapshot list from opening.
- An unknown address below a dashboard, and a dashboard that is busy or can't be
  reached, show a Studio page instead of a bare error. So does a dashboard whose
  configuration folder is missing.
- A dashboard no longer fails to start when its renderer briefly answers with
  something other than its health report.
- When a connection test can't finish, it says so.
- A service's cookie is no longer sent after its own end, however often the
  widget refreshes.

**Monitoring and logs**

- **Log alerts and Similar together count each repeat at the time it happened.** A
  line that keeps repeating sets off an alert however long ago it began, and so
  does a burst that falls between two looks.
- **A full disk** shows under **Needs attention**. Reminders go on meanwhile, and
  history and logs start by themselves once there is space, also when Studio
  started on a full disk.
- **A damaged history database** is set aside whole and history starts fresh.
  Overview says where the old one is, with a notice for each set-aside folder.
- **A damaged log or sign-in log file** is set aside and logging goes on in a new
  one, instead of losing every event until the next day or month. Searches answer
  from the other files, also when the damage is in an older file. Every search
  over that file's time says that some results are missing, until you delete
  its set-aside folder.
- Removing a person clears their name from every healthy log file, also when one
  file is damaged.
- Opening a **Similar together** group shows its events also when they began
  before the chosen time.
- The stored *Write every* setting is now applied. One that is not a whole number
  from 1 to 30 counts as 2 seconds.
- Each Operations section has its own browser tab title, and the storage status
  shows its reason once.
- A monitor that comes back during maintenance is announced when the window ends.
- **A push monitor counts again from the end of a window or pause.** It goes
  down only when no ping arrives within **Expect a ping every** and **Then
  wait** from then; one that was late all through a long window used to go down
  as it ended. It leaves *Paused* as soon as it is resumed. One that never
  checked in shows *Not checked yet* after it, and one behind a parent that is
  down shows *Can’t check*. A down one names how long it has been silent.
- Test notices and Discord messages use the deployment's name.
- An alert or saved search whose `dashboard:` filter names no dashboard is
  refused when you save. An alert whose dashboard was renamed or deleted is
  listed under **Needs attention**.
- Notices give their time with the time zone.
- **Deleting a dashboard** pauses the monitors you added for it and stops its log
  sources. They stay listed under *Removed dashboard*, so you can move them to
  another one ([docs/MONITORING.md](docs/MONITORING.md#other-monitors)).
- Warnings and worse are kept when a source sends more events than its limit.
- **Not kept** in Overview also counts lines beyond the 1,000 held while Studio
  starts, and widget errors and syslog messages that are too large.
- A maintenance window added for now, or a one-off window, leaves the list a
  day after it ends. A daily or weekly window with the same **From** and **To**
  time is refused.
- Two syslog senders can't have the same address.
- Archived dashboards are no longer offered for new monitors, sources and
  maintenance windows.
- Old incidents that no monitor belongs to any more are closed at the next start.
- Numbers, dates and times in Operations follow your browser's language.
- Log events are accepted after the server's clock is set back.

**Running Studio**

- **Restored archived dashboards** count the time until automatic deletion from
  the restore, so they aren't deleted right after it.
- **Read-only container.** Studio writes only to its two volumes and to `/tmp`.
- **Icon downloads.** For an icon it has no copy of, the Studio server, not the
  viewers, may contact `raw.githubusercontent.com` (`sh-` icons) or
  `cdn.jsdelivr.net` (logos, `mdi-` and `si-` icons); a request from another site
  starts no download. Kept icons live in `icon-cache/` in the state volume, up to
  64 MiB, where the ones shown least recently make room for new ones, and are not
  in backups. A downloaded SVG may hold only plain filled shapes; any other is
  refused. When a source limits downloads, Studio pauses the downloads from that
  host for as long as it asks, at most 24 hours; the other host goes on
  ([docs/OPERATIONS.md](docs/OPERATIONS.md#downloaded-icons)).
- A restore cut off before it replaced anything is tried once more at the next
  start, and never a third time.
- When a restore brings back the record of an upgrade that was cut off, and that
  upgrade's backup can't be read, the log names the backup instead of saying
  nothing.
- The `renderer`, `writer` and `configuration` health checks no longer fail with
  sign-in on; the standard check runs in their place.
- Every workflow run checks the GitHub actions it uses against GitHub's security
  advisories.

**Documentation**

- The guides say what a restore removes, what stays open with sign-in off, how
  long a recovered administrator has for protected changes, and what to expect
  from an identity provider that doesn't state the sign-in time.

### Security updates

- **Widgets check HTTPS certificates** (since candidate 53ebc3b; earlier ones
  accepted any). A service with a self-signed certificate, or one from your own
  authority, can turn red after an update. Add the authority under
  **Administration › Trusted certificates**, or turn off **Check its
  certificate** for that one service
  ([docs/UPGRADING.md](docs/UPGRADING.md#services-with-self-signed-certificates)).
- **Dependencies.** Next.js 16.4.6, `ws` 8.23.2, and `fast-xml-parser` 5.12.1,
  `protobufjs` 7.6.6, `semver` 6.3.2, `es-toolkit` 1.53.2 and `@grpc/grpc-js`
  1.14.7 through overrides,
  for the advisories published after the last candidate (details in
  [docs/NATIVE-SOURCE.md](docs/NATIVE-SOURCE.md)).

### Fixes to sign-in, the editor, monitoring and backups

**Security**

- After sign-in, Studio only opens an address on its own site; a crafted link
  could send you to another one.
- Search no longer runs a link that is a script (`javascript:`); it shows the
  widget's page instead.
- An account that exists only through single sign-on can no longer add a
  password, passkey, authenticator app or backup codes, or sign in with ones it
  already has. Their local sessions end, except one from a command-line
  recovery link. Before, someone removed from every group at the provider could
  stay signed in that way. Local accounts, linked to the provider or not, keep
  all their sign-in methods.
- Every editor request at a dashboard's address is refused when it comes from
  another website. Links to the editor still open.
- More secrets are masked in logs: names such as `DB_PASSWORD`, values after a
  colon, quoted values and JSON fields. A very long message no longer holds up
  logging.
- Also masked: names such as `PGPASSWORD`, `passphrase` and `dbPassword`,
  passwords in `curl -u` commands and in addresses without a user name, and
  quoted values inside other quoted text.
- When a monitored service repeats a saved key in its answer, the key is masked
  in the notice, the incident and the monitor's history. The same goes for a
  notification channel that repeats a key in its error.
- Keys stay masked when a list of dashboards, a saved connection, a widget
  file or a secret file can't be read for a moment.
- Saved keys are also masked in lines logged while Studio starts or its
  monitoring engine restarts. A long line is masked before it is shortened, so
  no part of a key is left at the cut. A field name that holds a saved key, in
  what your apps send, is left out, and the answer shown by **Test now** for a
  DNS monitor is masked.
- With sign-in on, `/studio/live` and `/studio/health` no longer show the
  version.

**Sign-in and administration**

- A provider sign-in counts as recent only if the provider signed you in
  recently. Otherwise Studio asks you to confirm it's you before a sensitive
  change.
- An authenticator code works for one sign-in only, even when two arrive at the
  same moment.
- Administrators can no longer reset their own sign-in, which signed them out
  before the new link showed.
- With local sign-in off, Studio refuses any change that would leave no
  administrator who can sign in through the provider. That includes changing
  the administrator groups and unlinking the last administrator.
- After several wrong guesses, the right password works as soon as the wait is
  over; it no longer starts the wait again.
- When the identity provider can't be reached, **Sign in with …** returns to
  the sign-in page and says so, instead of showing raw text. Signing in after
  that, or after a sign-in that failed or was cancelled at the provider, still
  opens the page you asked for.
- With local sign-in off, the question before unlinking your own or someone
  else's provider account no longer suggests that local sign-in methods can
  still be used.
- After you confirm it's you, the change that asked for it finishes by itself,
  deleting a person, group or policy, unlinking and uploading a backup
  included. A change whose notice has been replaced by a later one isn't made.
  With two such notices on a page, each finishes its own change.
- A person's or dashboard's name can no longer reorder the words around it, on
  Studio's pages, in their tooltips and labels for screen readers, or in email,
  and long names wrap. A dashboard whose name holds a hidden text-direction
  character can be deleted for good by typing the name as shown. The
  deployment's name can't do this in the browser tab's title either.
- A trusted certificate's name is shown without backslashes, for example
  *Smith, Jones Home CA*.
- **Used** on a saved item names only dashboards you can open.
- New backup codes stay on screen until you say you have saved them.
- If the list changed in another tab, shortening the time archived dashboards
  are kept names any others it would delete, and asks before it does.
- A group order that can't be saved goes back to the saved order.
- **Sign out everywhere** no longer counts the session you are using.
- When a setting can't be saved, its control goes back to the saved value.
- What you typed or chose but haven't saved stays when the page redraws, for
  example because something else was saved: a note on an incident, your profile,
  sign-in settings, the default look, Storage and Syslog settings, and the
  other fields when you switch a new monitor's or channel's type and back.
  Unsaved Dashboard access changes also stay when you press that section again;
  leaving it still asks.
- A monitor's response time range, the monitor search, the incidents shown and
  the log search stay as you chose them when their section is drawn again.
  Leaving Logs just after typing no longer puts the search back in the address.
- Saving Storage, Syslog, the single sign-on groups or your profile changes
  only the settings you changed, so it no longer undoes what another
  administrator saved meanwhile. If you both changed the same setting, the
  first save stays (see [First save wins](#first-save-wins-names-in-full-a-read-only-container)).
- A custom search address that was refused no longer comes back when you choose
  another search engine and then **Custom** again; the saved address shows.
- **Add note** pressed twice on a slow connection adds the note once.
- Adding a passkey while you set up your sign-in no longer resets an
  authenticator app set-up you had started.
- An explanation you opened stays open when its page is drawn again.
- Archiving, restoring or deleting a dashboard works when the list changed in
  another tab. A rename still asks first.
- Errors show where you are: a failed backup download in its dialog, **Copy** on
  a log entry beside it, and Operations says why an editor can't open.
- Cancelling the "confirm it's you" page no longer says *Confirmed*.
- When the provider signs someone out, Activity names that person.
- Keyboard focus stays in place after a dialog closes or a group is moved.
  Choices fit a 320 px screen, and placeholder text is easier to read.
- Menus on Studio's pages open on their first item and follow the arrow keys.
  Focus also stays on a control that saves and redraws the page, stays inside
  an open dialog, and isn't taken from a control you have moved to since.
  Screen readers hear each switch by the words beside it.
- With sign-in on and an `http://` address, the container stays healthy, so the
  page that explains the HTTPS fix can be reached.

**Editor and dashboards**

- A change applied from **Size**, **Edit stack** or **Stack** is kept when
  another tab saved first, and no longer undoes what that save changed, on
  desktop, tablet or phone. It also applies when another widget took the chosen
  place, or a widget of the stack was deleted, meanwhile. What no longer fits is
  left out with a message.
- A move, size, stack or look changed in a tab that hasn't yet seen someone
  else's save is merged with it, instead of being refused or undoing theirs.
  Widgets in the way move down. What only they changed stays, such as a widget
  deleted, moved to another page or taken out of a stack; where both changed
  the same widget's size or look, the one saved last is used.
- The same goes for pages and stacks. When two people each add a page, both
  pages are kept, each with its own widgets. The order someone else gave the
  pages stays when you added or deleted one.
- A widget you move to another page while someone else arranges the tablet or
  phone layout keeps its place there when that is free, and otherwise goes to
  the end of the page; before, the save was refused.
- On a centred page, a stack that holds a widget from the right edge no longer
  stops the page from changing its grid or being deleted, or the stack from
  moving to another page.
- The editor no longer fails when a widget you ticked is deleted, or a stack
  taken apart, in another tab while **Look** for the selection is open.
  **Look**, **Size** and **Delete** keep to what is left, and close when nothing
  is.
- With the widget dialog docked beside the board, everything that would replace
  or close it asks before discarding what you typed: the page menus, the
  selection's buttons, **Widgets**, **Keyboard shortcuts** and **Done** too.
- A widget moved to another page keeps its place on a tablet or phone layout you
  arranged when that place is free on the new page; otherwise it goes to the end
  of the page, instead of on top of another widget.
- Deleting a page works when the page chosen for its widgets was deleted
  meanwhile: they go to a page that is still there and keep their sizes.
- Cancelling the browser's file picker no longer closes the dialog.
- Taking a stack apart on a tablet or phone no longer leaves widgets
  overlapping on desktop.
- **Size** uses the columns of the layout you are editing: tablet, phone or the
  centred grid.
- Two pages whose names shorten to the same address each get their own link. A
  broken page address no longer breaks the dashboard.
- Name and value lists, such as request headers, keep numbers, on/off and empty
  values when you edit another row. A text option left empty in YAML gets its
  text box, and a space in a number field is no longer saved as 0.
- Short and Compact values follow the dashboard's language (*1.234,5* in
  German).
- Pictures larger than 2 MiB upload, up to the server's own limit.
- Negative numbers are shortened too in languages that write their own minus
  sign, such as Swedish, Norwegian and Hebrew.
- Focus returns to where you were after adding a widget, making a stack, moving
  a widget to another page, naming or deleting a page, using Undo or closing
  search, and stays in a dialog when the control you used goes away. Escape no
  longer hides a dialog that still holds unsaved changes.
- The board waits while Undo, Redo, a delete or the widget dialog's changes are
  being saved. A move made in that moment used to show and then disappear. A
  page name confirmed in that moment stays in its field, to confirm again.
- The message about a page name that can't be used wraps and stays inside the
  window, under its field where there is room.
- Enter in a field of the Look dialog for several widgets applies it, as in the
  other dialogs. Enter in the search for saved looks or logos no longer
  applies or saves the dialog around it. Enter in the name of a new saved
  widget saves that saved widget, not the whole dialog.
- Dashboard settings show the page background the administrator set. **Remove**
  appears only for a background of the dashboard's own, and a background of
  *None* no longer offers picture settings.
- A colour that can't be read is reported, and the form doesn't save until it
  is fixed: status colours, chart colours and card colours alike.
- A closed section opens when a field in it stops the form from saving; before,
  the button seemed to do nothing.
- A saved widget's or connection's name that is already taken gets a message
  that says so, instead of *Another change was saved*.
- After **Update** on a saved look, keyboard focus stays in that look's row.
- Pressing Enter again on a button in a dialog that is still working, such as
  **Check now**, does nothing. Focus is back on the button once it's done.
- A list option, such as mount paths, keeps its numbers and on/off values when
  you edit another row.
- A saved connection no longer reads *A connection that no longer exists* while
  the list loads, and says why when the list can't be loaded. An image list
  that failed to load clears its error once it does.
- Changing one appearance setting is no longer refused because of another one
  written by hand in the YAML, `platformCss` included; that one stays as it is.
- Highlight colours for good, warning and danger values on Plain, Tint and
  Pattern cards, and **Delete** in the editor's menus, are readable in light
  mode.
- Eleven built-in logos, such as Rapid7 and Wikimedia, use their normal version
  on dark dashboards. Their light version isn't in the image, so the logo
  chooser showed a broken picture.
- Long names wrap in greetings and dialogs.
- A name for a value can be typed with spaces between words.
- An `https://` address that answers on a plain HTTP port is reported as a bad
  answer, not as an untrusted certificate. A port such as `:404` is no longer
  read as an error code.
- **Values it includes** offers exactly the values each widget shows. Arcane,
  FileFlows, GitLab, Healthchecks, Homebridge, LubeLogger and Syncthing Relay
  Server had wrong or missing choices.
- SparkyFitness shows the values you choose; before, choosing any left the card
  empty. If you chose or styled values on such a card earlier, choose them
  again.
- Values such as Homebridge's status and the CPU and memory of Proxmox and
  DiskStation can be added to a block under **Show**.
- Suwayomi with a category counts every value you choose; from the fifth on, the
  count was missing.
- Saved looks from older candidates that only held the default look convert to
  a valid look.

**Monitoring and logs**

- History of the monitors you added is kept when Studio starts slowly.
- A full disk no longer stops monitoring; the log says that results couldn't be
  saved. An outage is still shown and its notice sent at once, also where the
  history folder doesn't support write-ahead logging. Incidents that started or
  ended meanwhile are recorded, with their own times and the time their notice
  was sent, once there is space again. Reminders keep their interval meanwhile,
  and log alerts and certificate warnings are still sent, once.
- A log alert counts each repeat of a line, so a service that logs the same
  error over and over sets it off.
- **Similar together** in Logs counts every repeat of the events in a group, not
  only those of the newest one.
- A push monitor whose job stopped during maintenance goes down when no ping
  arrives within its period and grace after the window ends.
- An outage that goes from down to unreachable and back stays one incident.
- A paused group stays paused when a member fails.
- Widget and connection failures have their own source in Logs, and a failed
  **Test connection** records its reason.
- Editing a web monitor keeps the status codes it was saved with.
- A syslog sender is recognised however its IPv6 address was typed.
- A late retry of a *down* notice is no longer sent after the *up again*
  notice, and notices and counts say "1 minute", "1 monitor" and "1 task", not
  "1 minutes".
- Uptime shows 100% only when every check passed, and a monitor's days are
  named in the server's time zone. That zone is shown as UTC when it isn't
  known.
- A link to a monitor or an incident opens Logs for someone who has only Logs,
  instead of an error. A link to one dashboard's log lines shows that
  dashboard, and each section offers only the dashboards it can show.
- A slow answer no longer replaces a tab, monitor, response time range, list of
  incidents or log search you chose after it.
- Long names and values fit a 320 px screen.
- Removing a person also removes their name and network address from events
  logged moments before.
- Log events that were stored while the disk was full are no longer counted
  as not kept, and a line that couldn't be stored no longer hides its later
  repeats.
- A widget error reported by a browser is stored at its full length, up to
  8,192 characters, instead of its first 500. One too long to send, about
  16 KB, is left out and counted.
- Exporting logs over a slow connection no longer holds the whole file in the
  server's memory.
- If the list of dashboards can't be read, monitoring keeps its history instead
  of removing it.

**Backups**

- A backup no longer fails because a file was removed while it was being made.
- An uploaded backup that contains log files is refused.
- With sign-in off, a restore returns to Administration instead of the sign-in
  page, and its question no longer mentions people or signing in again.
- A backup holds every file as it was at one moment, even while someone saves.
  If the files never stop changing, Studio says *Studio’s files kept changing
  while the backup was made. Try again.*
- A backup made by a newer version of Studio is refused when you upload it, not
  only when you restore it.
- An upgrade that is cut off part-way no longer leaves half-converted data. The
  next start, of either image, puts the one before-upgrade backup back first,
  and a roll-back or a failed retry later restores that same backup. Work
  saved meanwhile on data from before 10 November 2026 is kept as a
  before-restore backup, which you can restore. At most three before-upgrade backups are kept, as the
  guide says.

**Documentation**

- The bundle's `READ-ME-FIRST.txt` has the steps for a new deployment and for an
  update.
- The guides match the app's labels and limits, and describe certificate checks,
  the four secrets, health answers and layouts for each size.
- The widget pages no longer state Homepage's limit of four values; Studio's
  cards show every value you choose. They call the setting **Values it
  includes**, as the widget dialog does, and name Suwayomi's four defaults.
- NextDNS is described by what it shows, queries by status, on its page and when
  you add the widget.
- A release's notes on GitHub describe installing and updating, with links to
  the guides.
- Development needs Node 22.16 or later.

### Releases and checks

- **Release names.** Official releases use the UTC date, `YYYY.MM.DD`, with
  `.1`, `.2` for later releases the same day. Promotion also moves the
  `latest` image tag and the `main` branch to the new release; neither
  exists until the first official release.
- **Following latest.** A bundle's templates run the digest they pin, or
  the image `STUDIO_IMAGE` names, such as
  `ghcr.io/theuncleben/homepage-studio:latest` to follow official releases;
  updating is then a redeploy with the image re-pulled
  ([docs/UPGRADING.md](docs/UPGRADING.md#following-latest)). If an older setup
  still sets `STUDIO_IMAGE`, that value now wins over the pinned digest: check
  it before updating.
- **Promotion.** GitHub refuses the workflow token a tag or branch move that
  changes workflow files, so the version tag and `main` are written with a
  release credential set up once by the owner; promotion stops before
  publishing anything if it is missing ([docs/RELEASES.md](docs/RELEASES.md#the-release-credential)).
  Candidates and promotion run on `implementation/native-dashboard`, so `main`
  can become the default branch after the first release.
- **New candidate checks.** Every candidate is now also tested as an
  in-place update from the previous delivered candidate, and the browser
  suite checks hostile names and text (long, right-to-left, emoji, markup).

### Readable configuration files, clearer dialogs and monitoring history that survives restarts

- **Readable configuration files.** Earlier candidates wrote every change to
  a new deployment's `services.yaml`, `settings.yaml` and the other YAML
  files as one ever-growing line. New deployments now get ordinary YAML, and
  data version 2 rewrites existing one-line files the same way at the first
  start (after the before-upgrade backup), keeping values, comments and
  `{{HOMEPAGE_VAR_…}}` references.
- **Lists of settings in the widget editor** (Custom API's Value mappings,
  Calendar integrations, Home Assistant's custom values, Prometheus metrics)
  are edited as JSON with the documented example, instead of a list of text
  the widget couldn't read. Fields with a Text/Settings switch, such as
  Request Body, show their input box.
- **No zoom on iPhone.** On touch screens no field's text is under 16px, so
  iOS no longer zooms into the page when a field is tapped.
- **Operations:** the Show menu and the monitor search match Studio's other
  controls.
- **Audit log:** saving sign-in settings or a profile without a change no
  longer records an event, and a change names only what changed.
- **Add a widget:** BookOrbit says what kind of app it is. Custom API's
  Display is a choice of Block (the default), List and Dynamic list.
- **Copy link to page** gives the page's address on the dashboard, not on
  the editor (which opened a missing page).
- **Stacks:** the "Updated … ago" note sits at the top, clear of the page
  dots and play button.
- **Editing:** on a card with no logo, the select box sits beside Move and
  Edit instead of over the first letters of the name.
- **A down card** keeps its reason and its time apart ("Name not found ·
  check the address · since 12:48").
- **Operations:** after a restart, card monitors show before every widget's
  numbers are collected.
- Selected text uses the dashboard's accent colour.
- **Administration:** Trusted certificates and Backups put their add
  buttons above the list, where People has Invite a person.
- **Administration:** a long username no longer widens a person's dialog
  past a phone screen. Session policy errors use the dialog's own names and
  units ("Idle sign-out must be 5 minutes to 90 days…"), a duration such as
  1.5 hours is accepted, and "Confirm it's you after" has a label for
  screen readers.
- **My account:** when the authenticator app is your only second step, it
  offers Replace (for a new phone) instead of a Remove that Studio then
  refused; your last passkey says it stays until another way is added.
- **Monitoring history survives restarts and updates.** Every start cleared
  each card's status history, response times and down-since time, because
  old monitors were tidied away before the dashboards' cards were read
  again. Card history is now kept until its dashboard has been read.
- On phones, dialogs in Administration and My account no longer pop up the
  keyboard as they open. Replacing an authenticator app sends a "replaced"
  email, and session policy messages clear as soon as you edit a field.
- In long dialogs on phones (New monitor), an error shows in view above the
  buttons instead of below them, and a third button (Save after Cancel and
  Test now) takes the full row.
- **Logs:** a search that finds nothing because of a typo (`sourc:`, an
  unknown level, an open quote) says what to fix.
- **Maintenance windows can cover cards.** A window (say, a router update)
  can include the monitors that come from your cards, not only ones added
  under New monitor.
- **Log alerts** refuse a search that could never match (an unknown filter
  or level, or an open quote) and say what to fix, instead of saving an
  alert that never fires. An email channel says when Studio's email
  settings aren't set, so nothing would be sent.
- On phones, choices in every Studio dialog share the width, so Dashboard
  settings › Refresh no longer runs past its panel.
- The stack dialog's **Add an existing widget**, snapshot names and a few
  messages say "widget" like the rest of the editor, not "panel".
- On the narrowest phones (320 px), Administration › Monitoring and logs no
  longer scrolls sideways, choices in Studio's own dialogs (Maintenance ›
  When) fit their row, and Dashboard settings › Tab icon keeps Choose in
  view.
- fast-xml-parser (reached through gamedig, for game server widgets) is
  updated to 5.12.0 for GHSA-474x-hrwr-fgx4.

### Upgrades keep your data

- **Updating is changing the image digest** ([docs/UPGRADING.md](docs/UPGRADING.md)).
  Studio records the version of its stored data and, at the first start of
  a newer image, saves a `…-before-upgrade` backup and converts what
  changed, by itself. A failed step puts the data back and stops, so Swarm
  rolls back; an image older than the data refuses to start instead of
  misreading it. Monitoring history is kept and updated the same way rather
  than set aside.
- **Old widget looks are converted.** Data from candidates up to 53ebc3b
  could hold widget looks from before the block widgets (Hero/Quiet, Show
  as, a value's Hero/Hidden/Number). Since 4575c4c a dashboard holding one
  refused to load (`CONFIG_NOT_READY`, “Unknown widget look setting:
  layout”). The first data version turns each into the blocks that draw it
  the same way, in boards, saved looks, saved widgets, snapshots and the
  dashboard card look.
- **A dashboard that can't load says why.** Opening it in a browser shows a
  “This dashboard can't load right now” page instead of raw JSON; people who
  can arrange it (with sign-in on) also see the reason, which the log records too.
- **Chart legends wrap** onto more lines instead of running out of the card,
  so a chart of many values no longer shrinks its Big number to a sliver.
- **Appearance on a phone:** the Cards › Fill options share the width
  instead of running past the panel.
- **A rollback right after an upgrade is automatic.** Until a new version has
  run for four minutes its upgrade is unconfirmed; if Swarm rolls back in
  that time, the previous image puts the before-upgrade backup back itself.
  A restore cut off half-way is finished at the next start.
- **Older exports import.** A dashboard export, snapshot or saved widget
  from before the block widgets has its looks converted on import.

The upgrade notes in older entries below are history only.

### Rows that scale, log search as you type, missing intermediates fetched

- **Rows scale with the columns** (mock-ups v4, board 5;
  [docs/USING.md](docs/USING.md)). A row is 36 px when the board is as wide
  as on a 1440 px desktop, 820 px tablet or 390 px phone screen, and grows
  or shrinks with the column width elsewhere (18 to 45 px), so a widget keeps
  its shape on a wider or narrower screen instead of only getting wider.
  The editor, the live dashboard and the Dashboards page previews use the
  same rule. Homepage's own information widgets (Resources, Greeting, …),
  service tiles and bookmarks grow only by what their content needs where
  they would be cut, to the pixel rather than a whole row; the widgets
  beside one that grows stretch to match, so no gap opens under them.
- **Logs search as you type** ([docs/LOGS.md](docs/LOGS.md#searching)). One
  box searches as you type; Level, Source, Service and Problem are chips
  (one choice each, **Any** to clear), and the address keeps the search. A
  line in a widget's Logs block, or **Show in Logs** in Investigate, opens
  Operations › Logs showing only that widget, as a chip you can take off.
- **Missing intermediate certificates are fetched**
  ([docs/DEPLOY.md](docs/DEPLOY.md#trusted-certificates)). A server that
  sends only its own certificate now works with only your root authority
  trusted: Studio fetches the intermediate from the certificate's
  `http://` CA Issuers address (16 KB, 4 s, no redirects, remembered) and
  uses it only if it leads to a certificate already trusted. Widgets, Test
  connection, Check now, status checks and web and certificate monitors.

### Widgets you shape: blocks, any size, a note when a size can't fit

- **Show tab** ([docs/USING.md](docs/USING.md#how-a-widget-looks)). A widget
  is built from up to 12 blocks: big number, numbers, quiet numbers, pie,
  bars, chart over time, gauge, response time, status and (with logs access)
  logs. Each block has its own values and style, with a live preview.
  **Settings for** keeps one set for all sizes or a set per size (small,
  wide, tall, regular, large).
- **Any shape, never clipped.** A widget shrinks continuously down to the
  smallest size its settings allow. Text shrinks before anything is cut;
  where a layout still can't fit (on a phone, for example) the widget grows
  taller and the widgets below move down. Resizing stops at the last size
  that fits, and with the widget's settings open a note says why, with
  one-tap changes (hide labels, allow smaller text, let blocks sit
  automatically, and others) for the size being set up.
- **Stacks** have no header bar: the widget fills the stack, with page dots
  that jump to a widget and a small Play/Pause at the bottom. The stack-title
  picker is gone; the dots replace it.
- **Every dropdown** in Studio uses the themed list, with type-ahead.
- **Tabs in the widget editor**: Data, Show, Look and Behaviour, with
  Duplicate, Save as a saved widget and Delete under **⋯**.

### Connection tests, faster first numbers and card fixes

- **Test connection** tries each of the widget's own plain reads in turn, so
  widgets such as pfSense API v2 and Portainer no longer fail a test while
  they work.
- A certificate failure names the certificate the address sent and whether
  its issuer is trusted. A trusted certificate may end the chain, as in
  browsers.
- Status, response time and charts appear within seconds after a change,
  instead of at the next minute's round.
- `TIMEZONE` in the Portainer deployment files (passed to the container as
  `TZ`). Default retention: logs 30 days, sign-in and audit events 365 days.
- A swipe on a stack is announced to screen readers only.
- A save asks only newly charted widgets for their first numbers, instead
  of polling every integration on the dashboard again; one collection per
  dashboard runs at a time.
- In a widget's Logs block, an error reported by someone's browser says
  whose browser sent it, and a report naming a widget that isn't on the
  dashboard isn't shown as that widget's line. The log store has a new
  index for the block's search (a fresh log store on this candidate).
- With the widget editor docked, the board keeps its width and the card
  being edited scrolls into view beside the panel; the size shown is the
  real one. While resizing, the selection bar and widget tools step aside.
- A widget's name and the reason it is red wrap only between words; a
  widget never shows a word broken in the middle or a line cut off.
- A new Resources widget starts showing CPU and memory, instead of an
  empty card; with nothing chosen it says to pick what to show.
- **Duplicate** keeps every setting of the widget it copies; the copy
  was saved with only the settings changed in the dialog.
- **Widgets** pressed while a docked widget's save is still landing opens
  once it has, instead of doing nothing. Homepage's own information
  widgets (Resources, Search…) sit in the middle of their card's height.
- A block with no values (for example a one-value widget's default
  Numbers) is left out on the dashboard; while editing it still says what
  to pick.
- Charts draw from the first number, before Save, and a pie of picked
  counts draws them even when the widget's other values are percentages.
  Changing a block to a pie starts it with the largest group of values in
  one unit.
- While editing, a widget's select box takes its logo's place and Move and
  Edit take the response time's, so nothing moves or is cut when they show;
  a stack's select box sits beside its page dots.
- A widget whose header shows only its logo keeps the logo however narrow
  it gets.
- Auto picks the largest text that fits; the column choices go up to the
  number of values; the size note gives the size in pixels.

### Built-in monitoring and logs; a docked widget editor, saved items and filler widgets

- **Monitoring** ([docs/MONITORING.md](docs/MONITORING.md)). Every card with
  a status check gets its own monitor, so every browser shows the same status.
  Administrators add web, port, ping, DNS, certificate, push (heartbeat),
  Docker and group monitors, with incidents, **I'm on it**, notes,
  maintenance windows and notifications (email, webhook, ntfy, Gotify,
  Discord, Slack, Teams, Telegram, Pushover, Matrix, Home Assistant,
  Apprise). Nothing else to run beside Studio.
- **Logs** ([docs/LOGS.md](docs/LOGS.md)). One searchable log of Studio,
  each dashboard's widgets, monitors, sign-in and administration events, and
  anything your apps send over HTTPS or devices send by syslog. Secrets are
  masked before storage; administrators can export and set alerts.
- **Operations**, from the name menu, for administrators and for people an
  administrator gives **Monitoring** or **Logs** on a dashboard (Dashboard
  access). Each dashboard's monitors and logs stay separate. With sign-in off
  Operations, export and log intake are switched off.
- **Investigate**: right-click or long-press a widget (also inside a stack)
  to see its status check and latest log entries.
- **Docked widget editor** beside the board on wide screens; **Saved items**
  under My account and Administration; Studio's own heading, note, picture
  and spacer widgets; **Show on** desktop, tablet or phone per widget.
- **Search** in the top bar; results open in the same tab by default.
- Status checks use the widget's own connection address, with **Check now**;
  value boxes in a balanced grid or a chosen number of columns.
- **Trusted certificates** can be stored in Administration. Monitors use
  them for web and certificate checks; widgets use them since candidate
  53ebc3b.

### A layout per size, a sectioned widget dialog, saved widgets and looks

- **A layout for each size.** Tablet and phone layouts are made from desktop
  and follow it until you move or resize a widget on that size; from then
  that size keeps your arrangement. Desktop never moves because of a phone
  or tablet change. The editing bar has a **Desktop / Tablet / Phone** switch
  with small pictures of the other sizes and **Follow desktop again**.
- **Even or centred grid** per page (24 or 25 columns), with a centre line,
  snap and **Centre in row**.
- **Resizing moves only that widget**, to the nearest free space if it no
  longer fits. An integration card can shrink to a small square (3 × 3,
  was 6 × 4); its values fold, and **+N more** sits beside the values that
  stay when there's room.
- **The editor saves as you go.** The bar has **Done** only and says
  *Saving…*, *Saved* or *Not saved yet, retrying*. **Undo** and **Redo** step
  through the whole editing session on the server, deletes included, and a
  save that meets someone else's change keeps both instead of being refused.
- **Every widget is self-contained.** No Group or Service picker: Studio keeps
  one fixed group in `services.yaml`, and a widget's name, link and status
  check are edited with it. A service with a widget is one card.
- **Widget dialog in sections**, one open at a time and each summarised:
  Connection, Values and charts, Look, Status and behaviour, Page,
  Management (Duplicate, Save as a saved widget, Delete) and Setting up. The
  widget is drawn on top at its real desktop size; drag its corner to resize.
- **One Values list** with every value the integration provides, in your
  order, as Hero/Below, Shown, or Chart/Number, or Hidden. It keeps the
  widget's `fields` in step with what the card shows. Homepage's four-value
  limit no longer applies inside Studio cards; values that don't fit fold
  away behind **+N more** instead of scrolling. Widgets that draw their own
  content, such as an embedded page or a calendar, are not folded and scroll
  as before.
- **Saved looks** in one list with a search, saved **Just me** or for **This
  dashboard**, and **Manage saved looks** to rename, update (optionally on
  every widget using it) or delete.
- **Saved widgets**: a widget's configuration (never its size or place),
  saved **Just me**, for **This dashboard** or for **Everyone**, and placed
  from the new **Saved** tab of *Add to your dashboard*. Administrators save
  them; people who can arrange a dashboard can place them too.
  Their settings and keys stay on the server.
- **Add to your dashboard** has All, Integrations, Information, Links and
  Saved tabs, a description for every integration, and **Back** with your
  search kept.
- **Setting up** shows each secret's exact Docker secret name, variable and
  `{{HOMEPAGE_FILE_...}}` reference with **Copy** buttons.
- **Widget controls inside the card**: select box top left, Move and Edit top
  right; a selected widget gets an accent edge.
- **Archived dashboards can be deleted for good** (type the name to confirm),
  and are deleted automatically 7, 30 (default) or 90 days after archiving,
  or never.
- **Homepage v2.7.0** (adds NetBird). Settings → About shows the Homepage
  version Studio is built on.
- **Administration** no longer shows a standing *Confirm it's you* banner; a
  change that needs a fresh sign-in asks at that moment. It names a proxy
  that forwards requests Studio doesn't trust, and activity records the
  address of the person who made a change.

### Pages, widget looks, charts, saved connections and search

- **Pages.** A dashboard has up to 20 pages, shown as tabs; each widget and
  stack belongs to one. Pages can be renamed, reordered, duplicated with
  copies of their widgets, and deleted. The board is now 24 columns of 36 px
  rows (16 on tablets, 8 on phones). Board version 3 needs a new deployment.
- **Widget dialog with a live preview** and per-widget **Look**, **Status**
  and **Behaviour**, with dashboard-wide **Widget defaults**. A widget stores
  only what differs from the defaults, and offers only choices that apply.
- **Charts.** **Show as** draws a widget's numbers as numbers, a table, a
  line, area or bar chart, a donut, a pie or a gauge. Hero numbers can show a
  trend, values can have warning and problem colours, and line, area and bar
  charts open full size. Studio collects the numbers once a minute, only for
  widgets that need them, and keeps them for 7, 30 or 90 days (30 by default).
  **Status history** shows a bar for each status check and the uptime.
- **Saved connections** keep a service's address and key once for any widget,
  per dashboard or *Just me*. Keys are write-only. They are stored in plain
  text in the state volume, so whole-deployment backups contain them.
- **Test connection** in the widget dialog sends the widget's first request
  and says in plain words whether it worked.
- **Search** across every page and the web with each person's own engine
  (Google by default) replaces Homepage's Quick Launch. **My account → Search**
  and **Display** hold each person's preferences.
- **Built-in backgrounds and patterns** and an **image library** per
  dashboard (and *Just me*) for logos and backgrounds. Homepage's own
  background and colour palette settings are no longer offered; Studio's
  appearance decides.
- **Offline logos.** 128 px copies of the Dashboard Icons logos (about
  14 MB) ship with Studio, so built-in logos show without internet access.
- **Starter templates** for a new dashboard: Homelab, Media or Family link
  tiles at placeholder `home.arpa` addresses, plus a clock and weather.
- **Editing.** A widget menu (right-click or hold), multi-select with a
  selection bar, saved looks, Tidy up, snap guides and a freshness note with
  **Refresh now**. On a phone a widget's controls show only after you tap it.
  One editing bar holds Widgets, Tidy up, Undo, Redo, **Save**
  (<kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>S</kbd>, keeps editing), Cancel and Done.
- **Full view** of a chart has time and value axes with gridlines; percentages
  get their own axis on the right. A chart's time range starts where its
  collected data starts.
- **Follow device** is the default mode for new deployments.
- **Date & Time** in a card shows the time large with the date under it, and
  its options are choices (Time, Date, Text size) rather than raw settings.
- **Email** is one centred card: the logo and name at the top, the heading,
  the button and the written-out link centred, the footer inside the card.
- **Big logos are shrunk, not refused.** A PNG, JPEG or WebP logo over
  256 KiB is resized in the browser (512 px, WebP) and the message says how
  much it was shrunk. An SVG over 256 KiB is still refused.

### Polished Studio pages, backups in the app, email in Studio's look

- **Studio's pages are iOS-style grouped lists.** My account, every
  Administration section (People, Groups, Dashboard access, Session policies,
  Sign-in settings, Appearance, Backups, Activity), the widget dialog and
  dashboard settings, the widget stack editor, **Position & size** and the New
  and Duplicate dashboard dialogs. Explanations sit behind info buttons; switches replace
  checkboxes; actions are buttons, not links. Studio's own pages follow the
  platform's default look.
- **Visible fields** starts as one switch, **Use the widget's default
  fields**, turned on; turning it off shows the fields to pick and order.
- **Administration lists its sections down the left**, like macOS System
  Settings. On a phone it opens on a grouped list of the sections, like iOS
  Settings: tap one to open it, and **Administration** at the top (or the
  phone's back gesture) returns to the list.
- **Top bar.** **All dashboards** and **Administration** are in the menu
  under the name at the top left; the account menu stays on its own.
- **Dashboards page** is a list of equal rows, each with a preview drawn from
  the dashboard's saved layout, colours, tile names and icons. It shows no
  live data and never starts the dashboard, so the page stays fast with any
  number of dashboards. Studio's pages may load icons from Homepage's icon CDN
  (`cdn.jsdelivr.net`). Less common actions are in each row's **⋯**
  menu.
- **Saving the default look** shows at once in open dashboards and Studio's
  pages, with no cache clearing.
- **Backups and restore in Administration → Backups**: create, download,
  upload, restore and delete whole-deployment backups, kept in the state
  volume. A restore saves a *before restore* backup, restarts Studio and signs
  everyone out. `node server/backups.mjs` does the same from a shell
  ([docs/OPERATIONS.md](docs/OPERATIONS.md#backups-in-the-app)).
- **Widget Version field** is a choice between the releases each widget's
  documentation lists, such as *Before 2025.8.0* and *2025.8.0 or later* for
  Authentik, with Homepage's default chosen until you pick another.
- **Visible fields** in the widget dialog is a list of switches you can
  reorder, and each widget has a **Setting up …** guide. The
  [widget reference](docs/widgets/README.md) lists every widget.
- **Email** is HTML in Studio's look, with the logo, one button (the link is
  written out underneath too) and a plain-text copy. Subjects are in title
  case, and each security alert says what happened in its subject.
- **Single sign-on.** Only the administrator and allowed groups (and provider
  groups added by name) come over from the provider. A linked account takes
  the provider's name as well as its verified email. Everyone can change
  their own username in **My account**, and an administrator can change anyone's;
  either way the person gets a security alert. Confirming it's you through the
  provider needs a fresh sign-in there.
- **Backups** are refused when Studio's files are larger than the 256 MiB a
  backup in the app can hold, and restored files are always readable only by
  Studio.
- **`STUDIO_FRAME_ANCESTORS` adds origins** to `'self'` instead of replacing
  it, so pages on Studio's own address can always frame a dashboard.
- **Docs.** Authentik sign-in policy and token lifetimes
  ([docs/IDP-AUTHENTIK.md](docs/IDP-AUTHENTIK.md#sign-in-policy-and-token-lifetimes)),
  framing explained with Home Assistant as an example
  ([docs/REVERSE-PROXY.md](docs/REVERSE-PROXY.md#framing)).

### Studio at /studio, a deployment name and logo, a platform default look

- **Studio's own pages are under `/studio`**: Dashboards at
  `/studio/dashboards`, My account, Administration and sign-in. `studio` can't
  be a dashboard address.
- **The main dashboard's address is chosen at first use.** A new deployment's
  main dashboard has no address; the first administrator (with sign-in off,
  the first visitor) is asked for one, suggested `dashboard`. New and
  duplicated dashboards suggest the first free of `dashboard`, `dashboard-2`, ….
- **Dashboard cards** show who can open each dashboard (administrators) and
  when it last changed.
- **Deployment name.** `STUDIO_DEPLOYMENT_NAME` (default *Homepage Studio*),
  changeable in **Administration → Sign-in settings**, names the deployment on
  Studio's pages, the sign-in page, tab titles, email and passkey prompts.
- **Logo and favicon.** Studio has a logo, also its favicon and app icon. Anyone
  who may arrange a dashboard can upload that dashboard's own logo; it shows
  in the top bar and as the dashboard's tab icon. Duplicates keep it. An SVG
  logo with scripts, embedded HTML, event handlers or outside references
  (including stylesheet imports) is refused.
- **Tab titles.** A dashboard without its own title in `settings.yaml` shows
  its name in the browser tab.
- **Top bar.** The name opens a dashboard switcher; Dashboards,
  Administration and the account menu fold into the menu on phones.
- **Platform default look.** **Administration → Appearance** sets the display
  mode, accent, background image and platform CSS for every dashboard. Each
  dashboard follows each setting until it sets its own; platform CSS loads
  before a dashboard's `custom.css` and can be switched off per dashboard by an
  administrator. With sign-in off, Administration shows this page.
  Saving it asks for a recent sign-in, like other sensitive administration
  changes.
- **Groups** can be reordered by dragging, as well as with the buttons.
- **Environment example and stack files** list the required settings first
  and the optional ones below.
- Removed: conversions for older registries, layouts and snapshots, and the
  old `STUDIO_SMTP_FROM` setting (use `STUDIO_SMTP_FROM_ADDRESS` and
  `STUDIO_SMTP_FROM_NAME`).

### Linking local and Authentik accounts, a prepared administrator, groups set ahead

- **Prepared administrator.** `STUDIO_ADMIN_USERNAME` (and optionally
  `STUDIO_ADMIN_EMAIL`) with the new `studio_admin_password` Docker secret
  create the first administrator once, on the first start. The first sign-in
  must add a passkey or authenticator app, and the open setup page is off.
  Studio ignores the seed as soon as any account exists. Put `off` in the
  secret to keep creating the administrator in the browser. **All stacks need
  the fourth secret** (`off` for an existing deployment).
- **Groups from the deployment.** `STUDIO_OIDC_ADMIN_GROUPS` and
  `STUDIO_OIDC_ALLOWED_GROUPS` set the administrator and allowed groups;
  while set they're read-only in Studio.
- **Sharing before the first sign-in.** Groups named in those lists appear
  under **Groups** at once, and any other provider group can be added by its
  exact name, so dashboards can be shared with it before anyone in it signs in.
- **Linking.** A person links their own local and Authentik accounts from
  either side: a local sign-in (or a claim of the local account) within
  5 minutes, then a fresh Authentik sign-in, then a confirmation page. A
  separate Authentik account Studio made earlier is merged into the local one.
  The local email follows the Authentik email and is read-only while linked;
  the password never changes. Alerts go to the old and the new address.
- **Verified emails only.** Studio uses a provider's email only when
  `email_verified` is `true`. Authentik 2025.10 and later sends `false` by
  default; [docs/IDP-AUTHENTIK.md](docs/IDP-AUTHENTIK.md#email-addresses)
  shows the mapping, and **Sign-in settings** warns when an unverified email
  arrives.

### Docker secrets, a shared proxy network and a rewritten deployment guide

- The templates read the encryption key, the single sign-on client secret and
  the mail password only from Docker secrets (`studio_auth_key`,
  `studio_oidc_client_secret`, `studio_smtp_password`; on Compose, files in
  `STUDIO_SECRETS_DIR`). They no longer pass `STUDIO_AUTH_KEY`,
  `STUDIO_OIDC_CLIENT_SECRET` or `STUDIO_SMTP_PASSWORD` as variables, and
  `portainer.env.example` holds no secrets.
- A secret you don't use holds the word `off`. Studio now treats an empty or
  `off` client secret or mail password file as unset, refuses to start with an
  empty or `off` encryption key file, and names the secret when single sign-on
  is configured but its secret says `off`.
- The templates publish no port. Studio joins an existing network shared with
  the reverse proxy (`STUDIO_NETWORK_NAME`, default `homepage-studio`) and the
  proxy forwards to `homepage_studio:3000`. `STUDIO_PORT` is gone;
  REVERSE-PROXY.md shows how to add a port back for a proxy outside Docker.
- DEPLOY.md is rewritten as one top-to-bottom guide for Docker Swarm with
  Portainer, Nginx Proxy Manager and optional Authentik. New
  [IDP-AUTHENTIK.md](docs/IDP-AUTHENTIK.md) covers every Authentik field and
  the Studio settings that finish single sign-on, and
  [IDP-OTHERS.md](docs/IDP-OTHERS.md) covers other providers.
  REVERSE-PROXY.md adds Caddy, Traefik and nginx examples, and
  DEPLOY-COMPOSE.md follows the same secrets-and-network setup.

### Deployment settings and storage

- `portainer.env.example` now lists every setting the templates pass, each
  with a short comment and its default, and the bundle's copy is generated
  from it (it used to be a shorter hard-coded list). The templates now also
  pass `STUDIO_OIDC_SCOPES`, `STUDIO_OIDC_GROUPS_CLAIM`,
  `STUDIO_OIDC_REFRESH_MINUTES`, `STUDIO_OIDC_ALLOW_HTTP`,
  `STUDIO_SMTP_SECURE` and the `_FILE` forms of the three secrets.
- New `STUDIO_CONFIG_PATH` and `STUDIO_STATE_PATH` bind mount host directories
  (owned by UID/GID 1000) instead of the named volumes. DEPLOY.md explains
  using them on shared storage such as CephFS, and why the node pin stays.
- REVERSE-PROXY.md explains running without a published port when the proxy
  reaches Studio over a Docker network, including `STUDIO_TRUSTED_PROXIES`.

### Sign-in and access control

Owner direction, 23 October 2026. Full guide:
[docs/AUTHENTICATION.md](docs/AUTHENTICATION.md).

- **Upgrade notes.** Sign-in is **on by default** and needs an `https://`
  `STUDIO_PUBLIC_ORIGIN` (`http://localhost` works for testing). On plain HTTP
  elsewhere, Studio starts but shows only a page explaining the fix; set
  `STUDIO_AUTH=off` to keep proxy-based access control instead. After
  updating, open Studio straight away: every dashboard stays locked until the
  first visitor creates the administrator
  ([docs/UPGRADING.md](docs/UPGRADING.md)).
- Local accounts with passkeys, authenticator apps, backup codes and an
  optional emailed code; a password alone never signs in.
- Single sign-on through Authentik or any OpenID Connect provider, with
  administrators and allowed people mapped from provider groups, local
  accounts that can be turned off, and back-channel logout. Studio requests
  `offline_access` so it can re-check groups while people are signed in;
  Authentik needs that scope mapping on the provider. New accounts are created
  at first sign-in only for people in an allowed or administrator group.
- Dashboards shared per person or group to **view** or **arrange**; widget
  settings, files, custom code, imports and sharing stay administrator-only.
  The editor hides what each person can't use.
- Invitations, password resets and security alerts by email (optional), per
  person and per group session policies, an activity log, and command-line
  recovery.

Changes since the candidate built from commit `853da108`. Touch editing works
on the whole panel now, not just its title bar, and several safety, wording
and security fixes land, including the Next.js 16.4.2 security update.

### Upgrade notes
- Replace the whole stack template with the new bundle's, as usual
  ([docs/UPGRADING.md](docs/UPGRADING.md)). The templates now add
  `init: true` and `cap_drop: [ALL]`, and the Compose template
  `no-new-privileges`.
- **Dashboards can no longer be shown in a frame on another site by
  default.** If you embed one, for example in a Home Assistant panel, set
  `STUDIO_FRAME_ANCESTORS` before you update
  ([docs/REVERSE-PROXY.md](docs/REVERSE-PROXY.md#framing)).
- No other new settings. Volumes, dashboards, layouts and snapshots carry
  over unchanged. A snapshot made by this version and exported records what
  made it; the earlier candidate refuses such a file, so import it with this
  version or newer.

### Added
- **Touch hold and swipe on the panel body.** On a phone or tablet, holding
  anywhere on a panel picks it up (a stacked widget picks up its stack), and
  swiping sideways on a stacked widget changes the slide. Vertical swipes
  still scroll the page. Touches that start on something the widget handles
  itself (links, buttons, form fields, embedded pages, media, charts, and
  anything that scrolls sideways) are left to the widget.
- **Cancel asks first.** Leaving edit mode with unsaved moves, sizes or stacks
  asks *Discard unsaved changes?*, with **Keep editing** selected.
- **Readable information-widget titles**, from Homepage's own names and
  numbered in configuration order: *Date & Time*, *Date & Time 2*, instead of
  `datetime` twice.
- **YAML errors say where**: *... contains invalid YAML at line 12, column
  3.* The message never repeats the line's text.
- **A page for dashboards that aren't there.** Opening a renamed, archived or
  unknown address shows *This dashboard isn't available* with a link to the
  main dashboard, instead of raw JSON.
- `STUDIO_FRAME_ANCESTORS`, to allow other sites to frame a dashboard.

### Changed
- **Position & size** keeps what you type while you type it, flags an
  out-of-range value, and only corrects a field when you leave it.
- On a phone, **Delete** brings its confirmation into view and focuses
  **Keep it**.
- The edit-mode selection checkbox is easier to hit (24 px, 44 px on touch
  screens).
- The dashboard settings button shows sliders instead of a sun.
- When someone else saved while you were arranging, the message now says that
  reloading discards your unsaved arrangement.
- Each **Move out** button names its widget for screen readers; Play/Pause
  no longer announces its state twice.
- At 8 columns (tablets, unfolded foldables, zoomed-in desktops) the board
  becomes two-up: a panel up to half the desktop width is half the tablet
  width and a wider one is full width, so lines fill. Panels keep their
  reading order (a row of three becomes two, then one) instead of stepping
  into a checkerboard, and Left/Right in edit mode move a panel one reading
  position.
- On a phone, a vertical swipe on a panel body scrolls the page again in
  current Chrome; only a panel whose content really scrolls keeps the swipe.
- Links inside panels keep the iPhone and iPad long-press link menu; other
  panel text stays unselectable on touch so a hold selects the panel.
- **Snapshots & restore** names what made each snapshot and how long ago
  ("Appearance and settings saved · 5 minutes ago"); older snapshots read
  "Saved change". Closing the dialog with a picked, unimported backup asks
  first and names the backup.
- In the content picker's **All** view, widgets that exist as both an
  information and an integration widget say which one they are.
- The Custom API information widget shows the same "no mappings yet" hint as
  the integration widget.
- Keyboard: Tab moves through panels and stacks in reading order; the
  **Discard unsaved changes?** prompt for an arrangement focuses **Keep
  editing**; Options/Advanced YAML and field errors are announced to screen
  readers; a selected stack is outlined like a selected panel; Studio's own
  fields show one eggplant focus ring; an invalid dashboard address explains
  what is wrong next to the field.
- In edit mode stacks have a **Select** checkbox like panels, so a selected
  stack can be deselected directly.
- The widget catalog is compressed and cached, and loaded only when you open
  a content editor.
- `robots.txt` no longer lists archived dashboards.
- Request bodies for widget actions are received before a dashboard worker is
  used: at most 1 MiB (the native routes' own limit), arriving within 30
  seconds, and 32 MiB across all uploads at once (`503` with `Retry-After`
  beyond it), so slow or many clients can't tie up workers or memory.
- WebSocket upgrade requests are refused with `404`. No dashboard page uses
  one, and an unanswered upgrade could hold a dashboard worker for a minute.

### Security
- Next.js **16.4.2** (from 16.3.8) for GHSA-2464-fhr4-w9xw,
  GHSA-673q-mjm6-r5xr and GHSA-p3m5-59mp-jv5r; `ip-address` 10.7.4 for
  GHSA-rxp7-6hxx-x8q5.
- Default `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, plus
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin` on
  every response; `X-Powered-By` is gone.
- The application files in the image are owned by root and read-only to the
  user it runs as; only the two volumes are writable. The image has no setuid
  or file-capability programs.
- The TrueNAS and APC UPS widgets return fixed, sanitized error messages, and
  the TrueNAS connection limits message size.

### Removed
- Internal review and qualification history is no longer kept in the public
  repository.
- The single deployment page is replaced by task guides: deploy (Swarm and
  Compose), reverse proxy, operations, upgrading, versions and
  troubleshooting.
