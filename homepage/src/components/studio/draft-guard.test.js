// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { editorDraftChanged, EditorDraftContext, useEditorDraft } from "./draft-guard";

describe("whether an editor's draft has changed", () => {
  it("keeps a draft that can't be written as JSON guarded instead of failing", () => {
    const cyclic = { name: "Draft" };
    cyclic.self = cyclic;
    expect(editorDraftChanged({ name: "Draft" }, cyclic)).toBe(true);
    expect(editorDraftChanged({ name: "Draft" }, { name: "Draft" })).toBe(false);
  });
});

describe("several forms in one dialog", () => {
  function Form({ dirty, discard }) {
    useEditorDraft(dirty, false, discard);
    return null;
  }
  const tree = (report, ...forms) =>
    createElement(
      EditorDraftContext.Provider,
      { value: report },
      forms.map((props, key) => createElement(Form, { ...props, key })),
    );

  it("ask while any of them holds something unsaved, and stop once it is gone", () => {
    const report = vi.fn();
    const { rerender } = render(tree(report, { dirty: true }, { dirty: false }));
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    rerender(tree(report, { dirty: false }, { dirty: true }));
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    rerender(tree(report, { dirty: false }));
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
  });
});
