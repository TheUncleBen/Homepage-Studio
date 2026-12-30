// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { candidates, fitCard, fits, LAST_RESORT, layout, relaxed, shapeOrder, standsUp } from "./fit.mjs";

const sized = (node, { sw = 100, cw = 100, sh = 100, ch = 100 } = {}) => {
  for (const [key, value] of Object.entries({ scrollWidth: sw, clientWidth: cw, scrollHeight: sh, clientHeight: ch }))
    Object.defineProperty(node, key, { configurable: true, value });
  return node;
};
function card(blockSizes) {
  const root = sized(document.createElement("div"));
  const body = sized(document.createElement("div"));
  body.className = "studio-blocks";
  root.append(body);
  for (const size of blockSizes) {
    const block = sized(document.createElement("div"), size);
    block.className = "studio-block";
    body.append(block);
  }
  return root;
}

describe("standsUp", () => {
  afterEach(() => vi.restoreAllMocks());
  it("passes a card whose blocks are only too wide", () => {
    expect(standsUp(card([{ sw: 140, cw: 74 }]))).toBe(true);
  });
  it("fails a card with a block cut off at the bottom", () => {
    expect(standsUp(card([{}, { sh: 29, ch: 21 }]))).toBe(false);
  });
  it("fails a card, and the fit too, when the block's edge cuts the letters of a name, not only the space under them", () => {
    const passes = (past) => {
      const root = card([{ sh: 101 }]);
      const block = root.querySelector(".studio-block");
      const name = document.createElement("span");
      name.className = "studio-value-label";
      name.style.fontSize = "10px";
      block.append(name);
      block.getBoundingClientRect = () => ({ bottom: 200, height: 100 });
      vi.spyOn(document, "createRange").mockReturnValue({
        selectNodeContents() {},
        getClientRects: () => [{ bottom: 187 + past }, { bottom: 200 + past }],
      });
      return [standsUp(root), fits(root)];
    };
    expect(passes(1.5)).toEqual([true, true]);
    expect(passes(1.6)).toEqual([false, false]);
  });
});

describe("a name whose letters reach below the line", () => {
  afterEach(() => vi.restoreAllMocks());
  const cut = (text, { inkBelow, past }) => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: () => ({ actualBoundingBoxDescent: inkBelow, fontBoundingBoxDescent: 24 }),
    });
    const root = card([{}]);
    const block = root.querySelector(".studio-block");
    const name = document.createElement("span");
    name.className = "studio-value-label";
    name.style.fontSize = "10px";
    name.textContent = text;
    block.append(name);
    block.getBoundingClientRect = () => ({ bottom: 200, height: 100 });
    vi.spyOn(document, "createRange").mockReturnValue({
      selectNodeContents() {},
      getClientRects: () => [{ bottom: 200 + past }],
    });
    return !standsUp(root);
  };
  it("may pass the edge only by the space the font leaves under its lowest ink", () => {
    expect(cut("Pages by group", { inkBelow: 22, past: 0.2 })).toBe(false);
    expect(cut("Pages by group ", { inkBelow: 22, past: 0.3 })).toBe(true);
  });
  it("without such letters keeps the old room under the line", () => {
    expect(cut("Uptime", { inkBelow: 0, past: 1.5 })).toBe(false);
    expect(cut("Uptime ", { inkBelow: 0, past: 1.6 })).toBe(true);
  });
});

describe("a value's name", () => {
  const named = (className, { lines = 1, size = 12, width = 100, whole = false, broken = false, scale = 1 } = {}) => {
    const root = card([{}]);
    root.style.setProperty("--s", String(scale));
    const name = document.createElement("span");
    name.className = className;
    name.style.fontSize = `${size}px`;
    name.style.lineHeight = `${size * 1.3}px`;
    sized(name, { cw: width, ch: Math.round(lines * size * 1.3) });
    Object.defineProperty(name, "scrollWidth", {
      configurable: true,
      get: () => (broken && name.style.overflowWrap === "normal" ? width + 40 : width),
    });
    root.querySelector(".studio-block").append(name);
    return fits(root, whole);
  };
  const NAMES = ["studio-value-label", "studio-bar-label", "studio-chart-name"];
  it.each(NAMES)("takes two lines at any size, and more only once it is at 10 px (%s)", (className) => {
    expect(named(className, { lines: 2, size: 18 })).toBe(true);
    expect(named(className, { lines: 3, size: 10.5 })).toBe(false);
    expect(named(className, { lines: 3, size: 10 })).toBe(true);
    expect(named(className, { lines: 40, size: 10 })).toBe(true);
  });
  it.each(NAMES)("never takes a third line where the numbers would go under 10 px (%s)", (className) => {
    expect(named(className, { lines: 3, size: 10, scale: 0.67 })).toBe(true);
    expect(named(className, { lines: 3, size: 10, scale: 0.65 })).toBe(false);
  });
  it.each(NAMES)(
    "breaks inside a word only when asked to, and never in a column of a few letters (%s)",
    (className) => {
      expect(named(className, { lines: 2, broken: true, whole: true })).toBe(false);
      expect(named(className, { lines: 2, broken: false, whole: true })).toBe(true);
      expect(named(className, { lines: 2, broken: true })).toBe(true);
      expect(named(className, { lines: 2, broken: true, width: 35 })).toBe(false);
    },
  );
  it("fails when it is wider than its place, however long it is", () => {
    const root = card([{}]);
    const name = sized(document.createElement("span"), { sw: 1300, cw: 280 });
    name.className = "studio-value-label";
    name.style.maxWidth = "280px";
    root.querySelector(".studio-block").append(name);
    expect(fits(root)).toBe(false);
  });
});

describe("relaxed", () => {
  it("sets every choice that has an Auto to Auto and keeps the values", () => {
    const { look, blocks } = relaxed({ arrange: "row" }, [
      { id: "a", type: "numbers", arrange: "row", values: ["x"] },
      { id: "b", type: "pie", legend: "beside" },
    ]);
    expect(look).toMatchObject({ arrange: "auto", headerAt: "auto" });
    expect(blocks[0]).toMatchObject({ arrange: "auto", columns: "auto", values: ["x"] });
    expect(blocks[1].legend).toBe("auto");
  });
});

describe("shapeOrder", () => {
  it("prefers a row on a short card and a list on a tall one", () => {
    expect(shapeOrder(400, 90)[0]).toBe("row");
    expect(shapeOrder(100, 300)[0]).toBe("list");
  });
});

describe("candidates", () => {
  it("never puts the header beside an empty body (UI review R3)", () => {
    const picks = candidates({ headerAt: "left" }, [], {}, 300, 40);
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.every((pick) => !pick.inline)).toBe(true);
  });
  it("still offers the header beside blocks on a wide card", () => {
    const picks = candidates({}, [{ id: "a", type: "status" }], { a: 1 }, 600, 60);
    expect(picks.some((pick) => pick.inline)).toBe(true);
  });
});

describe("whether everything on a card shows in full", () => {
  const add = (parent, className, sizes, tag = "span") => {
    const node = sized(document.createElement(tag), sizes);
    node.className = className;
    parent.append(node);
    return node;
  };
  const tall = (node, top, bottom) => {
    node.getBoundingClientRect = () => ({ top, bottom, height: bottom - top, left: 0, right: 100 });
    return node;
  };
  afterEach(() => vi.restoreAllMocks());

  it("lets log lines be cut at the bottom while at least two of them show", () => {
    const logs = (ch, sw = 100) => {
      const root = card([{ sh: 500, ch, sw }]);
      const block = root.querySelector(".studio-block");
      block.dataset.clip = "";
      Object.defineProperty(add(block, "studio-log-line"), "offsetHeight", { value: 18 });
      return fits(root);
    };
    expect(logs(36)).toBe(true);
    expect(logs(35)).toBe(false);
    expect(logs(36, 140)).toBe(false);
  });

  it("fails a pie that is wider than the room its total leaves", () => {
    const beside = (sizes) => {
      const root = card([{}]);
      add(root.querySelector(".studio-block"), "studio-chart-parts", sizes, "div");
      return fits(root);
    };
    expect(beside({})).toBe(true);
    expect(beside({ sw: 140 })).toBe(false);
  });

  it("never lets a passing chart note make a card too short, only too narrow", () => {
    const noted = (sizes) => {
      const root = card([sizes]);
      add(root.querySelector(".studio-block"), "studio-chart-note", {}, "p");
      return fits(root);
    };
    expect(noted({ sh: 300, ch: 20 })).toBe(true);
    expect(noted({ sw: 140, cw: 100 })).toBe(false);
  });

  it("fails a header with a part above or below it, which no scroll height shows (UI review R3)", () => {
    const headed = (top, bottom) => {
      const root = card([{}]);
      const head = tall(add(root, "studio-card-head", {}, "header"), 10, 50);
      tall(add(head, "studio-card-identity"), top, bottom);
      return fits(root);
    };
    expect(headed(10, 50)).toBe(true);
    expect(headed(5, 45)).toBe(false);
    expect(headed(15, 55)).toBe(false);
  });

  const named = (sizes, { scale = 1, part = "strong", className = "" } = {}) => {
    const root = card([{}]);
    root.style.setProperty("--s", String(scale));
    const name = add(root, "studio-card-name");
    const node = tall(add(name, className, sizes, part), 0, 20);
    return fits(root);
  };

  it.each([
    ["a broken word", { sw: 120, cw: 100 }],
    ["a line cut off", { sh: 40, ch: 20 }],
  ])("fails a name or note with %s while smaller text can still help it (UI review H2, M5)", (_, sizes) => {
    expect(named({})).toBe(true);
    expect(named(sizes)).toBe(false);
    expect(named(sizes, { part: "small", className: "studio-card-note" })).toBe(false);
    expect(named(sizes, { scale: 0.71 })).toBe(false);
    expect(named(sizes, { scale: 0.7 })).toBe(true);
  });

  it.each([
    ["name", "strong", ""],
    ["description", "small", ""],
    ["note", "small", "studio-card-note"],
  ])(
    "fails a card's %s on a third line while smaller text can still help it, and lets it take more lines once at its smallest",
    (_, part, className) => {
      const lined = (lines, scale) => {
        const root = card([{}]);
        root.style.setProperty("--s", String(scale));
        const node = add(add(root, "studio-card-name"), className, { sh: lines * 13, ch: lines * 13 }, part);
        node.style.lineHeight = "13px";
        return fits(root);
      };
      expect(lined(2, 1)).toBe(true);
      expect(lined(3, 1)).toBe(false);
      expect(lined(3, 0.71)).toBe(false);
      expect(lined(3, 0.7)).toBe(true);
      expect(lined(9, 0.7)).toBe(true);
    },
  );

  it("measures a name's lines to a fraction of a pixel, and by its scroll width where there are no lines (UI review R1)", () => {
    let lines = [];
    vi.spyOn(document, "createRange").mockReturnValue({ selectNodeContents() {}, getClientRects: () => lines });
    lines = [
      { left: 0, right: 80 },
      { left: 0, right: 100.01 },
    ];
    expect(named({})).toBe(true);
    lines = [
      { left: 0, right: 80 },
      { left: 0, right: 100.3 },
    ];
    expect(named({})).toBe(false);
    lines = [{ left: -0.3, right: 80 }];
    expect(named({})).toBe(false);
    lines = [];
    expect(named({})).toBe(true);
    expect(named({ sw: 101, cw: 100 })).toBe(false);
  });

  it.each([
    ["a donut with a number in its middle", "studio-chart-round", true, 60],
    ["a pie", "studio-chart-round", false, 36],
    ["a line, area or bar chart", "studio-chart-svg", false, 28],
  ])("fails %s too small to read beside its text", (_, className, centre, least) => {
    const charted = (height, scale) => {
      const root = card([{}]);
      root.style.setProperty("--s", String(scale));
      const chart = tall(add(root.querySelector(".studio-block"), className), 0, height);
      if (centre) add(chart, "studio-chart-centre");
      return fits(root);
    };
    expect(charted(least, 1)).toBe(true);
    expect(charted(least - 1, 1)).toBe(false);
    expect(charted(least / 2, 0.5)).toBe(true);
    expect(charted(least / 2 - 1, 0.5)).toBe(false);
    expect(charted(least, 1.5)).toBe(true);
  });
});

describe("the percentage inside a donut", () => {
  afterEach(() => vi.restoreAllMocks());
  it.each([
    [48, true],
    [40, false],
  ])("fits a ring of %i px at its smallest size: %s", (ring, fitted) => {
    const root = card([{}]);
    root.style.setProperty("--s", "0.5");
    const block = root.querySelector(".studio-block");
    block.innerHTML =
      '<div class="studio-chart-round" data-tiny=""><div class="studio-chart-hole"><span class="studio-chart-centre">100%</span><span class="studio-chart-name">Queue</span></div></div>';
    block.firstChild.getBoundingClientRect = () => ({
      left: 0,
      right: ring,
      top: 0,
      bottom: ring,
      width: ring,
      height: ring,
    });
    const middle = ring / 2;
    vi.spyOn(document, "createRange").mockReturnValue({
      selectNodeContents: () => {},
      getClientRects: () => [{ left: middle - 14, right: middle + 14, top: middle - 6, bottom: middle + 6 }],
    });
    expect(fits(root)).toBe(fitted);
  });
});

describe("the name inside a donut", () => {
  beforeEach(() => vi.stubGlobal("CSS", { escape: String }));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const INSIDE = { left: 45, right: 95, top: 70, bottom: 83 };
  const NUMBER = { left: 50, right: 90, top: 48, bottom: 66 };
  function donut(legend, { size = 140, line = INSIDE } = {}) {
    const root = card([{}]);
    const block = root.querySelector(".studio-block");
    block.dataset.block = "p";
    block.innerHTML =
      '<div class="studio-chart-round"><div><span class="studio-chart-centre">70%</span><span class="studio-chart-name">Queue</span></div></div>';
    const round = block.firstChild;
    round.getBoundingClientRect = () => ({ left: 0, right: size, top: 0, bottom: size, width: size, height: size });
    const name = sized(round.querySelector(".studio-chart-name"));
    name.getBoundingClientRect = () => ({ left: 0, right: size });
    vi.spyOn(document, "createRange").mockImplementation(() => {
      let part;
      return {
        selectNodeContents: (node) => {
          part = node;
        },
        getClientRects: () => [part === name ? line : NUMBER],
      };
    });
    const { fits: fitted } = fitCard(root, {}, [{ id: "p", type: "pie", legend }], { p: 2 });
    return {
      fitted,
      inside: !round.hasAttribute("data-tiny"),
      under: block.hasAttribute("data-under"),
    };
  }

  it.each(["auto", "beside", "off"])("stays there while all of it is inside the ring (legend %s)", (legend) => {
    expect(donut(legend)).toEqual({ fitted: true, inside: true, under: false });
  });

  it.each([
    ["wider than the hole", { line: { left: 5, right: 135, top: 70, bottom: 83 } }],
    ["taller than the hole", { line: { left: 45, right: 95, top: 70, bottom: 118 } }],
    ["in a donut too small for it", { size: 109 }],
  ])("is left to the legend when it is %s, and goes under the donut where there is no legend", (_, options) => {
    expect(donut("auto", options)).toEqual({ fitted: true, inside: false, under: false });
    expect(donut("beside", options)).toEqual({ fitted: true, inside: false, under: false });
    expect(donut("off", options)).toEqual({ fitted: true, inside: false, under: true });
  });
});

describe("fitting a card", () => {
  beforeEach(() => vi.stubGlobal("CSS", { escape: String }));
  afterEach(() => vi.unstubAllGlobals());

  const blocks = [
    { id: "a", type: "status" },
    { id: "b", type: "status" },
  ];
  const counts = { a: 1, b: 1 };
  const ROW = { arrange: "row" };
  const scaleOf = (root) => Number(root.style.getPropertyValue("--s"));
  const wide = (largest) => {
    const root = card([{}, {}]);
    const body = root.querySelector(".studio-blocks");
    [...body.children].forEach((node, index) => {
      node.dataset.block = blocks[index].id;
    });
    Object.defineProperties(root, {
      clientWidth: { value: 400 },
      clientHeight: { value: 200 },
      scrollWidth: { value: 400 },
      scrollHeight: { get: () => (scaleOf(root) <= largest[body.dataset.dir] ? 200 : 300) },
    });
    return { root, dir: () => body.dataset.dir };
  };

  it("uses a choice exactly, though another way of drawing would allow larger text", () => {
    const { root, dir } = wide({ row: 1, col: 1.6 });
    expect(fitCard(root, ROW, blocks, counts)).toMatchObject({ fits: true, squeezed: false, relaxed: false });
    expect(dir()).toBe("row");
    expect(scaleOf(root)).toBeLessThanOrEqual(1);
  });

  it("takes for Auto the first way that suits the shape at full-size text, else the one with the largest text", () => {
    const both = wide({ row: 1.6, col: 1.6 });
    fitCard(both.root, {}, blocks, counts);
    expect(both.dir()).toBe("row");
    const larger = wide({ row: 1, col: 1.5 });
    fitCard(larger.root, {}, blocks, counts);
    expect(larger.dir()).toBe("col");
  });

  it("never goes under the owner's smallest text while any way of drawing fits at it, and says so when it must", () => {
    const { root, dir } = wide({ row: 0.6, col: 0.95 });
    const result = fitCard(root, {}, blocks, counts);
    expect(result).toMatchObject({ squeezed: false, relaxed: false });
    expect(dir()).toBe("col");
    expect(scaleOf(root)).toBeGreaterThanOrEqual(0.9);
    expect(fitCard(wide({ row: 0.6, col: 0.5 }).root, {}, blocks, counts).squeezed).toBe(true);
  });

  it("keeps words whole while any way of drawing can, and breaks one at the owner's smallest text before going under it", () => {
    const word = (wholeAt) => {
      const { root, dir } = wide({ row: 1.6, col: 1.6 });
      const name = sized(document.createElement("span"), { ch: 26 });
      name.className = "studio-value-label";
      name.style.cssText = "font-size: 10px; line-height: 13px";
      Object.defineProperty(name, "scrollWidth", {
        get: () => (name.style.overflowWrap === "normal" && scaleOf(root) > (wholeAt[dir()] ?? 0) ? 140 : 100),
      });
      root.querySelector(".studio-block").append(name);
      return { root, dir };
    };
    const whole = word({ col: 1.2 });
    expect(fitCard(whole.root, {}, blocks, counts)).toMatchObject({ squeezed: false });
    expect(whole.dir()).toBe("col");
    expect(scaleOf(whole.root)).toBeGreaterThan(1.1);
    const broken = word({});
    expect(fitCard(broken.root, {}, blocks, counts)).toMatchObject({ fits: true, squeezed: false, scale: 0.9 });
    expect(broken.dir()).toBe("row");
  });

  it("a chosen arrangement that splits a word at the smallest size gives way to the automatic one", () => {
    const { root, dir } = wide({ row: 1.6, col: 1.6 });
    const name = sized(document.createElement("span"), { ch: 26 });
    name.className = "studio-value-label";
    name.style.cssText = "font-size: 10px; line-height: 13px";
    Object.defineProperty(name, "scrollWidth", {
      get: () => (name.style.overflowWrap === "normal" && dir() === "row" ? 140 : 100),
    });
    root.querySelector(".studio-block").append(name);
    expect(fitCard(root, ROW, blocks, counts)).toMatchObject({ fits: true, relaxed: true });
    expect(dir()).toBe("col");
    const kept = wide({ row: 1.6, col: 1.6 });
    expect(fitCard(kept.root, ROW, blocks, counts)).toMatchObject({ fits: true, relaxed: false });
    expect(kept.dir()).toBe("row");
  });

  it("draws value names smaller, down to 10 px and under the owner's smallest text, before it breaks a word in one", () => {
    const named = (wordAt) => {
      const { root, dir } = wide({ row: 1.6, col: 1.6 });
      const name = sized(document.createElement("span"), { ch: 26 });
      name.className = "studio-value-label";
      const size = () => Math.max(10, 11.5 * scaleOf(root));
      Object.defineProperty(name, "scrollWidth", {
        get: () => (name.style.overflowWrap === "normal" && size() > wordAt ? 140 : 100),
      });
      root.querySelector(".studio-block").append(name);
      const real = window.getComputedStyle;
      vi.spyOn(window, "getComputedStyle").mockImplementation((node) =>
        node === name ? { fontSize: `${size()}px`, lineHeight: "13px" } : real(node),
      );
      const result = fitCard(root, {}, blocks, counts);
      vi.mocked(window.getComputedStyle).mockRestore();
      return { result, size: size(), dir: dir() };
    };
    const smaller = named(10.2);
    expect(smaller.result).toMatchObject({ fits: true, squeezed: false });
    expect(smaller.result.scale).toBeLessThan(0.9);
    expect(smaller.size).toBeLessThanOrEqual(10.2);
    const smallest = named(9);
    expect(smallest.result).toMatchObject({ fits: true, squeezed: false, scale: 0.9 });
    expect(smallest.size).toBeCloseTo(10.35);
  });

  it("tries a way of drawing with attributes and styles only, never by drawing the card again", () => {
    const { root } = wide({ row: 0.5, col: 0.5 });
    const seen = new MutationObserver(() => {});
    seen.observe(root, { attributes: true, childList: true, characterData: true, subtree: true });
    fitCard(root, {}, blocks, counts);
    const records = seen.takeRecords();
    seen.disconnect();
    expect(records.length).toBeGreaterThan(0);
    expect(records.filter((record) => record.type !== "attributes")).toEqual([]);
    for (const { attributeName } of records) expect(attributeName).toMatch(/^(style|data-[a-z]+)$/);
  });

  it("changes from the first way that suits the shape only for clearly larger text (UI review M3)", () => {
    const pick = (largest) => layout(wide(largest).root, {}, blocks, counts, 400, 200);
    expect(pick({ row: 1, col: 1.005 }).dir).toBe("row");
    expect(pick({ row: 1, col: 1.1 }).dir).toBe("col");
  });

  it("gives up smaller text first and the owner's choices last, and leaves what it picked on the card", () => {
    const smaller = wide({ row: 0.6, col: 1.6 });
    expect(fitCard(smaller.root, ROW, blocks, counts)).toMatchObject({ fits: true, squeezed: true, relaxed: false });
    expect(smaller.dir()).toBe("row");
    expect(scaleOf(smaller.root)).toBeLessThanOrEqual(0.6);
    const other = wide({ row: 0, col: 1 });
    const result = fitCard(other.root, ROW, blocks, counts);
    expect(result).toMatchObject({ fits: true, squeezed: false, relaxed: true, pick: { dir: "col" } });
    expect(other.dir()).toBe("col");
    expect(scaleOf(other.root)).toBe(result.scale);
  });

  it("draws Auto's first way at the smallest text of all when nothing fits", () => {
    const { root, dir } = wide({ row: 0, col: 0 });
    expect(fitCard(root, { arrange: "col" }, blocks, counts)).toMatchObject({
      fits: false,
      squeezed: true,
      relaxed: true,
      scale: LAST_RESORT,
      pick: { dir: "row" },
    });
    expect(dir()).toBe("row");
    expect(scaleOf(root)).toBe(LAST_RESORT);
  });

  it("draws text a hair under the largest that fits, but not under the owner's smallest", () => {
    const { root } = wide({ row: 1.2, col: 0 });
    const result = fitCard(root, {}, blocks, counts);
    expect(result.pick.scale - result.scale).toBeCloseTo(0.02);
    expect(scaleOf(root)).toBe(result.scale);
    expect(fitCard(wide({ row: 0.9, col: 0 }).root, {}, blocks, counts).scale).toBe(0.9);
  });

  it.each([
    [109, true],
    [110, false],
  ])("marks a donut %i px tall as too small for the name in its middle: %s", (height, tiny) => {
    const { root } = wide({ row: 1.6, col: 1.6 });
    const chart = document.createElement("div");
    chart.className = "studio-chart-round";
    chart.toggleAttribute("data-tiny", !tiny);
    chart.getBoundingClientRect = () => ({ height });
    root.querySelector(".studio-block").append(chart);
    fitCard(root, {}, blocks, counts);
    expect(chart.hasAttribute("data-tiny")).toBe(tiny);
  });
});
