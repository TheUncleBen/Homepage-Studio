import { describe, expect, it } from "vitest";

import {
  addPage,
  freePageName,
  mergePage,
  movePage,
  moveToPage,
  pageBoard,
  pageFromHash,
  pageHash,
  pageNameProblem,
  removePage,
  unitsOnPage,
  updatePage,
} from "./geometry.mjs";

const panel = (id, rect, pageId) => ({ id, kind: "service", title: id, rect, ...(pageId ? { pageId } : {}) });
const board = () => ({
  version: 3,
  columns: 24,
  pages: [
    { id: "home", name: "Overview" },
    { id: "media", name: "Media" },
  ],
  panels: [
    panel("a", { x: 0, y: 0, w: 8, h: 6 }),
    panel("b", { x: 8, y: 0, w: 8, h: 6 }, "home"),
    panel("c", { x: 0, y: 0, w: 8, h: 6 }, "media"),
    panel("d", { x: 0, y: 0, w: 8, h: 6 }, "media"),
  ],
  stacks: [{ id: "s", panelIds: ["d"], rect: { x: 8, y: 0, w: 8, h: 6 }, pageId: "media" }],
});

describe("pages", () => {
  it("adds a page with a free name and id after the given page", () => {
    const { board: next, pageId } = addPage(board(), freePageName(board()), "home");
    expect(next.pages.map((page) => page.name)).toEqual(["Overview", "New page", "Media"]);
    expect(pageId).toBe("new-page");
    const again = addPage(next, freePageName(next));
    expect(again.board.pages.at(-1)).toEqual({ id: "new-page-2", name: "New page 2" });
    expect(addPage(next, "Other", "home", "own-id").pageId).toBe("own-id");
  });

  it("numbers a taken 40-character name within the page name limit", () => {
    const name = "x".repeat(39) + "y";
    let next = addPage(board(), name).board;
    for (let count = 2; count <= 11; count += 1) {
      const free = freePageName(next, name);
      expect(pageNameProblem(next, free)).toBeNull();
      expect(free.endsWith(` ${count}`)).toBe(true);
      next = addPage(next, free).board;
    }
  });

  it("checks names like the controller", () => {
    expect(pageNameProblem(board(), " media ")).toMatch(/already/);
    expect(pageNameProblem(board(), "Media", "media")).toBeNull();
    expect(pageNameProblem(board(), "")).toMatch(/needs/);
    expect(pageNameProblem(board(), "x".repeat(41))).toMatch(/40/);
  });

  it("links pages by name and still accepts an id", () => {
    const renamed = updatePage(board(), "media", { name: "Films & TV" });
    expect(pageHash(renamed, "media")).toBe("#films-tv");
    expect(pageFromHash(renamed, "#films-tv")).toBe("media");
    expect(pageFromHash(renamed, "#media")).toBe("media");
    expect(pageFromHash(renamed, "#nope")).toBeNull();
  });

  it("gives every page its own address when names shorten to the same one", () => {
    const named = {
      ...board(),
      pages: [
        { id: "new-page", name: "日本語" },
        { id: "new-page-2", name: "Русский" },
        { id: "p3", name: "New page 2" },
        { id: "p4", name: "R&D" },
        { id: "p5", name: "R/D" },
      ],
    };
    for (const { id } of named.pages) expect(pageFromHash(named, pageHash(named, id))).toBe(id);
    expect(pageHash(named, "p3")).toBe("#new-page-2");
  });

  it("links every page of a group that shares an address by id, so a reorder never changes what a link opens", () => {
    const named = {
      ...board(),
      pages: [
        { id: "p4", name: "R&D" },
        { id: "p5", name: "R/D" },
        { id: "media", name: "Media" },
      ],
    };
    const links = named.pages.map(({ id }) => pageHash(named, id));
    expect(links).toEqual(["#~p4", "#~p5", "#media"]);
    const reordered = movePage(named, "p5", 0);
    expect(links.map((link) => pageFromHash(reordered, link))).toEqual(["p4", "p5", "media"]);
    expect(pageFromHash(named, "#r-d")).toBe("p4");
    expect(pageFromHash(reordered, "#r-d")).toBe("p5");
  });

  it("treats an address that can't be decoded as no page", () => {
    expect(pageFromHash(board(), "#100%")).toBeNull();
  });

  it("keeps first-page widgets in place when pages are reordered", () => {
    const next = movePage(board(), "media", 0);
    expect(next.pages[0].id).toBe("media");
    expect(pageBoard(next, "home").panels.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("moves a panel or a whole stack to the end of another page", () => {
    const moved = moveToPage(board(), "a", "media");
    expect(moved.panels.find((item) => item.id === "a")).toMatchObject({ pageId: "media", rect: { y: 6 } });
    const stack = moveToPage(board(), "s", "home");
    expect(stack.stacks[0].pageId).toBe("home");
    expect(stack.panels.find((item) => item.id === "d").pageId).toBe("home");
  });

  it("keeps a stack's widgets inside the grid of the page it moves to", () => {
    const wide = board();
    wide.pages[1].grid = "centred";
    wide.panels[3].rect = { x: 17, y: 0, w: 8, h: 6 };
    const rectOf = (moved) => moved.panels.find((item) => item.id === "d").rect;
    expect(rectOf(moveToPage(wide, "s", "home"))).toEqual({ x: 16, y: 0, w: 8, h: 6 });
    expect(rectOf(removePage(wide, "media", "home"))).toEqual({ x: 16, y: 0, w: 8, h: 6 });
  });

  it("moves widgets to a free place on a tablet or phone layout arranged by hand", () => {
    const at = (x, y, w) => ({ x, y, w, h: 6 });
    const layouts = {
      tablet: { a: at(0, 0, 8), b: at(8, 0, 8), c: at(0, 0, 16), s: at(8, 20, 8) },
      phone: { a: at(0, 6, 4), b: at(4, 0, 4), c: at(0, 0, 4), s: at(0, 3, 4) },
    };
    const arranged = { ...board(), layouts };
    const moved = moveToPage(arranged, "a", "media").layouts;
    expect(moved.tablet).toEqual({ ...layouts.tablet, a: at(0, 26, 8) });
    expect(moved.phone).toEqual({ ...layouts.phone, a: at(0, 9, 4) });
    const stack = moveToPage(arranged, "s", "home").layouts;
    expect(stack.tablet).toEqual(layouts.tablet);
    expect(stack.phone).toEqual({ ...layouts.phone, s: at(0, 12, 4) });
    const deleted = removePage(arranged, "media", "home").layouts;
    expect(deleted.tablet).toEqual({ ...layouts.tablet, c: at(0, 6, 16) });
    expect(deleted.phone).toEqual({ ...layouts.phone, s: at(0, 12, 4) });
    expect(moveToPage(arranged, "a", "home", { x: 0, y: 9, w: 8, h: 6 }).layouts).toEqual(layouts);
  });

  it("deletes a page, moving or dropping its widgets", () => {
    const moved = removePage(board(), "media", "home");
    expect(moved.pages.map((page) => page.id)).toEqual(["home"]);
    expect(
      unitsOnPage(moved, "home")
        .map((unit) => unit.id)
        .sort(),
    ).toEqual(["a", "b", "c", "s"]);
    const dropped = removePage(board(), "media", null);
    expect(dropped.panels.map((item) => item.id)).toEqual(["a", "b"]);
    expect(dropped.stacks).toEqual([]);
    expect(removePage(removePage(board(), "media", null), "home", null).pages).toHaveLength(1);
  });

  it("merges a page view back without touching other pages", () => {
    const whole = board();
    const view = pageBoard(whole, "media");
    const next = mergePage(whole, { ...view, panels: view.panels.map((item) => ({ ...item, title: "x" })) });
    expect(next.panels.filter((item) => item.title === "x").map((item) => item.id)).toEqual(["c", "d"]);
    expect(next.stacks).toHaveLength(1);
  });
});
