import { describe, expect, it, vi } from "vitest";

import { askedEverywhere, asksBeforeDropping, openStudioPage, overview, settle } from "../../test-utils/studio-page";

const MARKUP = '<img src="x" onerror="alert(1)">';
const HOUR = 3600e3;
const access = (more = {}) => ({
  admin: true,
  monitoring: true,
  logs: true,
  dashboards: [{ id: "one", name: "One" }],
  ...more,
});
const monitor = (more = {}) => ({
  id: "m",
  name: "Router",
  scope: "one",
  type: "http",
  card: false,
  state: "up",
  ms: 5,
  interval: 60,
  target: "https://router.example.test",
  ...more,
});
const detail = (more = {}, first = null) => ({
  monitor: monitor(more),
  override: null,
  incidents: [],
  history: {
    availability: { day: 1, week: 1, month: 1, quarter: 1 },
    first,
    hourly: [],
    daily: [],
    recent: [],
  },
});
const event = (more = {}) => ({
  id: 1,
  seq: 1,
  stream: "s",
  ts: Date.now(),
  severity: 6,
  scope: "one",
  source_type: "studio",
  event_type: "test",
  message: "a line",
  repeat: 1,
  fields: {},
  ...more,
});

const open = async (hash, answers = {}, options) => {
  const page = openStudioPage(
    `/studio/operations${hash}`,
    "operations",
    {
      "GET /studio/api/overview": overview({ operations: true }),
      "GET /studio/api/ops/access": access(),
      "GET /studio/api/ops/overview": { total: 0, counts: {}, incidents: [], attention: [], health: null },
      "GET /studio/api/ops/monitors": { monitors: [] },
      "GET /studio/api/ops/monitors/m": detail(),
      "GET /studio/api/ops/metrics": { points: [] },
      "GET /studio/api/ops/views": { views: [] },
      "GET /studio/api/ops/logs/histogram": { bars: [], step: 60000 },
      "GET /studio/api/ops/logs/facets": { facets: {}, total: 0 },
      "GET /studio/api/ops/logs/search": { next: null, events: [] },
      ...answers,
    },
    options,
  );
  await vi.waitFor(() => page.one("h1", "Operations"));
  await settle();
  return page;
};
const chips = (page, name) =>
  page.all("button", page.one(".ops-facet", name)).map((chip) => ({
    text: chip.firstElementChild?.textContent ?? chip.textContent,
    on: chip.getAttribute("aria-pressed") === "true",
  }));
const incident = (more = {}) => ({
  incident: { id: "i", name: "Router", scope: "one", monitor_id: "m", opened: Date.now() - HOUR, ...more },
  monitor: monitor({ card: true }),
  timeline: [],
});

describe("tab titles", () => {
  it("each Operations section has its own, ending in the deployment's name", async () => {
    const page = await open("");
    expect(page.document.title).toBe("Overview · Operations · Studio");
    const titles = page.all(".admin-section").map((_, index) => {
      page.all(".admin-section")[index].click();
      return page.document.title;
    });
    const names = ["Overview", "Monitors", "Incidents", "Logs"];
    expect(titles).toEqual(names.map((name) => `${name} · Operations · Studio`));
    expect((await open("#monitor/m")).document.title).toBe("Monitors · Operations · Studio");
    expect((await open("#logs")).document.title).toBe("Logs · Operations · Studio");
  });

  it("on a phone the list of sections is Operations, and a section opened from it has its own", async () => {
    const page = await open("", {}, { media: ["(max-width: 760px)"] });
    expect(page.document.title).toBe("Operations · Studio");
    page.one(".admin-section", "Incidents").click();
    expect(page.document.title).toBe("Incidents · Operations · Studio");
  });
});

describe("monitors and incidents", () => {
  it("names and log lines holding markup show as text", async () => {
    const monitors = await open("#monitors", {
      "GET /studio/api/ops/monitors": { monitors: [monitor({ name: MARKUP })] },
    });
    expect(monitors.one(".nav-title > span").textContent).toBe(MARKUP);
    const logs = await open("#logs", {
      "GET /studio/api/ops/logs/search": { next: null, events: [event({ message: MARKUP })] },
    });
    expect(logs.one(".ops-event-message").textContent).toBe(MARKUP);
    for (const page of [monitors, logs]) {
      expect(page.has("img[onerror]")).toBe(false);
      expect(page.parsed).toEqual([]);
    }
  });

  it("every state has its own shape and its word", async () => {
    const counts = { down: 1, unreachable: 1, pending: 1, up: 1, maintenance: 1, paused: 1, unknown: 1 };
    const page = await open("#overview", {
      "GET /studio/api/ops/overview": { total: 7, counts, incidents: [], attention: [], health: null },
    });
    const states = page
      .all("button .ops-state")
      .map((mark) => [mark.textContent, mark.querySelector(".ops-shape").className]);
    expect(states).toEqual([
      ["Down", "ops-shape ops-triangle"],
      ["Can’t check", "ops-shape ops-diamond"],
      ["Failing", "ops-shape ops-diamond"],
      ["Up", "ops-shape ops-circle"],
      ["Maintenance", "ops-shape ops-square"],
      ["Paused", "ops-shape ops-square"],
      ["Not checked yet", "ops-shape ops-ring"],
    ]);
  });

  it("availability claims no more than the monitor's history", async () => {
    const ranges = async (age) => {
      const page = await open("#monitor/m", { "GET /studio/api/ops/monitors/m": detail({}, Date.now() - age) });
      return page.all(".ops-avail small").map((node) => node.textContent.replace(/^Since .+/, "Since"));
    };
    expect(await ranges(2 * HOUR)).toEqual(["Since"]);
    expect(await ranges(72 * HOUR)).toEqual(["24 hours", "Since"]);
    expect(await ranges(20 * 24 * HOUR)).toEqual(["24 hours", "7 days", "Since"]);
    expect(await ranges(200 * 24 * HOUR)).toEqual(["24 hours", "7 days", "30 days", "90 days"]);
  });

  const nextStep = (page) => page.one(".row-title > span", "Next step").closest(".row-item").textContent;

  it("a certificate problem names the administrator's next step", async () => {
    const down = (card) => ({
      "GET /studio/api/ops/monitors/m": detail({ state: "down", errorClass: "tls-untrusted", card }),
      "GET /studio/api/ops/incidents/i": incident({ error_class: "tls-untrusted" }),
    });
    expect(nextStep(await open("#monitor/m", down(false)))).toContain(
      "Add its authority in Administration › Trusted certificates, or turn off Check the certificate in the monitor’s settings.",
    );
    for (const hash of ["#monitor/m", "#incident/i"]) {
      expect(nextStep(await open(hash, down(true)))).toContain(
        "Add its authority in Administration › Trusted certificates, or turn off Check its certificate when you edit the card.",
      );
    }
    const other = await open("#monitor/m", {
      "GET /studio/api/ops/monitors/m": detail({ state: "down", errorClass: "timeout" }),
    });
    expect(other.has(".row-title > span", "Next step")).toBe(false);
  });

  it("someone who isn't an administrator is told whom to ask about a certificate problem", async () => {
    const page = await open("#monitor/m", {
      "GET /studio/api/ops/access": access({ admin: false }),
      "GET /studio/api/ops/monitors/m": detail({ state: "down", errorClass: "tls-untrusted", card: true }),
    });
    expect(nextStep(page)).toContain(
      "Ask an administrator to add its authority in Trusted certificates, or ask someone who can edit the card to turn off its certificate check.",
    );
  });

  it("a monitor or incident has one way back, to its section", async () => {
    const answers = { "GET /studio/api/ops/incidents/i": incident() };
    for (const [hash, section] of [
      ["#monitor/m", "Monitors"],
      ["#incident/i", "Incidents"],
    ]) {
      const page = await open(hash, answers);
      const shown = page.all(".admin-back, .ops-back").filter((node) => !node.hidden);
      expect(shown.map((node) => node.textContent)).toEqual([section]);
      expect(page.one(".admin-section-title").textContent).toBe("Router");
    }
    expect((await open("#monitors")).one(".admin-back").hidden).toBe(false);
  });
});

describe("Logs", () => {
  const facets = (values) => ({ facets: values, total: 1 });

  it.each([
    ["an id", "dashboard:lab", "lab"],
    ["a name", "dashboard:Workshop", "lab"],
    ["a name in other capitals", "scope:WORKSHOP", "lab"],
    ["a quoted name", 'dashboard:"My lab"', "mine"],
    ["a name that holds quotes", String.raw`dashboard:"The \"old\" lab"`, "old"],
    ["a name two dashboards have", "dashboard:Twin", null],
    ["no dashboard's name", "dashboard:Nowhere", "home"],
  ])("a link that names a dashboard by %s shows that dashboard, not the remembered one", async (_, term, shown) => {
    const dashboards = [
      { id: "home", name: "Home" },
      { id: "lab", name: "Workshop" },
      { id: "mine", name: "My lab" },
      { id: "old", name: 'The "old" lab' },
      { id: "twin-a", name: "Twin" },
      { id: "twin-b", name: "Twin" },
    ];
    const page = await open(
      `#logs?q=${encodeURIComponent(`refused ${term}`)}`,
      { "GET /studio/api/ops/access": access({ dashboards }) },
      { before: ({ window }) => window.localStorage.setItem("studio-ops-dashboard", "home") },
    );
    expect(page.sent("GET /studio/api/ops/logs/search").at(-1).query.get("dashboard")).toBe(shown);
  });

  it("a widget's name in a link only labels its chip", async () => {
    const name = "W".repeat(100);
    const page = await open(`#logs?panel=p1&scope=one&name=${name}`);
    expect(chips(page, `Widget${"W".repeat(80)}`)).toEqual([{ text: "W".repeat(80), on: true }]);
    const [search] = page.sent("GET /studio/api/ops/logs/search");
    expect(search.query.get("q")).toBe("dashboard:one panel:p1");
    expect(search.query.toString()).not.toContain("WW");
    page.one(".ops-chip", "W".repeat(80)).click();
    await settle();
    expect(page.sent("GET /studio/api/ops/logs/search").at(-1).query.has("q")).toBe(false);
  });

  it("a search past a damaged log file says results are missing; only a search that stopped early says so", async () => {
    const said = async (answer, facetAnswer = {}, histogramAnswer = {}, grouped = false) => {
      const page = await open("#logs", {
        "GET /studio/api/ops/logs/search": { next: null, events: [event()], ...answer },
        "GET /studio/api/ops/logs/groups": { groups: [{ fingerprint: "f", count: 1, event: event() }], ...answer },
        "GET /studio/api/ops/logs/facets": { facets: {}, total: 1, ...facetAnswer },
        "GET /studio/api/ops/logs/histogram": { bars: [], step: 60000, ...histogramAnswer },
      });
      if (grouped) {
        page.one("button", "Similar together").click();
        await settle();
      }
      return page.one(".ops-status").textContent;
    };
    expect(await said({ partial: true, damaged: true }, { partial: true, damaged: true })).toBe(
      "1 event. Some results are missing because a damaged log file was skipped.",
    );
    expect(await said({}, { partial: true, damaged: true })).toBe(
      "1 event. Some results are missing because a damaged log file was skipped.",
    );
    expect(await said({}, {}, { partial: true, damaged: true })).toBe(
      "1 event. Some results are missing because a damaged log file was skipped.",
    );
    expect(await said({ partial: true, damaged: false })).toBe(
      "1 event (search stopped early; narrow it to see everything)",
    );
    expect(await said({})).toBe("1 event");
    expect(await said({ partial: true, damaged: true }, {}, {}, true)).toBe(
      "1 kind of event. Some results are missing because a damaged log file was skipped.",
    );
    expect(await said({}, {}, { partial: true, damaged: true }, true)).toBe(
      "1 kind of event. Some results are missing because a damaged log file was skipped.",
    );
    expect(await said({ partial: true, damaged: false }, {}, {}, true)).toBe(
      "1 kind of event (search stopped early; narrow it to see everything)",
    );
    expect(await said({}, {}, {}, true)).toBe("1 kind of event");
  });

  it("with a chip chosen, the facets asked for the chip's other choices also say a damaged log file was skipped", async () => {
    const answer = ({ query }) =>
      query.get("q")?.includes("source:docker")
        ? { facets: {}, total: 1 }
        : { facets: {}, total: 1, partial: true, damaged: true };
    const page = await open("#logs?source=docker", { "GET /studio/api/ops/logs/facets": answer });
    expect(page.sent("GET /studio/api/ops/logs/facets").map((item) => item.query.get("q"))).toEqual([
      "source:docker",
      null,
    ]);
    expect(page.one(".ops-status").textContent).toBe(
      "1 event. Some results are missing because a damaged log file was skipped.",
    );
  });

  it("a row with a chip chosen still lists the other choices", async () => {
    const answer = ({ query }) =>
      facets({
        source_type: query.get("q").includes("source:docker")
          ? [{ value: "docker", count: 1 }]
          : [
              { value: "docker", count: 1 },
              { value: "monitor", count: 2 },
            ],
      });
    const page = await open("#logs?source=docker&level=error", { "GET /studio/api/ops/logs/facets": answer });
    const row = page.one("[role=group][aria-label=Source]");
    expect([...row.querySelectorAll(".ops-chip > span")].map((node) => node.textContent)).toEqual([
      "Docker",
      "Monitors",
    ]);
    expect(page.sent("GET /studio/api/ops/logs/facets").map((item) => item.query.get("q"))).toEqual([
      "severity:error source:docker",
      "severity:error",
    ]);
  });

  it("a chip in force stays when nothing is found, and Level is always there", async () => {
    const page = await open("#logs?resource=plex");
    const row = (name) => page.one(`[role=group][aria-label=${name}]`);
    const names = (name) => [...row(name).querySelectorAll(".ops-chip")].map((chip) => chip.textContent);
    expect(names("Service")).toEqual(["Any", "plex"]);
    expect(row("Service").querySelector("[aria-pressed=true]").textContent).toBe("plex");
    expect(names("Level")).toEqual(["Any", "Warnings and errors", "Errors"]);
    expect(page.has("[role=group][aria-label=Source]")).toBe(false);
  });

  it("sources have plain names, and the search keeps their short ones", async () => {
    const page = await open("#logs", {
      "GET /studio/api/ops/logs/facets": facets({ source_type: [{ value: "ingest", count: 3 }] }),
    });
    page.one(".ops-chip > span", "Sent in").closest("button").click();
    await settle();
    expect(page.sent("GET /studio/api/ops/logs/search").at(-1).query.get("q")).toBe("source:ingest");
    expect(page.window.location.hash).toBe("#logs?source=ingest");
  });
});

describe("maintenance windows", () => {
  const config = (maintenance = []) => ({
    "GET /studio/api/ops/config": {
      monitors: [monitor()],
      maintenance,
      dashboards: [{ id: "one", name: "One" }],
      timeZone: "UTC",
    },
    "GET /studio/api/ops/monitors": {
      monitors: [monitor(), monitor({ id: "c", name: "Plex", card: true })],
    },
  });

  it("a window that isn't daily or weekly is edited as minutes from now", async () => {
    for (const kind of ["now", "once"]) {
      const end = Date.now() + 29.5 * 60e3;
      const page = await open(
        "#monitors",
        config([{ id: "w", name: "Update", scope: "one", kind, start: Date.now(), end, monitors: [], tags: [] }]),
      );
      page.one("button", "Maintenance").click();
      await settle();
      page.one("dialog .nav-title > span", "Update").closest("button").click();
      expect(page.one("dialog [aria-checked=true][role=radio]").textContent).toBe("Now");
      expect(page.field("For (minutes from now)", page.dialog()).value).toBe("30");
    }
  });

  it("a window can cover cards' monitors beside the configured ones", async () => {
    const page = await open("#monitors", config());
    page.one("button", "Maintenance").click();
    await settle();
    page.one("dialog button", "New window").click();
    await settle();
    expect(page.all("dialog [role=switch]").map((node) => node.getAttribute("aria-label"))).toEqual([
      "Router",
      "Plex (card)",
    ]);
  });
});

const settings = {
  logDays: 30,
  auditDays: 365,
  metricDays: 30,
  budgetMB: 2560,
  syslog: { enabled: true, port: 5514, udp: true, tcp: true },
};
const configuration = (more = {}) => ({
  monitors: [monitor()],
  maintenance: [],
  channels: [{ id: "c", name: "Phone", type: "ntfy", urlSet: true }],
  sources: [],
  alerts: [],
  views: [],
  dashboards: [
    { id: "one", name: "One" },
    { id: "old", name: "Old", archived: true },
  ],
  timeZone: "UTC",
  settings,
  storage: {},
  ...more,
});
const openAdmin = async (more, answers = {}) => {
  const page = await open("#overview", { "GET /studio/api/ops/config": configuration(more), ...answers });
  let shown;
  const kept = {};
  const keep = Object.assign((name, make) => (kept[name] ??= make()), {
    get shown() {
      return shown;
    },
    set shown(value) {
      shown = value;
    },
  });
  page.document.body.append(page.window.StudioOps.adminPanel(keep));
  await settle();
  return page;
};
const enter = (page, name) => {
  const input = page.field(name, page.dialog());
  const event = new page.window.Event("submit", { bubbles: true, cancelable: true });
  const save = page.dialog().querySelector("button.primary");
  if (save.type === "submit" && save.form && save.form === input.form) save.form.dispatchEvent(event);
  return event;
};

describe("Make a new token", () => {
  it("keeps the source's dialog open with the typed name, and closes it when nothing is typed", async () => {
    const seen = [];
    for (const typed of ["Renamed", null]) {
      const page = await openAdmin(
        { sources: [{ id: "s", name: "App", kind: "https", scope: "one" }] },
        { "POST /studio/api/ops/config": { token: "new-token" } },
      );
      const group = page.all(".group").find((node) => node.textContent.startsWith("Send logs to Studio"));
      page.one(".nav-title > span", "App", group).closest("button").click();
      await settle();
      const dialog = page.dialog();
      if (typed) page.type(page.field("Name", dialog), typed);
      page.one("button", "Make a new token", dialog).click();
      await settle();
      page.one("button", "Make new", page.dialog()).click();
      await settle();
      await settle();
      seen.push([
        page.sent("POST /studio/api/ops/config").length,
        dialog.isConnected && dialog.open,
        dialog.isConnected ? page.field("Name", dialog).value : null,
        page.has("dialog[aria-label='Source token']"),
        page.document.body.textContent.includes("Discard unsaved changes?"),
      ]);
    }
    expect(seen).toEqual([
      [1, true, "Renamed", true, false],
      [1, false, null, true, false],
    ]);
  });
});

describe("archived dashboards", () => {
  const choices = (page) => page.all("option", page.field("Dashboard", page.dialog())).map((node) => node.textContent);

  it("aren't offered for a new monitor or window, and stay in the filter", async () => {
    const page = await open("#monitors", {
      "GET /studio/api/ops/access": access({ dashboards: configuration().dashboards }),
      "GET /studio/api/ops/config": configuration(),
    });
    expect(page.all("option", page.one("select[aria-label=Show]")).map((node) => node.value)).toContain("old");
    page.one("button", "New monitor").click();
    await settle();
    expect(choices(page)).toEqual(["One", "Studio only"]);
    page.one("button", "Cancel", page.dialog()).click();
    await settle();
    page.one("button", "Maintenance").click();
    await settle();
    page.one("dialog button", "New window").click();
    await settle();
    expect(choices(page)).toEqual(["One", "Studio only"]);
  });

  it("aren't offered for a new source; a source that has one keeps it", async () => {
    const source = { id: "s", name: "App", kind: "https", scope: "old" };
    const page = await openAdmin({ sources: [source] });
    const group = page.all(".group").find((node) => node.textContent.startsWith("Send logs to Studio"));
    page.one("button", "Add", group).click();
    expect(choices(page)).toEqual(["One", "Studio only"]);
    page.one("button", "Cancel", page.dialog()).click();
    await settle();
    page.one(".nav-title > span", "App", group).closest("button").click();
    expect(choices(page)).toEqual(["One", "Old", "Studio only"]);
    expect(page.field("Dashboard", page.dialog()).value).toBe("old");
  });

  it("a monitor, window or source of a removed dashboard keeps it in its dialog", async () => {
    const gone = "22222222-2222-4222-8222-222222222222";
    const kept = (page) => {
      expect(choices(page)).toEqual(["One", "Removed dashboard", "Studio only"]);
      expect(page.field("Dashboard", page.dialog()).value).toBe(gone);
    };
    const definition = monitor({ scope: gone });
    const answers = {
      "GET /studio/api/ops/config": configuration({
        monitors: [definition],
        maintenance: [
          {
            id: "w",
            name: "Update",
            scope: gone,
            kind: "now",
            start: Date.now(),
            end: Date.now() + HOUR,
            monitors: [],
            tags: [],
          },
        ],
      }),
      "GET /studio/api/ops/monitors": { monitors: [definition] },
      "GET /studio/api/ops/monitors/m": { ...detail({ scope: gone }), definition },
    };
    const page = await open("#monitor/m", answers);
    page.one("button", "Edit").click();
    await settle();
    kept(page);
    const list = await open("#monitors", answers);
    list.one("button", "Maintenance").click();
    await settle();
    list.one("dialog .nav-title > span", "Update").closest("button").click();
    await settle();
    kept(list);
    const admin = await openAdmin({ sources: [{ id: "s", name: "App", kind: "https", scope: gone }] });
    const group = admin.all(".group").find((node) => node.textContent.startsWith("Send logs to Studio"));
    admin.one(".nav-title > span", "App", group).closest("button").click();
    kept(admin);
  });
});

describe("dialogs with something typed", () => {
  it("ask first on Esc, Cancel and leaving the page, for monitors, windows, channels, alerts and sources", async () => {
    const name = (page) => (dialog) => page.type(page.field("Name", dialog), "Typed");
    const seen = [];
    const monitors = await open("#monitors", { "GET /studio/api/ops/config": configuration() });
    monitors.one("button", "New monitor").click();
    await settle();
    seen.push(await asksBeforeDropping(monitors, "New monitor", name(monitors)));
    monitors.one("button", "Maintenance").click();
    await settle();
    monitors.one("dialog button", "New window").click();
    await settle();
    seen.push(await asksBeforeDropping(monitors, "New maintenance window", name(monitors)));
    for (const title of ["Notification channels", "Log alerts", "Send logs to Studio"]) {
      const page = await openAdmin();
      const group = page.all(".group").find((node) => node.textContent.startsWith(title));
      page.one("button", "Add", group).click();
      await settle();
      seen.push(await asksBeforeDropping(page, title, name(page)));
    }
    expect(seen).toEqual(
      ["New monitor", "New maintenance window", "Notification channels", "Log alerts", "Send logs to Studio"].map(
        askedEverywhere,
      ),
    );
  });
});

describe("dialogs with nothing typed", () => {
  it("choosing a format in Export these events asks nothing on Esc or Cancel", async () => {
    const page = await open("#logs");
    const question = () =>
      page.all("dialog[open]").some((node) => node.textContent.includes("Discard unsaved changes?"));
    const seen = [];
    for (const leave of ["escape", "cancel"]) {
      page.one("button", "Export").click();
      await settle();
      const dialog = page.dialog();
      page.one("[role=radio]", "JSON lines", dialog).click();
      if (leave === "escape") dialog.dispatchEvent(new page.window.Event("cancel", { cancelable: true }));
      else page.one("button", "Cancel", dialog).click();
      await settle();
      seen.push([
        leave,
        question(),
        !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true })),
      ]);
      if (dialog.open) dialog.close();
    }
    expect(seen).toEqual([
      ["escape", false, false],
      ["cancel", false, false],
    ]);
  });
});

describe("Enter in a single-line field", () => {
  it("saves a monitor", async () => {
    const page = await open("#monitors", {
      "GET /studio/api/ops/config": configuration(),
      "POST /studio/api/ops/config": { item: monitor() },
    });
    page.one("button", "New monitor").click();
    await settle();
    page.type(page.field("Name", page.dialog()), "Router");
    const event = enter(page, "Name");
    await settle();
    const saved = page.sent("POST /studio/api/ops/config").map(({ body }) => [body.kind, body.item.name]);
    expect(saved).toEqual([["monitor", "Router"]]);
    expect(event.defaultPrevented).toBe(true);
    expect(page.has("dialog[open]")).toBe(false);
  });

  it("saves a channel, a log alert and a source", async () => {
    for (const [title, kind] of [
      ["Notification channels", "channel"],
      ["Log alerts", "alert"],
      ["Send logs to Studio", "source"],
    ]) {
      const page = await openAdmin();
      const group = page.all(".group").find((node) => node.textContent.startsWith(title));
      page.one("button", "Add", group).click();
      page.type(page.field("Name", page.dialog()), "New");
      enter(page, "Name");
      await settle();
      expect(page.sent("POST /studio/api/ops/config").map(({ body }) => [body.kind, body.item.name])).toEqual([
        [kind, "New"],
      ]);
    }
  });

  it("only the Save button submits, so the others do what they say", async () => {
    const page = await open("#monitors", { "GET /studio/api/ops/config": configuration() });
    page.one("button", "New monitor").click();
    await settle();
    const submits = page.all("button", page.dialog()).filter((button) => button.type === "submit");
    expect(submits.map((button) => button.textContent)).toEqual(["Save"]);
  });
});

describe("numbers, dates and times follow the viewer's language", () => {
  const inGerman = async (hash, answers) => {
    const page = openStudioPage(
      `/studio/operations${hash}`,
      "operations",
      {
        "GET /studio/api/overview": overview({ operations: true }),
        "GET /studio/api/ops/access": access(),
        ...answers,
      },
      {
        before: ({ window }) => {
          const german = (prototype, method) => {
            const original = prototype[method];
            prototype[method] = function local(locales, options) {
              return original.call(this, locales?.length ? locales : "de-DE", options);
            };
          };
          german(window.Number.prototype, "toLocaleString");
          for (const method of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"])
            german(window.Date.prototype, method);
        },
      },
    );
    await vi.waitFor(() => page.one("h1", "Operations"));
    await settle();
    return page;
  };
  const plain = (text) => text.replace(/\s/g, " ");

  it("on a monitor", async () => {
    const shown = detail({ ms: 1234.4, lastCheck: Date.now(), interval: 86400 }, 1);
    shown.history.availability.day = 0.99955;
    const page = await inGerman("#monitor/m", {
      "GET /studio/api/ops/monitors/m": shown,
      "GET /studio/api/ops/metrics": {
        points: [
          [1, 1000],
          [2, 3000],
        ],
      },
    });
    const text = plain(page.document.body.textContent);
    expect(page.all(".ops-avail strong").map((node) => plain(node.textContent))[0]).toBe("99,95 %");
    expect(text).toContain("1.234 ms");
    expect(text).toContain("Average 2.000 ms");
    expect(text).toContain("86.400 s");
  });

  it("in Overview, in Logs and in maintenance windows", async () => {
    const overviewPage = await inGerman("#overview", {
      "GET /studio/api/ops/overview": {
        total: 1500,
        counts: { up: 1500 },
        incidents: [],
        attention: [],
        health: { status: "ok", running: 0, queue: 1200, dropped: 2300 },
      },
    });
    const text = overviewPage.document.body.textContent;
    for (const part of ["1.500", "1.200 events", "Not kept", "2.300 events"]) expect(text).toContain(part);
    expect(text).not.toContain("too many at once");
    const logs = await inGerman("#logs", {
      "GET /studio/api/ops/views": { views: [] },
      "GET /studio/api/ops/logs/histogram": { bars: [], step: 60000 },
      "GET /studio/api/ops/logs/facets": { facets: { resource: [{ value: "plex", count: 4321 }] }, total: 12345 },
      "GET /studio/api/ops/logs/search": { next: null, events: [event({ repeat: 1200 })] },
    });
    for (const part of ["12.345 events", "×1.200", "4.321"]) expect(logs.document.body.textContent).toContain(part);
    const windows = await inGerman("#monitors", {
      "GET /studio/api/ops/monitors": { monitors: [] },
      "GET /studio/api/ops/config": configuration({
        maintenance: [
          {
            id: "w",
            name: "Update",
            scope: "one",
            kind: "weekly",
            days: [0, 2],
            from: "02:00",
            to: "14:30",
            monitors: [],
            tags: [],
          },
        ],
      }),
    });
    windows.one("button", "Maintenance").click();
    await settle();
    expect(windows.one("dialog .nav-row small").textContent).toBe("One · So, Di 02:00–14:30");
  });
});

describe("someone else changed the same item while the dialog was open", () => {
  const nothing = (name) =>
    `Not saved. Someone else changed “${name}” while this page was open. It now shows their value. Change it again if you still want yours.`;
  const except = (name) =>
    `Saved, except “${name}”. Someone else changed it while this page was open. It now shows their value. Change it again if you still want yours.`;
  const bars = (page) => page.all(".notices .notice > span").map((node) => node.textContent);

  it("a monitor sends the item as its dialog got it, and the page names the field that kept their value", async () => {
    const definition = {
      id: "m",
      name: "Router",
      scope: "one",
      type: "http",
      interval: 60,
      timeout: 10,
      failures: 2,
      retryInterval: 20,
      tags: [],
      notify: { channels: [], up: true, resendMinutes: 0 },
      http: { url: "https://router.example.test" },
    };
    const page = await open("#monitor/m", {
      "GET /studio/api/ops/config": configuration(),
      "GET /studio/api/ops/monitors/m": { ...detail(), definition },
      "POST /studio/api/ops/config": { item: { ...definition, name: "Theirs" }, changedElsewhere: ["name"] },
    });
    page.one("button", "Edit").click();
    await settle();
    page.type(page.field("Name", page.dialog()), "Mine");
    page.one("button", "Save", page.dialog()).click();
    await settle();
    expect(page.sent("POST /studio/api/ops/config")[0].body).toMatchObject({
      kind: "monitor",
      action: "save",
      id: "m",
      loaded: definition,
      item: { name: "Mine" },
    });
    expect(page.has("dialog[open]")).toBe(false);
    expect(bars(page)).toEqual([nothing("Name")]);
  });

  it("a card monitor's notifications send what the dialog got, and the page names the setting that kept their value", async () => {
    const override = {
      paused: false,
      notify: { channels: [], down: true, up: true, certificate: true, resendMinutes: 0 },
    };
    const page = await open("#monitor/m", {
      "GET /studio/api/ops/config": configuration(),
      "GET /studio/api/ops/monitors/m": { ...detail({ card: true }), override },
      "POST /studio/api/ops/config": {
        override: { ...override, paused: true, notify: { ...override.notify, channels: ["c"] } },
        changedElsewhere: ["paused"],
      },
    });
    page.one("button", "Notifications").click();
    await settle();
    page.one("dialog [role=switch][aria-label='Notify Phone']").click();
    page.one("dialog [role=switch][aria-label='Pause the check']").click();
    page.one("button", "Save", page.dialog()).click();
    await settle();
    expect(page.sent("POST /studio/api/ops/config")[0].body).toEqual({
      kind: "override",
      id: "m",
      loaded: override,
      paused: true,
      notify: { channels: ["c"] },
    });
    expect(page.has("dialog[open]")).toBe(false);
    expect(bars(page)).toEqual([except("Pause the check")]);
  });

  it("a log alert in Administration says what was saved and which field kept their value", async () => {
    const alert = {
      id: "a",
      name: "Errors",
      query: "severity:error",
      threshold: 5,
      minutes: 5,
      quietMinutes: 30,
      channels: [],
    };
    const page = await open("#overview", {
      "GET /studio/api/ops/config": configuration({ alerts: [alert] }),
      "POST /studio/api/ops/config": {
        item: { ...alert, query: "severity:warn", threshold: 9 },
        changedElsewhere: ["query"],
      },
    });
    const holder = page.window.StudioUI.changedNotices();
    page.document.body.append(
      holder,
      page.window.StudioOps.adminPanel(
        Object.assign((name, make) => make(), { shown: null }),
        holder,
      ),
    );
    await settle();
    page.one(".nav-title > span", "Errors").closest("button").click();
    page.type(page.field("Search", page.dialog()), "severity:info");
    page.type(page.field("At least (events)", page.dialog()), "9");
    page.one("button", "Save", page.dialog()).click();
    await settle();
    expect(page.sent("POST /studio/api/ops/config")[0].body).toMatchObject({ kind: "alert", id: "a", loaded: alert });
    expect(bars(page)).toEqual([except("Search")]);
  });
});
