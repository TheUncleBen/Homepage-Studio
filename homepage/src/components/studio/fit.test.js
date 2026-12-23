// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { candidates, fits, relaxed, shapeOrder, standsUp } from "./fit.mjs";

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
