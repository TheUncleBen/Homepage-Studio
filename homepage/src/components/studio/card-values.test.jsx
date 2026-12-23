// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { useEffect, useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vitest";

import CardError from "./card-error";
import { CardFitContext } from "./card-look";
import CardValues, { blockFields } from "./card-values";
import { readLook } from "./look.mjs";

import Block from "components/services/widget/block";

vi.mock("next-i18next/pages", () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock("components/services/widget/block", () => ({
  default: ({ label, value }) => (
    <span>
      {label} {value}
    </span>
  ),
}));

describe("card values", () => {
  it("shows a widget's own content as it is, never folded away", () => {
    const { container } = render(
      <div className="studio-native-content">
        <CardValues
          card={{ id: "embed" }}
          items={[<iframe key="page" title="Embedded page" src="about:blank" />, <p key="note">Own content</p>]}
        />
      </div>,
    );
    expect(screen.getByTitle("Embedded page")).toBeTruthy();
    expect(screen.getByText("Own content")).toBeTruthy();
    expect(container.querySelector(".studio-values")).toBeNull();
    expect(container.querySelector("[hidden]")).toBeNull();
  });

  it("draws the default blocks: the first value large and the rest below, nothing folded", () => {
    const { container } = render(
      <div className="studio-native-content">
        <CardValues
          card={{ id: "values" }}
          items={[
            <Block key="a" label="First" value="1" />,
            <Block key="b" label="Second" value="2" />,
            <Block key="c" label="Third" value="3" />,
          ]}
        />
      </div>,
    );
    const blocks = [...container.querySelectorAll(".studio-block")];
    expect(blocks.map((block) => block.dataset.type)).toEqual(["big", "numbers"]);
    expect(blocks[0].textContent).toContain("First");
    expect(blocks[1].textContent).toContain("Second");
    expect(blocks[1].textContent).toContain("Third");
    expect(container.textContent).not.toMatch(/\+\d/);
  });

  const mixed = [
    { id: "q", type: "quiet", values: ["b", "a"] },
    { id: "n", type: "numbers", values: ["a"] },
    { id: "e", type: "big", values: ["gone"] },
  ];
  const items = [<Block key="a" field="a" label="A" value="1" />, <Block key="b" field="b" label="B" value="2" />];
  it("shows a value in every block that picks it, and, while editing, a note in a chosen block with none", () => {
    const { container } = render(
      <CardValues card={{ id: "mixed", editing: true, look: { blocks: mixed }, blocks: mixed }} items={items} />,
    );
    const [quiet, numbers, empty] = container.querySelectorAll(".studio-block");
    expect(quiet.textContent).toBe("B 2A 1");
    expect(numbers.textContent).toBe("A 1");
    expect(empty.textContent).toBe("Pick a value for this Big number");
  });
  it("leaves a block with no values out on the live dashboard and in a default look", () => {
    const live = render(<CardValues card={{ id: "live", look: { blocks: mixed }, blocks: mixed }} items={items} />);
    expect(live.container.querySelectorAll(".studio-block")).toHaveLength(2);
    expect(live.container.textContent).not.toMatch(/Pick/);
    const one = render(
      <CardValues card={{ id: "one", editing: true }} items={[<Block key="a" field="a" label="A" value="1" />]} />,
    );
    expect([...one.container.querySelectorAll(".studio-block")].map((block) => block.dataset.type)).toEqual(["big"]);
  });
});

describe("bars", () => {
  it("shows each label in full, with no tooltip repeating it", () => {
    const { container } = render(
      <CardValues
        card={{
          id: "bars",
          look: { blocks: [{ id: "b", type: "bars", values: ["a"] }] },
          blocks: [{ id: "b", type: "bars", values: ["a"] }],
          history: { fields: [{ field: "a", label: "A long label" }], points: [], latest: { at: 1, values: { a: 5 } } },
        }}
        items={[<Block key="a" field="a" label="A long label" value="5" />]}
      />,
    );
    const label = container.querySelector(".studio-bar-label");
    expect(label.textContent).toBe("A long label");
    expect(label.hasAttribute("title")).toBe(false);
  });
});

describe("labels with any normal character", () => {
  const labels = ["Disk I/O", "<b>1 > 0</b>", '"q" \\ `c`', `Long ${"name ".repeat(30)}end`];
  it("draws the block that picks such a value and matches it to its history", () => {
    for (const label of labels) {
      const look = readLook({
        blocks: [
          { id: "n", type: "numbers", values: [label] },
          { id: "b", type: "bars", values: [label] },
        ],
        values: [{ field: label, colour: "#aa0000" }],
      });
      const { container, unmount } = render(
        <CardValues
          card={{
            id: "labels",
            look,
            ...look,
            history: { fields: [{ field: label, label }], points: [], latest: { at: 1, values: { [label]: 5 } } },
          }}
          items={[<Block key="a" label={label} value="5" />, <Block key="o" label="Other" value="6" />]}
        />,
      );
      expect([...container.querySelectorAll(".studio-block")].map((block) => block.dataset.type)).toEqual([
        "numbers",
        "bars",
      ]);
      const [numbers, bars] = container.querySelectorAll(".studio-block");
      expect(numbers.textContent).toBe(`${label} 5`);
      expect(container.querySelector(".studio-bar-label")?.textContent).toBe(label);
      expect(bars.querySelector(".studio-bar-track i").style.background).toBe("rgb(170, 0, 0)");
      expect(container.querySelector("b")).toBeNull();
      unmount();
    }
  });
});

describe("which values each block shows", () => {
  const keys = ["a", "b", "c", "d"];
  it("gives Numbers and Quiet with none picked the values no other block shows", () => {
    const fields = blockFields(
      [
        { id: "1", type: "big", first: true },
        { id: "2", type: "pie", values: ["c"] },
        { id: "3", type: "numbers" },
      ],
      keys,
      ["c"],
    );
    expect(fields).toEqual({ 1: ["a"], 2: ["c"], 3: ["b", "c", "d"] });
  });
  it("keeps a block's own order and drops values the widget no longer has", () => {
    expect(blockFields([{ id: "1", type: "numbers", values: ["d", "x", "a"] }], keys)).toEqual({ 1: ["d", "a"] });
  });
  it("draws every collected number on a chart with none picked, and one on a gauge", () => {
    expect(
      blockFields(
        [
          { id: "1", type: "chart" },
          { id: "2", type: "gauge" },
          { id: "3", type: "status" },
        ],
        keys,
        ["b", "c"],
      ),
    ).toEqual({ 1: ["b", "c"], 2: ["b"], 3: [] });
  });
});

describe("a card's values as they arrive and fail", () => {
  it("says which blocks it drew before the browser paints them", () => {
    const steps = [];
    const report = (drawn) => steps.push(drawn);
    function Paint() {
      useLayoutEffect(() => {
        steps.push("drawn");
      }, []);
      useEffect(() => {
        steps.push("painted");
      }, []);
      return null;
    }
    render(
      <CardFitContext.Provider value={{ report }}>
        <Paint />
        <CardValues card={{ id: "fit" }} items={[<Block key="a" field="a" label="A" value="1" />]} />
      </CardFitContext.Provider>,
    );
    expect(steps).toEqual(["drawn", [[expect.any(String), 1]], "painted"]);
  });

  it("keeps the last values it showed, greyed, when it fails with errors hidden", () => {
    const card = { id: "last-values", errors: "hide" };
    const failed = <CardError card={card} service={{ name: "NAS" }} error={{ message: "HTTP 503" }} />;
    const { container, rerender } = render(failed);
    expect(container).toHaveTextContent("Not available right now");
    rerender(<CardValues card={card} items={[<Block key="a" field="a" label="Free" value="7 TB" />]} />);
    rerender(failed);
    expect(container.querySelector(".studio-card-stale")).toHaveTextContent("Free 7 TB");
    expect(container).not.toHaveTextContent("Not available right now");
  });
});
