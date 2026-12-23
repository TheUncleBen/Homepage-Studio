// @vitest-environment jsdom
import { render, renderHook, screen } from "@testing-library/react";
import * as i18n from "next-i18next/pages";
import useSWR from "swr";
import { describe, expect, it, vi } from "vitest";

import {
  CardChart,
  PALETTE,
  StatusHistory,
  axes,
  chartRanges,
  chartSeries,
  dataStart,
  heroSeries,
  historyRange,
  niceTicks,
  partsFormat,
  scales,
  statusBars,
  timeTicks,
  trendOf,
  uptimeOf,
  useCardHistory,
} from "./card-chart";
import { STATUS_COLOURS } from "./look.mjs";

vi.mock("swr", () => ({ default: vi.fn(() => ({})) }));

const HOUR = 3600e3;
const NOW = 1_800_000_000_000;
const history = {
  fields: [
    { field: "Blocked today", label: "Blocked today", format: "percent" },
    { field: "queries", label: "pihole.queries", format: "number" },
    { field: "blocked", label: "pihole.blocked", format: "number" },
  ],
  points: [
    [NOW - 2 * HOUR, 20, 80000, 16000],
    [NOW - HOUR, 21, 82000, 17000],
    [NOW, 22, 84000, 18000],
  ],
  latest: { at: NOW, values: { "Blocked today": 22, queries: 84000, blocked: 18000 } },
};

describe("charts", () => {
  it("draws the values its block picks, in that order, with their own names and colours", () => {
    const card = {
      fields: ["blocked", "Blocked today"],
      values: [{ field: "blocked", label: "Blocked", colour: "#112233" }],
    };
    const series = chartSeries(history, card, (label) => label);
    expect(series.map((entry) => [entry.field.field, entry.name])).toEqual([
      ["blocked", "Blocked"],
      ["Blocked today", "Blocked today"],
    ]);
    expect(series[0].colour).toBe("#112233");
    expect(chartSeries(undefined, card, String)).toEqual([]);
  });

  it("keeps a percentage on its own 0 to 100 scale beside counts", () => {
    const series = chartSeries(history, {}, String);
    const ranges = scales(series, history.points);
    expect(ranges.get("Blocked today")).toEqual({ min: 0, max: 100 });
    expect(ranges.get("queries")).toBe(ranges.get("blocked"));
    expect(ranges.get("queries").max).toBe(84000);
  });

  it("offers only the ranges the dashboard keeps", () => {
    expect(chartRanges({})).toEqual(["1h", "6h", "24h", "7d", "30d"]);
    expect(chartRanges({ studioDefaults: { chartDays: 7 } })).toEqual(["1h", "6h", "24h", "7d"]);
    expect(chartRanges({ studioDefaults: { chartDays: 7 } }, "30d")).toContain("30d");
  });

  it("reads long enough for a trend and works out the change", () => {
    expect(historyRange({ blocks: [{ id: "c", type: "chart", range: "7d" }] })).toBe("7d");
    expect(historyRange({ blocks: [{ id: "b", type: "big", trend: "day" }] })).toBe("7d");
    expect(historyRange({ blocks: [{ id: "b", type: "big", trend: "hour" }] })).toBe("6h");
    expect(
      historyRange({
        blocks: [{ id: "r", type: "response" }],
        sizes: { large: { blocks: [{ id: "c", type: "chart", range: "30d" }] } },
      }),
    ).toBe("30d");
    expect(trendOf(history, "queries", HOUR)).toEqual({ from: 82000, change: 2000 });
    expect(trendOf(history, "queries", 7 * 24 * HOUR)).toBe(null);
    expect(trendOf(history, "missing", HOUR)).toBe(null);
  });

  it("says when it is still collecting, and describes the chart in words", () => {
    const { rerender } = render(<CardChart card={{ show: "line", chartRange: "24h", history: undefined }} />);
    expect(screen.getByText("Loading the chart…")).toBeTruthy();
    rerender(
      <CardChart card={{ show: "line", chartRange: "24h", history: { fields: [], points: [], latest: null } }} />,
    );
    expect(screen.getByText(/Collecting numbers/)).toBeTruthy();
    rerender(<CardChart card={{ show: "line", chartRange: "24h", history }} />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(/^Since /);
    expect(document.querySelectorAll("path").length).toBe(3);
  });
});

describe("status history", () => {
  const checks = {
    fields: [
      { field: "up", label: "Up", format: "plain" },
      { field: "ms", label: "Response time", format: "plain" },
    ],
    points: Array.from({ length: 80 }, (_, i) => [NOW - (80 - i) * 60e3, i === 70 ? 0 : 1, i === 70 ? null : 40]),
    latest: null,
  };

  it("draws the last 60 checks, up or down, and the share that were up", () => {
    const bars = statusBars(checks);
    expect(bars).toHaveLength(60);
    expect(bars.filter((bar) => !bar.up)).toEqual([{ at: NOW - 10 * 60e3, up: false, ms: null }]);
    expect(uptimeOf(checks)).toBeCloseTo(98.75);
    expect(uptimeOf({ fields: [], points: [] })).toBe(null);
    expect(statusBars(history)).toEqual([]);
  });

  it.each([
    [1, "en", "100% up"],
    [0.99999, "en", "99.99% up"],
    [0.9996, "en", "99.96% up"],
    [0.9995, "sv", "99,95\u00a0% up"],
    [0.5, "en", "50% up"],
    [0, "en", "0% up"],
  ])("reads a share of %s in %s as %s, never rounded up to a full score", (share, language, text) => {
    const translate = vi.spyOn(i18n, "useTranslation").mockImplementation(() => ({
      t: (key, { value, ...options }) =>
        new Intl.NumberFormat(language, { style: key.replace("common.", ""), ...options }).format(value / 100),
      i18n: { language },
    }));
    useSWR.mockImplementation(() => ({ data: { fields: checks.fields, points: [[NOW, share, 40]] } }));
    try {
      const { container } = render(<StatusHistory card={{ id: "clock", chartRange: "24h" }} />);
      expect(container.querySelector(".studio-status-uptime").textContent).toMatch(new RegExp(`^${text} · `));
    } finally {
      translate.mockRestore();
      useSWR.mockImplementation(() => ({}));
    }
  });

  it("full view: lines sharing a unit share an axis, a percentage gets the right-hand one (Ben, 2 Nov)", () => {
    const series = chartSeries(history, {}, (label) => label);
    const scaled = axes(series, history.points);
    expect(scaled.right.format).toBe("percent");
    expect(scaled.right.range).toEqual({ min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });
    expect(scaled.left.format).toBe("number");
    expect(scaled.left.entries.map((entry) => entry.field.field)).toEqual(["queries", "blocked"]);
    expect(scaled.ranges.get("queries")).toBe(scaled.ranges.get("blocked"));
    expect(niceTicks(16000, 84000)).toEqual({ min: 0, max: 100000, ticks: [0, 20000, 40000, 60000, 80000, 100000] });
    expect(niceTicks(3, 3).ticks.length).toBeGreaterThan(1);
  });

  it("starts a short history at its first number, and marks round times", () => {
    const series = chartSeries(history, {}, (label) => label);
    expect(dataStart(series, history.points, NOW - 24 * HOUR)).toBe(NOW - 2 * HOUR);
    expect(dataStart(series, history.points, NOW - 2 * HOUR)).toBe(null);
    const { ticks, step } = timeTicks(NOW - 2 * HOUR, NOW);
    expect(step).toBe(30 * 60e3);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    expect(ticks.every((at) => at >= NOW - 2 * HOUR && at <= NOW)).toBe(true);
  });

  it("hiding a line keeps the others' colours", () => {
    const shown = chartSeries(history, {}, (label) => label);
    const hidden = chartSeries(
      history,
      { values: [{ field: "Blocked today" }, { field: "queries", slot: "hidden" }] },
      (l) => l,
    );
    expect(hidden.find((entry) => entry.field.field === "blocked").colour).toBe(
      shown.find((entry) => entry.field.field === "blocked").colour,
    );
  });

  it("a gauge shows the chosen value, else the first percentage", () => {
    const series = chartSeries(history, { values: [{ field: "queries" }] }, (label) => label);
    expect(heroSeries(series, true).field.field).toBe("Blocked today");
    expect(heroSeries(series).field.field).toBe("Blocked today");
    const chosen = chartSeries(history, { fields: ["blocked"] }, (label) => label);
    expect(heroSeries(chosen, true, true).field.field).toBe("blocked");
  });

  it("donut writes its hero's share in the middle, its legend beside it", () => {
    render(<CardChart card={{ show: "donut", chartRange: "24h", history, values: [{ field: "queries" }] }} />);
    expect(document.querySelector(".studio-chart-centre").textContent).toBe("82%");
    expect(document.querySelector(".studio-chart-parts .studio-chart-legend")).toBeTruthy();
    for (const name of document.querySelectorAll(".studio-chart-name")) expect(name.hasAttribute("title")).toBe(false);
  });
});

describe("a gauge past a colour rule's level", () => {
  const card = (rules) => ({ show: "gauge", history, fields: ["queries"], values: [{ field: "queries", rules }] });
  const strokes = (rules) =>
    [...render(<CardChart card={card(rules)} />).container.querySelectorAll("path")].map((path) =>
      path.getAttribute("stroke"),
    );
  it.each([
    ["warn", { warn: 100 }],
    ["problem", { warn: 100, problem: 200 }],
  ])("keeps a coloured arc where the dashboard has no status colours of its own: %s", (level, rules) => {
    expect(strokes(rules)).toEqual([null, `var(--studio-status-${level}, ${STATUS_COLOURS[level]})`]);
  });
  it("writes its value's name as text under the arc", () => {
    const { container } = render(<CardChart card={card({ warn: 100 })} />);
    const name = container.querySelector(".studio-chart-name");
    expect(name?.textContent).toBe("pihole.queries");
    expect(name.closest("svg")).toBeNull();
    expect(name.previousElementSibling).toBe(container.querySelector("svg.studio-chart-gauge"));
  });
});

describe("values beside a chart", () => {
  const portainer = {
    fields: [
      { field: "portainer.running", label: "portainer.running", format: "plain" },
      { field: "portainer.stopped", label: "portainer.stopped", format: "plain" },
      { field: "portainer.total", label: "portainer.total", format: "plain" },
    ],
    points: [[1000, 31, 92, 123]],
    latest: { at: 1000, values: { "portainer.running": 31, "portainer.stopped": 92, "portainer.total": 123 } },
  };

  it("never makes a total a slice of a pie; it stands beside the chart", () => {
    const { container } = render(<CardChart card={{ show: "pie", chartRange: "24h", history: portainer }} />);
    const legend = container.querySelector(".studio-chart-legend");
    expect(legend.textContent).toContain("portainer.running");
    expect(legend.textContent).not.toContain("portainer.total");
    expect(container.querySelector(".studio-chart-numbers").textContent).toContain("portainer.total");
    expect(container.querySelector(".studio-chart-numbers").textContent).toContain("123");
  });

  it("a pie of picked counts draws them though most collected values are percentages", () => {
    const proxmox = {
      fields: [
        { field: "cpu", label: "CPU", format: "percent" },
        { field: "memory", label: "Memory", format: "percent" },
        { field: "disk", label: "Disk", format: "percent" },
        { field: "running", label: "Running", format: "plain" },
        { field: "stopped", label: "Stopped", format: "plain" },
      ],
      points: [[1000, 30, 71, 40, 42, 3]],
      latest: { at: 1000, values: { cpu: 30, memory: 71, disk: 40, running: 42, stopped: 3 } },
    };
    const { container } = render(
      <CardChart card={{ show: "pie", chartRange: "24h", history: proxmox, fields: ["running", "stopped"] }} />,
    );
    const legend = container.querySelector(".studio-chart-legend").textContent;
    expect(legend).toContain("Running");
    expect(legend).toContain("Stopped");
    expect(container.querySelector(".studio-chart-round")).toBeTruthy();
  });

  it("a line chart draws only the values its block picks", () => {
    const card = {
      show: "line",
      chartRange: "24h",
      history: portainer,
      fields: ["portainer.running", "portainer.total"],
    };
    expect(chartSeries(portainer, card, (label) => label).map((entry) => entry.field.field)).toEqual([
      "portainer.running",
      "portainer.total",
    ]);
    const { container } = render(<CardChart card={card} />);
    expect(container.querySelector(".studio-chart-legend").textContent).not.toContain("portainer.stopped");
  });
});

describe("how a chart is drawn", () => {
  const at = (values) => ({
    fields: [{ field: "a", label: "A", format: "number" }],
    points: values.map((value, index) => [NOW - (values.length - 1 - index) * HOUR, value]),
    latest: { at: NOW, values: { a: values.at(-1) } },
  });
  const lines = (values) => {
    const { container } = render(<CardChart card={{ show: "line", chartRange: "6h", history: at(values) }} />);
    return [...container.querySelectorAll(".studio-chart-svg path")].map((path) =>
      path
        .getAttribute("d")
        .slice(1)
        .split("L")
        .map((point) => point.split(",").map(Number)),
    );
  };

  it("has a six-digit hex colour for every line, which a colour field can show", () => {
    expect(PALETTE.length).toBeGreaterThan(0);
    for (const colour of PALETTE) expect(colour).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("asks again every 5 seconds until the first numbers arrive, then every minute", () => {
    renderHook(() => useCardHistory({ id: "w", kind: "serviceWidget" }, { blocks: [{ id: "c", type: "chart" }] }));
    const [path, , { refreshInterval }] = useSWR.mock.lastCall;
    expect(path).toContain("/studio/api/history?");
    expect(refreshInterval(undefined)).toBe(5000);
    expect(refreshInterval({ latest: null })).toBe(5000);
    expect(refreshInterval({ latest: { at: NOW, values: {} } })).toBe(60000);
  });

  it("leaves the status check's own fields out of a widget's series, except for the check itself", () => {
    const checked = { fields: [{ field: "up" }, { field: "a" }, { field: "ms" }], points: [], latest: null };
    const keys = (card) => chartSeries(checked, card, String).map((entry) => entry.field.field);
    expect(keys({})).toEqual(["a"]);
    expect(keys({ fields: ["ms", "a"] })).toEqual(["a"]);
    expect(keys({ check: true, fields: ["ms"] })).toEqual(["ms"]);
  });

  it.each([5, 0, -3])("draws numbers that are all %s as a level line at mid-height", (value) => {
    const [line] = lines([value, value, value]);
    expect(line.map(([, y]) => y)).toEqual([50, 50, 50]);
  });

  it("draws the very first number as a level line across the whole chart", () => {
    expect(lines([5])).toEqual([
      [
        [0, 50],
        [300, 50],
      ],
    ]);
  });

  it("draws a lone number between gaps as a short level line", () => {
    const [, [start, end]] = lines([1, 2, null, 3, null, 2, 1]);
    expect(start[1]).toBe(end[1]);
    expect(end[0] - start[0]).toBeGreaterThan(0);
    expect(end[0] - start[0]).toBeLessThan(5);
  });

  it("makes a pie or donut only of values in the format most of them share, the first on a tie", () => {
    const of = (...formats) => formats.map((format) => ({ format }));
    expect(partsFormat(of("bytes", "number", "number"))).toBe("number");
    expect(partsFormat(of("bytes", "number", "number", "bytes"))).toBe("bytes");
    expect(partsFormat([{}, { format: "plain" }, { format: "bytes" }])).toBe("plain");
    for (const show of ["pie", "donut"]) {
      const { container, unmount } = render(<CardChart card={{ show, history }} />);
      expect(
        [...container.querySelectorAll(".studio-chart-legend .studio-chart-name")].map((name) => name.textContent),
      ).toEqual(["pihole.queries", "pihole.blocked"]);
      expect(container.querySelectorAll(".studio-chart-round path")).toHaveLength(2);
      unmount();
    }
  });

  it("names its values in the new language as soon as the language changes", () => {
    let language = "en";
    const translate = { en: (key) => `en ${key}`, sv: (key) => `sv ${key}` };
    const spy = vi
      .spyOn(i18n, "useTranslation")
      .mockImplementation(() => ({ t: translate[language], i18n: { language } }));
    try {
      const card = { show: "pie", history };
      const { container, rerender } = render(<CardChart card={card} />);
      const first = () => container.querySelector(".studio-chart-name").textContent;
      expect(first()).toBe("en pihole.queries");
      language = "sv";
      rerender(<CardChart card={card} />);
      expect(first()).toBe("sv pihole.queries");
    } finally {
      spy.mockRestore();
    }
  });
});
