import { describe, expect, it } from "vitest";

import { addPage, movePage, moveToPage, moveUnit, pageBoard, removePage, updatePage } from "./geometry.mjs";
import { mergeSizeView, setPageGrid, sizeView } from "./layouts.mjs";
import { rebaseBoard } from "./rebase.mjs";

const panel = (id, x, extra = {}) => ({ id, kind: "service", pageId: "home", rect: { x, y: 0, w: 4, h: 2 }, ...extra });
const board = (panels, extra = {}) => ({
  version: 1,
  columns: 24,
  pages: [{ id: "home", name: "Home" }],
  panels,
  stacks: [],
  ...extra,
});

describe("rebaseBoard", () => {
  it("keeps what this draft moved and follows the other save for the rest", () => {
    const base = board([panel("a", 0), panel("b", 4)]);
    const mine = board([panel("a", 12), panel("b", 4)]);
    const theirs = board([panel("a", 0), panel("b", 8), panel("c", 16)]);
    const merged = rebaseBoard(base, mine, theirs);
    expect(merged.panels.map((p) => [p.id, p.rect.x])).toEqual([
      ["a", 12],
      ["b", 8],
      ["c", 16],
    ]);
  });
  it("a panel removed by the other save stays removed, and a cleared look stays cleared", () => {
    const base = board([panel("a", 0, { look: { fill: "tint" } }), panel("b", 4)]);
    const mine = board([panel("a", 0), panel("b", 6)]);
    const theirs = board([panel("a", 0, { look: { fill: "tint" } })]);
    const merged = rebaseBoard(base, mine, theirs);
    expect(merged.panels).toHaveLength(1);
    expect(merged.panels[0].look).toBeUndefined();
  });
  it("pages follow the draft only when it changed them", () => {
    const base = board([]);
    const theirs = board([], { pages: [{ id: "home", name: "Main" }] });
    expect(rebaseBoard(base, board([]), theirs).pages[0].name).toBe("Main");
    const mine = board([], { pages: [{ id: "home", name: "Mine" }] });
    expect(rebaseBoard(base, mine, theirs).pages[0].name).toBe("Mine");
  });
  it("a stack made in the draft leaves out a panel stacked elsewhere meanwhile, as one made now would", () => {
    const base = board([panel("a", 0), panel("b", 4), panel("c", 8)]);
    const rect = { x: 0, y: 4, w: 4, h: 2 };
    const mine = { ...base, stacks: [{ id: "s1", pageId: "home", panelIds: ["a", "b"], rect }] };
    const theirs = { ...base, stacks: [{ id: "s2", pageId: "home", panelIds: ["b", "c"], rect }] };
    expect(rebaseBoard(base, mine, theirs).stacks.map((s) => s.id)).toEqual(["s2"]);
  });
  const at = (id, pageId, x, y) => ({ ...panel(id, x, { pageId }), rect: { x, y, w: 8, h: 4 } });
  const three = [
    { id: "home", name: "Home" },
    { id: "two", name: "Two" },
    { id: "three", name: "Three" },
  ];
  const placeOf = (saved, id) => {
    const { pageId, rect } = [...saved.panels, ...saved.stacks].find((unit) => unit.id === id);
    return [pageId, rect.x, rect.y];
  };
  it("a widget that only gave way goes where theirs has it, and gives way again", () => {
    const base = board([at("a", "home", 0, 0), at("b", "home", 0, 4), at("c", "home", 16, 0)]);
    const mine = moveUnit(base, "a", { x: 0, y: 2, w: 8, h: 4 });
    expect(placeOf(mine, "b")).toEqual(["home", 0, 6]);
    const aside = rebaseBoard(base, mine, board([at("a", "home", 0, 0), at("b", "home", 8, 4), base.panels[2]]));
    expect(placeOf(aside, "b")).toEqual(["home", 8, 4]);
    const under = rebaseBoard(base, mine, board([at("a", "home", 0, 0), at("b", "home", 4, 4), base.panels[2]]));
    expect(placeOf(under, "a")).toEqual(["home", 0, 2]);
    expect(placeOf(under, "b")).toEqual(["home", 4, 6]);
  });
  it("a stack moved in the draft keeps the member and timing theirs gave it", () => {
    const stack = { id: "s", pageId: "home", panelIds: ["a", "b"], rect: { x: 0, y: 0, w: 8, h: 4 }, playback: {} };
    const base = board([at("a", "home", 0, 0), at("b", "home", 0, 4), at("c", "home", 16, 0)], { stacks: [stack] });
    const mine = moveUnit(base, "s", { ...stack.rect, y: 9 });
    const theirs = { ...base, stacks: [{ ...stack, panelIds: ["a", "b", "c"], playback: { mode: "automatic" } }] };
    const [merged] = rebaseBoard(base, mine, theirs).stacks;
    expect(merged).toMatchObject({ panelIds: ["a", "b", "c"], playback: { mode: "automatic" }, rect: { y: 9 } });
  });
  it("a tablet place given to a widget deleted meanwhile doesn't stop that layout following desktop", () => {
    const base = board([at("a", "home", 0, 0), at("b", "home", 0, 4)]);
    const view = sizeView(pageBoard(base, "home"), "tablet");
    const mine = mergeSizeView(base, moveUnit(view, "a", { x: 0, y: 20, w: 8, h: 4 }));
    expect(mine.layouts.tablet.a.y).toBe(20);
    expect(rebaseBoard(base, mine, board([base.panels[1]])).layouts).toBeUndefined();
  });
  it("a page changed in the draft leaves theirs' other page changes, and a page they added", () => {
    const base = board([at("a", "home", 0, 0)], { pages: three });
    const mine = updatePage(base, "two", { name: "Mine" });
    const theirs = board([at("a", "four", 0, 0)], {
      pages: [
        { ...three[0], name: "Main" },
        { ...three[1], icon: "mdi-home" },
        { id: "four", name: "Four" },
      ],
    });
    expect(rebaseBoard(base, mine, theirs)).toMatchObject({
      pages: [{ name: "Main" }, { id: "two", name: "Mine", icon: "mdi-home" }, { id: "four" }],
      panels: [{ pageId: "four" }],
    });
    // A name they gave another page is refused, as it is while typing.
    const taken = updatePage(theirs, "home", { name: "mine" });
    expect(rebaseBoard(base, mine, taken).pages.map((page) => page.name)).toEqual(["mine", "Two", "Four"]);
  });
  it("a page deleted in the draft takes what theirs put on it to the same page as the rest", () => {
    const base = board([at("a", "three", 0, 0), at("b", "home", 0, 0)], { pages: three });
    const mine = removePage(base, "three", "two");
    const merged = rebaseBoard(base, mine, board([at("a", "three", 0, 0), at("b", "three", 0, 4)], { pages: three }));
    expect(merged.pages.map((page) => page.id)).toEqual(["home", "two"]);
    expect(merged.panels.map((item) => item.pageId)).toEqual(["two", "two"]);
  });
  it("a widget sent to a page deleted meanwhile stays where theirs has it", () => {
    const base = board([at("a", "home", 0, 0)], { pages: three });
    const merged = rebaseBoard(base, moveToPage(base, "a", "three"), { ...base, pages: three.slice(0, 2) });
    expect(placeOf(merged, "a")).toEqual(["home", 0, 0]);
  });
  it("a widget sent to another page keeps its place on a layout theirs arranged only when that is free there", () => {
    const base = board([at("a", "home", 0, 0), at("b", "two", 0, 0)], { pages: three });
    const mine = moveToPage(base, "a", "two");
    const tablet = (x) => ({ a: { x, y: 0, w: 8, h: 4 }, b: { x: 0, y: 0, w: 8, h: 6 } });
    const layouts = (x) => rebaseBoard(base, mine, { ...base, layouts: { tablet: tablet(x) } }).layouts.tablet;
    // Without a place, the server puts it at the end.
    expect(layouts(0)).toEqual({ b: tablet(0).b });
    expect(layouts(8)).toEqual(tablet(8));
  });
  it("pages theirs reordered keep that order when the draft added or deleted one", () => {
    const base = board([at("a", "home", 0, 0)], { pages: three });
    const theirs = movePage(base, "three", 0);
    const order = (mine) => rebaseBoard(base, mine, theirs).pages.map((page) => page.id);
    expect(order(addPage(base, "Mine", "home", "mine").board)).toEqual(["three", "home", "mine", "two"]);
    expect(order(removePage(base, "two", "home"))).toEqual(["three", "home"]);
    // Reordered in the draft too: the draft's order.
    expect(order(movePage(base, "home", 2))).toEqual(["two", "three", "home"]);
  });
  it("a stack's timing set in the draft goes with the stack theirs moved to another page", () => {
    const stack = { id: "s", pageId: "home", panelIds: ["a", "b"], rect: { x: 0, y: 0, w: 8, h: 4 }, playback: {} };
    const base = board([at("a", "home", 0, 0), at("b", "home", 0, 4)], { pages: three, stacks: [stack] });
    const mine = { ...base, stacks: [{ ...stack, playback: { mode: "automatic" } }] };
    const [merged] = rebaseBoard(base, mine, moveToPage(base, "s", "two")).stacks;
    expect(merged).toMatchObject({ pageId: "two", playback: { mode: "automatic" } });
  });
  it("a stacked widget at the edge of a centred page fits the grid the draft gave the page", () => {
    const pages = [{ ...three[0], grid: "centred" }, three[1]];
    const stack = { id: "s", pageId: "two", panelIds: ["a", "b"], rect: { x: 0, y: 0, w: 8, h: 4 }, playback: {} };
    const panels = [at("a", "two", 0, 0), at("b", "two", 8, 0)];
    const base = board(panels, { pages, stacks: [stack] });
    const theirs = moveToPage(base, "s", "home");
    theirs.panels[1].rect = { x: 17, y: 0, w: 8, h: 4 };
    const merged = rebaseBoard(base, setPageGrid(base, "home", "even"), theirs);
    expect(merged.panels[1]).toMatchObject({ pageId: "home", rect: { x: 16, w: 8 } });
  });
  it("keeps theirs' pages when each side deleted every page the other kept", () => {
    const base = board([at("a", "home", 0, 0), at("b", "two", 0, 0)], { pages: three.slice(0, 2) });
    const mine = removePage(base, "two", "home");
    const theirs = removePage(base, "home", "two");
    const merged = rebaseBoard(base, mine, theirs);
    expect(merged.pages).toEqual(theirs.pages);
    expect(merged.panels.map((item) => item.pageId)).toEqual(["two", "two"]);
  });
});
