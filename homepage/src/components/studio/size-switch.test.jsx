// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SizePreview } from "./size-switch";

const view = {
  version: 3,
  columns: 24,
  panels: [
    { id: "wide", title: "A widget with a long name", kind: "informationWidget", rect: { x: 0, y: 0, w: 24, h: 6 } },
    { id: "small", title: "Clock", kind: "informationWidget", rect: { x: 0, y: 6, w: 4, h: 4 } },
  ],
  stacks: [{ id: "stack", panelIds: [], rect: { x: 4, y: 6, w: 20, h: 4 } }],
};

describe("size previews", () => {
  it.each(["desktop", "tablet", "phone"])(
    "show no name in any unit of the %s preview, and the button keeps its own",
    (size) => {
      const { container } = render(<SizePreview view={view} size={size} onChoose={() => {}} />);
      const units = [...container.querySelectorAll(".studio-size-preview-unit")];
      expect(units.length).toBeGreaterThan(0);
      for (const unit of units) expect(unit.textContent).toBe("");
      expect(screen.getByRole("button", { name: `Show the ${size} layout` })).toBeInTheDocument();
    },
  );
});
