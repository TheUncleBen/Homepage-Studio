import { describe, expect, it } from "vitest";

import {
  addPage,
  mergePage,
  movePage,
  moveToPage,
  moveUnit,
  pageBoard,
  removePage,
  resizeUnit,
  stackBoard,
  unstackBoard,
  updatePage,
} from "./geometry.mjs";
import { mergeSizeView, setPageGrid, sizeView } from "./layouts.mjs";
import { leftOutNotices, rebaseBoard, withinPageLimit } from "./rebase.mjs";

import { validateBoardChange, validatePages } from "../../../../server/board.mjs";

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
    expect(layouts(0)).toEqual({ b: tablet(0).b });
    expect(layouts(8)).toEqual(tablet(8));
  });
  it("pages theirs reordered keep that order when the draft added or deleted one", () => {
    const base = board([at("a", "home", 0, 0)], { pages: three });
    const theirs = movePage(base, "three", 0);
    const order = (mine) => rebaseBoard(base, mine, theirs).pages.map((page) => page.id);
    expect(order(addPage(base, "Mine", "home", "mine").board)).toEqual(["three", "home", "mine", "two"]);
    expect(order(removePage(base, "two", "home"))).toEqual(["three", "home"]);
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

describe("what rebaseBoard leaves out", () => {
  const titles = { a: "Media server", b: "Router", c: "Storage" };
  const at = (id, x, y, extra = {}) => ({
    ...panel(id, x, { title: titles[id], ...extra }),
    rect: { x, y, w: 8, h: 4 },
  });
  const rectOf = (saved, id) => [...saved.panels, ...saved.stacks].find((unit) => unit.id === id).rect;
  const base = board([at("a", 0, 0), at("b", 8, 0), at("c", 16, 0)]);
  const merge = (from, mine, theirs, edited) => {
    const left = [];
    const merged = rebaseBoard(from, mine, theirs, left, edited);
    return { merged, left: left.map(({ kind, name }) => `${kind}: ${name}`) };
  };
  const move = (from, id, x, y) => moveUnit(from, id, { ...rectOf(from, id), x, y });
  const size = (from, id, w, h) => resizeUnit(from, id, { ...rectOf(from, id), w, h });

  it("a move that would undo the size theirs gave the same widget", () => {
    const { merged, left } = merge(base, move(move(base, "a", 0, 9), "b", 8, 20), size(base, "a", 5, 2));
    expect(rectOf(merged, "a")).toEqual({ x: 0, y: 0, w: 5, h: 2 });
    expect(rectOf(merged, "b").y).toBe(20);
    expect(left).toEqual(["changed: Media server"]);
  });
  it("nothing of a move to another page, which takes along the size theirs gave the widget", () => {
    const pages = [
      { id: "home", name: "Home" },
      { id: "two", name: "Two" },
    ];
    const from = { ...base, pages };
    const { merged, left } = merge(from, moveToPage(from, "a", "two"), size(from, "a", 5, 2));
    expect(merged.panels[0]).toMatchObject({ pageId: "two", rect: { w: 5, h: 2 } });
    expect(left).toEqual([]);
  });
  it("a place for a widget theirs put in a stack, or for a stack theirs took apart", () => {
    const stacked = stackBoard(base, ["a", "b"], "s");
    const into = merge(base, move(base, "a", 0, 9), stacked);
    expect(into.merged).toMatchObject({ stacks: stacked.stacks });
    expect(into.left).toEqual(["changed: Media server"]);
    const apart = merge(stacked, move(stacked, "s", 0, 9), unstackBoard(stacked, "s"));
    expect(apart.merged.stacks).toEqual([]);
    expect(apart.left).toEqual(["changed: Stack: Media server, Router"]);
  });
  it("a second stack that shares a widget, and only the shared widget of a larger one", () => {
    const theirs = stackBoard(base, ["b", "c"], "theirs");
    const dropped = merge(base, stackBoard(base, ["a", "b"], "mine"), theirs);
    expect(dropped.merged.stacks.map((stack) => stack.id)).toEqual(["theirs"]);
    expect(dropped.left).toEqual(["changed: Router"]);
    const four = board([...base.panels, at("d", 0, 4), at("e", 8, 4)]);
    const smaller = merge(four, stackBoard(four, ["a", "b", "d"], "mine"), stackBoard(four, ["b", "c"], "theirs"));
    expect(smaller.merged.stacks.find((stack) => stack.id === "mine").panelIds).toEqual(["a", "d"]);
    expect(smaller.left).toEqual(["changed: Router"]);
  });
  it("a name theirs just gave another page", () => {
    const pages = [
      { id: "home", name: "Home" },
      { id: "two", name: "Two" },
    ];
    const from = { ...base, pages };
    const mine = updatePage(from, "two", { name: "Garden", icon: "mdi-home" });
    const { merged, left } = merge(from, mine, updatePage(from, "home", { name: "garden" }));
    expect(merged.pages).toEqual([
      { id: "home", name: "garden" },
      { id: "two", name: "Two", icon: "mdi-home" },
    ]);
    expect(left).toEqual(["name: Garden"]);
  });
  it.each([36, 38, 39, 40])(
    "a new %i-character page name theirs just used stays within the page name limit",
    (length) => {
      const name = "Garden and greenhouse sensors, east side".padEnd(length, "x").slice(0, length);
      const mine = addPage(base, name, undefined, "mine").board;
      const theirs = addPage(base, name, undefined, "theirs").board;
      const { merged } = merge(base, mine, theirs);
      const renamed = merged.pages.find((page) => page.id === "mine").name;
      expect(renamed).not.toBe(name);
      expect(renamed.length).toBeLessThanOrEqual(40);
      expect(() => validatePages(merged.pages)).not.toThrow();
    },
  );
  it("names a new page saved under another name because theirs just used its name, apart from a name left out", () => {
    const left = [];
    const mine = addPage(base, "Garden", undefined, "mine").board;
    rebaseBoard(base, mine, addPage(base, "garden", undefined, "theirs").board, left);
    expect(leftOutNotices(left)).toEqual(["“Garden” is already in use. This page was saved as “Garden 2”."]);
    expect(leftOutNotices([...left, { kind: "page", id: "mine", name: "Garden 2" }])).toEqual([
      "Saved, except the new page “Garden 2”. This dashboard already has 20 pages, the most allowed. Delete a page, then save again.",
    ]);
  });
  it("names a new widget saved under another name because its name was taken", () => {
    expect(leftOutNotices([{ kind: "widget-renamed", name: "Plex", to: "Plex 2" }])).toEqual([
      "“Plex” is already in use. This widget was saved as “Plex 2”.",
    ]);
  });
  it("a size that would push a widget theirs moved, and no size that still fits", () => {
    const roomy = board([at("a", 0, 0), at("b", 8, 10), at("c", 16, 10)]);
    const mine = size(roomy, "a", 12, 4);
    const theirs = move(roomy, "b", 8, 0);
    const refused = merge(roomy, mine, theirs);
    expect(refused.merged.panels).toEqual(theirs.panels);
    expect(refused.left).toEqual(["size: Media server"]);
    const fits = merge(roomy, mine, move(roomy, "b", 12, 0));
    expect(rectOf(fits.merged, "a").w).toBe(12);
    expect(rectOf(fits.merged, "b")).toEqual({ x: 12, y: 0, w: 8, h: 4 });
    expect(fits.left).toEqual([]);
  });
  it("a size keeps the place theirs gave the same widget, and the place chosen with a size left out stays", () => {
    const roomy = board([at("a", 0, 0), at("b", 8, 10), at("c", 16, 10)]);
    const both = merge(roomy, size(roomy, "a", 12, 4), move(roomy, "a", 4, 20));
    expect(rectOf(both.merged, "a")).toEqual({ x: 4, y: 20, w: 12, h: 4 });
    expect(both.left).toEqual([]);
    const mine = size(move(roomy, "a", 0, 20), "a", 12, 4);
    const placed = merge(roomy, mine, move(roomy, "b", 8, 20));
    expect(rectOf(placed.merged, "a")).toEqual({ x: 0, y: 20, w: 8, h: 4 });
    expect(rectOf(placed.merged, "b")).toEqual({ x: 8, y: 20, w: 8, h: 4 });
    expect(placed.left).toEqual(["size: Media server"]);
  });
  it("nothing when a resized widget only pushes aside what theirs did not move", () => {
    const mine = moveUnit(base, "a", { x: 0, y: 0, w: 16, h: 4 });
    const theirs = move(base, "c", 16, 8);
    const { merged, left } = merge(base, mine, theirs);
    expect(rectOf(merged, "a").w).toBe(16);
    expect(rectOf(merged, "b").y).toBe(4);
    expect(left).toEqual([]);
  });
  it("a move on a tablet layout theirs gave another size on, and not one on a layout only the draft arranged", () => {
    const places = (id, extra) => ({
      tablet: {
        a: { x: 0, y: 0, w: 8, h: 4 },
        b: { x: 8, y: 0, w: 8, h: 4 },
        c: { x: 0, y: 4, w: 8, h: 4 },
        ...(id ? { [id]: extra } : {}),
      },
    });
    const from = { ...base, layouts: places() };
    const mine = { ...from, layouts: places("a", { x: 0, y: 20, w: 8, h: 4 }) };
    const theirs = { ...from, layouts: places("a", { x: 0, y: 0, w: 8, h: 2 }) };
    const { merged, left } = merge(from, mine, theirs);
    expect(merged.layouts.tablet.a).toEqual({ x: 0, y: 0, w: 8, h: 2 });
    expect(left).toEqual(["changed: Media server"]);
    const alone = merge(from, mine, size(from, "a", 5, 2));
    expect(alone.merged.layouts.tablet.a.y).toBe(20);
    expect(alone.left).toEqual([]);
  });
  it("a place or look for a widget theirs deleted or took to another page", () => {
    const pages = [
      { id: "home", name: "Home" },
      { id: "two", name: "Two" },
    ];
    const from = { ...base, pages };
    const gone = { ...from, panels: from.panels.slice(1) };
    expect(merge(from, move(from, "a", 0, 9), gone).left).toEqual(["changed: Media server"]);
    const looked = { ...from, panels: from.panels.map((item, index) => (index ? item : { ...item, look: { a: 1 } })) };
    expect(merge(from, looked, gone).left).toEqual(["changed: Media server"]);
    const away = merge(from, move(from, "a", 0, 9), moveToPage(from, "a", "two"));
    expect(away.merged.panels[0].pageId).toBe("two");
    expect(away.left).toEqual(["changed: Media server"]);
    const pageGone = merge(from, moveToPage(from, "a", "two"), { ...from, pages: pages.slice(0, 1) });
    expect(pageGone.left).toEqual(["changed: Two"]);
  });
  it("the whole of an Edit stack change when theirs changed that stack, and nothing of a stack only dragged", () => {
    const from = stackBoard(base, ["a", "b"], "s");
    const change = (saved, changes) => ({ ...saved, stacks: [{ ...saved.stacks[0], ...changes }] });
    const timing = { ...from.stacks[0].playback, intervalMs: 5000 };
    const theirs = change(from, { panelIds: ["a", "b", "c"] });
    for (const mine of [change(from, { playback: timing }), move(from, "s", 0, 9), unstackBoard(from, "s")]) {
      const { merged, left } = merge(from, mine, theirs, new Set(["s"]));
      expect(merged.stacks).toMatchObject(theirs.stacks);
      expect(left).toEqual(["changed: Stack: Media server, Router"]);
    }
    const dragged = merge(from, move(from, "s", 0, 9), theirs);
    expect(dragged.merged.stacks).toMatchObject([{ panelIds: ["a", "b", "c"], rect: { y: 9 } }]);
    expect(dragged.left).toEqual([]);
    const pushed = merge(from, change(from, { playback: timing }), move(from, "c", 0, 0), new Set(["s"]));
    expect(pushed.merged.stacks[0].playback.intervalMs).toBe(5000);
    expect(pushed.left).toEqual([]);
  });
  it("nothing when both sides made the same change to a stack, even next to a move that pushes it", () => {
    const from = stackBoard(base, ["a", "b"], "s");
    const timed = (saved) => ({
      ...saved,
      stacks: [{ ...saved.stacks[0], playback: { ...saved.stacks[0].playback, intervalMs: 20000 } }],
    });
    const reversed = (saved) => ({ ...saved, stacks: [{ ...saved.stacks[0], panelIds: ["b", "a"] }] });
    for (const change of [timed, reversed, (saved) => unstackBoard(saved, "s")]) {
      const { merged, left } = merge(from, change(from), change(from), new Set(["s"]));
      expect(merged.stacks).toMatchObject(change(from).stacks);
      expect(left).toEqual([]);
    }
    const pushed = merge(from, timed(move(from, "c", 8, 0)), timed(from), new Set(["s"]));
    expect(pushed.merged.stacks[0]).toMatchObject({ playback: { intervalMs: 20000 }, rect: { y: 4 } });
    expect(pushed.left).toEqual([]);
  });
});

describe("a new page past the most allowed", () => {
  const nineteen = Array.from({ length: 19 }, (_, index) => ({ id: index ? `p${index}` : "home", name: `P${index}` }));
  const places = { a: { x: 0, y: 0, w: 8, h: 4 }, b: { x: 8, y: 0, w: 8, h: 4 }, c: { x: 0, y: 4, w: 8, h: 4 } };
  const base = board(
    ["a", "b", "c", "d"].map((id, index) => ({ ...panel(id, 0), rect: { x: (index % 3) * 8, y: 0, w: 8, h: 4 } })),
    { pages: nineteen },
  );
  base.panels[3].pageId = "p1";
  const theirs = addPage(base, "Shed", "home", "shed").board;
  const garden = addPage(base, "Garden", "home", "garden").board;
  const send = (mine, from = base, saved = theirs) => {
    const merged = rebaseBoard(from, mine, saved);
    return { merged, ...withinPageLimit(saved, merged) };
  };

  it("stays in the draft with its widgets, while everything else is sent as theirs has those widgets", () => {
    const mine = updatePage(moveToPage(garden, "a", "garden"), "home", { name: "Start" });
    mine.panels[0] = { ...mine.panels[0], rect: { x: 3, y: 7, w: 9, h: 5 } };
    mine.panels[1] = { ...mine.panels[1], look: { header: "hidden" } };
    const { merged, board: sent, left } = send(mine);
    expect(left).toEqual([{ kind: "page", id: "garden", name: "Garden" }]);
    expect(sent.pages.map((page) => page.name)).toEqual(["Start", "Shed", ...theirs.pages.slice(2).map((p) => p.name)]);
    expect(sent.panels[0]).toEqual(theirs.panels[0]);
    expect(sent.panels[1].look).toEqual({ header: "hidden" });
    expect(merged.pages).toHaveLength(21);
    expect(merged.panels[0]).toMatchObject({ pageId: "garden", rect: mine.panels[0].rect });
    expect(withinPageLimit(sent, merged).board).toEqual(sent);
  });
  it("is sent with its widgets once either side deleted another page", () => {
    const { merged, board: saved } = send(moveToPage(garden, "a", "garden"));
    const here = removePage(merged, "p5", "home");
    expect(withinPageLimit(saved, here)).toEqual({ board: here, left: [] });
    const there = send(merged, saved, removePage(saved, "p5", "home"));
    expect(there.left).toEqual([]);
    expect(there.board.pages).toHaveLength(20);
    expect(there.board.panels[0].pageId).toBe("garden");
  });
  it("keeps to itself a stack moved to it, a stack made on it and their tablet places", () => {
    const paired = { ...stackBoard({ ...base, panels: base.panels.slice(0, 3) }, ["a", "b"], "pair"), pages: nineteen };
    paired.panels.push(base.panels[3]);
    paired.stacks[0].pageId = "home";
    paired.layouts = { tablet: { pair: places.a, c: places.b, d: places.a } };
    const saved = addPage(paired, "Shed", "home", "shed").board;
    let mine = addPage(paired, "Garden", "home", "garden").board;
    mine = moveToPage(moveToPage(moveToPage(mine, "pair", "garden"), "c", "garden"), "d", "garden");
    mine = mergePage(mine, stackBoard(pageBoard(mine, "garden"), ["c", "d"], "made"));
    mine.layouts = { tablet: { ...mine.layouts.tablet, pair: { ...places.a, y: 30 } } };
    const { merged, board: sent } = send(mine, paired, saved);
    expect(sent).toEqual(saved);
    expect(merged.stacks.map(({ id, pageId, panelIds }) => [id, pageId, panelIds])).toEqual([
      ["pair", "garden", ["a", "b"]],
      ["made", "garden", ["c", "d"]],
    ]);
    expect(merged.layouts.tablet.pair.y).toBe(30);
  });
  it("leaves a board the server takes when a widget went to where a waiting one is saved", () => {
    const full = { ...base, version: 3, pages: [...nineteen, { id: "shed", name: "Shed" }] };
    const accepted = (saved) =>
      validateBoardChange(
        structuredClone(saved),
        saved.panels.map(({ id, kind }) => ({ id, kind, title: id })),
      );
    const saved = accepted(full);
    const mine = moveToPage({ ...saved, pages: [...saved.pages, { id: "garden", name: "Garden" }] }, "a", "garden");
    const draft = mergePage(mine, moveUnit(pageBoard(mine, "home"), "b", places.a));
    const { board: sent, left } = withinPageLimit(saved, draft);
    expect(left).toEqual([{ kind: "page", id: "garden", name: "Garden" }]);
    const stored = accepted(sent);
    expect(stored.panels.slice(0, 2).map(({ id, pageId, rect }) => [id, pageId, rect.x, rect.y])).toEqual([
      ["a", "home", 0, 4],
      ["b", "home", 0, 0],
    ]);
    expect(withinPageLimit(stored, draft).board).toEqual(stored);
  });
  it("is each named when several do not fit, while those that fit are sent", () => {
    const from = { ...base, pages: nineteen.slice(0, 17) };
    const added = (saved, names) => names.reduce((next, name) => addPage(next, name, undefined, name).board, saved);
    const { board: sent, left } = send(added(from, ["Garden", "Pond", "Lawn"]), from, added(from, ["Shed", "Barn"]));
    expect(sent.pages.some((page) => page.id === "Garden")).toBe(true);
    expect(leftOutNotices(left)).toEqual(
      ["Pond", "Lawn"].map(
        (name) =>
          `Saved, except the new page “${name}”. This dashboard already has 20 pages, the most allowed. Delete a page, then save again.`,
      ),
    );
  });
});
