// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CardBackground, { autoShade } from "./card-background";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function picture(grey, stray) {
  const data = new Uint8ClampedArray(48 * 30 * 4).fill(grey);
  data.fill(stray, 400, 404);
  vi.stubGlobal(
    "Image",
    class {
      set src(_) {
        queueMicrotask(() => this.onload());
      }
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {},
    getImageData: () => ({ data }),
  });
}

describe("the automatic shade of a picture", () => {
  it.each([
    ["a white pixel on a dark theme", { mode: "dark", surface: "#1a1b1d", muted: "#a3a6aa" }, 0x20, 255],
    ["a black pixel on a light theme", { mode: "light", surface: "#ffffff", muted: "#5f5c56" }, 0xf0, 0],
  ])("is not decided by one stray pixel: %s", async (name, tokens, grey, stray) => {
    picture(grey, stray);
    const colour = (value) => `#${value.toString(16).padStart(2, "0").repeat(3)}`;
    const plain = autoShade({ darkest: colour(grey), brightest: colour(grey) }, tokens);
    expect(autoShade({ darkest: colour(stray), brightest: colour(stray) }, tokens)).toBeGreaterThan(plain);
    const { container } = render(<CardBackground background={{ source: "library", id: name }} tokens={tokens} />);
    await waitFor(() => expect(container.querySelector(".studio-bg-shade").style.opacity).toBe(String(plain)));
  });
});
