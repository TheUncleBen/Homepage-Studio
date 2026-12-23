// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PreferencesContext, searchEngine, viewedSettings, withDisplayPreferences } from "./preferences";
import StudioSearch, { matchItems, navigation, searchableItems, typedAddress } from "./search";

vi.mock("components/resolvedicon", () => ({ default: () => null }));

const board = {
  pages: [
    { id: "home", name: "Home" },
    { id: "net", name: "Network" },
  ],
  panels: [
    { id: "a", kind: "bookmark", title: "Docs", pageId: "home", nativeLocator: { group: "Links", name: "Docs" } },
    { id: "b", kind: "bookmark", title: "Vault", pageId: "net", nativeLocator: { group: "Links", name: "Vault" } },
    {
      id: "c",
      kind: "informationWidget",
      title: "Clock",
      pageId: "net",
      nativeLocator: { type: "datetime", index: 0 },
    },
  ],
  stacks: [],
};
const data = {
  bookmarks: [
    {
      name: "Links",
      bookmarks: [
        { name: "Docs", href: "https://docs.example.org", description: "Handbook" },
        { name: "Vault", href: "https://vault.example.org", description: "passwords, SSO login" },
      ],
    },
  ],
  widgets: [{ type: "datetime", options: { index: 0 } }],
};

afterEach(() => vi.unstubAllGlobals());

describe("search model", () => {
  it("finds widgets on every page by name, then description, with their page", () => {
    const items = searchableItems(board, data);
    expect(items.map((item) => [item.name, item.pageName])).toEqual([
      ["Docs", "Home"],
      ["Vault", "Network"],
      ["Clock", "Network"],
    ]);
    expect(matchItems(items, "sso").map((item) => item.name)).toEqual(["Vault"]);
    expect(matchItems(items, "sso", { descriptions: false })).toEqual([]);
    // Names first (alphabetical), then a description match.
    expect(matchItems(items, "o").map((item) => item.name)).toEqual(["Clock", "Docs", "Vault"]);
  });

  it("lists a service and its integration widget once", () => {
    const service = { name: "Jellyfin", description: "Films", widgets: [{ type: "jellyfin" }] };
    const media = { services: [{ name: "Media", services: [service] }] };
    const tile = {
      id: "s",
      kind: "service",
      title: "Jellyfin",
      pageId: "home",
      nativeLocator: { name: "Jellyfin", groupPath: ["Media"] },
    };
    const widget = {
      id: "w",
      kind: "serviceWidget",
      title: "Jellyfin",
      pageId: "home",
      nativeLocator: {
        name: "Jellyfin",
        groupPath: ["Media"],
        widgetIndex: 0,
        type: "jellyfin",
        sourceKey: "widgets",
        sourceIndex: 0,
        proxyIndex: 0,
      },
    };
    const both = searchableItems({ pages: board.pages, panels: [tile, widget] }, media);
    expect(both.map((item) => [item.id, item.kind])).toEqual([["s", "service"]]);
    // Without the tile on the dashboard, the widget is the result.
    const alone = searchableItems({ pages: board.pages, panels: [widget] }, media);
    expect(alone.map((item) => [item.id, item.kind])).toEqual([["w", "serviceWidget"]]);
  });

  it("recognises typed web addresses", () => {
    expect(typedAddress("example.org")).toBe("https://example.org");
    expect(typedAddress("http://nas.example:5000/x")).toBe("http://nas.example:5000/x");
    expect(typedAddress("sso login")).toBeNull();
    expect(typedAddress("vault")).toBeNull();
  });

  it("uses the person's engine, Google by default, and their custom address", () => {
    expect(searchEngine({}).name).toBe("Google");
    expect(searchEngine({ searchEngine: "kagi" }).name).toBe("Kagi");
    expect(searchEngine({ searchEngine: "custom", searchUrl: "https://search.example.org/?q=%s" }).url).toBe(
      "https://search.example.org/?q=%s",
    );
  });
});

describe("display preferences", () => {
  it("apply the person's light or dark choice only while viewing", () => {
    const settings = { studioTheme: { mode: "dark", accent: "#b299be" } };
    expect(viewedSettings(settings, { mode: "light" }, false).studioTheme).toEqual({
      mode: "light",
      accent: "#b299be",
    });
    expect(viewedSettings(settings, { mode: "light" }, true)).toBe(settings);
    expect(viewedSettings(settings, { mode: "dashboard" }, false)).toBe(settings);
  });

  it("set the clock and temperature on the widgets that show them", () => {
    const clock = { type: "datetime", options: { format: { timeStyle: "short", hourCycle: "h23" } } };
    expect(withDisplayPreferences(clock, { clock: "12", temperature: "dashboard" }).options.format).toEqual({
      timeStyle: "short",
      hour12: true,
    });
    expect(withDisplayPreferences(clock, { clock: "dashboard", temperature: "dashboard" }).options).toEqual(
      clock.options,
    );
    const weather = { type: "openmeteo", options: { units: "imperial" } };
    expect(withDisplayPreferences(weather, { clock: "dashboard", temperature: "c" }).options.units).toBe("metric");
    expect(withDisplayPreferences({ type: "search", options: {} }, { clock: "12", temperature: "f" }).options).toEqual(
      {},
    );
  });
});

describe("search dialog", () => {
  function mount(query, preferences = {}) {
    const onClose = vi.fn();
    const onShowPanel = vi.fn();
    const open = vi.fn();
    vi.stubGlobal("open", open);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => [query, []] })),
    );
    render(
      <PreferencesContext.Provider value={preferences}>
        <StudioSearch
          board={board}
          data={data}
          query={query}
          onQuery={vi.fn()}
          onClose={onClose}
          onShowPanel={onShowPanel}
        />
      </PreferencesContext.Provider>,
    );
    return { onClose, onShowPanel, open };
  }

  it("lists matches with their page, then the web search", () => {
    mount("vault");
    const list = screen.getByRole("listbox", { name: "Results" });
    const options = within(list).getAllByRole("option");
    expect(options[0]).toHaveTextContent("Vault");
    expect(options[0]).toHaveTextContent("Network");
    expect(options[1]).toHaveTextContent("Search Google for “vault”");
  });

  it("opens a link in this tab by default, or a new tab when the person prefers", () => {
    const assign = vi.spyOn(navigation, "assign").mockImplementation(() => {});
    const first = mount("vault");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(assign).toHaveBeenCalledWith("https://vault.example.org");
    expect(first.open).not.toHaveBeenCalled();
    expect(first.onClose).toHaveBeenCalled();
    cleanup();
    const second = mount("vault", { searchOpens: "new" });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(second.open).toHaveBeenCalledWith("https://vault.example.org", "_blank", "noopener,noreferrer");
    assign.mockRestore();
  });

  it("shows the page of an item whose address is a script instead of running it, and opens other addresses", () => {
    const assign = vi.spyOn(navigation, "assign").mockImplementation(() => {});
    const docs = data.bookmarks[0].bookmarks[0];
    const { href } = docs;
    for (const script of ["javascript:alert(1)", " JavaScript:alert(1)", "java\nscript:alert(1)"])
      for (const searchOpens of ["same", "new"]) {
        docs.href = script;
        const { onShowPanel, open } = mount("docs", { searchOpens });
        fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
        expect(assign).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
        expect(onShowPanel).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
        cleanup();
      }
    for (const address of ["mailto:user@example.com", "/media/"]) {
      docs.href = address;
      mount("docs");
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
      expect(assign).toHaveBeenLastCalledWith(address);
      cleanup();
    }
    docs.href = href;
    assign.mockRestore();
  });

  it("gives focus back to the control that opened it", () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    mount("vault");
    expect(screen.getByRole("combobox")).toHaveFocus();
    cleanup();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("takes you to a widget's page when it has no link", () => {
    const { onShowPanel } = mount("clock");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(onShowPanel).toHaveBeenCalledWith(expect.objectContaining({ id: "c", pageId: "net" }));
  });

  it("searches the web with the person's engine and moves with the arrow keys", () => {
    const { open } = mount("vault", { searchEngine: "duckduckgo", searchOpens: "new" });
    const box = screen.getByRole("combobox");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(open).toHaveBeenCalledWith("https://duckduckgo.com/?q=vault", "_blank", "noopener,noreferrer");
  });
});

describe("typing on in the search dialog", () => {
  const dialog = (query) => (
    <StudioSearch board={board} data={data} query={query} onQuery={vi.fn()} onClose={vi.fn()} onShowPanel={vi.fn()} />
  );
  const chosen = () =>
    screen.getAllByRole("option").findIndex((option) => option.getAttribute("aria-selected") === "true");

  it("lists no suggestions that were for what was typed before", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ ok: true, json: async () => ["cat", ["cat food"]] })),
      );
      const { rerender } = render(dialog("cat"));
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(screen.getByRole("option", { name: "cat food" })).toBeInTheDocument();
      rerender(dialog("cats"));
      expect(screen.queryByRole("option", { name: "cat food" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes back to the first result when the search changes", () => {
    const { rerender } = render(dialog("o"));
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(chosen()).toBe(2);
    rerender(dialog("do"));
    expect(chosen()).toBe(0);
  });
});
