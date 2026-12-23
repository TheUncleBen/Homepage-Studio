// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { applyChanges, BulkLookEditor, BulkSizeEditor } from "./bulk-bar";
import { EditorDraftContext } from "./draft-guard";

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

describe("values that leave a widget with none of its own", () => {
  it("drops the whole look or behaviour instead of failing", () => {
    const inherited = { look: { edge: "line" }, behaviour: { errors: "link" } };
    const panels = [{ id: "a", look: { edge: "shadow" }, behaviour: { errors: "hide" } }, { id: "b" }];
    expect(applyChanges(panels, { look: { edge: "line" }, behaviour: { errors: "link" } }, inherited)).toEqual([
      { id: "a" },
      { id: "b" },
    ]);
  });
});

describe("closing the look for several widgets", () => {
  it("reports unsaved choices, so the dialog asks before it closes", () => {
    const report = vi.fn();
    const panel = (id) => ({ id, kind: "informationWidget" });
    render(
      <EditorDraftContext.Provider value={report}>
        <BulkLookEditor panels={[panel("a"), panel("b")]} onApply={vi.fn()} onCancel={vi.fn()} />
      </EditorDraftContext.Provider>,
    );
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Edge" })).getByRole("radio", { name: "Shadow" }));
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
  });
});

const enter = (field) => {
  if (!fireEvent.keyDown(field, { key: "Enter" })) return;
  const button = field.form?.querySelector('button:not([type="button"])');
  if (button && !button.disabled) fireEvent.click(button);
};

describe("the size of several widgets", () => {
  it("applies on Enter in a field, and not while nothing changed", () => {
    const onApply = vi.fn();
    const units = ["a", "b"].map((id) => ({ id, rect: { x: 0, y: 0, w: 4, h: 3 } }));
    render(<BulkSizeEditor units={units} onApply={onApply} onCancel={vi.fn()} />);
    const width = screen.getByLabelText("Width");
    enter(width);
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(width, { target: { value: "6" } });
    enter(width);
    expect(onApply).toHaveBeenCalledWith({ w: 6, h: 3 });
  });

  it("reports a typed size, also one that can't be applied, so the dialog asks before it closes", () => {
    const report = vi.fn();
    const units = ["a", "b"].map((id) => ({ id, rect: { x: 0, y: 0, w: 4, h: 3 } }));
    render(
      <EditorDraftContext.Provider value={report}>
        <BulkSizeEditor units={units} onApply={vi.fn()} onCancel={vi.fn()} />
      </EditorDraftContext.Provider>,
    );
    const width = screen.getByLabelText("Width");
    for (const [value, dirty] of [
      ["6", true],
      ["99", true],
      ["", true],
      ["4", false],
    ]) {
      fireEvent.change(width, { target: { value } });
      expect(report, value).toHaveBeenLastCalledWith({ dirty, pending: false });
    }
  });
});
