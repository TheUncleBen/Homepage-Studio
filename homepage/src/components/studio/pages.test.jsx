// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EditorDraftContext } from "./draft-guard";
import PageTabs, { DeletePageDialog, MoveHereDialog, PageIconEditor } from "./pages";

vi.mock("components/resolvedicon", () => ({ default: ({ icon }) => <i data-icon={icon} /> }));

const pages = [
  { id: "one", name: "One" },
  { id: "two", name: "Two" },
  { id: "three", name: "Three" },
];
const board = { pages, panels: [], stacks: [] };

afterEach(() => vi.restoreAllMocks());

describe("page tabs while viewing", () => {
  const live = (props) => (
    <header className="studio-topbar">
      <div className="studio-top-start">
        <PageTabs board={board} pages={pages} currentId="one" onSelect={vi.fn()} {...props} />
      </div>
    </header>
  );

  it("tell the top bar the width every tab needs, which the centred search bar gives way to", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function box() {
      if (this.closest(".studio-pages-measure")) return { width: 100, left: 0 };
      return this.matches(".studio-pages") ? { width: 200, left: 150 } : { width: 0, left: 10 };
    });
    const { container } = render(live());
    expect(screen.getByRole("button", { name: "2 more" })).toBeInTheDocument();
    expect(container.querySelector(".studio-topbar").style.getPropertyValue("--studio-start-need")).toBe(
      `${150 - 10 + 3 * 104}px`,
    );
    const css = readFileSync("src/styles/studio.css", "utf8");
    const bar = css.slice(css.indexOf("\n.studio-search-bar {")).split("}")[0];
    expect(bar).toMatch(/flex: 0 1 clamp\(240px, calc\(100% - 2 \* var\(--studio-start-need, 0px\) - 24px\)/);
  });

  it("all show when they fit by less than a pixel, and fold into more when they don't", () => {
    const widths = [60.53, 40.59, 45.05];
    let room = 158.375;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function box() {
      if (this.parentElement?.matches(".studio-pages-measure"))
        return { width: widths[[...this.parentElement.children].indexOf(this)], left: 0 };
      return { width: this.matches(".studio-pages") ? room : 0, left: 0 };
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => Math.round(room));
    const names = () => screen.getAllByRole("link").map((tab) => tab.textContent);
    const { unmount } = render(live());
    expect(names()).toEqual(["One", "Two", "Three"]);
    expect(screen.queryByRole("button", { name: /more$/ })).toBeNull();
    unmount();
    room = 158;
    render(live());
    expect(names()).toEqual(["One"]);
    expect(screen.getByRole("button", { name: "2 more" })).toBeInTheDocument();
  });

  it("leave a click for a new tab or window to the browser", () => {
    const onSelect = vi.fn();
    render(live({ onSelect }));
    const tab = screen.getByRole("link", { name: "Two" });
    const click = (init) => {
      const event = createEvent.click(tab, init);
      fireEvent(tab, event);
      return event.defaultPrevented;
    };
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])
      expect(click(init), JSON.stringify(init)).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    expect(click({})).toBe(true);
    expect(onSelect).toHaveBeenCalledWith("two");
  });
});

describe("a page's menu", () => {
  it("offers Make first page only where Move left would not do the same", () => {
    const offered = pages.map(({ id, name }) => {
      const { unmount } = render(
        <PageTabs editing board={board} pages={pages} currentId={id} onSelect={vi.fn()} actions={{ move: vi.fn() }} />,
      );
      fireEvent.click(screen.getByRole("button", { name: `${name} page options` }));
      const items = ["Move left", "Make first page"].map((item) => screen.queryByRole("menuitem", { name: item }));
      unmount();
      return items.map(Boolean);
    });
    expect(offered).toEqual([
      [false, false],
      [true, false],
      [true, true],
    ]);
  });
});

describe("deleting a page with widgets", () => {
  const dialog = (props) =>
    render(
      <DeletePageDialog
        page={pages[0]}
        pages={pages}
        count={{ widgets: 2, stacks: 0 }}
        onMove={vi.fn()}
        onDeleteAll={vi.fn()}
        onClose={vi.fn()}
        {...props}
      />,
    );
  const remove = () => screen.queryByRole("radio", { name: /Delete the widgets too/ });

  it("offers deleting them only to administrators", () => {
    const { unmount } = dialog({ canDeleteWidgets: false });
    expect(remove()).toBeNull();
    expect(screen.getByRole("radio", { name: /Move its widgets/ })).toBeChecked();
    unmount();
    dialog({ canDeleteWidgets: true });
    expect(remove()).toBeEnabled();
  });
});

describe("a page's icon", () => {
  const outside = "https://icons.example.com/tv.png";
  const open = (icon) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path) => ({
        ok: true,
        status: 200,
        json: async () => (String(path).endsWith("index.json") ? { icons: [["gitea", "gitea git"]] } : { images: [] }),
      })),
    );
    const report = vi.fn();
    const onApply = vi.fn();
    render(
      <EditorDraftContext.Provider value={report}>
        <PageIconEditor page={{ ...pages[0], icon }} onApply={onApply} onClose={vi.fn()} />
      </EditorDraftContext.Provider>,
    );
    return { report, onApply };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("keeps an outside address already stored until another is picked", async () => {
    const { onApply } = open(outside);
    const kinds = within(screen.getByRole("radiogroup", { name: "Kind of icon" })).getAllByRole("radio");
    expect(kinds.map((kind) => kind.textContent)).toEqual(["Built in", "Uploaded", "Other"]);
    expect(kinds[2]).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText("Icon name")).toHaveValue(outside);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(`[data-icon="${outside}"]`)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Apply to arrangement" })).toBeDisabled();
    fireEvent.click(kinds[0]);
    fireEvent.click(await screen.findByRole("radio", { name: "gitea" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    expect(onApply).toHaveBeenCalledWith("gitea.webp");
  });

  it("can be a name from an icon set, but not a new outside address", () => {
    const { report, onApply } = open(undefined);
    fireEvent.click(screen.getByRole("radio", { name: "Other" }));
    const name = screen.getByLabelText("Icon name");
    const use = screen.getByRole("button", { name: "Use" });
    fireEvent.change(name, { target: { value: outside } });
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A page icon is a built-in or an uploaded image, not an outside address.",
    );
    expect(use).toBeDisabled();
    fireEvent.keyDown(name, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Apply to arrangement" })).toBeDisabled();
    for (const icon of ["mdi-filmstrip", "si-github", "sh-plex"]) {
      fireEvent.change(name, { target: { value: icon } });
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(use);
      fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
      expect(onApply).toHaveBeenLastCalledWith(icon);
    }
  });

  it("reports an unsaved pick, so the dialog asks before it closes", async () => {
    const { report } = open(undefined);
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    fireEvent.click(await screen.findByRole("radio", { name: "gitea" }));
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.click(screen.getByRole("button", { name: "No icon" }));
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
  });
});

describe("moving widgets to this page", () => {
  it("reports ticked widgets, so the dialog asks before it closes", () => {
    const report = vi.fn();
    const board = {
      pages,
      panels: [{ id: "clock", title: "Clock", pageId: "two", rect: { x: 0, y: 0, w: 4, h: 3 } }],
      stacks: [],
    };
    render(
      <EditorDraftContext.Provider value={report}>
        <MoveHereDialog board={board} pageId="one" onMove={vi.fn()} onClose={vi.fn()} />
      </EditorDraftContext.Provider>,
    );
    expect(report.mock.lastCall?.[0].dirty ?? false).toBe(false);
    const clock = screen.getByRole("checkbox", { name: "Clock" });
    fireEvent.click(clock);
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.click(clock);
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
  });
});
