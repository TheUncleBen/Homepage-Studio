import { describe, expect, it, vi } from "vitest";

import { openStudioPage, overview, settle } from "../../test-utils/studio-page";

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

const open = async (hash, answers = {}) => {
  const page = openStudioPage(`/studio/operations${hash}`, "operations", {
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
  });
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
