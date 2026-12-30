// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import StudioBoard from "./board";

vi.mock("./native-panel", () => ({
  default: ({ panel }) => <output data-testid={`native-${panel.id}`}>{panel.title}</output>,
}));
vi.mock("components/resolvedicon", () => ({ default: ({ icon }) => <i data-icon={icon} /> }));

const CONFIG = "a".repeat(64);
const panel = (id, pageId, x = 0) => ({
  id,
  title: id,
  kind: "informationWidget",
  rect: { x, y: 0, w: 8, h: 6 },
  pageId,
});
const twoPages = {
  version: 3,
  columns: 24,
  pages: [
    { id: "home", name: "Overview" },
    { id: "media", name: "Media", icon: "mdi-filmstrip" },
  ],
  panels: [panel("clock", "home"), panel("weather", "home", 8), panel("plex", "media")],
  stacks: [],
};

async function mount({
  board = twoPages,
  mode = "live",
  undoGate,
  refuse,
  library,
  hidden = {},
  catalog,
  answer,
} = {}) {
  let state = { revision: "r1", configurationRevision: CONFIG, board: structuredClone(board), ...hidden };
  const writes = [];
  const past = [];
  const future = [];
  const fetch = vi.fn(async (path, options) => {
    let value;
    if (options?.method === "POST") {
      const body = JSON.parse(options.body);
      writes.push({ path, body });
      const refused = refuse?.(path, body, state);
      if (refused) return { ok: false, status: 409, json: async () => refused };
      if (path.endsWith("/studio/api/undo") || path.endsWith("/studio/api/redo")) {
        await undoGate;
        const [from, to] = path.endsWith("/undo") ? [past, future] : [future, past];
        to.push(state);
        state = from.pop();
        value = { ...state, canUndo: past.length > 0, canRedo: future.length > 0 };
      } else {
        past.push(state);
        future.length = 0;
        state = { ...state, revision: `r${writes.length + 1}`, ...(body.board ? { board: body.board } : {}) };
        value = { ...state, ...answer?.(path, body) };
      }
    } else if (path === "/studio/api/access") value = { authEnabled: false, level: "admin", user: null };
    else if (library && path === "/studio/api/library") value = library;
    else if (catalog && path === "/studio/catalog.json") value = catalog;
    else value = state;
    return { ok: true, status: 200, json: async () => value };
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <StudioBoard
        nativeData={{ configurationRevision: CONFIG }}
        settings={{ title: "Home lab" }}
        onNativeChange={async () => ({ configurationRevision: CONFIG })}
        onSearch={vi.fn()}
        mode={mode}
        onLeave={vi.fn()}
      />
    </SWRConfig>,
  );
  if (mode === "edit") await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  else await waitFor(() => expect(screen.getAllByRole("button", { name: "Search" })[0]).toBeEnabled());
  const theirSave = (change) => {
    state = { ...structuredClone(state), revision: "their-save" };
    change(state);
  };
  return { ...view, writes, theirSave };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Pages on a dashboard", () => {
  it("shows no tab bar with one page, and no group filter", async () => {
    await mount({ board: { ...twoPages, pages: [twoPages.pages[0]], panels: twoPages.panels.slice(0, 2) } });
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
    expect(screen.queryByRole("button", { name: "All content" })).toBeNull();
  });

  it("mounts only the page in view; tabs, keys and the address change page", async () => {
    await mount();
    const nav = screen.getByRole("navigation", { name: "Pages" });
    expect(within(nav).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("native-clock")).toBeInTheDocument();
    expect(screen.queryByTestId("native-plex")).toBeNull();
    fireEvent.click(within(nav).getByRole("link", { name: "Media" }));
    await screen.findByTestId("native-plex");
    expect(screen.queryByTestId("native-clock")).toBeNull();
    expect(window.location.hash).toBe("#media");
    fireEvent.keyDown(document.body, { key: "[" });
    await screen.findByTestId("native-clock");
    fireEvent.keyDown(document.body, { key: "2" });
    await screen.findByTestId("native-plex");
    act(() => {
      window.history.pushState(null, "", "/#overview");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByTestId("native-clock");
  });

  it("opens the page named in the address", async () => {
    window.history.replaceState(null, "", "/#media");
    await mount();
    await screen.findByTestId("native-plex");
  });

  it("adds a page, names it in place, undoes and redoes, and saves pages with the arrangement", async () => {
    const { writes } = await mount({ mode: "edit" });
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    const name = await screen.findByRole("textbox", { name: "Page name" });
    fireEvent.change(name, { target: { value: "Network" } });
    fireEvent.keyDown(name, { key: "Enter" });
    const nav = screen.getByRole("navigation", { name: "Pages" });
    await within(nav).findByRole("button", { name: "Network" });
    expect(screen.getByText("Nothing here yet")).toBeInTheDocument();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].path).toBe("/studio/api/board");
    expect(writes[0].body.board.pages.map((page) => page.name)).toEqual(["Overview", "Network", "Media"]);
    expect(writes[0].body.editSession).toMatch(/^[a-f0-9]{36}$/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(within(nav).queryByRole("button", { name: "Network" })).toBeNull());
    expect(writes[1].path).toBe("/studio/api/undo");
    expect(writes[1].body.editSession).toBe(writes[0].body.editSession);
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    await within(nav).findByRole("button", { name: "Network" });
    expect(writes[2].path).toBe("/studio/api/redo");
  });

  it("Undo soon after someone else's save says the step can't be undone, not that an arrangement is unsaved", async () => {
    let theirs = false;
    const sentence = "This dashboard was changed somewhere else, so this step can no longer be undone.";
    const refuse = (path, body) => {
      if (!path.endsWith("/studio/api/undo")) return null;
      if (body.revision !== "their-save")
        return { error: "The dashboard changed since it was loaded.", code: "REVISION_CONFLICT" };
      return { error: sentence, code: "UNDO_UNAVAILABLE" };
    };
    const { writes } = await mount({ mode: "edit", refuse });
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (path, options) => {
      const answer = await real(path, options);
      if (!theirs || options?.method === "POST" || path !== "/studio/api/board") return answer;
      const value = await answer.json();
      return { ok: true, status: 200, json: async () => ({ ...value, revision: "their-save" }) };
    });
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move clock\./ }), { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    theirs = true;
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText(sentence);
    expect(
      writes.filter((write) => write.path.endsWith("/studio/api/undo")).map((write) => write.body.revision),
    ).toEqual(["r2", "their-save"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/unsaved arrangement/)).toBeNull();
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("Redo soon after someone else's save says the step can't be redone, not that an arrangement is unsaved", async () => {
    let theirs = false;
    const sentence = "This dashboard was changed somewhere else, so this step can no longer be undone.";
    const refuse = (path, body) => {
      if (!theirs || !path.endsWith("/studio/api/redo")) return null;
      if (body.revision !== "their-save")
        return { error: "The dashboard changed since it was loaded.", code: "REVISION_CONFLICT" };
      return { error: sentence, code: "UNDO_UNAVAILABLE" };
    };
    const { writes } = await mount({ mode: "edit", refuse });
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (path, options) => {
      const answer = await real(path, options);
      if (!theirs || options?.method === "POST" || path !== "/studio/api/board") return answer;
      const value = await answer.json();
      return { ok: true, status: 200, json: async () => ({ ...value, revision: "their-save" }) };
    });
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move clock\./ }), { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Redo" })).toBeEnabled());
    theirs = true;
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await screen.findByText(sentence);
    expect(
      writes.filter((write) => write.path.endsWith("/studio/api/redo")).map((write) => write.body.revision),
    ).toEqual(["r1", "their-save"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/unsaved arrangement/)).toBeNull();
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();
  });

  it("Ctrl+Z with nothing to undo does nothing: no request, no conflict banner", async () => {
    const { writes } = await mount({ mode: "edit" });
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(writes).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("scrolls a new or renamed page's tab into view once its name field closes", async () => {
    const scrolled = [];
    Element.prototype.scrollIntoView = function scrollIntoView() {
      scrolled.push(this.textContent);
    };
    try {
      await mount({ mode: "edit" });
      fireEvent.click(screen.getByRole("button", { name: "Add page" }));
      const name = await screen.findByRole("textbox", { name: "Page name" });
      fireEvent.change(name, { target: { value: "Network" } });
      scrolled.length = 0;
      fireEvent.keyDown(name, { key: "Enter" });
      await waitFor(() => expect(scrolled.some((text) => text.includes("Network"))).toBe(true));
      fireEvent.keyDown(screen.getByRole("button", { name: "Network", exact: true }), { key: "F2" });
      const again = await screen.findByRole("textbox", { name: "Page name" });
      fireEvent.change(again, { target: { value: "Network and storage" } });
      scrolled.length = 0;
      fireEvent.keyDown(again, { key: "Enter" });
      await waitFor(() => expect(scrolled.some((text) => text.includes("Network and storage"))).toBe(true));
    } finally {
      delete Element.prototype.scrollIntoView;
    }
  });

  it("Esc while naming a new page takes it back; Enter keeps it as New page", async () => {
    await mount({ mode: "edit" });
    const nav = screen.getByRole("navigation", { name: "Pages" });
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Page name" }), { key: "Escape" });
    await waitFor(() => expect(within(nav).queryByRole("button", { name: "New page" })).toBeNull());
    expect(within(nav).getByRole("button", { name: "Overview" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Page name" }), { key: "Enter" });
    await within(nav).findByRole("button", { name: "New page" });
  });

  it("keeps focus on the page's tab after naming, renaming and deleting a page", async () => {
    await mount({ mode: "edit" });
    const nav = screen.getByRole("navigation", { name: "Pages" });
    const tab = (name) => within(nav).getByRole("button", { name, exact: true });
    const field = () => screen.findByRole("textbox", { name: "Page name" });
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    fireEvent.keyDown(await field(), { key: "Escape" });
    expect(tab("Overview")).toHaveFocus();
    for (const key of ["Escape", "Enter"]) {
      fireEvent.keyDown(tab("Overview"), { key: "F2" });
      fireEvent.keyDown(await field(), { key });
      expect(tab("Overview")).toHaveFocus();
    }
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    const name = await field();
    fireEvent.change(name, { target: { value: "Network" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(tab("Network")).toHaveFocus();
    const options = screen.getByRole("button", { name: "Network page options" });
    options.focus();
    fireEvent.click(options);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete page…" }));
    expect(within(nav).queryByRole("button", { name: "Network", exact: true })).toBeNull();
    expect(tab("Overview")).toHaveFocus();
  });

  it("leaves focus where a click ended naming", async () => {
    await mount({ mode: "edit" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Overview", exact: true }), { key: "F2" });
    await screen.findByRole("textbox", { name: "Page name" });
    const media = screen.getByRole("button", { name: "Media", exact: true });
    act(() => media.focus());
    expect(screen.queryByRole("textbox", { name: "Page name" })).toBeNull();
    expect(media).toHaveFocus();
  });

  it("refuses a duplicate page name while typing", async () => {
    await mount({ mode: "edit" });
    fireEvent.click(screen.getByRole("button", { name: "Add page" }));
    const name = await screen.findByRole("textbox", { name: "Page name" });
    fireEvent.change(name, { target: { value: "media" } });
    expect(screen.getByRole("alert")).toHaveTextContent("already a page called");
    fireEvent.keyDown(name, { key: "Enter" });
    expect(screen.getByRole("textbox", { name: "Page name" })).toBeInTheDocument();
  });

  it("keeps a name confirmed while Undo is answered in its field, to confirm again", async () => {
    let answer;
    const undoGate = new Promise((resolve) => (answer = resolve));
    const { writes } = await mount({ mode: "edit", undoGate });
    const tab = (name) => screen.getByRole("button", { name, exact: true });
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move clock\./ }), { key: "ArrowDown" });
    await waitFor(() => expect(tab("Undo")).toBeEnabled());
    fireEvent.click(tab("Undo"));
    await waitFor(() => expect(writes.at(-1).path).toBe("/studio/api/undo"));
    fireEvent.keyDown(tab("Overview"), { key: "F2" });
    const name = await screen.findByRole("textbox", { name: "Page name" });
    fireEvent.change(name, { target: { value: "Renamed" } });
    fireEvent.keyDown(name, { key: "Enter" });
    fireEvent.blur(name);
    await act(async () => answer());
    await screen.findByText("Undone");
    expect(screen.getByRole("textbox", { name: "Page name" })).toHaveValue("Renamed");
    await waitFor(() => expect(tab("Media")).toBeEnabled());
    fireEvent.keyDown(name, { key: "Enter" });
    expect(tab("Renamed")).toBeInTheDocument();
  });

  it.each([
    ["under its field", 300, 300],
    ["left of a field too far along the row", 1100, 964],
    ["at the window's edge when its field is scrolled away", -40, 16],
  ])("keeps the page-name problem in the window: %s", async (_, fieldLeft, barLeft) => {
    vi.stubGlobal("innerWidth", 1280);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLInputElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ left: fieldLeft }));
    try {
      await mount({ mode: "edit" });
      fireEvent.click(screen.getByRole("button", { name: "Add page" }));
      const name = await screen.findByRole("textbox", { name: "Page name" });
      fireEvent.change(name, { target: { value: "media" } });
      expect(screen.getByRole("alert").style.left).toBe(`${barLeft}px`);
      vi.stubGlobal("innerWidth", 390);
      fireEvent(window, new Event("resize"));
      expect(screen.getByRole("alert").style.left).toBe(`${Math.max(16, Math.min(fieldLeft, 74))}px`);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("deletes a page by moving its widgets, and moves selected widgets to another page", async () => {
    const { writes } = await mount({ mode: "edit" });
    const nav = screen.getByRole("navigation", { name: "Pages" });
    fireEvent.click(within(nav).getByRole("button", { name: "Media" }));
    await screen.findByTestId("native-plex");
    fireEvent.click(screen.getByRole("button", { name: "Media page options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete page…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/1 widget/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete page" }));
    await screen.findByTestId("native-plex");
    expect(screen.getByTestId("native-clock")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeInTheDocument();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].body.board.pages).toEqual([{ id: "home", name: "Overview" }]);
    expect(writes[0].body.board.panels.every((item) => item.pageId === "home")).toBe(true);
  });
});

describe("Duplicate page", () => {
  it("asks the controller to copy the page and opens the copy", async () => {
    const { writes } = await mount({ mode: "edit" });
    fireEvent.click(screen.getByRole("button", { name: "Overview page options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate page" }));
    await waitFor(() => expect(writes.some((write) => write.path === "/studio/api/page-duplicate")).toBe(true));
    expect(writes.find((write) => write.path === "/studio/api/page-duplicate").body).toEqual({
      revision: "r1",
      pageId: "home",
      editSession: expect.stringMatching(/^[a-f0-9]{36}$/),
    });
  });
});

describe("One-click changes soon after someone else's save", () => {
  const stale = (path, body, state) =>
    body.revision === state.revision
      ? null
      : { error: "The dashboard changed since it was loaded.", code: "REVISION_CONFLICT" };
  const library = {
    scopes: ["dashboard"],
    looks: [],
    widgets: [{ id: "s1", scope: "dashboard", kind: "widget", name: "Saved clock", type: "datetime" }],
  };
  const addPage = ({ board }) => board.pages.push({ id: "theirs", name: "Garden" });
  const recolour = (id) => (saved) => {
    saved.board.panels.find((item) => item.id === id).look = { corners: "square" };
  };
  const press = (name) => fireEvent.click(screen.getByRole("button", { name, exact: true }));
  const pageMenu = (name) => {
    press("Overview page options");
    fireEvent.click(screen.getByRole("menuitem", { name }));
  };
  const actions = {
    "Duplicate page": ["page-duplicate", () => pageMenu("Duplicate page")],
    "Duplicate widgets": [
      "widgets-duplicate",
      () => {
        fireEvent.keyDown(window, { key: "a", ctrlKey: true });
        press("Duplicate");
      },
    ],
    "Delete widget": [
      "widgets-delete",
      async () => {
        fireEvent.contextMenu(screen.getByTestId("native-clock"));
        fireEvent.click(await screen.findByRole("menuitem", { name: /^Delete/ }));
      },
    ],
    "Delete widgets": [
      "widgets-delete",
      async () => {
        fireEvent.keyDown(window, { key: "a", ctrlKey: true });
        press("Delete");
        fireEvent.click(await screen.findByRole("button", { name: "Delete 2 widgets" }));
      },
    ],
    "Delete page with its widgets": [
      "page-delete",
      async () => {
        pageMenu("Delete page…");
        fireEvent.click(await screen.findByRole("radio", { name: /Delete the widgets too/ }));
        press("Delete page");
      },
    ],
    "Place a saved widget": [
      "library/use",
      async () => fireEvent.click(await screen.findByRole("button", { name: /^Saved clock/ })),
      async () => {
        press("Widgets");
        fireEvent.click(await screen.findByRole("button", { name: /^Saved/ }));
        await screen.findByRole("button", { name: /^Saved clock/ });
      },
    ],
    "Restore a hidden widget": [
      "discovery-visibility",
      async () => fireEvent.click(await screen.findByRole("button", { name: /^Hidden clock/ })),
      async () => {
        press("Widgets");
        fireEvent.click(await screen.findByText("Hidden discovered widgets (1)"));
      },
    ],
  };
  const run = async (name, change) => {
    const { writes, theirSave } = await mount({
      mode: "edit",
      refuse: stale,
      library,
      hidden: {
        hiddenDiscoveredIds: ["found"],
        discoveredSources: [{ id: "found", title: "Hidden clock", group: "Home" }],
      },
    });
    const [path, choose, open] = actions[name];
    await open?.();
    theirSave(change);
    await choose();
    const sent = () =>
      writes.filter((write) => write.path === `/studio/api/${path}`).map((write) => write.body.revision);
    await waitFor(() => expect(sent().length).toBeGreaterThan(0));
    return sent;
  };

  it.each(Object.keys(actions))("%s goes ahead on the newer dashboard", async (name) => {
    const sent = await run(name, addPage);
    await waitFor(() => expect(sent()).toEqual(["r1", "their-save"]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText("Another change was saved")).toBeNull();
    expect(screen.queryByText(/unsaved arrangement/)).toBeNull();
  });

  const deletes = ["Delete widget", "Delete widgets", "Delete page with its widgets"];
  const changes = {
    "its look": recolour("clock"),
    "its place in a stack": ({ board }) => {
      board.stacks.push({
        id: "s",
        playback: { mode: "manual", transition: "none" },
        panelIds: ["clock", "weather"],
        rect: board.panels[0].rect,
        pageId: "home",
      });
    },
    "the configuration files": (saved) => {
      saved.configurationRevision = "b".repeat(64);
    },
    "the page it is on": recolour("weather"),
  };
  it.each(
    deletes.flatMap((name) =>
      Object.keys(changes)
        .filter((what) => name !== "Delete widget" || what !== "the page it is on")
        .map((what) => [name, what]),
    ),
  )("%s deletes nothing when someone else changed %s", async (name, what) => {
    const sent = await run(name, changes[what]);
    await screen.findByText("The dashboard changed since it was loaded.");
    expect(sent()).toEqual(["r1"]);
  });
});

describe("A new widget whose name is taken", () => {
  it("says once which name it was saved under", async () => {
    await mount({
      mode: "edit",
      catalog: {
        service: [{ kind: "serviceWidget", type: "customapi", name: "Plex", defaults: {}, fields: [] }],
        info: [],
      },
      answer: (path, body) => (path === "/studio/api/service-widget" ? { savedAs: `${body.newService.name} 2` } : {}),
    });
    fireEvent.click(screen.getByRole("button", { name: "Widgets", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: /^PlexLive numbers/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add to dashboard" }));
    const sentence = "“Plex” is already in use. This widget was saved as “Plex 2”.";
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getAllByText(sentence)).toHaveLength(1);
  });
});
