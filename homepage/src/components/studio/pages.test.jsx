// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PageTabs, { DeletePageDialog } from "./pages";

vi.mock("components/resolvedicon", () => ({ default: () => null }));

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
      return { width: 0, left: this.matches(".studio-pages") ? 150 : 10 };
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    const { container } = render(live());
    expect(screen.getByRole("button", { name: "2 more" })).toBeInTheDocument();
    expect(container.querySelector(".studio-topbar").style.getPropertyValue("--studio-start-need")).toBe(
      `${150 - 10 + 3 * 104}px`,
    );
    const css = readFileSync("src/styles/studio.css", "utf8");
    const bar = css.slice(css.indexOf("\n.studio-search-bar {")).split("}")[0];
    expect(bar).toMatch(/flex: 0 1 clamp\(240px, calc\(100% - 2 \* var\(--studio-start-need, 0px\) - 24px\)/);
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

  it("offers deleting them only to administrators, once the arrangement is saved", () => {
    const { unmount } = dialog({ canDeleteWidgets: false });
    expect(remove()).toBeNull();
    expect(screen.getByRole("radio", { name: /Move its widgets/ })).toBeChecked();
    unmount();
    const blocked = dialog({ canDeleteWidgets: true, deleteBlocked: true });
    expect(remove()).toBeDisabled();
    blocked.unmount();
    dialog({ canDeleteWidgets: true, deleteBlocked: false });
    expect(remove()).toBeEnabled();
  });
});
