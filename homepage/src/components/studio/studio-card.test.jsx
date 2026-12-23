// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cardFits, CardLookContext } from "./card-look";
import { BookmarkCard, ServiceCard, WidgetCard } from "./studio-card";

vi.mock("components/resolvedicon", () => ({ default: () => null }));
vi.mock("components/services/widget", () => ({ default: () => <div>widget values</div> }));
vi.mock("next-i18next/pages", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key, options) => (key === "common.ms" ? `${Math.round(options.value)} ms` : key),
  }),
}));

const look = { header: "name", blocks: [] };
const base = { id: "p1", look, description: "show", status: "time", statusCheck: "web", target: "new" };
const service = { name: "Media", href: "https://media.example.org", description: "Films and series" };

function mount(card, answers = {}, settings = {}) {
  const calls = [];
  const fetch = vi.fn(async (path) => {
    if (path === "/studio/api/access") return { ok: true, status: 200, json: async () => ({}) };
    calls.push(String(path));
    const answer = String(path).startsWith("/studio/api/panel-status") ? answers.shared : answers.own;
    if (answer instanceof Error) throw answer;
    return { ok: true, status: 200, json: async () => answer };
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        shouldRetryOnError: false,
        fetcher: (path) => fetch(path).then((response) => response.json()),
      }}
    >
      <CardLookContext.Provider value={{ ...base, ...settings }}>{card}</CardLookContext.Provider>
    </SWRConfig>,
  );
  return { ...view, calls };
}
const tile = (extra) => <ServiceCard service={{ ...service, ...extra }} groupName="Home" />;
const shared = (panel) => ({ available: true, panels: panel ? { p1: panel } : {} });
const own = (calls) => calls.filter((path) => path.startsWith("/api/"));

beforeEach(() =>
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("where a card's status comes from", () => {
  it("is one shared answer from the server for every card, with no check of its own", async () => {
    const { calls } = mount(
      <>
        {tile({ siteMonitor: "https://media.example.org/health" })}
        <CardLookContext.Provider value={{ ...base, id: "p2" }}>{tile({ name: "Files" })}</CardLookContext.Provider>
      </>,
      { shared: { available: true, panels: { p1: { state: "up", ms: 12 }, p2: { state: "up", ms: 34 } } } },
    );
    expect(await screen.findByRole("img", { name: "Up · 12 ms" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Up · 34 ms" })).toBeInTheDocument();
    expect(calls).toEqual(["/studio/api/panel-status"]);
  });

  it.each([
    ["doesn't know the card yet", shared()],
    ["hasn't checked it yet", shared({ state: "pending" })],
    ["can't be asked", new Error("offline")],
  ])("is the card's own check while the server %s", async (_, answer) => {
    const { calls } = mount(tile(), { shared: answer, own: { status: 200, latency: 25 } });
    expect(await screen.findByRole("img", { name: "Up · 25 ms" })).toBeInTheDocument();
    expect(own(calls)).toEqual(["/api/siteMonitor?groupName=Home&serviceName=Media&fallback=1"]);
  });

  it("can be an integration's Connection address, which the browser never names", async () => {
    const widget = { type: "jellyfin", url: "http://10.0.0.5:8096", service_name: "Media" };
    const bare = { name: "Media" };
    const { calls, unmount } = mount(<WidgetCard service={bare} widget={widget} groupName="Home" />, {
      shared: shared(),
      own: { status: 200, latency: 25 },
    });
    expect(await screen.findByRole("img", { name: "Up · 25 ms" })).toBeInTheDocument();
    expect(own(calls)).toEqual(["/api/siteMonitor?groupName=Home&serviceName=Media&fallback=1"]);
    expect(calls.join()).not.toContain("10.0.0.5");
    unmount();
    expect(mount(<ServiceCard service={bare} groupName="Home" />, { shared: shared() }).calls).toEqual([]);
  });

  it("says less than one millisecond instead of none", async () => {
    mount(tile(), { shared: shared({ state: "up", ms: 0.3 }) });
    expect(await screen.findByRole("img", { name: "Up · <1 ms" })).toHaveTextContent("<1 ms");
  });
});

describe("a card whose service is down", () => {
  const at = (hour, minute) => vi.setSystemTime(new Date(2026, 0, 5, hour, minute));

  it("says since when it was first seen down, until it is up again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const down = { shared: shared({ state: "down" }) };
    at(10, 15);
    let view = mount(tile({ name: "Backups" }), down);
    expect(await screen.findByText(/^No answer since 10:15/)).toBeInTheDocument();
    view.unmount();
    at(11, 30);
    view = mount(tile({ name: "Backups" }), down);
    expect(await screen.findByText(/^No answer since 10:15/)).toBeInTheDocument();
    view.unmount();
    view = mount(tile({ name: "Backups" }), { shared: shared({ state: "up", ms: 5 }) });
    await screen.findByRole("img", { name: "Up · 5 ms" });
    view.unmount();
    at(12, 45);
    mount(tile({ name: "Backups" }), down);
    expect(await screen.findByText(/^No answer since 12:45/)).toBeInTheDocument();
  });

  it("uses the server's own time when it has one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(10, 15);
    mount(tile({ name: "Proxy" }), {
      shared: shared({ state: "down", code: 502, since: new Date(2026, 0, 5, 3, 20).getTime() }),
    });
    expect(await screen.findByText(/^Answered 502 since 0?3:20/)).toBeInTheDocument();
  });

  it("shows it in place of the description, even where the description is hidden", async () => {
    const { unmount } = mount(tile(), { shared: shared({ state: "down" }) });
    expect(screen.getByText("Films and series")).toBeInTheDocument();
    expect(await screen.findByText(/^No answer/)).toBeInTheDocument();
    expect(screen.queryByText("Films and series")).toBeNull();
    unmount();
    mount(tile(), { shared: shared({ state: "down" }) }, { description: "hide" });
    expect(await screen.findByText(/^No answer/)).toBeInTheDocument();
  });
});

describe("a bookmark's card", () => {
  it("says how tall its name and address need it to be on a row that is too short", async () => {
    const box = (element) => Number.parseFloat(element.closest(".studio-panel")?.style.height) || 0;
    const sizes = { offsetHeight: box, clientHeight: box, scrollHeight: (element) => Math.max(90, box(element)) };
    for (const [key, size] of Object.entries(sizes))
      vi.spyOn(key === "offsetHeight" ? HTMLElement.prototype : Element.prototype, key, "get").mockImplementation(
        function height() {
          return size(this);
        },
      );
    for (const key of ["offsetWidth", "clientWidth", "scrollWidth"])
      vi.spyOn(key === "offsetWidth" ? HTMLElement.prototype : Element.prototype, key, "get").mockReturnValue(200);
    mount(
      <section className="studio-panel" style={{ height: "40px" }}>
        <BookmarkCard bookmark={{ name: "Handbook", href: "https://docs.example.org" }} />
      </section>,
      {},
      { id: "bookmark-short", baseHeight: 40 },
    );
    await waitFor(() => expect(cardFits.get("bookmark-short")?.need).toBeGreaterThanOrEqual(89));
    expect(cardFits.get("bookmark-short").need).toBeLessThanOrEqual(90);
  });
});
