// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useBlockFit } from "./card-fit";
import { cardFits } from "./card-look";
import { fitCard } from "./fit.mjs";

vi.mock("./fit.mjs", async (original) => {
  const actual = await original();
  return { ...actual, fitCard: vi.fn(actual.fitCard) };
});

const NONE = [];
const BLOCKS = [
  { id: "a", type: "status" },
  { id: "b", type: "status" },
];
const LOOK = {};
const ROW = { arrange: "row", blocks: BLOCKS };

let height;
let content;
let frames;
let fontsReady;
const panelHeight = (panel) => Number.parseFloat(panel.style.height) || height;
const measured = {
  offsetWidth: () => 200,
  clientWidth: () => 200,
  offsetHeight: (node) => panelHeight(node.closest(".studio-panel")),
  clientHeight: (node) => panelHeight(node.closest(".studio-panel")),
  scrollWidth: (node) => (node.matches(".studio-card") ? Math.max(200, needs(node).width ?? 0) : 200),
  scrollHeight: (node) =>
    node.matches(".studio-card") ? needs(node).height : panelHeight(node.closest(".studio-panel")),
};
const needs = (node) =>
  content(Number(node.style.getPropertyValue("--s")) || 1, node.querySelector(".studio-blocks")?.dataset.dir);

beforeEach(() => {
  height = 100;
  frames = [];
  for (const [key, read] of Object.entries(measured))
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get() {
        return read(this);
      },
    });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: {
      ready: new Promise((resolve) => {
        fontsReady = resolve;
      }),
    },
  });
  vi.stubGlobal("CSS", { escape: String });
  vi.stubGlobal("requestAnimationFrame", (run) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  fitCard.mockClear();
});
afterEach(() => {
  for (const key of Object.keys(measured)) delete HTMLElement.prototype[key];
  delete document.fonts;
  cardFits.clear();
  vi.unstubAllGlobals();
});

function Card({ card, blocks = NONE, children }) {
  const { ref, context } = useBlockFit(card);
  const { report } = context;
  useLayoutEffect(() => {
    report(blocks.map((block) => [block.id, 1]));
  }, [report, blocks]);
  return (
    <div className="studio-panel">
      <div ref={ref} className="studio-card">
        <p>{children}</p>
        {blocks.length > 0 && (
          <div className="studio-blocks">
            {blocks.map((block) => (
              <div key={block.id} className="studio-block" data-block={block.id} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
const show = (card = {}, props = {}) =>
  render(
    <Card card={{ id: "w", look: LOOK, ...card }} {...props}>
      Text
    </Card>,
  );
const need = () => cardFits.get("w").need;

describe("how tall a card needs to be", () => {
  it("is nothing more when the height it was given is enough, and its own height is put back after measuring", () => {
    content = (scale) => ({ height: 105 * scale });
    show({ baseHeight: 100 });
    expect(need()).toBe(0);
    content = (scale) => ({ height: 300 * scale });
    const { container } = show({ baseHeight: 100 });
    expect(need()).toBeGreaterThan(100);
    expect(container.querySelector(".studio-panel").style.height).toBe("");
  });

  it("is the height the card is first drawn for, so its text is never shown at the smallest size before it grows", () => {
    content = (scale) => ({ height: 300 * scale });
    const { container, unmount } = show({ baseHeight: 100 });
    expect(cardFits.get("w")).toMatchObject({ fits: true, squeezed: false });
    expect(cardFits.get("w").scale).toBeGreaterThanOrEqual(0.9);
    expect(container.querySelector(".studio-panel").style.height).toBe("");
    unmount();
    show({ baseHeight: 100, editing: true }).unmount();
    expect(cardFits.get("w")).toMatchObject({ fits: true, squeezed: false });
    show({ baseHeight: 100, editing: true, resizing: true });
    expect(cardFits.get("w").squeezed).toBe(true);
  });

  it("counts for a plain tile with no blocks, whose name and why it is down must show (UI review H1)", () => {
    content = () => ({ height: 140 });
    const { container } = show({ baseHeight: 100 });
    expect(container.querySelector(".studio-block")).toBeNull();
    expect(need()).toBeGreaterThanOrEqual(139);
  });

  it("is to the pixel, not rounded up to a whole row", () => {
    content = () => ({ height: 187 });
    show({ baseHeight: 100 });
    expect(Math.abs(need() - 187)).toBeLessThanOrEqual(1);
  });

  it("comes from the owner's smallest text, then smaller text, and only then from Auto for every choice", () => {
    const row = (width) => (scale, dir) =>
      dir === "row" ? { width: width * scale, height: 400 * scale } : { height: 500 * scale };
    const needed = (width) => {
      content = row(width);
      const { unmount } = show({ baseHeight: 100, look: ROW }, { blocks: BLOCKS });
      unmount();
      return need();
    };
    expect(needed(100)).toBeCloseTo(400 * 0.9, -1);
    expect(needed(300)).toBeCloseTo(400 * 0.65, -1);
    expect(needed(3000)).toBeCloseTo(500 * 0.9, -1);
  });

  it("is at least what Auto at the smallest text needs when the card is too narrow for anything to fit", () => {
    content = (scale) => ({ width: 3000 * scale, height: 500 * scale });
    show({ baseHeight: 100 });
    expect(need()).toBeCloseTo(500 * 0.4, -1);
  });

  it("is as much as very long names take, however many times its own height that is", () => {
    content = () => ({ height: 2300 });
    show({ baseHeight: 100 });
    expect(Math.abs(need() - 2300)).toBeLessThanOrEqual(1);
  });

  it("is nothing more when only the width makes the text smaller and all shows at that size (UI review R2)", () => {
    content = (scale) => ({ width: 300 * scale, height: 140 * scale });
    show({ baseHeight: 100 });
    expect(need()).toBe(0);
    expect(cardFits.get("w").squeezed).toBe(true);
  });

  it("is measured at the height the card was laid out at, never at the height it has grown to", () => {
    height = 400;
    content = (scale) => ({ height: 200 * scale });
    show({ baseHeight: 100 });
    expect(need()).toBeCloseTo(180, -1);
    show();
    expect(need()).toBe(0);
  });
});

describe("when a card is fitted again", () => {
  const change = (update) =>
    act(async () => {
      update();
      await Promise.resolve();
    });
  const frame = () => act(async () => frames.splice(0).forEach((run) => run()));

  it("keeps a clean fit when a value's text changes, until the card no longer fits (UI review L5)", async () => {
    content = (scale) => ({ height: 50 * scale });
    const { container } = show();
    const text = container.querySelector("p").firstChild;
    fitCard.mockClear();
    await change(() => (text.data = "12"));
    await frame();
    expect(fitCard).not.toHaveBeenCalled();
    content = (scale) => ({ height: 90 * scale });
    await change(() => (text.data = "a much longer value"));
    await frame();
    expect(fitCard).toHaveBeenCalledTimes(1);
    expect(cardFits.get("w").fits).toBe(true);
  });

  const nameThatSplits = (container, from) => {
    const name = document.createElement("span");
    name.className = "studio-value-label";
    name.style.cssText = "font-size: 12px; line-height: 20px";
    const card = container.querySelector(".studio-card");
    const splits = () => Number(card.style.getPropertyValue("--s")) > from;
    for (const [key, get] of Object.entries({
      clientHeight: () => 40,
      clientWidth: () => 100,
      scrollWidth: () => (splits() && name.style.overflowWrap === "normal" ? 150 : 100),
    }))
      Object.defineProperty(name, key, { get });
    container.querySelector("p").append(name);
    return name;
  };

  it("fits again when a name that arrived after a clean fit is split inside a word, though nothing overflows", async () => {
    content = (scale) => ({ height: 50 * scale });
    const { container } = show();
    expect(cardFits.get("w").scale).toBeGreaterThan(1);
    fitCard.mockClear();
    await change(() => nameThatSplits(container, 1).append("Checks"));
    await frame();
    expect(fitCard).toHaveBeenCalledTimes(1);
    expect(cardFits.get("w").scale).toBeLessThanOrEqual(1);
    await change(() => (container.querySelector("p").firstChild.data = "12"));
    await frame();
    expect(fitCard).toHaveBeenCalledTimes(1);
  });

  it("fits once, not at every new value, when no size keeps a name's word whole", async () => {
    content = (scale) => ({ height: 50 * scale });
    const { container } = show();
    const value = container.querySelector("p").firstChild;
    await change(() => {
      value.data = "12";
      nameThatSplits(container, 0).append("Checks");
    });
    await frame();
    fitCard.mockClear();
    for (const next of ["13", "47", "99"]) {
      await change(() => (value.data = next));
      await frame();
    }
    expect(fitCard).not.toHaveBeenCalled();
    await change(() => (value.data = "100"));
    await frame();
    expect(fitCard).toHaveBeenCalledTimes(1);
  });

  it("fits new text once a frame, however many values change in it", async () => {
    content = (scale) => ({ height: 200 * scale });
    const { container } = show();
    const line = container.querySelector("p");
    fitCard.mockClear();
    await change(() => (line.firstChild.data = "1"));
    await change(() => (line.firstChild.data = "2"));
    expect(frames).toHaveLength(1);
    await frame();
    expect(fitCard).toHaveBeenCalledTimes(1);
    await change(() => line.append("3"));
    await frame();
    expect(fitCard).toHaveBeenCalledTimes(2);
  });

  it.each(["data-rule", "data-highlight-level"])(
    "fits again when a value gets a plate or loses it, though no text changes (%s)",
    async (level) => {
      content = (scale) => ({ height: 50 * scale });
      const { container } = show();
      const value = container.querySelector("p");
      fitCard.mockClear();
      content = (scale) => ({ height: 90 * scale });
      await change(() => value.setAttribute(level, "warn"));
      await frame();
      expect(fitCard).toHaveBeenCalledTimes(1);
      expect(cardFits.get("w").fits).toBe(true);
    },
  );

  it("fits again once the web font has loaded", async () => {
    content = (scale) => ({ height: 50 * scale });
    show();
    fitCard.mockClear();
    content = (scale) => ({ height: 90 * scale });
    await act(async () => fontsReady());
    expect(fitCard).toHaveBeenCalledTimes(1);
  });
});

describe("a card whose content stands at no height that is tried", () => {
  it("asks for the tallest height tried, not for nothing more", () => {
    content = () => ({ height: 10_000_000 });
    show({ baseHeight: 100 });
    expect(need()).toBe(100 * 6 * 2 ** 10);
  });
});
