// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BackgroundAdjust } from "./background-picker";

const tokens = {
  mode: "dark",
  surface: "#1a1b1d",
  bg: "#121314",
  accent: "#b299be",
  muted: "#a3a6aa",
  "line-strong": "#6e7175",
};
const pattern = { source: "builtin", id: "dots" };
const scene = { source: "builtin", id: "coast" };

describe("how a background sits in its card", () => {
  it.each([
    ["Tile on a pattern", pattern, { fit: "fill" }, "Tile"],
    ["Fill on a scene", scene, { fit: "fit" }, "Fill"],
    ["Auto shade", scene, { shade: "strong" }, "Auto"],
    ["no blur", scene, { blur: 10 }, "Off"],
  ])("stores nothing for the background's own default: %s", (_, background, stored, choice) => {
    const onChange = vi.fn();
    render(<BackgroundAdjust background={{ ...background, ...stored }} tokens={tokens} onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: choice }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(background);
  });

  it("stores nothing for a centred focus point or Match theme turned off", () => {
    const onChange = vi.fn();
    render(
      <BackgroundAdjust
        background={{ ...scene, focus: [10, 20], matchTheme: true }}
        tokens={tokens}
        onChange={onChange}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("slider", { name: "Focus point" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...scene, matchTheme: true });
    fireEvent.click(screen.getByRole("switch", { name: "Match theme" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...scene, focus: [10, 20] });
  });

  it("stores a value that differs from the default", () => {
    const onChange = vi.fn();
    render(<BackgroundAdjust background={pattern} tokens={tokens} onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: "Fill" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...pattern, fit: "fill" });
  });
});
