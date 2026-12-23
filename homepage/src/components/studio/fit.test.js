// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { candidates, fitCard, fits, LAST_RESORT, layout, relaxed, shapeOrder, standsUp } from "./fit.mjs";

// jsdom has no layout: give each element the sizes a browser would measure.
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
  it("passes a card whose blocks are only too wide", () => {
    expect(standsUp(card([{ sw: 140, cw: 74 }]))).toBe(true);
  });
  it("fails a card with a block cut off at the bottom", () => {
    expect(standsUp(card([{}, { sh: 29, ch: 21 }]))).toBe(false);
  });
});

describe("fits", () => {
  const labelled = (clientWidth, className = "studio-value-label", scrollWidth = 1300) => {
    const root = card([{}]);
    const label = sized(document.createElement("span"), { sw: scrollWidth, cw: clientWidth });
    label.className = className;
    label.style.maxWidth = "280px";
    const item = document.createElement("li");
    const legend = document.createElement("ul");
    legend.className = "studio-chart-legend";
    item.append(label);
    legend.append(item);
    root.querySelector(".studio-block").append(legend);
    return fits(root);
  };
  it.each(["studio-value-label", "studio-bar-label", "studio-chart-name"])(
    "accepts a very long label cut at its own widest (%s)",
    (className) => {
      expect(labelled(280, className)).toBe(true);
    },
  );
  it("fails a label squeezed below that", () => {
    expect(labelled(120)).toBe(false);
  });
  it.each(["studio-bar-label", "studio-chart-name"])(
    "lets a very long name give way to its bar or number, to a third of that (%s)",
    (className) => {
      expect(labelled(120, className)).toBe(true);
      expect(labelled(80, className)).toBe(false);
      // One that would show in full at its widest is never cut.
      expect(labelled(120, className, 200)).toBe(false);
    },
  );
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
