import { describe, expect, it } from "vitest";

import { editorDraftChanged } from "./draft-guard";

describe("whether an editor's draft has changed", () => {
  it("keeps a draft that can't be written as JSON guarded instead of failing", () => {
    const cyclic = { name: "Draft" };
    cyclic.self = cyclic;
    expect(editorDraftChanged({ name: "Draft" }, cyclic)).toBe(true);
    expect(editorDraftChanged({ name: "Draft" }, { name: "Draft" })).toBe(false);
  });
});
