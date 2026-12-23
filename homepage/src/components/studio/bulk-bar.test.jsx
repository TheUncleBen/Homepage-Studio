// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { applyChanges, BulkLookEditor } from "./bulk-bar";

vi.mock("./native-panel", () => ({ default: () => null }));
vi.mock("components/resolvedicon", () => ({ default: () => null }));

describe("look for several widgets", () => {
  it("doesn't apply while the card colour can't be read", () => {
    const onApply = vi.fn();
    const panel = (id) => ({ id, kind: "serviceWidget", look: { fill: "tint", colour: "#3fb27f" } });
    render(<BulkLookEditor panels={[panel("a"), panel("b")]} onApply={onApply} onCancel={vi.fn()} />);
    const text = screen.getByRole("textbox", { name: "Card colour" });
    const apply = screen.getByRole("button", { name: "Apply to 2 widgets" });
    fireEvent.change(text, { target: { value: "#22aa55" } });
    fireEvent.change(text, { target: { value: "#22aa5" } });
    fireEvent.click(apply);
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(text, { target: { value: "#22aa66" } });
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].look).toEqual({ colour: "#22aa66" });
  });

  it("Enter in the saved looks search doesn't apply", () => {
    const panel = (id) => ({ id, kind: "serviceWidget" });
    const savedLooks = ["Day", "Night", "Quiet", "Loud", "Flat"].map((name, index) => ({
      id: name,
      name,
      look: { edge: "both", corners: index % 2 ? "round" : "square" },
    }));
    render(
      <BulkLookEditor panels={[panel("a"), panel("b")]} savedLooks={savedLooks} onApply={vi.fn()} onCancel={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "None picked" }));
    // The browser sends a form on Enter unless the key is answered.
    expect(fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search saved looks" }), { key: "Enter" })).toBe(
      false,
    );
  });
});

describe("applying one change to several widgets", () => {
  it("removes a value equal to the dashboard's default from each widget instead of storing it", () => {
    const inherited = { look: { edge: "line", corners: "default" }, behaviour: { errors: "show", target: "new" } };
    const panels = [
      { id: "a", look: { edge: "shadow", corners: "round" }, behaviour: { errors: "hide", target: "same" } },
      { id: "b", look: { corners: "square" }, behaviour: { target: "none" } },
    ];
    expect(applyChanges(panels, { look: { edge: "line" }, behaviour: { errors: "show" } }, inherited)).toEqual([
      { id: "a", look: { corners: "round" }, behaviour: { target: "same" } },
      { id: "b", look: { corners: "square" }, behaviour: { target: "none" } },
    ]);
  });
});
