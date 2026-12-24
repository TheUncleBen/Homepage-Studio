// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { startTransition, Suspense, use, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { SWRConfig, useSWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FILES } from "./api.mjs";
import StudioBoard from "./board";
import { cardFits, publishFit } from "./card-look";
import { intersects, rowStep, stackBoard, unitsForBoard } from "./geometry.mjs";

vi.mock("./native-panel", async () => {
  const { resolveNativePanel } = await import("./native-adapter.mjs");
  return {
    default: ({ panel, data }) => (
      <>
        <input aria-label={`Native state ${panel.id}`} defaultValue="retained" />
        <output data-testid={`native-value-${panel.id}`}>
          {resolveNativePanel(panel, data)?.widget?.options?.fixtureValue}
        </output>
      </>
    ),
  };
});
vi.mock("next/link", () => ({
  default: ({ children, ...props }) => <a {...props}>{children}</a>,
}));

const CONFIG_A = "a".repeat(64);
const CONFIG_B = "b".repeat(64);
const board = {
  version: 3,
  columns: 24,
  panels: [
    {
      id: "clock",
      title: "Clock",
      group: "Information",
      kind: "informationWidget",
      rect: { x: 0, y: 0, w: 8, h: 6 },
    },
    {
      id: "search",
      title: "Search",
      group: "Information",
      kind: "informationWidget",
      rect: { x: 8, y: 0, w: 8, h: 6 },
    },
  ],
  stacks: [],
};
const initialState = {
  revision: "before",
  configurationRevision: CONFIG_A,
  board,
  settingsConfig: { title: "My dashboard" },
  servicesYaml: "[]\n",
  widgetsYaml: "[]\n",
  settingsYaml: "title: My dashboard\n",
  services: [],
  infoWidgets: [
    { id: "clock", type: "datetime", config: { locale: "en-US" } },
    { id: "search", type: "search", config: { provider: "duckduckgo" } },
  ],
};
const catalog = {
  info: [
    {
      type: "datetime",
      name: "Clock",
      fields: [{ key: "locale", label: "Locale", type: "string" }],
    },
  ],
  service: [],
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function sameTypeChange() {
  const initial = structuredClone(initialState);
  initial.board.panels.forEach((panel, index) => {
    panel.nativeLocator = { type: "datetime", index };
  });
  initial.infoWidgets[1] = {
    id: "search",
    type: "datetime",
    config: { locale: "en-GB" },
  };
  const native = {
    configurationRevision: CONFIG_A,
    widgets: [
      { type: "datetime", options: { index: 0, fixtureValue: "FIRST widget" } },
      {
        type: "datetime",
        options: { index: 1, fixtureValue: "SECOND widget" },
      },
    ],
  };
  const updated = {
    ...initial,
    revision: "deleted-first",
    configurationRevision: CONFIG_B,
    board: {
      ...initial.board,
      panels: [
        {
          ...initial.board.panels[1],
          nativeLocator: { type: "datetime", index: 0 },
        },
      ],
    },
    infoWidgets: [initial.infoWidgets[1]],
  };
  const newNative = {
    configurationRevision: CONFIG_B,
    widgets: [
      {
        type: "datetime",
        options: { index: 0, fixtureValue: "SECOND widget" },
      },
    ],
  };
  return { initial, native, updated, newNative };
}

async function mountBoard({
  write,
  refresh = vi.fn().mockResolvedValue(undefined),
  initial = initialState,
  native = { configurationRevision: CONFIG_A },
  interactions = vi.fn(),
  backups = [],
  firstBoardRead,
  mode = "edit",
  onLeave = vi.fn(),
  settings = { title: "My dashboard" },
  access = { authEnabled: false, level: "admin", user: null },
  dashboard,
  search,
  cache = () => new Map(),
  beside = null,
} = {}) {
  let state = structuredClone(initial);
  let publishNative;
  let pollBoard;
  const writer =
    write ||
    vi.fn(async (_, body) => ({
      ...state,
      revision: "after",
      ...(body.board ? { board: body.board } : {}),
    }));
  const fetch = vi.fn(async (path, options) => {
    let value;
    if (options?.method === "POST") {
      value = await writer(path, JSON.parse(options.body));
      state = value;
    } else if (path === "/studio/catalog.json") value = catalog;
    else if (path === "/studio/api/access") value = await (typeof access === "function" ? access() : access);
    else if (path === "/studio/api/backups") value = backups;
    else {
      if (firstBoardRead && path === "/studio/api/board") await firstBoardRead;
      value = state;
    }
    return { ok: true, status: 200, json: async () => value };
  });
  vi.stubGlobal("fetch", fetch);
  function NativeDataHarness() {
    const [data, setData] = useState(native);
    const { mutate } = useSWRConfig();
    publishNative = setData;
    pollBoard = () => mutate("/studio/api/board");
    return (
      <StudioBoard
        nativeData={data}
        settings={settings}
        dashboard={dashboard}
        search={search}
        onNativeChange={async () => {
          const updated = await refresh();
          if (updated) setData(updated);
          return updated || data;
        }}
        onSearch={vi.fn()}
        onInteractionBlocked={interactions}
        mode={mode}
        onLeave={onLeave}
      />
    );
  }
  const view = render(
    <SWRConfig
      value={{
        provider: cache,
        dedupingInterval: 0,
        shouldRetryOnError: false,
      }}
    >
      <NativeDataHarness />
      {beside}
    </SWRConfig>,
  );
  if (!firstBoardRead && typeof access !== "function") {
    if (mode === "edit")
      await waitFor(() => expect(screen.getByRole("button", { name: "Done", exact: true })).toBeEnabled());
    else if (mode === "settings") await screen.findByLabelText(/Tab title/);
    else await waitFor(() => expect(screen.getAllByRole("button", { name: "Search" })[0]).toBeEnabled());
  }
  return {
    ...view,
    onLeave,
    writer,
    fetch,
    refresh,
    interactions,
    publishNative,
    pollBoard,
    setBackend: (next) => {
      state = next;
    },
  };
}

async function openSettings() {
  const title = await screen.findByLabelText(/Tab title/);
  return title.closest("dialog");
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Native board save and draft safety", () => {
  it("a live dashboard shows only the dashboard: no edit controls, and holding or right-clicking never starts editing", async () => {
    const initial = structuredClone(initialState);
    initial.board.stacks = [
      {
        id: "live-stack",
        panelIds: ["clock", "search"],
        rect: { x: 0, y: 0, w: 8, h: 6 },
        playback: {
          mode: "manual",
          intervalMs: 2000,
          manualHoldMs: 30000,
          loop: true,
          transition: "horizontal",
          transitionDurationMs: 250,
        },
      },
    ];
    await mountBoard({ mode: "live", initial });
    for (const name of ["Edit dashboard", "Add widget", "Dashboard settings", "Dashboard appearance", "Done", "Cancel"])
      expect(screen.queryByRole("button", { name, exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText("Hold a panel to make it yours")).not.toBeInTheDocument();
    expect(screen.queryByText("Your space, arranged your way")).not.toBeInTheDocument();
    const body = screen.getByTestId("native-value-clock");
    const touch = (type) =>
      Object.assign(new Event(type, { bubbles: true }), {
        pointerId: 1,
        pointerType: "touch",
        button: 0,
        isPrimary: true,
        clientX: 100,
        clientY: 100,
      });
    vi.useFakeTimers();
    try {
      fireEvent(body, touch("pointerdown"));
      act(() => vi.advanceTimersByTime(800));
      fireEvent(body, touch("pointerup"));
    } finally {
      vi.useRealTimers();
    }
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    screen.getByRole("button", { name: /^Show .*, 1 of / }).dispatchEvent(menu);
    expect(menu.defaultPrevented, "the browser's own menu stays available").toBe(false);
    expect(screen.queryByRole("button", { name: "Done", exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /^Select/ })).not.toBeInTheDocument();
    expect(document.querySelector(".studio-edit-mode")).toBeNull();
  });

  it.each([
    ["live", false],
    ["edit", true],
  ])("an ended session on the %s page speaks of kept changes only where there can be some", async (mode, kept) => {
    const { fetch, pollBoard } = await mountBoard({ mode });
    const answer = fetch.getMockImplementation();
    fetch.mockImplementation(async (path, options) =>
      path === "/studio/api/board"
        ? { ok: false, status: 401, json: async () => ({ error: "Sign in first.", code: "AUTH_REQUIRED" }) }
        : answer(path, options),
    );
    await act(async () => pollBoard());
    expect(await screen.findByText("Your session has ended")).toBeInTheDocument();
    expect(screen.queryByText(/Your changes stay here/) !== null).toBe(kept);
  });

  it("the editor page starts in editing, and Done saves and goes back to the Dashboards page", async () => {
    const { onLeave, writer } = await mountBoard();
    expect(document.querySelector(".studio-edit-mode")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Search" })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move Clock\./ }), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    expect(writer).toHaveBeenCalledTimes(1);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented, "a saved arrangement must not prompt on the way back").toBe(false);
  });

  it("accepts unchanged position settings without creating a draft or leaving the dialog open", async () => {
    await mountBoard();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Size", exact: true }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement", exact: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument();
  });
  it("moves a widget on the phone layout from the keyboard while retaining the native input", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(354);
    try {
      await mountBoard();
      const input = screen.getByLabelText("Native state search");
      expect(input.closest("section").style.top).toBe("288px");
      fireEvent.keyDown(
        screen.getByRole("button", { name: "Move Search. Use arrow keys; Shift and arrow keys resize." }),
        { key: "ArrowUp" },
      );
      expect(input.closest("section").style.top).toBe("240px");
      expect(screen.getByLabelText("Native state search")).toBe(input);
      expect(screen.getByText("Saving…", { exact: true })).toBeInTheDocument();
    } finally {
      width.mockRestore();
    }
  });
  it.each(["pointercancel", "blur", "pointerdown"])(
    "reverts an immediate %s even before the moved draft has committed",
    async (eventType) => {
      await mountBoard();
      const handle = screen.getByRole("button", { name: "Move Clock. Use arrow keys; Shift and arrow keys resize." });
      const pointerEvent = (type, y) =>
        Object.assign(new Event(type, { bubbles: true }), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          clientX: 100,
          clientY: y,
        });
      fireEvent(handle, pointerEvent("pointerdown", 100));
      act(() => {
        window.dispatchEvent(pointerEvent("pointermove", 364));
        window.dispatchEvent(
          Object.assign(pointerEvent(eventType, 364), { pointerId: eventType === "pointerdown" ? 2 : 1 }),
        );
      });
      expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument();
      expect(screen.getByLabelText("Native state clock").closest("section").style.top).toBe("0px");
    },
  );
  it.each([
    ["never asks about unsaved changes once the session has ended", true],
    ["still asks before unsaved changes are lost when it is refused", false],
  ])("Sign out %s", async (_, confirmed) => {
    await mountBoard({
      write: vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
      access: { authEnabled: true, level: "admin", user: { displayName: "Sam", role: "admin" } },
    });
    const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move Clock\./ }), { key: "ArrowDown" });
    expect(asks()).toBe(true);
    const steps = [];
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", (path, options) => {
      if (path !== "/studio/auth/sign-out") return others(path, options);
      steps.push(["sign-out", asks()]);
      return Promise.resolve({ ok: confirmed, json: async () => (confirmed ? { ok: true } : { error: "No" }) });
    });
    const { href, pathname, search, hash } = window.location;
    vi.stubGlobal("location", { href, pathname, search, hash, assign: (next) => steps.push([next, asks()]) });
    const signOut = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Account: Sam" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    };
    await signOut();
    const question = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    fireEvent.click(within(question).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Discard unsaved changes?" })).toBeNull());
    expect(steps).toEqual([]);
    expect(asks()).toBe(true);
    await signOut();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(steps).toHaveLength(2));
    expect(steps).toEqual([
      ["sign-out", true],
      ["/studio/auth/sign-in?signedOut=1", !confirmed],
    ]);
  });
  it("Sign out with nothing unsaved asks nothing", async () => {
    await mountBoard({ access: { authEnabled: true, level: "admin", user: { displayName: "Sam", role: "admin" } } });
    const steps = [];
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", (path, options) => {
      if (path !== "/studio/auth/sign-out") return others(path, options);
      steps.push("sign-out");
      return Promise.resolve({ ok: true, json: async () => ({ ok: true }) });
    });
    const { href, pathname, search, hash } = window.location;
    vi.stubGlobal("location", { href, pathname, search, hash, assign: (next) => steps.push(next) });
    fireEvent.click(await screen.findByRole("button", { name: "Account: Sam" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(steps).toEqual(["sign-out", "/studio/auth/sign-in?signedOut=1"]));
    expect(screen.queryByRole("dialog", { name: "Discard unsaved changes?" })).toBeNull();
  });
  it("protects departure during snapshot restoration even though no editor draft is dirty", async () => {
    const gate = deferred();
    const writer = vi.fn(() => gate.promise);
    await mountBoard({
      mode: "settings",
      write: writer,
      backups: [{ id: "snapshot-one", createdAt: "2026-10-22T12:00:00Z", changedFiles: ["settings.yaml"] }],
    });
    const settings = await openSettings();
    fireEvent.click(within(settings).getByRole("button", { name: /Snapshots & restore/ }));
    const snapshot = await screen.findByRole("button", { name: /settings.yaml/ });
    fireEvent.click(snapshot);
    const before = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Restore selected snapshot", exact: true }));
    await waitFor(() => expect(writer).toHaveBeenCalledTimes(1));
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    await act(async () => gate.resolve({ ...initialState, revision: "restored" }));
  });

  it("keeps startup controls unavailable until the first board response, then opens settings by itself", async () => {
    const gate = deferred();
    const { fetch, writer, interactions } = await mountBoard({ mode: "settings", firstBoardRead: gate.promise });
    for (const search of screen.getAllByLabelText("Search")) expect(search).toBeDisabled();
    expect(interactions).toHaveBeenLastCalledWith(true);
    expect(fetch.mock.calls.some(([path]) => path === "/studio/api/state")).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => gate.resolve());
    expect(await screen.findByLabelText(/Tab title/)).toHaveValue("My dashboard");
    expect(fetch.mock.calls.filter(([path]) => path === "/studio/api/state")).toHaveLength(1);
    expect(writer).not.toHaveBeenCalled();
  });

  it("saves each change by itself, keeps controls usable while it saves, and saves a change made meanwhile next", async () => {
    const gates = [deferred(), deferred()];
    const write = vi.fn(() => gates[write.mock.calls.length - 1].promise);
    await mountBoard({ write });
    const native = screen.getByLabelText("Native state clock");
    fireEvent.change(native, { target: { value: "working state" } });
    const handle = screen.getByRole("button", { name: /^Move Clock\./ });
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(screen.queryByRole("button", { name: "Save", exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel", exact: true })).not.toBeInTheDocument();
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const [path, body] = write.mock.calls[0];
    expect(path).toBe("/studio/api/board");
    expect(body.board.panels.map((panel) => panel.id)).toEqual(["clock", "search"]);
    expect(body.board.pageId).toBeUndefined();
    expect(body.revision).toBe("before");
    expect(handle).toBeEnabled();
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    const latest = native.closest("section").style.cssText;
    await act(async () => gates[0].resolve({ ...initialState, board: body.board, revision: "after" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1][1].revision).toBe("after");
    expect(write.mock.calls[1][1].board.panels[0].rect.y).toBeGreaterThan(body.board.panels[0].rect.y);
    await act(async () =>
      gates[1].resolve({ ...initialState, board: write.mock.calls[1][1].board, revision: "after-2" }),
    );
    await waitFor(() => expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument());
    expect(native.closest("section").style.cssText).toBe(latest);
    expect(screen.getByLabelText("Native state clock")).toBe(native);
    expect(native).toHaveValue("working state");
  });

  it("keeps an arrangement that couldn't be saved in the tab, says so, and saves it when it can", async () => {
    let fail = true;
    const write = vi.fn(async (_, body) => {
      if (fail) throw new TypeError("Failed to fetch");
      return { ...initialState, board: body.board, revision: "after" };
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { onLeave } = await mountBoard({ write });
      const handle = screen.getByRole("button", { name: /^Move Clock\./ });
      fireEvent.keyDown(handle, { key: "ArrowDown" });
      const position = screen.getByLabelText("Native state clock").closest("section").style.cssText;
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(await screen.findByText("Not saved yet, retrying")).toBeInTheDocument();
      expect(handle).toBeEnabled();
      expect(screen.getByLabelText("Native state clock").closest("section").style.cssText).toBe(position);
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented, "closing the tab warns while changes are unsaved").toBe(true);
      fail = false;
      await act(async () => vi.advanceTimersByTimeAsync(2100));
      await waitFor(() => expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument());
      expect(write.mock.calls.length).toBeGreaterThanOrEqual(2);
      fireEvent.click(screen.getByRole("button", { name: "Done", exact: true }));
      await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it("fetches the native catalog only for content editors, once per page, and retries after a failure", async () => {
    const { fetch } = await mountBoard();
    const original = fetch.getMockImplementation();
    let failCatalog = true;
    fetch.mockImplementation(async (path, options) => {
      if (path === "/studio/catalog.json" && failCatalog) {
        failCatalog = false;
        return { ok: false, status: 503, json: async () => ({ error: "Fixture catalog unavailable" }) };
      }
      return original(path, options);
    });
    const catalogReads = () => fetch.mock.calls.filter(([path]) => path === "/studio/catalog.json").length;

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("button", { name: "Size" }));
    await screen.findByRole("dialog");
    expect(catalogReads()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));

    fireEvent.click(screen.getByRole("button", { name: "Widgets" }));
    expect(await screen.findByText("Fixture catalog unavailable")).toBeInTheDocument();
    expect(catalogReads()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Loading local configuration…")).not.toBeInTheDocument());
    expect(screen.queryByText("Fixture catalog unavailable")).not.toBeInTheDocument();
    expect(catalogReads()).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));

    fireEvent.click(screen.getByRole("button", { name: "Widgets" }));
    await waitFor(() => expect(screen.queryByText("Loading local configuration…")).not.toBeInTheDocument());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(catalogReads()).toBe(2);
  });

  it("Delete in the editor's menu closes the dialog and deletes at once, with Undo, like the menu", async () => {
    const write = vi.fn(async () => ({
      ...initialState,
      revision: "after",
      board: { ...initialState.board, panels: initialState.board.panels.filter((item) => item.id !== "clock") },
    }));
    await mountBoard({ write });
    fireEvent.click(screen.getByRole("button", { name: "Edit Clock" }));
    fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete", exact: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByText("Delete Clock?")).not.toBeInTheDocument();
    await screen.findByText("Clock deleted");
    expect(write).toHaveBeenCalledWith("/studio/api/widgets-delete", expect.objectContaining({ ids: ["clock"] }));
  });

  it("Done waits for a change still saving, then goes back to the Dashboards page", async () => {
    const gate = deferred();
    const write = vi.fn(() => gate.promise);
    const { onLeave } = await mountBoard({ write });
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move Clock\./ }), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(onLeave).not.toHaveBeenCalled();
    await act(async () => gate.resolve({ ...initialState, board: write.mock.calls[0][1].board, revision: "after" }));
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("Done without changes goes straight back to the Dashboards page", async () => {
    const { onLeave, writer } = await mountBoard();
    fireEvent.click(screen.getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    expect(writer).not.toHaveBeenCalled();
  });

  it("names a staged but unimported backup in the discard prompt and keeps its text inert", async () => {
    const { writer, onLeave } = await mountBoard({ mode: "settings" });
    const settings = await openSettings();
    expect(onLeave).not.toHaveBeenCalled();
    fireEvent.click(within(settings).getByRole("button", { name: /Snapshots & restore/ }));
    const name = `<img src=x onerror="window.injected=1">${"very-long-backup-name-".repeat(8)}.json`;
    const archive = {
      version: 1,
      files: Object.fromEntries([
        ...FILES.map(([file]) => [file, ""]),
        ["state.json", '{"version":2,"board":{"panels":[],"stacks":[]}}'],
      ]),
    };
    fireEvent.change(await screen.findByLabelText("Dashboard backup file"), {
      target: { files: [{ name, size: 1024, text: async () => JSON.stringify(archive) }] },
    });
    await screen.findByText(`Replace this dashboard with ${name}?`);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    const heading = within(dialog).getByRole("heading", { name: `Discard the staged backup ${name}?` });
    expect(heading).toHaveTextContent(`Discard the staged backup ${name}?`);
    expect(heading.closest(".studio-discard-prompt")).not.toBeNull();
    expect(dialog.querySelector("img")).toBeNull();
    expect(window.injected).toBeUndefined();
    expect(within(dialog).queryByText("Discard unsaved changes?")).not.toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "You picked this backup but have not imported it, so this dashboard is unchanged. Closing drops the staged backup. Keep editing to import it, or discard it to continue.",
      ),
    ).toBeInTheDocument();
    const keep = within(dialog).getByRole("button", { name: "Keep editing" });
    expect(keep).toHaveFocus();
    fireEvent.click(keep);
    expect(within(dialog).queryByRole("heading", { name: /Discard the staged backup/ })).not.toBeInTheDocument();
    expect(within(dialog).getByText(`Replace this dashboard with ${name}?`)).toBeVisible();

    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(writer).not.toHaveBeenCalled();
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("keeps the generic discard prompt for another editor's draft", async () => {
    await mountBoard({ mode: "settings" });
    const again = within(await openSettings());
    fireEvent.change(again.getByRole("textbox", { name: "Tab title" }), { target: { value: "Drafting" } });
    fireEvent.click(again.getByRole("button", { name: "Close dialog" }));
    expect(again.getByRole("heading", { name: "Discard unsaved changes?" })).toBeInTheDocument();
    expect(again.queryByText(/staged backup/)).not.toBeInTheDocument();
  });

  it("toggles a stack in and out of the selection with its Select checkbox like a panel's", async () => {
    const { onLeave } = await mountBoard();
    expect(screen.queryByRole("checkbox", { name: /^Select stack/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Search" }));
    fireEvent.click(screen.getByRole("button", { name: "Stack" }));
    const shell = document.querySelector("[data-stack-shell-id]");
    const checkbox = within(shell).getByRole("checkbox", { name: /^Select stack (Clock|Search)$/ });
    expect(checkbox).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Size" })).toBeNull();
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(shell).toHaveClass("studio-selected");
    expect(screen.getByRole("button", { name: "Size" })).toBeEnabled();
    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
    expect(shell).not.toHaveClass("studio-selected");
    expect(screen.queryByRole("button", { name: "Size" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
  });

  it("protects a dirty editor on close, Escape, file switching and page departure without discarding invalid YAML", async () => {
    await mountBoard({ mode: "settings" });
    const dialog = await openSettings();
    const editor = within(dialog);
    const title = editor.getByRole("textbox", { name: "Tab title" });
    const close = editor.getByRole("button", { name: "Close dialog" });
    fireEvent.change(title, { target: { value: "Still drafting" } });
    title.focus();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fireEvent.click(editor.getByRole("button", { name: /Configuration files/ }));
    expect(editor.getByText("Discard unsaved changes?")).toBeInTheDocument();
    const keepEditing = editor.getByRole("button", { name: "Keep editing" });
    expect(keepEditing).toHaveFocus();
    fireEvent.click(keepEditing);
    expect(title).toHaveValue("Still drafting");
    expect(title).toHaveFocus();
    fireEvent.change(title, { target: { value: "My dashboard" } });
    const save = editor.getByRole("button", { name: "Save settings" });
    fireEvent.click(editor.getByRole("radio", { name: "YAML" }));
    const yaml = editor.getByLabelText("Item configuration YAML");
    fireEvent.change(yaml, { target: { value: "title: [unfinished" } });
    await waitFor(() => expect(save).toBeDisabled());
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(editor.getByText("Discard unsaved changes?")).toBeInTheDocument();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(yaml).toHaveValue("title: [unfinished");
    fireEvent.change(yaml, {
      target: { value: "title: My dashboard\nx-extra: &loop\n  self: *loop\n" },
    });
    await waitFor(() => expect(save).toBeDisabled());
    fireEvent.click(close);
    fireEvent.click(editor.getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const afterDiscard = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(afterDiscard);
    expect(afterDiscard.defaultPrevented).toBe(false);
  }, 15000);

  it("keeps a pending native write modal and fields locked, then reports a committed save separately from a refresh outage", async () => {
    const gate = deferred();
    const write = vi.fn(() => gate.promise);
    const refresh = vi
      .fn()
      .mockRejectedValueOnce(new Error("Fixture native refresh unavailable"))
      .mockResolvedValue({ configurationRevision: CONFIG_B });
    const { onLeave } = await mountBoard({ write, refresh, mode: "settings" });
    const dialog = await openSettings();
    const title = screen.getByRole("textbox", { name: "Tab title" });
    fireEvent.change(title, { target: { value: "Committed title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(title).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close dialog" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Configuration files/ })).toBeDisabled();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(dialog).toBeInTheDocument();
    await act(async () =>
      gate.resolve({
        ...initialState,
        revision: "committed",
        configurationRevision: CONFIG_B,
        settingsConfig: { title: "Committed title" },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByText("Discard unsaved changes?")).not.toBeInTheDocument();
    expect(screen.queryByText("This change could not be saved")).not.toBeInTheDocument();
    expect(await screen.findByText(/Your changes were saved, but widget data could not refresh/)).toBeInTheDocument();
    expect(write).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Refresh widgets" }));
    await waitFor(() =>
      expect(screen.queryByText(/Your changes were saved, but widget data could not refresh/)).not.toBeInTheDocument(),
    );
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("guards native widget and position drafts, while Apply explicitly transfers a draft to the arrangement", async () => {
    await mountBoard();
    fireEvent.click(screen.getByRole("button", { name: "Edit Clock" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Data" }));
    const locale = await screen.findByRole("textbox", { name: "Locale" });
    fireEvent.change(locale, { target: { value: "en-GB" } });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(locale).toHaveValue("en-GB");
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("button", { name: "Size" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Row" }), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.getByText("Discard unsaved changes?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Saving…", { exact: true })).toBeInTheDocument();
  });

  it("reloads a conflicting snapshot from the mounted board without repeating the restore", async () => {
    const conflict = Object.assign(new Error("Fixture revision changed"), {
      status: 409,
    });
    const write = vi.fn().mockRejectedValue(conflict);
    const { setBackend, pollBoard } = await mountBoard({
      mode: "settings",
      write,
      backups: [
        {
          id: "fixture-snapshot",
          createdAt: "2026-10-21T12:00:00Z",
          changedFiles: ["services.yaml"],
        },
      ],
    });
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /Snapshots & restore/ }));
    fireEvent.click(await screen.findByRole("button", { name: /services\.yaml/ }));
    fireEvent.click(screen.getByRole("button", { name: "Restore selected snapshot" }));
    await screen.findByText("Another change was saved");
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][1].revision).toBe("before");
    setBackend({
      ...initialState,
      revision: "external-change",
      configurationRevision: CONFIG_B,
    });
    await act(async () => pollBoard());
    fireEvent.click(screen.getByRole("button", { name: "Reload current configuration" }));
    const snapshot = await screen.findByRole("button", {
      name: /services\.yaml/,
    });
    expect(screen.queryByText("Another change was saved")).not.toBeInTheDocument();
    expect(write).toHaveBeenCalledTimes(1);
    fireEvent.click(snapshot);
    fireEvent.click(screen.getByRole("button", { name: "Restore selected snapshot" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1][1].revision).toBe("external-change");
  });

  it.each(["failed response", "mismatched revision"])(
    "never pairs reindexed same-type widgets with old native data after a committed delete (%s)",
    async (failure) => {
      const { initial, native, updated: committed, newNative } = sameTypeChange();
      const write = vi.fn().mockResolvedValue(committed);
      const refresh = vi.fn();
      if (failure === "failed response") refresh.mockRejectedValueOnce(new Error("Fixture native refresh unavailable"));
      else refresh.mockResolvedValueOnce(native);
      refresh.mockResolvedValue(newNative);
      await mountBoard({ initial, native, write, refresh });
      const survivor = screen.getByTestId("native-value-search");
      const survivorInput = screen.getByLabelText("Native state search");
      fireEvent.change(survivorInput, {
        target: { value: "retained through refresh" },
      });
      expect(survivor).toHaveTextContent("SECOND widget");
      fireEvent.click(screen.getByRole("button", { name: "Edit Clock" }));
      fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete", exact: true }));
      await screen.findByText(/Your changes were saved, but widget data could not refresh/);
      expect(survivor).toHaveTextContent("SECOND widget");
      expect(survivor.closest(".studio-native-content")).toHaveAttribute("inert");
      expect(survivor.closest(".studio-native-content")).toHaveAttribute("aria-hidden", "true");
      expect(survivor).not.toBeVisible();
      expect(screen.getByRole("button", { name: "Edit Search" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
      expect(write).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Refresh widgets" }));
      await waitFor(() => expect(survivor).toBeVisible());
      expect(survivor).toHaveTextContent("SECOND widget");
      expect(screen.queryByTestId("native-value-clock")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Native state search")).toBe(survivorInput);
      expect(survivorInput).toHaveValue("retained through refresh");
      expect(screen.getByRole("button", { name: "Edit Search" })).toBeEnabled();
      expect(write).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["board first", "native data first"])(
    "only renders matching snapshots when independent polls arrive %s",
    async (order) => {
      const fixture = sameTypeChange();
      const { publishNative, pollBoard, setBackend, writer, interactions } = await mountBoard(fixture);
      const survivor = screen.getByTestId("native-value-search");
      const survivorInput = screen.getByLabelText("Native state search");
      fireEvent.change(survivorInput, {
        target: { value: "independent poll state" },
      });
      expect(interactions).toHaveBeenLastCalledWith(false);
      setBackend(fixture.updated);
      if (order === "board first") await act(async () => pollBoard());
      else act(() => publishNative(fixture.newNative));
      expect(survivor).toHaveTextContent("SECOND widget");
      expect(survivor).not.toBeVisible();
      expect(survivor.closest(".studio-native-content")).toHaveAttribute("inert");
      expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
      expect(interactions).toHaveBeenLastCalledWith(true);
      if (order === "board first") act(() => publishNative(fixture.newNative));
      else await act(async () => pollBoard());
      expect(survivor).toBeVisible();
      expect(survivor).toHaveTextContent("SECOND widget");
      expect(screen.getByLabelText("Native state search")).toBe(survivorInput);
      expect(survivorInput).toHaveValue("independent poll state");
      expect(screen.queryByTestId("native-value-clock")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
      expect(interactions).toHaveBeenLastCalledWith(false);
      expect(writer).not.toHaveBeenCalled();
    },
  );

  it("saves an arrangement made while another change landed, on the newest revision, without a conflict", async () => {
    const fixture = sameTypeChange();
    const refresh = vi.fn().mockResolvedValue(fixture.newNative);
    const write = vi.fn(async () => ({ ...fixture.updated, revision: "after" }));
    const { publishNative, pollBoard, setBackend, writer } = await mountBoard({
      ...fixture,
      refresh,
      write,
    });
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move Search\./ }), {
      key: "ArrowDown",
    });
    const survivor = screen.getByTestId("native-value-search");
    setBackend(fixture.updated);
    await act(async () => pollBoard());
    act(() => publishNative(fixture.newNative));
    expect(screen.queryByText("Another change was saved")).not.toBeInTheDocument();
    await waitFor(() => expect(writer).toHaveBeenCalledTimes(1));
    expect(writer.mock.calls[0][1].revision).toBe("deleted-first");
    await waitFor(() => expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument());
    expect(survivor).toHaveTextContent("SECOND widget");
  });

  it("applies a position dialog draft after an external change and saves it on the newest revision", async () => {
    const { publishNative, pollBoard, setBackend, writer } = await mountBoard();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("button", { name: "Size" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Row" }), {
      target: { value: "5" },
    });
    setBackend({
      ...initialState,
      revision: "external-native-change",
      configurationRevision: CONFIG_B,
    });
    await act(async () => pollBoard());
    expect(screen.getByRole("button", { name: "Apply to arrangement" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "Row" })).toHaveValue(5);
    act(() => publishNative({ configurationRevision: CONFIG_B }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Native state clock").closest("section")).toHaveStyle({
      top: `${5 * rowStep(1200)}px`,
    });
    await waitFor(() => expect(writer).toHaveBeenCalledTimes(1));
    expect(writer.mock.calls[0][1].revision).toBe("external-native-change");
  });

  it("when another tab saved first, keeps this tab's moves and the other tab's, then saves", async () => {
    const conflict = Object.assign(new Error("Fixture layout changed"), {
      status: 409,
      details: { code: "REVISION_CONFLICT" },
    });
    const write = vi
      .fn()
      .mockRejectedValueOnce(conflict)
      .mockImplementation(async (_, body) => ({ ...initialState, board: body.board, revision: "merged" }));
    const { setBackend } = await mountBoard({ write });
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move Clock\./ }), {
      key: "ArrowDown",
    });
    const native = screen.getByLabelText("Native state clock");
    const position = native.closest("section").style.cssText;
    const theirs = structuredClone(initialState);
    theirs.revision = "external-layout-change";
    theirs.board.panels[1].rect = { x: 16, y: 0, w: 8, h: 6 };
    setBackend(theirs);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[0][1].revision).toBe("before");
    expect(write.mock.calls[1][1].revision).toBe("external-layout-change");
    const sent = write.mock.calls[1][1].board.panels;
    expect(sent.find((panel) => panel.id === "search").rect.x).toBe(16);
    expect(sent.find((panel) => panel.id === "clock").rect.y).toBeGreaterThan(0);
    expect(native).toBeVisible();
    expect(native.closest("section").style.cssText).toBe(position);
    await waitFor(() => expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument());
  });

  it.each(["Size", "Edit stack", "Create stack"])(
    "keeps a change applied from %s when another tab saved first",
    async (dialog) => {
      const conflict = Object.assign(new Error("Fixture layout changed"), {
        status: 409,
        details: { code: "REVISION_CONFLICT" },
      });
      const write = vi
        .fn()
        .mockRejectedValueOnce(conflict)
        .mockImplementation(async (_, body) => ({ ...initialState, board: body.board, revision: "merged" }));
      const initial = structuredClone(initialState);
      const { panels } = initial.board;
      panels.push({ ...structuredClone(panels[0]), id: "weather", title: "Weather", rect: { x: 0, y: 6, w: 6, h: 6 } });
      if (dialog === "Edit stack") initial.board = stackBoard(initial.board, ["clock", "weather"], "stack-1");
      const { setBackend } = await mountBoard({ write, initial });
      if (dialog === "Edit stack") fireEvent.click(screen.getByRole("button", { name: "Edit stack" }));
      else fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
      if (dialog === "Create stack") fireEvent.click(screen.getByRole("checkbox", { name: "Select Weather" }));
      if (dialog === "Size") fireEvent.click(screen.getByRole("button", { name: "Size" }));
      if (dialog === "Create stack") fireEvent.click(screen.getByRole("button", { name: "Stack" }));
      fireEvent.change(screen.getByRole("spinbutton", { name: "Row" }), { target: { value: "20" } });
      const theirs = structuredClone(initial);
      theirs.revision = "external-layout-change";
      theirs.board.panels[1].rect = { x: 16, y: 0, w: 8, h: 6 };
      setBackend(theirs);
      fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      const sent = write.mock.calls[1][1].board;
      expect(sent.panels.find((panel) => panel.id === "search").rect.x).toBe(16);
      const changed = dialog === "Size" ? sent.panels.find((panel) => panel.id === "clock") : sent.stacks[0];
      expect(changed.rect.y).toBe(20);
    },
  );

  it.each(["Size", "Edit stack", "Create stack"])(
    "applies %s without undoing an arrangement another tab saved while the dialog was open",
    async (dialog) => {
      const initial = structuredClone(initialState);
      const { panels } = initial.board;
      panels.push({ ...structuredClone(panels[0]), id: "weather", title: "Weather", rect: { x: 0, y: 6, w: 6, h: 6 } });
      if (dialog === "Edit stack") initial.board = stackBoard(initial.board, ["clock", "weather"], "stack-1");
      const write = vi.fn(async (_, body) => ({ ...initial, board: body.board, revision: "after" }));
      const { setBackend, pollBoard } = await mountBoard({ write, initial });
      if (dialog === "Edit stack") fireEvent.click(screen.getByRole("button", { name: "Edit stack" }));
      else fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
      if (dialog === "Create stack") fireEvent.click(screen.getByRole("checkbox", { name: "Select Weather" }));
      if (dialog === "Size") fireEvent.click(screen.getByRole("button", { name: "Size" }));
      if (dialog === "Create stack") fireEvent.click(screen.getByRole("button", { name: "Stack" }));
      fireEvent.change(screen.getByRole("spinbutton", { name: "Row" }), { target: { value: "20" } });
      const theirs = structuredClone(initial);
      theirs.revision = "their-save";
      theirs.board.panels[1].rect = { x: 16, y: 0, w: 8, h: 6 };
      setBackend(theirs);
      await act(async () => pollBoard());
      fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      const { board: sent, revision } = write.mock.calls[0][1];
      expect(revision).toBe("their-save");
      expect(sent.panels.find((panel) => panel.id === "search").rect.x).toBe(16);
      const changed = dialog === "Size" ? sent.panels.find((panel) => panel.id === "clock") : sent.stacks[0];
      expect(changed.rect.y).toBe(20);
    },
  );

  async function applyAfterTheirSave({
    dialog,
    fields = {},
    change,
    before = () => {},
    layout,
    members = ["weather"],
    stale = false,
    move,
    more = () => {},
  }) {
    const initial = structuredClone(initialState);
    const { panels } = initial.board;
    panels.push({ ...structuredClone(panels[0]), id: "weather", title: "Weather", rect: { x: 0, y: 6, w: 6, h: 6 } });
    panels.push({ ...structuredClone(panels[0]), id: "notes", title: "Notes", rect: { x: 0, y: 12, w: 8, h: 6 } });
    if (dialog === "Edit stack") initial.board = stackBoard(initial.board, ["clock", ...members], "stack-1");
    initial.board.pages = [{ id: "home", name: "Home" }];
    for (const unit of [...panels, ...initial.board.stacks]) unit.pageId = "home";
    before(initial.board);
    let stored = initial.revision;
    const accepted = [];
    const write = vi.fn(async (_, body) => {
      if (body.revision !== stored)
        throw Object.assign(new Error("Changed"), { status: 409, details: { code: "REVISION_CONFLICT" } });
      accepted.push(body.board);
      stored = `after-${accepted.length}`;
      return { ...initial, board: body.board, revision: stored };
    });
    const { setBackend, pollBoard } = await mountBoard({ write, initial });
    if (layout)
      fireEvent.click(
        within(screen.getByRole("group", { name: "Layout size" })).getByRole("button", { name: layout, exact: true }),
      );
    if (dialog === "Edit stack") fireEvent.click(screen.getByRole("button", { name: "Edit stack" }));
    else if (dialog) fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    if (dialog === "Size") fireEvent.click(screen.getByRole("button", { name: "Size" }));
    if (dialog === "Create stack") {
      for (const id of members)
        fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id === "notes" ? "Notes" : "Weather"}` }));
      fireEvent.click(screen.getByRole("button", { name: "Stack" }));
    }
    for (const [name, value] of Object.entries(fields))
      fireEvent.change(screen.getByRole("spinbutton", { name }), { target: { value } });
    more();
    const theirs = structuredClone(initial);
    theirs.revision = "their-save";
    change(theirs.board);
    setBackend(theirs);
    stored = theirs.revision;
    if (!stale) await act(async () => pollBoard());
    let heard = !stale;
    const hear = () => {
      heard = true;
      return act(async () => pollBoard());
    };
    if (move) await move(screen.getByRole("button", { name: /^Move Clock\./ }), hear);
    else fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument();
    if (accepted.length) expect(write.mock.calls[0][1].revision).toBe(heard ? "their-save" : "before");
    return accepted;
  }
  const removePanel = (id) => (saved) => {
    saved.panels = saved.panels.filter((panel) => panel.id !== id);
    saved.stacks = saved.stacks
      .map((stack) => ({ ...stack, panelIds: stack.panelIds.filter((member) => member !== id) }))
      .filter((stack) => stack.panelIds.length > 1);
  };
  const expectNoOverlap = (sent) => {
    const units = unitsForBoard(sent);
    for (const unit of units)
      for (const other of units) if (other !== unit) expect(intersects(unit.rect, other.rect)).toBe(false);
  };

  it.each([
    ["Size", "Tablet"],
    ["Edit stack", "Tablet"],
    ["Size", "Phone"],
    ["Edit stack", "Phone"],
  ])("applies %s without undoing another tab's %s layout", async (dialog, layout) => {
    const size = layout.toLowerCase();
    const w = layout === "Phone" ? 4 : 8;
    const [sent] = await applyAfterTheirSave({
      dialog,
      layout,
      fields: { Row: "40" },
      before: (saved) => {
        saved.layouts = {
          [size]: Object.fromEntries(
            unitsForBoard(saved).map(({ id }, index) => [id, { x: 0, y: index * 6, w, h: 6 }]),
          ),
        };
      },
      change: (saved) => {
        saved.layouts[size].search.y = 60;
      },
    });
    expect(sent.layouts[size].search.y).toBe(60);
    expect(sent.layouts[size][dialog === "Size" ? "clock" : "stack-1"].y).toBe(40);
  });

  it.each(["Size", "Edit stack", "Create stack"])(
    "applies %s and keeps the look another tab gave a widget it pushes aside",
    async (dialog) => {
      const [sent] = await applyAfterTheirSave({
        dialog,
        fields: { Width: "16" },
        change: (saved) => {
          saved.panels.find((panel) => panel.id === "search").look = { header: "hidden" };
        },
      });
      const search = sent.panels.find((panel) => panel.id === "search");
      expect(search.look).toEqual({ header: "hidden" });
      expect(search.rect.y).toBeGreaterThan(0);
    },
  );

  it.each(["Size", "Edit stack", "Create stack"])(
    "applies %s onto a place another tab filled meanwhile without an overlap",
    async (dialog) => {
      const [sent] = await applyAfterTheirSave({
        dialog,
        fields: { Column: "16" },
        change: (saved) => {
          saved.panels.find((panel) => panel.id === "search").rect.x = 16;
        },
      });
      const changed = dialog === "Size" ? sent.panels.find((panel) => panel.id === "clock") : sent.stacks[0];
      expect(changed.rect.x).toBe(16);
      expectNoOverlap(sent);
    },
  );

  it.each(["Size", "Edit stack", "Create stack"])(
    "applies %s as nothing to do when its widget was deleted meanwhile",
    async (dialog) => {
      expect(await applyAfterTheirSave({ dialog, fields: { Row: "20" }, change: removePanel("clock") })).toEqual([]);
    },
  );

  it.each(["Edit stack", "Create stack"])("applies %s with the members that are left", async (dialog) => {
    const [sent] = await applyAfterTheirSave({
      dialog,
      members: ["weather", "notes"],
      fields: { Row: "20" },
      change: removePanel("weather"),
    });
    expect(sent.stacks).toEqual([expect.objectContaining({ panelIds: ["clock", "notes"] })]);
    expect(sent.stacks[0].rect.y).toBe(20);
  });

  const panelIn = (saved, id) => saved.panels.find((panel) => panel.id === id);
  const twoPages = (saved) => {
    saved.pages.push({ id: "two", name: "Two" });
  };
  const toPageTwo = (id) => (saved) => {
    panelIn(saved, id).pageId = "two";
  };
  it.each([
    ["Size", "Tablet"],
    ["Edit stack", "Tablet"],
    ["Size", "Phone"],
    ["Edit stack", "Phone"],
  ])("applies %s in a stale tab without undoing another tab's %s layout", async (dialog, layout) => {
    const size = layout.toLowerCase();
    const w = layout === "Phone" ? 4 : 8;
    const [sent] = await applyAfterTheirSave({
      stale: true,
      dialog,
      layout,
      fields: { Row: "40" },
      before: (saved) => {
        saved.layouts = {
          [size]: Object.fromEntries(
            unitsForBoard(saved).map(({ id }, index) => [id, { x: 0, y: index * 6, w, h: 6 }]),
          ),
        };
      },
      change: (saved) => {
        saved.layouts[size].search.y = 60;
      },
    });
    expect(sent.layouts[size].search.y).toBe(60);
    expect(sent.layouts[size][dialog === "Size" ? "clock" : "stack-1"].y).toBe(40);
  });

  it.each(["Size", "Edit stack", "Create stack"])(
    "applies %s in a stale tab next to what another tab changed",
    async (dialog) => {
      const [sent] = await applyAfterTheirSave({
        stale: true,
        dialog,
        fields: { Width: "16", Column: "4" },
        change: (saved) => {
          panelIn(saved, "search").look = { header: "hidden" };
          panelIn(saved, "notes").rect = { x: 16, y: dialog === "Create stack" ? 2 : 12, w: 8, h: 6 };
        },
      });
      const changed = dialog === "Size" ? panelIn(sent, "clock") : sent.stacks[0];
      expect(changed.rect).toMatchObject({ x: 4, w: 16 });
      expect(panelIn(sent, "search").look).toEqual({ header: "hidden" });
      expect(panelIn(sent, "notes").rect.x).toBe(16);
      expectNoOverlap(sent);
    },
  );

  it.each([
    ["Size", "deleted", removePanel("clock")],
    ["Size", "moved to another page", toPageTwo("clock")],
    ["Create stack", "deleted", removePanel("weather")],
    ["Create stack", "moved to another page", toPageTwo("weather")],
  ])("applies %s in a stale tab as nothing to do when its widget was %s meanwhile", async (dialog, _, change) => {
    expect(
      await applyAfterTheirSave({ stale: true, dialog, fields: { Width: "16" }, before: twoPages, change }),
    ).toEqual([]);
  });

  it.each(["Edit stack", "Create stack"])(
    "applies %s in a stale tab with the members that are left",
    async (dialog) => {
      const [sent] = await applyAfterTheirSave({
        stale: true,
        dialog,
        members: ["weather", "notes"],
        fields: { Row: "20" },
        change: removePanel("weather"),
      });
      expect(sent.stacks).toEqual([expect.objectContaining({ panelIds: ["clock", "notes"] })]);
      expect(sent.stacks[0].rect.y).toBe(20);
    },
  );

  const byKeyboard = (handle) => {
    for (let step = 0; step < 8; step += 1) fireEvent.keyDown(handle, { key: "ArrowRight" });
  };
  const byPointer = (handle) => {
    const pointer = (type, clientX) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        isPrimary: true,
        clientX,
        clientY: 10,
      });
    fireEvent(handle, pointer("pointerdown", 0));
    fireEvent(window, pointer("pointermove", 8 * (1212 / 24)));
    fireEvent(window, pointer("pointerup", 8 * (1212 / 24)));
  };
  it.each([
    ["keyboard", byKeyboard],
    ["pointer", byPointer],
  ])("makes a %s move again on the board another tab saved, in a stale tab", async (_, move) => {
    const [sent] = await applyAfterTheirSave({
      stale: true,
      move,
      change: (saved) => {
        panelIn(saved, "search").look = { header: "hidden" };
        panelIn(saved, "search").rect.x = 16;
        panelIn(saved, "notes").rect = { x: 8, y: 1, w: 8, h: 6 };
      },
    });
    expect(panelIn(sent, "clock").rect).toEqual({ x: 8, y: 0, w: 8, h: 6 });
    expect(panelIn(sent, "search")).toMatchObject({ look: { header: "hidden" }, rect: { x: 16, y: 0 } });
    expectNoOverlap(sent);
  });

  it.each([
    ["keyboard", byKeyboard],
    ["pointer", byPointer],
  ])("leaves a widget on the page another tab moved it to after a %s move in a stale tab", async (_, move) => {
    expect(await applyAfterTheirSave({ stale: true, move, before: twoPages, change: toPageTwo("clock") })).toEqual([]);
  });

  it("makes a move to another page in a stale tab while another tab arranged the tablet layout", async () => {
    const [sent] = await applyAfterTheirSave({
      stale: true,
      move: () => {
        fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
        fireEvent.click(screen.getByRole("button", { name: "Page" }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Two" }));
      },
      before: (saved) => {
        twoPages(saved);
        toPageTwo("notes")(saved);
      },
      change: (saved) => {
        const place = (id, y) => [id, { x: 0, y, w: 8, h: 6 }];
        saved.layouts = {
          tablet: Object.fromEntries([place("clock", 0), place("search", 6), place("weather", 12), place("notes", 0)]),
        };
      },
    });
    expect(panelIn(sent, "clock").pageId).toBe("two");
    expect(Object.keys(sent.layouts.tablet)).toEqual(["search", "weather", "notes"]);
  });

  it("keeps the page another tab added next to the one added here, and stays on this one", async () => {
    try {
      const [sent] = await applyAfterTheirSave({
        stale: true,
        before: twoPages,
        move: async () => {
          fireEvent.click(screen.getByRole("button", { name: "Add page" }));
          fireEvent.keyDown(await screen.findByRole("textbox", { name: "Page name" }), { key: "Enter" });
        },
        change: (saved) => {
          saved.pages.push({ id: "new-page", name: "New page" });
          panelIn(saved, "notes").pageId = "new-page";
        },
      });
      expect(sent.pages.map((page) => page.name).sort()).toEqual(["Home", "New page", "New page 2", "Two"]);
      expect(panelIn(sent, "notes").pageId).toBe("new-page");
      expect(window.location.hash).toBe("#new-page-2");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it.each([
    ["Look", "deleted", removePanel("clock"), 0],
    ["Look", "deleted, one of two", removePanel("clock"), 1],
    ["Look", "unstacked", (saved) => (saved.stacks = []), 0],
    ["Delete", "deleted", removePanel("clock"), 0],
  ])(
    "keeps %s for the selection to what is left when a widget was %s in another tab",
    async (tool, how, change, left) => {
      const initial = structuredClone(initialState);
      const { panels } = initial.board;
      for (const [index, id] of ["weather", "notes"].entries())
        panels.push({ ...structuredClone(panels[0]), id, title: id, rect: { x: 0, y: 6 + index * 6, w: 8, h: 6 } });
      if (how === "unstacked") initial.board = stackBoard(initial.board, ["clock", "weather"], "stack-1");
      const { setBackend, pollBoard } = await mountBoard({ initial });
      fireEvent.click(
        screen.getByRole("checkbox", { name: how === "unstacked" ? /^Select .*stack/i : "Select Clock" }),
      );
      if (left) fireEvent.click(screen.getByRole("checkbox", { name: "Select Search" }));
      fireEvent.click(screen.getByRole("button", { name: tool }));
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      const theirs = structuredClone(initial);
      theirs.revision = "their-save";
      change(theirs.board);
      setBackend(theirs);
      await act(async () => pollBoard());
      if (left) expect(screen.getByRole("button", { name: "Apply to 1 widget" })).toBeInTheDocument();
      else expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryAllByText("1 selected", { exact: true })).toHaveLength(left);
    },
  );

  const leftOut = () =>
    [...document.querySelectorAll(".studio-status-message[role=status] p")].map((line) => line.textContent);
  const handleOf = (title) => screen.getByRole("button", { name: new RegExp(`^Move ${title}\\.`) });
  it("says which widget's change was left out until that message is closed", async () => {
    const said = "Saved, except 1 change. Someone else changed “Clock” first. Check it and make your change again.";
    const [sent] = await applyAfterTheirSave({
      stale: true,
      move: (handle) => {
        fireEvent.keyDown(handle, { key: "ArrowUp" });
        byKeyboard(handle);
        fireEvent.keyDown(handleOf("Notes"), { key: "ArrowRight" });
      },
      change: (saved) => {
        panelIn(saved, "clock").rect = { x: 0, y: 0, w: 6, h: 3 };
      },
    });
    expect(panelIn(sent, "clock").rect).toEqual({ x: 0, y: 0, w: 6, h: 3 });
    expect(panelIn(sent, "notes").rect.x).toBe(1);
    expect(leftOut()).toEqual([said]);
    fireEvent.keyDown(handleOf("Notes"), { key: "ArrowRight" });
    expect(leftOut(), "stays through the next change").toEqual([said]);
    fireEvent.click(screen.getByRole("button", { name: "Close message" }));
    expect(leftOut()).toEqual([]);
    expect(document.body).not.toHaveFocus();
  });

  describe.each([
    ["had not seen", true],
    ["had already seen", false],
  ])("a dialog in a tab that %s another tab's change", (_, stale) => {
    const inStack = (saved, ...ids) => Object.assign(saved, stackBoard(saved, ids, "theirs"));
    it("keeps the size another tab gave the widget when Size only moves it", async () => {
      const accepted = await applyAfterTheirSave({
        stale,
        dialog: "Size",
        fields: { Column: "1" },
        change: (saved) => {
          panelIn(saved, "clock").rect.h = 9;
          panelIn(saved, "weather").rect.y = 9;
          panelIn(saved, "notes").rect.y = 15;
        },
      });
      for (const sent of accepted) expect(panelIn(sent, "clock").rect).toEqual({ x: 0, y: 0, w: 8, h: 9 });
      expect(leftOut()).toEqual([
        "Saved, except 1 change. Someone else changed “Clock” first. Check it and make your change again.",
      ]);
      expect(screen.getByLabelText("Native state clock").closest("section").style.height).toBe(
        `${9 * rowStep(1200) - 12}px`,
      );
    });
    it("names a widget another tab stacked first when Create stack asks for it", async () => {
      const [sent] = await applyAfterTheirSave({
        stale,
        dialog: "Create stack",
        members: ["weather", "notes"],
        change: (saved) => inStack(saved, "weather", "search"),
      });
      expect(sent.stacks.map((stack) => stack.panelIds)).toEqual([
        ["search", "weather"],
        ["clock", "notes"],
      ]);
      expect(leftOut()).toEqual([
        "Saved, except 1 change. Someone else changed “Weather” first. Check it and make your change again.",
      ]);
    });
    it("names a widget another tab stacked first when Edit stack adds it", async () => {
      const accepted = await applyAfterTheirSave({
        stale,
        dialog: "Edit stack",
        fields: { "Seconds per widget": "5" },
        more: () => {
          fireEvent.click(screen.getByRole("button", { name: "Add an existing widget" }));
          fireEvent.click(screen.getByRole("button", { name: /^Notes/ }));
        },
        change: (saved) => inStack(saved, "notes", "search"),
      });
      const own = accepted.at(-1).stacks.find((stack) => stack.id === "stack-1");
      expect(own).toMatchObject({ panelIds: ["clock", "weather"], playback: { intervalMs: 5000 } });
      expect(leftOut()).toEqual([
        "Saved, except 1 change. Someone else changed “Notes” first. Check it and make your change again.",
      ]);
    });
  });

  it("names every widget whose change was left out", async () => {
    await applyAfterTheirSave({
      stale: true,
      move: () => {
        for (const title of ["Notes", "Weather", "Clock"]) fireEvent.keyDown(handleOf(title), { key: "ArrowRight" });
      },
      change: (saved) => {
        for (const id of ["clock", "weather", "notes"]) panelIn(saved, id).rect.h = 3;
      },
    });
    expect(leftOut()).toHaveLength(1);
    const [text] = leftOut();
    expect(text).toMatch(/^Saved, except 3 changes\. Someone else changed these first: “\w+”, “\w+” and “\w+”\. /);
    expect(text).toMatch(/\. Check them and make your changes again\.$/);
    for (const title of ["Clock", "Weather", "Notes"]) expect(text).toContain(`“${title}”`);
  });

  it("says a new size was left out when it would push a widget another tab moved", async () => {
    const accepted = await applyAfterTheirSave({
      stale: true,
      dialog: "Size",
      fields: { Height: "8" },
      before: (saved) => {
        panelIn(saved, "weather").rect.y = 20;
      },
      change: (saved) => {
        panelIn(saved, "notes").rect.y = 6;
      },
    });
    expect(accepted).toEqual([]);
    expect(leftOut()).toEqual([
      "Saved, except the new size of “Clock”. It no longer fits beside a widget someone else moved. Resize it again.",
    ]);
  });

  it("says a new page name was left out when another tab just gave it to a page", async () => {
    await applyAfterTheirSave({
      stale: true,
      before: twoPages,
      move: () => {
        fireEvent.doubleClick(screen.getByRole("button", { name: "Home", exact: true }));
        const name = screen.getByRole("textbox", { name: "Page name" });
        fireEvent.change(name, { target: { value: "Garden" } });
        fireEvent.keyDown(name, { key: "Enter" });
      },
      change: (saved) => {
        saved.pages[1].name = "Garden";
      },
    });
    expect(leftOut()).toEqual([
      "Saved, except the new name “Garden”. Another page already uses it. Choose a different name.",
    ]);
  });

  it("says a new page was saved under another name when another tab just added a page with its name", async () => {
    const accepted = await applyAfterTheirSave({
      stale: true,
      move: async () => {
        fireEvent.click(screen.getByRole("button", { name: "Add page" }));
        const name = await screen.findByRole("textbox", { name: "Page name" });
        fireEvent.change(name, { target: { value: "Garden" } });
        fireEvent.keyDown(name, { key: "Enter" });
      },
      change: (saved) => {
        saved.pages.push({ id: "theirs", name: "Garden" });
      },
    });
    expect(accepted.at(-1).pages.map((page) => page.name)).toEqual(["Home", "Garden 2", "Garden"]);
    expect(leftOut()).toEqual(["“Garden” is already in use. This page was saved as “Garden 2”."]);
  });

  it("stops saying a page was saved under another name once the page has a different name", async () => {
    await applyAfterTheirSave({
      stale: true,
      move: async () => {
        fireEvent.click(screen.getByRole("button", { name: "Add page" }));
        const name = await screen.findByRole("textbox", { name: "Page name" });
        fireEvent.change(name, { target: { value: "Garden" } });
        fireEvent.keyDown(name, { key: "Enter" });
      },
      change: (saved) => {
        saved.pages.push({ id: "theirs", name: "Garden" });
      },
    });
    expect(leftOut()).toEqual(["“Garden” is already in use. This page was saved as “Garden 2”."]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Garden 2", exact: true }), { key: "F2" });
    const again = await screen.findByRole("textbox", { name: "Page name" });
    fireEvent.change(again, { target: { value: "Shed" } });
    fireEvent.keyDown(again, { key: "Enter" });
    await screen.findByRole("button", { name: "Shed", exact: true });
    expect(leftOut()).toEqual([]);
  });

  const nineteen = (saved) => {
    for (let index = 2; index < 20; index += 1) saved.pages.push({ id: `p${index}`, name: `Page ${index}` });
  };
  const addGarden = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    const name = await screen.findByRole("textbox", { name: "Page name" });
    fireEvent.change(name, { target: { value: "Garden" } });
    fireEvent.keyDown(name, { key: "Enter" });
  };
  const pageLimit = (name) =>
    `Saved, except the new page “${name}”. This dashboard already has 20 pages, the most allowed. Delete a page, then save again.`;
  const deletePageTwo = () => {
    fireEvent.click(screen.getByRole("button", { name: "Page 2", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Page 2 page options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Delete page/ }));
  };
  const moveClockHere = () => {
    fireEvent.click(screen.getByRole("button", { name: "Move widgets here" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Clock" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Move/ }));
  };
  const leaveIsAsked = () => {
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    return leaving.defaultPrevented;
  };
  async function twentyPagesElsewhere({ pages = ["Shed"], before = () => {}, content = () => ({}) } = {}) {
    const initial = structuredClone(initialState);
    initial.board.pages = [{ id: "home", name: "Home" }];
    nineteen(initial.board);
    for (const panel of initial.board.panels) panel.pageId = "home";
    before(initial.board);
    const server = { ...structuredClone(initial), saves: [], asked: [] };
    server.board.pages.push(...pages.map((name) => ({ id: name.toLowerCase(), name })));
    server.revision = "their-save";
    const store = (next) => {
      server.board = structuredClone(next);
      server.revision = `after-${server.saves.length + server.asked.length}`;
    };
    const answer = (extra) => ({
      ...initial,
      board: structuredClone(server.board),
      revision: server.revision,
      ...extra,
    });
    const write = vi.fn(async (path, body) => {
      if (server.down) throw Object.assign(new Error("Down"), { status: 503 });
      if (server.conflict) throw Object.assign(new Error("Changed"), { status: 409 });
      if (body.revision !== server.revision)
        throw Object.assign(new Error("Changed"), { status: 409, details: { code: "REVISION_CONFLICT" } });
      if (path !== "/studio/api/board") {
        server.asked.push([path, body]);
        const extra = content(server.board, path, body);
        store(server.board);
        return answer(extra);
      }
      if (body.board.pages.length > 20)
        throw Object.assign(new Error("A dashboard has 1 to 20 pages."), { status: 422 });
      server.saves.push(body.board);
      store(body.board);
      return answer();
    });
    const mounted = await mountBoard({ write, initial });
    mounted.setBackend(answer());
    const elsewhere = async (change) => {
      change(server.board);
      server.revision = `elsewhere-${server.revision}`;
      mounted.setBackend(answer());
      await act(async () => mounted.pollBoard());
    };
    return { ...mounted, server, elsewhere };
  }
  describe("a new page when another tab added the last page allowed", () => {
    afterEach(() => window.history.replaceState(null, "", "/"));

    it("stays in this tab when empty, while other changes save, until a page is deleted here", async () => {
      const { server, onLeave } = await twentyPagesElsewhere();
      await addGarden();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      expect(server.saves).toEqual([]);
      expect(screen.getByText("Not saved", { exact: true })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Garden", exact: true })).toBeInTheDocument();
      expect(leaveIsAsked()).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Home", exact: true }));
      fireEvent.keyDown(handleOf("Clock"), { key: "ArrowDown" });
      await waitFor(() => expect(server.saves).toHaveLength(1));
      expect(server.saves[0].pages.map((page) => page.name)).not.toContain("Garden");
      expect(panelIn(server.saves[0], "clock").rect.y).toBe(1);
      expect(screen.getByRole("button", { name: "Garden", exact: true })).toBeInTheDocument();
      expect(leaveIsAsked()).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Close message" }));
      press("Done")();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      await waitFor(() => expect(screen.getByRole("button", { name: "Done", exact: true })).toBeEnabled());
      expect(onLeave).not.toHaveBeenCalled();
      deletePageTwo();
      await waitFor(() => expect(server.saves).toHaveLength(2));
      expect(server.saves[1].pages.map((page) => page.name)).toContain("Garden");
      await screen.findByText("Saved", { exact: true });
      expect(leftOut()).toEqual([]);
      expect(leaveIsAsked()).toBe(false);
      press("Done")();
      await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    });

    it("names a page that waits under its new name, and says it was saved under it once it is", async () => {
      const { server } = await twentyPagesElsewhere({ pages: ["Garden"] });
      await addGarden();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden 2")]));
      deletePageTwo();
      await waitFor(() => expect(server.saves).toHaveLength(1));
      expect(server.saves[0].pages.map((page) => page.name)).toContain("Garden 2");
      await waitFor(() =>
        expect(leftOut()).toEqual(["“Garden” is already in use. This page was saved as “Garden 2”."]),
      );
    });

    it("keeps its widgets on it exactly as placed, and every other change is saved", async () => {
      const { server } = await twentyPagesElsewhere();
      fireEvent.keyDown(handleOf("Search"), { key: "ArrowRight" });
      await addGarden();
      moveClockHere();
      for (const key of ["ArrowRight", "ArrowDown"]) fireEvent.keyDown(handleOf("Clock"), { key });
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(server.saves).toHaveLength(1);
      expect(server.saves[0].pages).toHaveLength(20);
      expect(panelIn(server.saves[0], "search").rect.x).toBe(9);
      expect(panelIn(server.saves[0], "clock")).toMatchObject({ pageId: "home", rect: { x: 0, y: 0, w: 8, h: 6 } });
      expect(screen.getByLabelText("Native state clock")).toBeInTheDocument();
      deletePageTwo();
      await waitFor(() => expect(server.saves).toHaveLength(2));
      const garden = server.saves[1].pages.find((page) => page.name === "Garden");
      expect(panelIn(server.saves[1], "clock")).toMatchObject({ pageId: garden.id, rect: { x: 1, y: 1, w: 8, h: 6 } });
      expect(server.saves[1].pages).toHaveLength(20);
    });

    it("is stored with its widgets once this tab hears that someone else deleted a page", async () => {
      const { server, elsewhere } = await twentyPagesElsewhere();
      await addGarden();
      moveClockHere();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      const saves = server.saves.length;
      await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
      expect(server.saves).toHaveLength(saves);
      await elsewhere((board) => board.pages.splice(1, 1));
      await waitFor(() => expect(server.saves).toHaveLength(saves + 1));
      const garden = server.saves.at(-1).pages.find((page) => page.name === "Garden");
      expect(panelIn(server.saves.at(-1), "clock").pageId).toBe(garden.id);
      await waitFor(() => expect(leftOut()).toEqual([]));
    });

    it("is named for each page that waits, and says so again when asked to save", async () => {
      const { server } = await twentyPagesElsewhere({
        pages: ["Shed", "Barn", "Loft"],
        before: (board) => board.pages.splice(17),
      });
      server.down = true;
      await addGarden();
      fireEvent.click(screen.getByRole("button", { name: "Add page" }));
      const name = await screen.findByRole("textbox", { name: "Page name" });
      server.down = false;
      fireEvent.change(name, { target: { value: "Pond" } });
      fireEvent.keyDown(name, { key: "Enter" });
      const both = [pageLimit("Garden"), pageLimit("Pond")];
      await waitFor(() => expect(leftOut()).toEqual(both));
      fireEvent.click(screen.getByRole("button", { name: "Close message" }));
      expect(leftOut()).toEqual([]);
      fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
      await waitFor(() => expect(leftOut()).toEqual(both));
    });

    it("keeps its widgets through a content save, and takes a widget added on it", async () => {
      const copy = (board) => {
        board.panels.push({ ...structuredClone(panelIn(board, "clock")), id: "copy", title: "Copy" });
        board.panels.at(-1).rect = { x: 16, y: 0, w: 8, h: 6 };
        return { ids: ["copy"] };
      };
      const { server } = await twentyPagesElsewhere({ content: copy });
      await addGarden();
      moveClockHere();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
      press("Duplicate")();
      expect(await screen.findByLabelText("Native state copy")).toBeInTheDocument();
      await screen.findByText("Duplicated 1 widget");
      await waitFor(() => expect(screen.getByRole("button", { name: "Done", exact: true })).toBeEnabled());
      expect(screen.getByRole("button", { name: "Garden page options" })).toBeInTheDocument();
      for (const id of ["clock", "copy"]) expect(screen.getByLabelText(`Native state ${id}`)).toBeInTheDocument();
      deletePageTwo();
      await waitFor(() => expect(server.saves.at(-1)?.pages.map((page) => page.name)).toContain("Garden"));
      const stored = server.saves.at(-1);
      const garden = stored.pages.find((page) => page.name === "Garden");
      expect(stored.panels.map((panel) => [panel.id, panel.pageId])).toEqual([
        ["clock", garden.id],
        ["search", "home"],
        ["copy", garden.id],
      ]);
      expectNoOverlap({ ...stored, panels: stored.panels.filter((panel) => panel.pageId === garden.id) });
    });

    it("keeps a widget taken from a page that is then deleted with its widgets", async () => {
      const { server } = await twentyPagesElsewhere({
        before: (board) => board.panels.forEach((panel) => (panel.pageId = "p2")),
        content: (board, path, body) => {
          const gone = path === "/studio/api/page-delete" ? board.panels.filter((item) => item.pageId === "p2") : [];
          const ids = body.ids ?? gone.map((panel) => panel.id);
          board.panels = board.panels.filter((panel) => !ids.includes(panel.id));
          if (body.pageId) board.pages = board.pages.filter((page) => page.id !== body.pageId);
        },
      });
      await addGarden();
      moveClockHere();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      deletePageTwo();
      expect(screen.getByRole("dialog")).toHaveTextContent("This page has 1 widget.");
      fireEvent.click(screen.getByRole("radio", { name: /Delete the widgets too/ }));
      fireEvent.click(screen.getByRole("button", { name: "Delete page" }));
      await waitFor(() => expect(server.saves.at(-1)?.pages.map((page) => page.name)).toContain("Garden"));
      const stored = server.saves.at(-1);
      expect(stored.pages.map((page) => page.name)).not.toContain("Page 2");
      expect(stored.panels.map((panel) => panel.id)).toEqual(["clock"]);
      expect(panelIn(stored, "clock").pageId).toBe(stored.pages.find((page) => page.name === "Garden").id);
    });

    it("says so when a stack taken apart onto it is moved by someone else, long after the change", async () => {
      const { server, elsewhere } = await twentyPagesElsewhere({
        before: (board) => {
          Object.assign(board, stackBoard(board, ["clock", "search"], "pair"));
          for (const unit of [...board.panels, ...board.stacks]) unit.pageId = "p2";
        },
      });
      press("Page 2")();
      press("Edit stack")();
      fireEvent.click(await screen.findByRole("button", { name: "Unstack all" }));
      await addGarden();
      press("Move widgets here")();
      for (const name of ["Clock", "Search"]) fireEvent.click(screen.getByRole("checkbox", { name }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Move/ }));
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      await screen.findByText("Not saved", { exact: true });
      await elsewhere((board) => {
        board.pages = board.pages.filter((page) => page.id !== "p2");
        for (const unit of [...board.panels, ...board.stacks]) unit.pageId = "home";
      });
      await waitFor(() => expect(server.saves.at(-1)?.pages.map((page) => page.name)).toContain("Garden"));
      expect(server.board.stacks).toMatchObject([{ id: "pair", pageId: "home", panelIds: ["clock", "search"] }]);
      await waitFor(() =>
        expect(leftOut()).toEqual([
          "Saved, except 1 change. Someone else changed “Stack: Clock, Search” first. Check it and make your change again.",
        ]),
      );
    });

    it("says so again after each later save", async () => {
      const { server } = await twentyPagesElsewhere();
      await addGarden();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      press("Home")();
      for (const saves of [1, 2]) {
        press("Close message")();
        expect(leftOut()).toEqual([]);
        fireEvent.keyDown(handleOf("Clock"), { key: "ArrowDown" });
        await waitFor(() => expect(server.saves).toHaveLength(saves));
        await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      }
    });

    it("stays with its widgets through Undo and Redo of what was saved", async () => {
      const { server } = await twentyPagesElsewhere({
        content: (board, path) => {
          const undone = path === "/studio/api/undo";
          panelIn(board, "search").rect.x = undone ? 8 : 9;
          return { canUndo: !undone, canRedo: undone };
        },
      });
      await addGarden();
      moveClockHere();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      press("Home")();
      fireEvent.keyDown(handleOf("Search"), { key: "ArrowRight" });
      await waitFor(() => expect(server.saves).toHaveLength(1));
      for (const [name, x] of [
        ["Undo", 8],
        ["Redo", 9],
      ]) {
        press("Home")();
        const bar = within(screen.getByRole("toolbar", { name: "Editing" }));
        await waitFor(() => expect(bar.getByRole("button", { name, exact: true })).toBeEnabled());
        fireEvent.click(bar.getByRole("button", { name, exact: true }));
        await waitFor(() => expect(server.asked.at(-1)[0]).toBe(`/studio/api/${name.toLowerCase()}`));
        await waitFor(() => expect(screen.getByRole("button", { name: "Done", exact: true })).toBeEnabled());
        expect(panelIn(server.board, "search").rect.x).toBe(x);
        press("Garden")();
        expect(screen.getByLabelText("Native state clock")).toBeInTheDocument();
        expect(leaveIsAsked()).toBe(true);
      }
    });

    it("leaves with its notice when the current configuration is reloaded", async () => {
      const { server } = await twentyPagesElsewhere();
      await addGarden();
      await waitFor(() => expect(leftOut()).toEqual([pageLimit("Garden")]));
      server.conflict = true;
      press("Home")();
      fireEvent.keyDown(handleOf("Clock"), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("button", { name: "Reload current configuration" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Garden", exact: true })).toBeNull());
      expect(leftOut()).toEqual([]);
      expect(leaveIsAsked()).toBe(false);
    });
  });

  it("says Saved again once the current configuration is reloaded in place of a refused change", async () => {
    const refused = Object.assign(new Error("Changed"), { status: 409, details: { code: "OTHER_CONFLICT" } });
    await mountBoard({ write: vi.fn().mockRejectedValue(refused) });
    fireEvent.keyDown(handleOf("Clock"), { key: "ArrowDown" });
    await screen.findByText("Not saved", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Reload current configuration" }));
    await waitFor(() => expect(screen.queryByText("Another change was saved")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Done", exact: true })).toBeEnabled());
    expect(leaveIsAsked()).toBe(false);
    expect(screen.queryByText("Not saved", { exact: true })).toBeNull();
    expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument();
  });

  it("stays in the editor when Done leaves a change out, and goes back when Done is pressed again", async () => {
    let onLeave;
    const initial = structuredClone(initialState);
    let stored = initial.revision;
    const write = vi.fn(async (_, body) => {
      if (body.revision !== stored)
        throw Object.assign(new Error("Changed"), { status: 409, details: { code: "REVISION_CONFLICT" } });
      return { ...initial, board: body.board, revision: "after" };
    });
    const mounted = await mountBoard({ write, initial });
    ({ onLeave } = mounted);
    const theirs = structuredClone(initial);
    theirs.revision = stored = "their-save";
    theirs.board.panels[0].rect.h = 3;
    mounted.setBackend(theirs);
    fireEvent.keyDown(handleOf("Clock"), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => expect(leftOut()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Done", exact: true })).toBeEnabled());
    expect(onLeave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
  });

  describe.each([
    ["had not seen", true],
    ["had already seen", false],
  ])("Edit stack in a tab that %s another tab's change to the stack", (_, stale) => {
    it.each([
      ["a member", (saved) => saved.stacks[0].panelIds.push("notes")],
      ["the timing", (saved) => (saved.stacks[0].playback.intervalMs = 20000)],
      ["the place", (saved) => (saved.stacks[0].rect.y = 30)],
      ["the stack itself", (saved) => (saved.stacks = [])],
    ])("leaves the dialog's change out when they changed %s", async (what, change) => {
      let theirs;
      const [sent = theirs] = await applyAfterTheirSave({
        stale,
        dialog: "Edit stack",
        fields: { "Seconds per widget": "5", Row: "24" },
        change: (saved) => {
          change(saved);
          theirs = structuredClone(saved);
        },
      });
      expect((sent ?? theirs).stacks).toEqual(theirs.stacks);
      expect(leftOut()).toEqual([
        "Saved, except 1 change. Someone else changed “Stack: Clock, Weather” first. Check it and make your change again.",
      ]);
    });
  });

  it("keeps another tab's save that this tab hears of between a move and its save", async () => {
    const [sent] = await applyAfterTheirSave({
      stale: true,
      move: (handle, hear) => {
        byKeyboard(handle);
        return hear();
      },
      change: (saved) => {
        panelIn(saved, "notes").rect.x = 16;
      },
    });
    expect(panelIn(sent, "clock").rect.x).toBe(8);
    expect(panelIn(sent, "notes").rect.x).toBe(16);
  });

  it("moves a deleted page's widgets to a page that is still there when the one chosen was deleted meanwhile", async () => {
    const initial = structuredClone(initialState);
    initial.board.pages = [
      { id: "three", name: "Three" },
      { id: "home", name: "Home" },
      { id: "two", name: "Two" },
    ];
    for (const panel of initial.board.panels) panel.pageId = "home";
    window.history.replaceState(null, "", "/#home");
    try {
      const { writer, setBackend, pollBoard } = await mountBoard({ initial });
      fireEvent.click(screen.getByRole("button", { name: "Home page options" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete page…" }));
      const target = () => within(screen.getByRole("dialog")).getByRole("combobox", { name: "Page to move them to" });
      expect(target()).toHaveTextContent("Three");
      const theirs = structuredClone(initial);
      theirs.revision = "their-save";
      theirs.board.pages.shift();
      setBackend(theirs);
      await act(async () => pollBoard());
      expect(target()).toHaveTextContent("Two");
      fireEvent.click(screen.getByRole("button", { name: "Delete page" }));
      expect(await screen.findByText(/Its widgets moved to Two\./)).toBeInTheDocument();
      await waitFor(() => expect(writer).toHaveBeenCalledTimes(1));
      const sent = writer.mock.calls[0][1].board;
      expect(sent.panels.map(({ id, pageId, rect }) => [id, pageId, rect.w, rect.h])).toEqual([
        ["clock", "two", 8, 6],
        ["search", "two", 8, 6],
      ]);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  async function dockClock({ write, initial = structuredClone(initialState) } = {}) {
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("matchMedia", (query) => ({
      matches: /min-width: 1400px/.test(query),
      addEventListener() {},
      removeEventListener() {},
    }));
    Element.prototype.scrollIntoView ??= () => {};
    initial.board.pages ??= [
      { id: "home", name: "Home" },
      { id: "two", name: "Two" },
    ];
    const mounted = await mountBoard({ write, initial });
    fireEvent.click(screen.getByRole("button", { name: "Edit Clock" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Data" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Locale" }), { target: { value: "en-GB" } });
    return mounted;
  }
  const press = (name) => () => fireEvent.click(screen.getByRole("button", { name, exact: true }));
  const pageItem = (name) => () => {
    press("Home page options")();
    fireEvent.click(screen.getByRole("menuitem", { name }));
  };
  const onSearch = (name) => () => {
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Search" }));
    press(name)();
  };
  const onSearchAndNotes = (name) => () => {
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Notes" }));
    onSearch(name)();
  };
  const searchItem = (name) => async () => {
    fireEvent.contextMenu(screen.getByTestId("native-value-search"));
    fireEvent.click(await screen.findByRole("menuitem", { name }));
  };
  const withNotes = (saved) => {
    saved.panels.push({
      ...structuredClone(saved.panels[0]),
      id: "notes",
      title: "Notes",
      rect: { x: 0, y: 12, w: 6, h: 6 },
    });
  };
  it.each([
    ["Keyboard shortcuts", press("Keyboard shortcuts")],
    ["Widgets", press("Widgets")],
    ["Done", press("Done")],
    ["page Icon", pageItem("Icon…")],
    ["Page background", pageItem("Page background…")],
    ["Duplicate page", pageItem("Duplicate page")],
    ["Delete page", pageItem("Delete page…")],
    ["Copy link to page, where copying isn't available", pageItem("Copy link to page")],
    ["Look for the selected", onSearch("Look")],
    ["Size", onSearch("Size")],
    ["Size for several", onSearchAndNotes("Size"), withNotes],
    ["Stack", onSearchAndNotes("Stack"), withNotes],
    ["Duplicate", onSearch("Duplicate")],
    ["Delete the selected", onSearch("Delete")],
    ["a widget's own Delete", searchItem(/^Delete/)],
    [
      "Show or hide a discovered widget",
      searchItem(/^Show or hide/),
      (saved) => {
        saved.panels[1].nativeLocator = { type: "search", index: 1, discovered: true };
      },
    ],
    [
      "Edit stack",
      press("Edit stack"),
      (saved) => {
        withNotes(saved);
        Object.assign(saved, stackBoard(saved, ["search", "notes"], "stack-1"));
      },
    ],
  ])("asks before %s drops what was typed in the docked widget dialog", async (_, use, change = () => {}) => {
    const initial = structuredClone(initialState);
    change(initial.board);
    const { writer, onLeave } = await dockClock({ initial });
    await use();
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox", { name: "Locale" })).toHaveValue("en-GB");
    expect(writer).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
  });

  it.each([
    ["Look", onSearch("Look"), "Look for 1 selected"],
    ["Size", onSearchAndNotes("Size"), "Size"],
    ["Delete", onSearch("Delete"), "Delete 1 widget?"],
    ["Duplicate", onSearch("Duplicate"), null],
  ])("does what %s asks of the selection once the docked widget dialog's save is in", async (_, use, dialog) => {
    const gate = deferred();
    const initial = structuredClone(initialState);
    withNotes(initial.board);
    const write = vi.fn(async (path, body) => {
      if (path === "/studio/api/info-widget") await gate.promise;
      return { ...initial, revision: "after", ...(body.board ? { board: body.board } : {}), ids: [] };
    });
    await dockClock({ write, initial });
    press("Save changes")();
    await waitFor(() => expect(write).toHaveBeenLastCalledWith("/studio/api/info-widget", expect.anything()));
    use();
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(screen.getByRole("dialog", { name: "Edit Clock" })).toBeInTheDocument();
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve());
    if (dialog) expect(await screen.findByRole("dialog", { name: dialog })).toBeInTheDocument();
    else
      await waitFor(() =>
        expect(write).toHaveBeenLastCalledWith(
          "/studio/api/widgets-duplicate",
          expect.objectContaining({ ids: ["search"], revision: "after" }),
        ),
      );
  });

  it("keeps the docked widget dialog, and refuses moves, when Keyboard shortcuts is pressed during its save", async () => {
    const gate = deferred();
    const write = vi.fn(async (path, body) => {
      if (path === "/studio/api/info-widget") await gate.promise;
      return { ...initialState, revision: "after", ...(body.board ? { board: body.board } : {}) };
    });
    await dockClock({ write });
    press("Save changes")();
    await waitFor(() => expect(write).toHaveBeenLastCalledWith("/studio/api/info-widget", expect.anything()));
    press("Keyboard shortcuts")();
    expect(screen.getByRole("textbox", { name: "Locale" })).toBeInTheDocument();
    const place = () => screen.getByLabelText("Native state search").closest("section").style.top;
    const before = place();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move Search\./ }), { key: "ArrowDown" });
    expect(place()).toBe(before);
    await act(async () => gate.resolve());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("leaves by Done once the docked widget dialog's save is in", async () => {
    const gates = [];
    const write = vi.fn(async (path, body) => {
      if (path === "/studio/api/info-widget") {
        gates.push(deferred());
        await gates.at(-1).promise;
      }
      return { ...initialState, revision: "after", ...(body.board ? { board: body.board } : {}) };
    });
    const { onLeave } = await dockClock({ write });
    press("Save changes")();
    await waitFor(() => expect(gates).toHaveLength(1));
    press("Done")();
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(onLeave).not.toHaveBeenCalled();
    await act(async () => gates[0].resolve());
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
  });

  it("keeps refusing moves until the last of two content requests is answered", async () => {
    const undo = deferred();
    const duplicate = deferred();
    const write = vi.fn(async (path, body) => {
      if (path === "/studio/api/undo") await undo.promise;
      if (path === "/studio/api/widgets-duplicate") await duplicate.promise;
      return {
        ...initialState,
        revision: `after-${write.mock.calls.length}`,
        ...(body.board ? { board: body.board } : {}),
        canUndo: true,
        ids: [],
      };
    });
    await mountBoard({ write });
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move Clock\./ }), { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith("/studio/api/undo", expect.anything()));
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith("/studio/api/widgets-duplicate", expect.anything()));
    const search = screen.getByRole("button", { name: /^Move Search\./ });
    const place = () => screen.getByLabelText("Native state search").closest("section").style.top;
    const before = place();
    await act(async () => undo.reject(Object.assign(new Error("Busy"), { status: 503 })));
    await screen.findByText(/Busy/);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(place()).toBe(before);
    await act(async () => duplicate.resolve());
    await waitFor(() => expect(search).toBeEnabled());
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(place(), "moves work again once both are answered").not.toBe(before);
  });

  it("refuses a move and keeps a page name open while the docked widget dialog saves", async () => {
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("matchMedia", (query) => ({
      matches: /min-width: 1400px/.test(query),
      addEventListener() {},
      removeEventListener() {},
    }));
    Element.prototype.scrollIntoView ??= () => {};
    const initial = structuredClone(initialState);
    initial.board.pages = [
      { id: "home", name: "Home" },
      { id: "two", name: "Two" },
    ];
    const gate = deferred();
    const write = vi.fn(async (path, body) => {
      if (path === "/studio/api/info-widget") await gate.promise;
      return { ...initial, revision: "after", ...(body.board ? { board: body.board } : {}) };
    });
    await mountBoard({ write, initial });
    fireEvent.click(screen.getByRole("button", { name: "Edit Clock" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Data" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Locale" }), { target: { value: "en-GB" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith("/studio/api/info-widget", expect.anything()));
    const search = screen.getByRole("button", { name: /^Move Search\./ });
    const place = () => screen.getByLabelText("Native state search").closest("section").style.top;
    const before = place();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(place()).toBe(before);
    fireEvent.keyDown(screen.getByRole("button", { name: "Home", exact: true }), { key: "F2" });
    const field = await screen.findByRole("textbox", { name: "Page name" });
    fireEvent.change(field, { target: { value: "Renamed" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field).toBeInTheDocument();
    await act(async () => gate.resolve());
    await waitFor(() => expect(search).toBeEnabled());
    expect(screen.getByRole("textbox", { name: "Page name" })).toHaveValue("Renamed");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Renamed", exact: true })).toBeInTheDocument();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(place(), "moves work again once it is answered").not.toBe(before);
  });

  it.each([
    ["undo", "Undo"],
    ["redo", "Redo"],
    ["widgets-delete", "Delete"],
    ["widgets-duplicate", "bulk Duplicate"],
    ["page-duplicate", "Duplicate page"],
  ])("refuses a move while %s is being answered instead of losing it afterwards", async (path, action) => {
    const initial = structuredClone(initialState);
    if (action === "Duplicate page")
      initial.board.pages = [
        { id: "home", name: "Home" },
        { id: "two", name: "Two" },
      ];
    const gate = deferred();
    const write = vi.fn(async (to, body) => {
      if (to === `/studio/api/${path}`) await gate.promise;
      return {
        ...initial,
        revision: `after-${write.mock.calls.length}`,
        ...(body.board ? { board: body.board } : {}),
        canUndo: true,
        canRedo: true,
        ids: [],
        pageId: "home",
      };
    });
    await mountBoard({ write, initial });
    const clock = screen.getByRole("button", { name: /^Move Clock\./ });
    const search = screen.getByRole("button", { name: /^Move Search\./ });
    if (action === "Undo" || action === "Redo") {
      fireEvent.keyDown(clock, { key: "ArrowDown" });
      await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
      if (action === "Redo") {
        fireEvent.keyDown(clock, { key: "z", ctrlKey: true });
        await screen.findByText("Undone");
        await waitFor(() => expect(screen.getByRole("button", { name: "Redo" })).toBeEnabled());
      }
      fireEvent.click(screen.getByRole("button", { name: action }));
    } else if (action === "Delete") {
      clock.focus();
      fireEvent.keyDown(clock, { key: "Delete" });
    } else if (action === "bulk Duplicate") {
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
      fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Home page options" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate page" }));
    }
    await waitFor(() => expect(write).toHaveBeenLastCalledWith(`/studio/api/${path}`, expect.anything()));
    const place = () => screen.getByLabelText("Native state search").closest("section").style.top;
    const before = place();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(place()).toBe(before);
    await act(async () => gate.resolve());
    await waitFor(() => expect(search).toBeEnabled());
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(place(), "moves work again once it is answered").not.toBe(before);
  });

  it.each([null, undefined])(
    "treats missing native fingerprints (%s) as unpaired instead of matching absent values",
    async (configurationRevision) => {
      const { publishNative, pollBoard, setBackend, writer } = await mountBoard();
      setBackend({ ...initialState, configurationRevision });
      await act(async () => pollBoard());
      act(() => publishNative({ configurationRevision }));
      expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
      expect(screen.getByLabelText("Native state clock").closest(".studio-native-content")).toHaveAttribute("inert");
      expect(screen.getByText("Waiting for matching widget data.")).toBeInTheDocument();
      expect(writer).not.toHaveBeenCalled();
    },
  );

  it("names the search bar, the phone icon and their shortcut", async () => {
    await mountBoard({ mode: "live" });
    const [bar, icon] = screen.getAllByRole("button", { name: "Search" });
    expect(bar).toHaveTextContent("Start typing…");
    expect(icon).toHaveAttribute("title", "Search (/ or Ctrl / ⌘ K)");
    for (const search of [bar, icon]) expect(search).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
  });
});

describe("Focus after an action", () => {
  async function dropFocusWhileDisabled(control) {
    await waitFor(() => expect(control).toBeDisabled());
    const passing = document.body.appendChild(document.createElement("input"));
    passing.focus();
    passing.remove();
    expect(document.body).toHaveFocus();
  }
  const moveClock = () => screen.getByRole("button", { name: /^Move Clock\./ });
  const committed = (body) => ({
    ...initialState,
    revision: "after",
    ...(body.board ? { board: body.board } : {}),
    canUndo: false,
    canRedo: true,
  });

  it("returns to the Widgets button after adding a widget", async () => {
    await mountBoard();
    const opener = screen.getByRole("button", { name: "Widgets" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: /^Clock/ }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Add to dashboard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toBeEnabled());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("moves to the new stack after Apply, since the Stack button is gone", async () => {
    const initial = structuredClone(initialState);
    initial.board.panels[1].rect.h = 8;
    await mountBoard({ initial });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Search" }));
    const stack = screen.getByRole("button", { name: "Stack" });
    stack.focus();
    fireEvent.click(stack);
    fireEvent.click(await screen.findByRole("button", { name: "Apply to arrangement" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Move stack\./ })).toHaveFocus();
  });

  it("moves to the new stack when Stack needs no dialog", async () => {
    await mountBoard();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Search" }));
    const stack = screen.getByRole("button", { name: "Stack" });
    stack.focus();
    fireEvent.click(stack);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Move stack\./ })).toHaveFocus();
  });

  it("moves to the first tool after Move to page, since the widget is gone from view", async () => {
    const initial = structuredClone(initialState);
    initial.board.pages = [
      { id: "home", name: "Home" },
      { id: "two", name: "Two" },
    ];
    await mountBoard({ initial });
    const widgets = screen.getByRole("button", { name: "Widgets" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    const page = screen.getByRole("button", { name: "Page" });
    page.focus();
    fireEvent.click(page);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Two" }));
    expect(widgets).toHaveFocus();

    const handle = screen.getByRole("button", { name: /^Move Search\./ });
    handle.focus();
    fireEvent.keyDown(handle, { key: "ContextMenu" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Move to page/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Two" }));
    expect(handle).not.toBeInTheDocument();
    expect(widgets).toHaveFocus();
  });

  it("stays on the control in use through Undo, or moves to the first tool when Undo is used up", async () => {
    let gate;
    const refresh = vi.fn(() => {
      gate = deferred();
      return gate.promise;
    });
    await mountBoard({ write: async (_path, body) => committed(body), refresh });
    const undone = async (control) => {
      await dropFocusWhileDisabled(control);
      await act(async () => gate.resolve({ configurationRevision: CONFIG_A }));
      await waitFor(() => expect(moveClock()).toBeEnabled());
    };
    moveClock().focus();
    fireEvent.keyDown(moveClock(), { key: "ArrowDown" });
    fireEvent.keyDown(moveClock(), { key: "z", ctrlKey: true });
    await undone(moveClock());
    expect(moveClock()).toHaveFocus();

    fireEvent.keyDown(moveClock(), { key: "ArrowDown" });
    const undo = screen.getByRole("button", { name: "Undo" });
    await waitFor(() => expect(undo).toBeEnabled());
    undo.focus();
    fireEvent.click(undo);
    await undone(undo);
    expect(screen.getByRole("button", { name: "Widgets" })).toHaveFocus();
  });

  it("keeps focus in the dialog when Dashboard settings opens Images", async () => {
    await mountBoard({ mode: "settings" });
    const dialog = await openSettings();
    const images = within(dialog).getByRole("button", { name: /^Images/ });
    images.focus();
    fireEvent.click(images);
    expect(await screen.findByRole("dialog", { name: "Images" })).toHaveFocus();
  });
});

describe("Rules the board keeps while it is arranged", () => {
  const section = (id) => document.querySelector(`[data-panel-id="${id}"]`);
  const pixels = (id, key) => parseFloat(section(id).style[key]);
  const step = rowStep(1200);
  const column = 1212 / 24;
  const moveHandle = (title) => screen.getByRole("button", { name: new RegExp(`^Move ${title}\\.`) });
  const press = (name) => fireEvent.click(screen.getByRole("button", { name, exact: true }));
  const pause = (ms) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
  const pointer = (type, x, y, extra = {}) =>
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      pointerId: 1,
      button: 0,
      isPrimary: true,
      clientX: x,
      clientY: y,
      ...extra,
    });
  const send = (event) => act(() => void window.dispatchEvent(event));
  function drag(handle) {
    fireEvent(handle, pointer("pointerdown", 100, 100));
    return {
      to: (columns, rows) => send(pointer("pointermove", 100 + columns * column, 100 + rows * step)),
      drop: () => send(pointer("pointerup", 100, 100)),
    };
  }
  const resizeClock = () => drag(screen.getByRole("button", { name: /^Resize Clock\./ }));
  const report = (fits, extra = {}) =>
    act(() =>
      publishFit("clock", { fits, box: { w: pixels("clock", "width"), h: pixels("clock", "height") }, ...extra }),
    );
  const need = (id, height) => act(() => publishFit(id, { fits: true, need: height }));
  const cells = (id) => ({
    w: Math.round((pixels(id, "width") + 12) / column),
    h: Math.round((pixels(id, "height") + 12) / step),
  });
  const withRects = (rects, change = () => {}) => {
    const initial = structuredClone(initialState);
    initial.board.panels.forEach((item) => {
      if (rects[item.id]) item.rect = rects[item.id];
    });
    change(initial.board);
    return initial;
  };
  const withPages = (...names) =>
    withRects({}, (value) => {
      value.pages = names.map((name) => ({ id: name.toLowerCase(), name }));
    });
  const roomy = () => withRects({ clock: { x: 0, y: 0, w: 12, h: 10 }, search: { x: 0, y: 30, w: 8, h: 6 } });
  const stackedClock = () => {
    const initial = structuredClone(initialState);
    initial.board = stackBoard(initial.board, ["clock", "search"], "pair");
    return initial;
  };
  const saved = (body, revision = "after") => ({
    ...initialState,
    revision,
    ...(body.board ? { board: body.board } : {}),
    canUndo: true,
  });
  const css = () => readFileSync("src/styles/studio.css", "utf8");
  function wideWindow(innerWidth = 1440) {
    vi.stubGlobal("innerWidth", innerWidth);
    vi.stubGlobal("matchMedia", (query) => ({
      matches: /min-width: 1400px/.test(query),
      addEventListener() {},
      removeEventListener() {},
    }));
    Element.prototype.scrollIntoView ??= () => {};
  }
  async function dock(title = "Clock") {
    press(`Edit ${title}`);
    const dialog = await screen.findByRole("dialog", { name: `Edit ${title}` });
    await within(dialog).findByRole("tab", { name: "Data" });
    return dialog;
  }
  async function typeLocale(value) {
    fireEvent.click(await screen.findByRole("tab", { name: "Data" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Locale" }), { target: { value } });
  }
  const menuOf = async (id) => {
    fireEvent.contextMenu(screen.getByTestId(`native-value-${id}`));
    return screen.findByRole("menu", { name: "Widget actions" });
  };
  function measured(widthOf) {
    const observers = new Set();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback) {
          this.callback = callback;
        }
        observe() {
          observers.add(this.callback);
        }
        disconnect() {
          observers.delete(this.callback);
        }
      },
    );
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function clientWidth() {
      return widthOf(this);
    });
    return () => act(() => [...observers].forEach((callback) => callback([])));
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cardFits.clear();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("saves a burst of arrow keys once, with the last position", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { writer } = await mountBoard();
    for (let count = 0; count < 3; count += 1) {
      fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
      await act(async () => vi.advanceTimersByTimeAsync(200));
    }
    expect(writer).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(writer).toHaveBeenCalledTimes(1);
    expect(writer.mock.calls[0][1].board.panels[0].rect.y).toBe(3);
  });

  it.each(["input", "textarea", "select", "dialog"])(
    "leaves page keys and Undo alone while focus is in a field: %s",
    async (tag) => {
      const { writer } = await mountBoard({ initial: withPages("Home", "Two") });
      fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
      await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
      const field = document.body.appendChild(document.createElement(tag));
      try {
        for (const key of [{ key: "2" }, { key: "]" }, { key: "z", ctrlKey: true }])
          expect(fireEvent.keyDown(field, key), key.key).toBe(true);
        await pause(20);
        expect(window.location.hash).toBe("");
        expect(writer.mock.calls.map(([path]) => path)).toEqual(["/studio/api/board"]);
      } finally {
        field.remove();
      }
      fireEvent.keyDown(document.body, { key: "2" });
      expect(window.location.hash).toBe("#two");
    },
  );

  it("docks the widget editor at exactly the screen width the stylesheet does", async () => {
    const [, query] = /@media (\([^)]*\)) \{\s*\.studio-dialog\.studio-dialog-docked \{/.exec(css());
    wideWindow();
    vi.stubGlobal("matchMedia", (asked) => ({
      matches: asked === query,
      addEventListener() {},
      removeEventListener() {},
    }));
    await mountBoard();
    expect(await dock()).toHaveClass("studio-dialog-docked");
  });

  it("lists only the shortcuts that work where the sheet is opened", async () => {
    const actions = async () => {
      fireEvent.keyDown(document.body, { key: "?" });
      const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
      return [...sheet.querySelectorAll("dd")].map((item) => item.textContent);
    };
    const one = await mountBoard({ mode: "live" });
    expect(await actions()).toEqual(["Search", "Refresh every widget on this page now", "Show these shortcuts"]);
    one.unmount();
    const two = await mountBoard({ mode: "live", initial: withPages("Home", "Two") });
    const viewing = await actions();
    expect(viewing).toContain("Go to that page");
    expect(viewing).not.toContain("Undo");
    two.unmount();
    await mountBoard();
    const editing = await actions();
    expect(editing).toContain("Undo");
    expect(editing).not.toContain("Go to that page");
    expect(editing).not.toContain("Search");
  });

  it("shows the editor's controls disabled until the access answer arrives", async () => {
    const gate = deferred();
    await mountBoard({ access: () => gate.promise });
    await screen.findByLabelText("Native state clock");
    await pause(20);
    for (const name of ["Widgets", "Done"]) expect(screen.getByRole("button", { name, exact: true })).toBeDisabled();
    expect(moveHandle("Clock")).toBeDisabled();
    await act(async () => gate.resolve({ authEnabled: false, level: "admin", user: null }));
    for (const name of ["Widgets", "Done"]) expect(screen.getByRole("button", { name, exact: true })).toBeEnabled();
  });

  it.each([
    ["fails", () => Promise.reject(new Error("Unavailable"))],
    ["is not one Studio knows", async () => ({ authEnabled: true, level: "owner", user: null })],
  ])("leaves only viewing when the access answer %s", async (_, access) => {
    const { onLeave } = await mountBoard({ access });
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    await screen.findByLabelText("Native state clock");
    expect(screen.queryByRole("toolbar", { name: "Editing" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Move|Edit|Resize) / })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("announces the widget a swipe shows to screen readers only", async () => {
    await mountBoard({ mode: "live", initial: stackedClock() });
    fireEvent.wheel(section("clock"), { deltaX: 80 });
    const announced = await screen.findAllByText("Search, 2 of 2");
    for (const item of announced) {
      expect(item).toHaveClass("studio-sr-only");
      expect(item).toHaveAttribute("aria-live", "polite");
    }
  });

  it("keeps the row height when only the page's scrollbar comes or goes", async () => {
    let bar = 0;
    vi.stubGlobal("innerWidth", 1440);
    const measure = measured((element) =>
      element === document.documentElement ? window.innerWidth - bar : window.innerWidth - bar - 40,
    );
    await mountBoard({ mode: "live" });
    const row = () => document.querySelector(".studio-canvas").style.getPropertyValue("--studio-grid-row");
    const before = row();
    const width = pixels("clock", "width");
    bar = 15;
    measure();
    expect(pixels("clock", "width")).toBeLessThan(width);
    expect(row()).toBe(before);
    bar = 0;
    measure();
    expect(row()).toBe(before);
    vi.stubGlobal("innerWidth", 1300);
    measure();
    expect(row()).not.toBe(before);
  });

  it("renders the same on the server and first in the browser, then measures the screen", async () => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const page = (
      <SWRConfig value={{ provider: () => new Map() }}>
        <StudioBoard mode="edit" settings={{}} onLeave={vi.fn()} />
      </SWRConfig>
    );
    const host = document.body.appendChild(document.createElement("div"));
    const recovered = vi.fn();
    let root;
    try {
      host.innerHTML = renderToString(page);
      expect(within(host).getByRole("group", { name: "Layout size" })).toBeInTheDocument();
      await act(async () => {
        root = hydrateRoot(host, page, { onRecoverableError: recovered });
      });
      expect(recovered).not.toHaveBeenCalled();
      expect(within(host).queryByRole("group", { name: "Layout size" })).toBeNull();
    } finally {
      await act(async () => root?.unmount());
      host.remove();
    }
  });

  it("draws the widget being resized at the size asked for, while others still grow", async () => {
    await mountBoard({ initial: roomy() });
    const drawn = pixels("clock", "height");
    const other = pixels("search", "height");
    const gesture = resizeClock();
    need("clock", drawn + 200);
    need("search", other + 200);
    expect(pixels("clock", "height")).toBe(drawn);
    expect(pixels("search", "height")).toBeGreaterThanOrEqual(other + 199);
    gesture.drop();
    expect(pixels("clock", "height")).toBeGreaterThanOrEqual(drawn + 199);
  });

  it("never holds up the way back once the person is done", async () => {
    const { onLeave } = await mountBoard();
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
    expect(unload()).toBe(true);
    press("Done");
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(moveHandle("Clock")).toBeEnabled());
    fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
    expect(screen.getByText("Saving…", { exact: true })).toBeInTheDocument();
    expect(unload()).toBe(false);
  });

  it("goes back only once however often Done is pressed", async () => {
    const { onLeave } = await mountBoard();
    press("Done");
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
    press("Done");
    await pause(30);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("never shows a pair from a render React started and dropped", async () => {
    let block;
    const never = new Promise(() => {});
    function Beside() {
      const [blocked, setBlocked] = useState(false);
      block = setBlocked;
      if (blocked) use(never);
      return null;
    }
    const native = (configurationRevision, fixtureValue) => ({
      configurationRevision,
      widgets: [{ type: "datetime", options: { index: 0, fixtureValue } }],
    });
    const initial = structuredClone(initialState);
    initial.board.panels[0].nativeLocator = { type: "datetime", index: 0 };
    const { publishNative, pollBoard, setBackend } = await mountBoard({
      mode: "live",
      initial,
      native: native(CONFIG_A, "first"),
      beside: (
        <Suspense>
          <Beside />
        </Suspense>
      ),
    });
    setBackend({ ...initial, revision: "newer", configurationRevision: CONFIG_B });
    await act(async () => pollBoard());
    expect(screen.getByTestId("native-value-clock")).toHaveTextContent("first");
    await act(async () =>
      startTransition(() => {
        publishNative(native(CONFIG_B, "dropped"));
        block(true);
      }),
    );
    need("clock", 1);
    expect(screen.getByTestId("native-value-clock")).toHaveTextContent("first");
    expect(screen.getByTestId("native-value-clock")).not.toBeVisible();
  });

  const dockedCanvas = () => {
    wideWindow();
    return measured((element) => {
      const canvas = document.querySelector(".studio-canvas");
      if (element !== canvas) return window.innerWidth;
      const limit = parseFloat(canvas.style.maxWidth) || Infinity;
      return parseFloat(canvas.style.width) || Math.min(limit, document.querySelector("dialog[open]") ? 880 : 1360);
    });
  };

  it.each(["Desktop", "Tablet", "Phone"])("keeps editing the %s layout when the widget editor docks", async (size) => {
    const measure = dockedCanvas();
    await mountBoard();
    const button = () => within(screen.getByRole("group", { name: "Layout size" })).getByRole("button", { name: size });
    fireEvent.click(button());
    measure();
    await dock();
    measure();
    expect(button()).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the board as wide as it was when the widget editor docks, unless a smaller size is picked", async () => {
    const measure = dockedCanvas();
    await mountBoard();
    measure();
    const canvas = document.querySelector(".studio-canvas");
    const width = section("clock").style.width;
    expect(canvas.style.width).toBe("");
    expect(canvas.querySelector(".studio-dock-room")).toBeNull();
    await dock();
    measure();
    expect(canvas.style.width).toBe("1360px");
    expect(canvas.style.maxWidth).toBe("none");
    expect(section("clock").style.width).toBe(width);
    press("Close dialog");
    expect(canvas.style.width).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Tablet" }));
    measure();
    await dock();
    measure();
    expect(canvas.style.width).toBe("");
    expect(canvas.style.maxWidth).toBe("770px");
  });

  it("leaves room to scroll the board out from under the docked editor, only while it keeps its width", async () => {
    dockedCanvas();
    await mountBoard();
    const room = () => document.querySelector(".studio-canvas > .studio-dock-room");
    expect(room()).toBeNull();
    await dock();
    expect(room()).not.toBeNull();
    press("Close dialog");
    expect(room()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tablet" }));
    await dock();
    expect(room()).toBeNull();
  });

  const desktopOnlySearch = () =>
    withRects({ clock: { x: 0, y: 0, w: 24, h: 6 }, search: { x: 0, y: 6, w: 24, h: 6 } }, (value) => {
      value.panels[1].behaviour = { showOn: "desktop" };
      value.panels.push({
        ...structuredClone(value.panels[0]),
        id: "notes",
        title: "Notes",
        rect: { x: 0, y: 12, w: 24, h: 6 },
      });
    });

  it("closes a generated tablet layout up around a widget it leaves out, but not in the editor", async () => {
    measured(() => 770);
    const live = await mountBoard({ mode: "live", initial: desktopOnlySearch() });
    const tablet = rowStep(770, 16);
    expect(pixels("notes", "top")).toBeCloseTo(6 * tablet, 1);
    live.unmount();
    await mountBoard({ initial: desktopOnlySearch() });
    expect(pixels("notes", "top")).toBeCloseTo(12 * tablet, 1);
  });

  it("leaves out a widget not shown on this layout when live, and keeps it marked in the editor", async () => {
    measured(() => 770);
    const live = await mountBoard({ mode: "live", initial: desktopOnlySearch() });
    expect(section("clock")).not.toBeNull();
    expect(section("search")).toBeNull();
    live.unmount();
    await mountBoard({ initial: desktopOnlySearch() });
    expect(section("search")).toHaveClass("studio-off-layout");
    expect(section("clock")).not.toHaveClass("studio-off-layout");
  });

  it("holds the page still for one finger only while a widget is dragged or resized", async () => {
    await mountBoard();
    const touch = (count) => {
      const event = Object.assign(new Event("touchmove", { bubbles: true, cancelable: true }), {
        touches: Array.from({ length: count }, () => ({})),
      });
      section("search").dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(touch(1)).toBe(false);
    for (const handle of [moveHandle("Clock"), screen.getByRole("button", { name: /^Resize Clock\./ })]) {
      const gesture = drag(handle);
      expect(touch(1)).toBe(true);
      expect(touch(2)).toBe(false);
      gesture.drop();
      expect(touch(1)).toBe(false);
    }
  });

  it("draws a widget taller when its settings need more room, and moves what is below down", async () => {
    await mountBoard({
      mode: "live",
      initial: withRects({ clock: { x: 0, y: 0, w: 8, h: 6 }, search: { x: 0, y: 6, w: 8, h: 6 } }),
    });
    const top = pixels("search", "top");
    need("clock", pixels("clock", "height") + 3 * step);
    expect(cells("clock").h).toBe(9);
    expect(pixels("search", "top")).toBeCloseTo(top + 3 * step, 0);
    expect(cells("search").h).toBe(6);
  });

  it("keeps a widget's need in pixels as the board's width changes", async () => {
    let width = 1000;
    const measure = measured(() => width);
    await mountBoard({ mode: "live" });
    need("clock", 700);
    const rows = () =>
      (pixels("clock", "height") + 12) /
      parseFloat(document.querySelector(".studio-canvas").style.getPropertyValue("--studio-grid-row"));
    const narrow = rows();
    expect(Math.abs(pixels("clock", "height") - 700)).toBeLessThan(1);
    width = 1360;
    vi.stubGlobal("innerWidth", 1400);
    measure();
    expect(Math.abs(pixels("clock", "height") - 700)).toBeLessThan(1);
    expect(rows()).toBeLessThan(narrow - 1);
  });

  it("grows a widget by the few pixels it needs, not by a whole row", async () => {
    await mountBoard({ mode: "live" });
    const height = pixels("clock", "height");
    need("clock", height + 5);
    expect(pixels("clock", "height")).toBeGreaterThanOrEqual(height + 5);
    expect(pixels("clock", "height")).toBeLessThan(height + 5 + step / 50);
  });

  it("shows the docked editor's unsaved draft on the widget itself", async () => {
    wideWindow();
    const { writer } = await mountBoard();
    const dialog = await dock();
    expect(section("clock")).not.toHaveAttribute("data-corners", "square");
    fireEvent.click(within(dialog).getByRole("tab", { name: "Look" }));
    fireEvent.click(await within(dialog).findByRole("radio", { name: "Square" }));
    expect(section("clock")).toHaveAttribute("data-corners", "square");
    expect(section("search")).not.toHaveAttribute("data-corners", "square");
    expect(writer).not.toHaveBeenCalled();
    press("Close dialog");
    press("Discard changes");
    expect(section("clock")).not.toHaveAttribute("data-corners", "square");
  });

  it.each([1600, 1000])(
    "brings the edited widget clear of the docked panel as the stylesheet sizes it, at %s px",
    async (innerWidth) => {
      const [, most, share, gap] =
        /studio-docked-editing \{\s*padding-right: calc\(min\((\d+)px, (\d+)vw\) \+ (\d+)px\)/.exec(css()).map(Number);
      wideWindow(innerWidth);
      const scrolled = vi.fn();
      vi.stubGlobal("scrollBy", scrolled);
      await mountBoard();
      const clear = innerWidth - Math.min(most, (innerWidth * share) / 100) - gap;
      vi.spyOn(section("clock"), "getBoundingClientRect").mockReturnValue({ left: clear - 200, right: clear + 60 });
      await dock();
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
      expect(scrolled.mock.calls[0][0].left).toBeCloseTo(60 + 24, 5);
    },
  );

  it("moves focus to the stack's first widget once the stack is gone", async () => {
    await mountBoard({ initial: stackedClock() });
    const edit = screen.getByRole("button", { name: "Edit stack" });
    edit.focus();
    fireEvent.click(edit);
    fireEvent.click(await screen.findByRole("button", { name: "Unstack all" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(moveHandle("Clock")).toHaveFocus();
  });

  it("holds a save asked for during a drag, and the merge with another tab's, until the drag ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const write = vi.fn(async (_, body) => saved(body));
    const { pollBoard, setBackend } = await mountBoard({ write, initial: roomy() });
    const gesture = drag(moveHandle("Clock"));
    gesture.to(2, 0);
    const theirs = roomy();
    theirs.board.panels[1].rect.x = 10;
    setBackend({ ...theirs, revision: "theirs" });
    await act(async () => pollBoard());
    const left = section("search").style.left;
    fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(write).not.toHaveBeenCalled();
    expect(section("search").style.left).toBe(left);
    gesture.drop();
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][1].revision).toBe("theirs");
    expect(write.mock.calls[0][1].board.panels.map((item) => item.rect.x)).toEqual([2, 10]);
  });

  it("saves by itself only after a paused drag ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { writer } = await mountBoard();
    const gesture = drag(moveHandle("Clock"));
    gesture.to(0, 2);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(writer).not.toHaveBeenCalled();
    gesture.drop();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(writer).toHaveBeenCalledTimes(1);
  });

  it("saves a drag across several cells once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { writer } = await mountBoard();
    const gesture = drag(moveHandle("Clock"));
    for (const rows of [1, 2, 3, 4]) {
      gesture.to(0, rows);
      await act(async () => vi.advanceTimersByTimeAsync(600));
    }
    gesture.drop();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(writer).toHaveBeenCalledTimes(1);
    expect(writer.mock.calls[0][1].board.panels[0].rect.y).toBe(4);
  });

  it("opens the editor asked for during a content save once that save is in", async () => {
    const gate = deferred();
    const write = vi.fn(async (_, body) => {
      await gate.promise;
      return { ...saved(body), ids: [] };
    });
    await mountBoard({ write });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    press("Duplicate");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    press("Widgets");
    await pause(150);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => gate.resolve());
    expect(await screen.findByRole("dialog", { name: "Add to your dashboard" })).toBeInTheDocument();
    await pause(150);
    expect(screen.getByRole("dialog", { name: "Add to your dashboard" })).toBeInTheDocument();
  });

  it("opens a widget's editor asked for during a content save once that save is in", async () => {
    const gate = deferred();
    const write = vi.fn(async (_, body) => {
      await gate.promise;
      return { ...saved(body), ids: [] };
    });
    await mountBoard({ write });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    press("Duplicate");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    press("Edit Search");
    await pause(150);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => gate.resolve());
    expect(await screen.findByRole("dialog", { name: "Edit Search" })).toBeInTheDocument();
  });

  it.each(["Edit stack", "Size", "Stack", "Stack, with sizes to fit"])(
    "does what %s asks for during a content save once that save is in",
    async (tool) => {
      const gate = deferred();
      const initial = structuredClone(initialState);
      const add = (id, title, y, h = 6) =>
        initial.board.panels.push({
          ...structuredClone(initial.board.panels[0]),
          id,
          title,
          rect: { x: 0, y, w: 8, h },
        });
      add("notes", "Notes", 10);
      add("weather", "Weather", 20, tool.includes("fit") ? 8 : 6);
      if (tool === "Edit stack") initial.board = stackBoard(initial.board, ["notes", "weather"], "pair");
      const added = structuredClone(initial.board);
      added.panels.push({
        ...structuredClone(added.panels[0]),
        id: "copy",
        title: "Copy",
        rect: { x: 16, y: 0, w: 8, h: 6 },
      });
      const write = vi.fn(async (path, body) => {
        if (path === "/studio/api/widgets-duplicate") await gate.promise;
        return { ...initial, revision: `after-${write.mock.calls.length}`, board: body.board ?? added, ids: ["copy"] };
      });
      await mountBoard({ write, initial });
      const tick = (title) => fireEvent.click(screen.getByRole("checkbox", { name: `Select ${title}` }));
      tick("Clock");
      press("Duplicate");
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      if (tool === "Edit stack") press("Edit stack");
      else if (tool === "Size") press("Size");
      else {
        const select = screen.getByRole("button", { name: "Clear selection" });
        expect(select).toBeEnabled();
        fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
        press("Stack");
      }
      await pause(150);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.querySelector("[data-stack-shell-id]:not([data-stack-shell-id=pair])")).toBeNull();
      await act(async () => gate.resolve());
      if (tool === "Stack") {
        await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
        const { board: sent, revision } = write.mock.calls[1][1];
        expect(revision).toBe("after-1");
        expect(sent.stacks.map((stack) => stack.panelIds)).toEqual([["clock", "search", "notes", "weather"]]);
        expect(sent.panels.map((panel) => panel.id)).toContain("copy");
        return;
      }
      const name = tool === "Size" ? "Position & size" : "Edit widget stack";
      expect(await screen.findByRole("dialog", { name })).toBeInTheDocument();
      await pause(150);
      expect(screen.getByRole("dialog", { name })).toBeInTheDocument();
    },
  );

  it("saves the arrangement before opening an editor, and opens nothing if that fails", async () => {
    let fail = true;
    const write = vi.fn(async (_, body) => {
      if (fail) throw Object.assign(new Error("Refused"), { status: 422 });
      return saved(body);
    });
    const { fetch } = await mountBoard({ write });
    const stateReads = () => fetch.mock.calls.findIndex(([path]) => path === "/studio/api/state");
    fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
    press("Edit Clock");
    await screen.findByText(/Refused/);
    await pause(20);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stateReads()).toBe(-1);
    fail = false;
    fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
    press("Edit Clock");
    expect(await screen.findByRole("dialog", { name: "Edit Clock" })).toBeInTheDocument();
    await waitFor(() => expect(stateReads()).toBeGreaterThan(0));
    const lastSave = fetch.mock.calls.findLastIndex(([, options]) => options?.method === "POST");
    expect(lastSave).toBeLessThan(stateReads());
  });

  it("counts a change as saved once the server has it, even when keeping its answer fails", async () => {
    let failed = 0;
    class Cache extends Map {
      set(key, value) {
        if (value?.data?.revision === "after" && !failed) {
          failed += 1;
          throw new Error("Cache unavailable");
        }
        return super.set(key, value);
      }
    }
    const refresh = vi.fn().mockResolvedValue(undefined);
    await mountBoard({ cache: () => new Cache(), refresh });
    press("Edit Clock");
    await typeLocale("en-GB");
    press("Save changes");
    await waitFor(() => expect(failed).toBe(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Saved", { exact: true })).toBeInTheDocument();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it("notes a plain save outside the editor only, since the editing bar already says Saved", async () => {
    const note = () => document.querySelector(".studio-status-message").textContent;
    const editor = await mountBoard();
    press("Edit Clock");
    await typeLocale("en-GB");
    press("Save changes");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
    expect(editor.writer).toHaveBeenCalledTimes(1);
    expect(note()).toBe("");
    editor.unmount();
    await mountBoard({ mode: "settings" });
    const dialog = await openSettings();
    fireEvent.change(within(dialog).getByLabelText(/Tab title/), { target: { value: "Renamed" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(note()).toBe("Changes saved"));
  });

  it("switches the docked editor to another widget, asking first about unsaved changes", async () => {
    wideWindow();
    const initial = withRects({}, (value) =>
      value.panels.forEach((item, index) => {
        item.nativeLocator = { type: "datetime", index };
      }),
    );
    initial.infoWidgets[1] = { id: "search", type: "datetime", config: { locale: "fr-FR" } };
    await mountBoard({ initial });
    await dock();
    await typeLocale("en-GB");
    press("Edit Clock");
    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Locale" })).toHaveValue("en-GB");
    press("Edit Search");
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Edit Clock" })).toBeInTheDocument();
    press("Discard changes");
    expect(await screen.findByRole("dialog", { name: "Edit Search" })).toBeInTheDocument();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it.each(["Tablet", "Phone"])("builds a stack made on the %s layout from the desktop sizes", async (size) => {
    vi.stubGlobal("innerWidth", 1440);
    const { writer } = await mountBoard({
      initial: withRects({ clock: { x: 0, y: 0, w: 12, h: 6 }, search: { x: 12, y: 0, w: 12, h: 6 } }),
    });
    fireEvent.click(screen.getByRole("button", { name: size }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Search" }));
    press("Stack");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(writer).toHaveBeenCalledTimes(1));
    const { board: sent } = writer.mock.calls[0][1];
    expect(sent.stacks[0].rect).toMatchObject({ w: 12, h: 6 });
    expect(sent.panels.map((item) => item.rect.w)).toEqual([12, 12]);
  });

  it("resizes a widget drawn taller than its size from the height it is drawn at", async () => {
    await mountBoard({ initial: roomy() });
    need("clock", pixels("clock", "height") + 4 * step);
    expect(cells("clock").h).toBe(14);
    const gesture = resizeClock();
    gesture.to(0, 1);
    expect(cells("clock").h).toBe(15);
    gesture.drop();
  });

  it("returns a widget to the last size its settings fitted when it is dragged smaller", async () => {
    await mountBoard({ initial: roomy() });
    const gesture = resizeClock();
    gesture.to(-2, 0);
    report(true);
    expect(cells("clock")).toEqual({ w: 10, h: 10 });
    gesture.to(-4, 0);
    expect(cells("clock")).toEqual({ w: 8, h: 10 });
    report(false);
    expect(cells("clock")).toEqual({ w: 10, h: 10 });
    gesture.drop();
  });

  it("tries to keep the new width, then the new height, before going back to the last size that fitted", async () => {
    await mountBoard({ initial: roomy() });
    const gesture = resizeClock();
    gesture.to(-4, -4);
    expect(cells("clock")).toEqual({ w: 8, h: 6 });
    report(false);
    expect(cells("clock")).toEqual({ w: 8, h: 10 });
    report(false);
    expect(cells("clock")).toEqual({ w: 12, h: 6 });
    report(false);
    expect(cells("clock")).toEqual({ w: 12, h: 10 });
    gesture.drop();
  });

  it("says once in a drag that a widget can go no smaller, and leaves it to an open editor for it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    wideWindow();
    await mountBoard({ initial: roomy() });
    const told = () => screen.queryByText(/as small as its settings allow/);
    const gesture = resizeClock();
    gesture.to(-2, 0);
    report(false);
    expect(told()).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(6100));
    expect(told()).toBeNull();
    gesture.to(-3, 0);
    report(false);
    expect(cells("clock").w).toBe(12);
    expect(told()).toBeNull();
    gesture.drop();
    await dock();
    const beside = resizeClock();
    beside.to(-2, 0);
    report(false);
    expect(cells("clock").w).toBe(12);
    expect(document.querySelector(".studio-toast")).toBeNull();
    beside.drop();
  });

  it("stores the last size known to fit when a resize is let go before a smaller one is measured", async () => {
    const { writer } = await mountBoard({ initial: roomy() });
    const gesture = resizeClock();
    gesture.to(-2, -1);
    report(true);
    gesture.to(-5, -3);
    expect(cells("clock")).toEqual({ w: 7, h: 7 });
    gesture.drop();
    expect(cells("clock")).toEqual({ w: 10, h: 9 });
    await waitFor(() => expect(writer).toHaveBeenCalledTimes(1));
    expect(writer.mock.calls[0][1].board.panels[0].rect).toEqual({ x: 0, y: 0, w: 10, h: 9 });
  });

  it("cancels a drag that loses its pointer only when its handle no longer holds it", async () => {
    await mountBoard();
    const handle = moveHandle("Clock");
    let holds = true;
    Object.assign(handle, {
      setPointerCapture() {},
      releasePointerCapture() {},
      hasPointerCapture: () => holds,
    });
    const gesture = drag(handle);
    gesture.to(0, 2);
    send(pointer("lostpointercapture", 100, 100));
    expect(pixels("clock", "top")).toBeCloseTo(2 * step, 1);
    gesture.to(0, 3);
    expect(pixels("clock", "top")).toBeCloseTo(3 * step, 1);
    holds = false;
    send(pointer("lostpointercapture", 100, 100));
    expect(pixels("clock", "top")).toBe(0);
    gesture.to(0, 4);
    expect(pixels("clock", "top")).toBe(0);
  });

  it("still changes and adds pages when the browser keeps no storage", async () => {
    await mountBoard({ initial: withPages("Home", "Two") });
    const store = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage is full");
    });
    press("Two");
    expect(window.location.hash).toBe("#two");
    expect(screen.getByRole("button", { name: "Two", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(store).toHaveBeenCalled();
    press("Add page");
    expect(await screen.findByRole("textbox", { name: "Page name" })).toBeInTheDocument();
  });

  it.each(["popstate", "hashchange"])("drops a drag and the selection on %s", async (type) => {
    await mountBoard({ initial: withPages("Home", "Two") });
    const gesture = drag(moveHandle("Clock"));
    gesture.to(0, 3);
    expect(pixels("clock", "top")).toBeGreaterThan(0);
    expect(screen.getByRole("toolbar", { name: "1 selected" })).toBeInTheDocument();
    send(new Event(type));
    expect(pixels("clock", "top")).toBe(0);
    expect(screen.queryByRole("toolbar", { name: /selected/ })).toBeNull();
    gesture.to(0, 4);
    expect(pixels("clock", "top")).toBe(0);
  });

  it.each([
    ["Undo", "NOTHING_TO_UNDO", false],
    ["Undo", "UNDO_UNAVAILABLE", true],
    ["Redo", "NOTHING_TO_UNDO", false],
    ["Redo", "UNDO_UNAVAILABLE", true],
  ])("says quietly that %s has no step to take: %s", async (action, code, told) => {
    const write = vi.fn(async (path, body) => {
      if (path === `/studio/api/${action.toLowerCase()}`)
        throw Object.assign(new Error("That step is gone."), { status: 409, details: { code } });
      return { ...saved(body), canRedo: true };
    });
    await mountBoard({ write });
    const button = (name) => screen.getByRole("button", { name, exact: true });
    fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
    await waitFor(() => expect(button("Undo")).toBeEnabled());
    if (action === "Redo") {
      press("Undo");
      await waitFor(() => expect(button("Redo")).toBeEnabled());
    }
    press(action);
    await waitFor(() => expect(button(action)).toBeDisabled());
    expect(button("Undo")).toBeDisabled();
    expect(button("Redo")).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
    const toast = document.querySelector(".studio-toast")?.textContent ?? "";
    expect(toast.includes("That step is gone.")).toBe(told);
  });

  it("copies the page's address on the dashboard itself, not on the editor", async () => {
    window.history.replaceState(null, "", "/lab/studio/edit?from=dashboards");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", Object.create(window.navigator, { clipboard: { value: { writeText } } }));
    await mountBoard({ initial: withPages("Home", "Two"), dashboard: { id: "lab", basePath: "/lab" } });
    press("Home page options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link to page" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/lab#home`);
  });

  it("selects no page text while a selection box is dragged", async () => {
    await mountBoard();
    const text = document.body.appendChild(document.createElement("p"));
    text.textContent = "Some text on the page";
    try {
      window.getSelection().selectAllChildren(text);
      expect(window.getSelection().rangeCount).toBe(1);
      const down = pointer("pointerdown", 10, 10, { pointerType: "mouse" });
      fireEvent(document.querySelector(".studio-canvas"), down);
      expect(down.defaultPrevented).toBe(true);
      expect(window.getSelection().rangeCount).toBe(0);
      send(pointer("pointerup", 10, 10));
    } finally {
      text.remove();
    }
  });

  it.each([
    [{ source: "none" }, null],
    [{ source: "builtin", id: "dots" }, "true"],
  ])("draws stored Glass cards only over a page background (%o)", async (pageBackground, glass) => {
    await mountBoard({ settings: { studioTheme: { glass: true, pageBackground } } });
    expect(document.querySelector("main").getAttribute("data-glass")).toBe(glass);
  });

  it("keeps the word Widgets in the editing bar on a phone, and not Tidy up's", async () => {
    await mountBoard();
    const kept = (word) => screen.getByText(word, { exact: true, selector: ".studio-edit-bar-label" }).classList;
    expect(kept("Widgets")).toContain("studio-edit-bar-label-kept");
    expect(kept("Tidy up")).not.toContain("studio-edit-bar-label-kept");
  });

  it("offers a page's widgets for deletion to administrators only", async () => {
    const pageDialog = async (level) => {
      const { unmount } = await mountBoard({
        initial: withPages("Home", "Two"),
        access: { authEnabled: false, level },
      });
      press("Home page options");
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete page…" }));
      const offered = Boolean(screen.queryByRole("radio", { name: /Delete the widgets too/ }));
      unmount();
      return offered;
    };
    expect(await pageDialog("arrange")).toBe(false);
    expect(await pageDialog("admin")).toBe(true);
  });

  it.each([false, true])("saves the arrangement before a page goes with its widgets (refused: %s)", async (refused) => {
    const initial = withPages("Home", "Two");
    const write = vi.fn(async (path, body) => {
      if (refused) throw Object.assign(new Error("Refused"), { status: 422 });
      const left = { ...initial.board, pages: initial.board.pages.slice(1), panels: [] };
      return { ...saved(body, `after-${write.mock.calls.length}`), board: body.board ?? left };
    });
    await mountBoard({ write, initial });
    fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
    press("Home page options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete page…" }));
    fireEvent.click(screen.getByRole("radio", { name: /Delete the widgets too/ }));
    press("Delete page");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(refused ? 1 : 2));
    expect(write.mock.calls[0]).toEqual(["/studio/api/board", expect.objectContaining({ revision: "before" })]);
    expect(write.mock.calls[0][1].board.panels[0].rect.y).toBe(1);
    if (refused) {
      await screen.findByText("Not saved", { exact: true });
      expect(screen.getByText("This change could not be saved")).toBeInTheDocument();
      const dialog = within(screen.getByRole("dialog"));
      await waitFor(() => expect(dialog.getByRole("button", { name: "Delete page" })).toBeEnabled());
      expect(dialog.queryByText("Deleting…")).toBeNull();
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      expect(write.mock.calls[1]).toEqual([
        "/studio/api/page-delete",
        expect.objectContaining({ revision: "after-1", pageId: "home" }),
      ]);
      await screen.findByText("Deleted “Home” and its widgets");
    }
    expect(write).toHaveBeenCalledTimes(refused ? 1 : 2);
  });

  it("deletes a page with its widgets when asked again after its save could not reach Studio", async () => {
    const initial = withPages("Home", "Two");
    let down = true;
    const write = vi.fn(async (path, body) => {
      if (down) throw Object.assign(new Error("Down"), { status: 503 });
      const left = { ...initial.board, pages: initial.board.pages.slice(1), panels: [] };
      return { ...saved(body, `after-${write.mock.calls.length}`), board: body.board ?? left };
    });
    await mountBoard({ write, initial });
    fireEvent.keyDown(moveHandle("Clock"), { key: "ArrowDown" });
    press("Home page options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete page…" }));
    fireEvent.click(screen.getByRole("radio", { name: /Delete the widgets too/ }));
    press("Delete page");
    await screen.findByText("Not saved yet, retrying");
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete page" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    down = false;
    press("Delete page");
    await screen.findByText("Deleted “Home” and its widgets");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(write.mock.calls.map(([path]) => path)).toEqual([
      "/studio/api/board",
      "/studio/api/board",
      "/studio/api/page-delete",
    ]);
  });

  it("applies the bulk Look, Duplicate and Delete of a stack to its widgets", async () => {
    const write = vi.fn(async (_, body) => ({
      ...stackedClock(),
      ...(body.board ? { board: body.board } : {}),
      ids: [],
    }));
    await mountBoard({ write, initial: stackedClock() });
    const select = () => fireEvent.click(screen.getByRole("checkbox", { name: /^Select stack/ }));
    select();
    press("Look");
    const look = await screen.findByRole("dialog", { name: /^Look for/ });
    fireEvent.click(within(look).getByRole("radio", { name: "Square" }));
    fireEvent.click(within(look).getByRole("button", { name: "Apply to 2 widgets" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0][1].board.panels.map((item) => item.look)).toEqual([
      { corners: "square" },
      { corners: "square" },
    ]);
    await screen.findByText("Saved", { exact: true });
    if (!screen.queryByRole("button", { name: "Duplicate" })) select();
    press("Duplicate");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]).toEqual([
      "/studio/api/widgets-duplicate",
      expect.objectContaining({ ids: ["clock", "search"] }),
    ]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
    select();
    press("Delete");
    fireEvent.click(await screen.findByRole("button", { name: "Delete 2 widgets" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(3));
    expect(write.mock.calls[2]).toEqual([
      "/studio/api/widgets-delete",
      expect.objectContaining({ ids: ["clock", "search"] }),
    ]);
  });

  it("keeps a copied look for this page when the browser keeps no storage", async () => {
    await mountBoard();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage is full");
    });
    expect(within(await menuOf("search")).getByRole("menuitem", { name: /^Paste look/ })).toBeDisabled();
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    fireEvent.click(within(await menuOf("clock")).getByRole("menuitem", { name: /^Copy look/ }));
    expect(await screen.findByText(/^Look copied/)).toBeInTheDocument();
    expect(within(await menuOf("search")).getByRole("menuitem", { name: /^Paste look/ })).toBeEnabled();
  });

  it("keeps the widget menu beside a docked editor, but not behind any other dialog", async () => {
    wideWindow();
    await mountBoard();
    await dock();
    expect(await menuOf("search")).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    press("Close dialog");
    press("Keyboard shortcuts");
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.contextMenu(screen.getByTestId("native-value-search"));
    await pause(20);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("leaves out of the menus what the docked editor already offers, and asks before leaving it", async () => {
    wideWindow();
    const initial = withRects({}, (value) =>
      value.panels.forEach((item, index) => {
        item.nativeLocator = { type: "datetime", index };
      }),
    );
    const { writer } = await mountBoard({ initial });
    const names = async (id) => {
      const menu = await menuOf(id);
      const found = within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent);
      fireEvent.keyDown(document.activeElement, { key: "Escape" });
      return found.join(", ");
    };
    const offered = /Edit|Copy look|Paste look|Delete/;
    expect(await names("clock")).toMatch(/Edit.*Copy look.*Paste look.*Use this look on every.*Delete/);
    await dock();
    await typeLocale("en-GB");
    expect(await names("clock")).not.toMatch(offered);
    expect(await names("clock")).toMatch(/Duplicate/);
    const other = await names("search");
    expect(other).toMatch(/Edit.*Copy look.*Paste look.*Delete/);
    expect(other).not.toMatch(/Use this look on every/);
    for (const action of [/^Duplicate/, /^Delete/]) {
      fireEvent.click(within(await menuOf("search")).getByRole("menuitem", { name: action }));
      expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
      press("Keep editing");
    }
    expect(writer).not.toHaveBeenCalled();
  });

  it.each(["9", "[", "]"])("claims the page key %s even with no page behind it", async (key) => {
    window.history.replaceState(null, "", key === "]" ? "/#three" : "/");
    await mountBoard({ mode: "live", initial: withPages("Home", "Two", "Three") });
    const hash = window.location.hash;
    expect(fireEvent.keyDown(document.body, { key })).toBe(false);
    expect(window.location.hash).toBe(hash);
  });

  it.each([
    ["desktop", 1440],
    ["phone", 390],
  ])("keeps every tool in the editing bar on a %s, without the dashboard's name", async (_, innerWidth) => {
    vi.stubGlobal("innerWidth", innerWidth);
    await mountBoard({ settings: { title: "Home lab" } });
    const bar = screen.getByRole("toolbar", { name: "Editing" });
    for (const name of ["Widgets", "Tidy up", "Undo", "Redo", "Keyboard shortcuts", "Done"])
      expect(within(bar).getByRole("button", { name, exact: true }), name).toBeInTheDocument();
    expect(bar).not.toHaveTextContent("Home lab");
    expect(screen.getAllByText("Home lab").length).toBeGreaterThan(0);
  });

  it("puts the bulk bar away while a widget is resized", async () => {
    await mountBoard();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Clock" }));
    const bar = () => screen.queryByRole("toolbar", { name: "1 selected" });
    expect(bar()).toBeInTheDocument();
    const gesture = resizeClock();
    expect(bar()).toBeNull();
    gesture.to(1, 0);
    expect(bar()).toBeNull();
    gesture.drop();
    expect(bar()).toBeInTheDocument();
  });

  it("points out a found widget in a way its next render keeps", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Element.prototype.scrollIntoView ??= () => {};
    await mountBoard({
      mode: "live",
      initial: stackedClock(),
      search: { open: true, query: "Clock", onQuery: vi.fn(), onClose: vi.fn() },
    });
    fireEvent.click((await screen.findAllByRole("option", { name: /Clock/ }))[0]);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(section("clock").dataset.found).toBe("true");
    expect(section("clock")).not.toHaveClass("studio-inactive");
    fireEvent.wheel(section("clock"), { deltaX: 80 });
    expect(section("clock")).toHaveClass("studio-inactive");
    expect(section("clock").dataset.found).toBe("true");
    await act(async () => vi.advanceTimersByTimeAsync(1700));
    expect(section("clock").dataset.found).toBeUndefined();
  });
});
