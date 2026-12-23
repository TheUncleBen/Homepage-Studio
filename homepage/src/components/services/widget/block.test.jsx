// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import Block from "./block";
import { BlockHighlightContext } from "./highlight-context";

import { ValueSlotContext } from "components/studio/card-look";
import { renderWithProviders } from "test-utils/render-with-providers";

describe("components/services/widget/block", () => {
  it("renders a placeholder when value is undefined", () => {
    const { container } = renderWithProviders(<Block label="some.label" />, { settings: {} });

    expect(container.textContent).toContain("-");
    expect(container.textContent).toContain("some.label");
  });

  it("sets highlight metadata when a rule matches", () => {
    const highlightConfig = {
      levels: { danger: "danger-class" },
      fields: {
        foo: {
          numeric: { when: "gt", value: 10, level: "danger" },
        },
      },
    };

    const { container } = renderWithProviders(
      <BlockHighlightContext.Provider value={highlightConfig}>
        <Block label="foo.label" field="foo" value="11" />
      </BlockHighlightContext.Provider>,
      { settings: {} },
    );

    const el = container.querySelector(".service-block");
    expect(el).not.toBeNull();
    expect(el.getAttribute("data-highlight-level")).toBe("danger");
    expect(el.className).toContain("danger-class");
  });

  it("shows a card's label in full, with no tooltip repeating it", () => {
    const { container } = renderWithProviders(
      <ValueSlotContext.Provider value={{ slot: "row" }}>
        <Block label="A label too long for its card" value="1" />
      </ValueSlotContext.Provider>,
      { settings: {} },
    );
    const label = container.querySelector(".studio-value-label");
    expect(label.textContent).toBe("A label too long for its card");
    expect(label.hasAttribute("title")).toBe(false);
  });

  it("uses the standard block styles by default", () => {
    const { container } = renderWithProviders(<Block label="some.label" value="1" />, { settings: {} });

    expect(container.querySelector(".service-block-value").className).toContain("font-thin");
    expect(container.querySelector(".service-block-label").className).toContain("font-bold");
  });

  it("applies refined block styles when blockStyle is set", () => {
    const { container } = renderWithProviders(<Block label="some.label" value="1" />, {
      settings: { blockStyle: "refined" },
    });

    const value = container.querySelector(".service-block-value");
    expect(value.className).toContain("tabular-nums");
    expect(value.className).not.toContain("font-thin");
    expect(container.querySelector(".service-block-label").className).toContain("tracking-wider");
  });

  it("prefers highlightValue over the rendered value for numeric highlighting", () => {
    const highlightConfig = {
      levels: { warn: "warn-class" },
      fields: {
        foo: {
          numeric: { when: "gt", value: 5, level: "warn" },
        },
      },
    };

    const { container } = renderWithProviders(
      <BlockHighlightContext.Provider value={highlightConfig}>
        <Block label="foo.label" field="foo" value="5.791 ms" highlightValue={5.791} />
      </BlockHighlightContext.Provider>,
      { settings: {} },
    );

    const el = container.querySelector(".service-block");
    expect(el).not.toBeNull();
    expect(el.getAttribute("data-highlight-level")).toBe("warn");
    expect(el.className).toContain("warn-class");
  });

  it.each([null, NaN, "NaN%", "NaN / 3"])("shows a dash in a card for the unknown value %s", (value) => {
    const { container } = renderWithProviders(
      <ValueSlotContext.Provider value={{ slot: "row" }}>
        <Block label="some.label" value={value} />
      </ValueSlotContext.Provider>,
      { settings: {} },
    );
    expect(container.querySelector(".studio-value-number").textContent).toBe("-");
    expect(container.innerHTML).not.toContain("NaN");
  });

  it.each([
    ["7", "2"],
    ["1234567", "7"],
  ])("tells the stylesheet how long the Big number %s is, counting at least two characters", (value, length) => {
    const { container } = renderWithProviders(
      <ValueSlotContext.Provider value={{ slot: "big" }}>
        <Block label="some.label" value={value} />
      </ValueSlotContext.Provider>,
      { settings: {} },
    );
    expect(container.querySelector(".studio-value").style.getPropertyValue("--n")).toBe(length);
  });
});
