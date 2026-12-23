// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ACCENT_PRESETS, appearanceTokens, contrastRatio } from "./appearance.mjs";
import { dashboardBehaviour, dominantColour, fillColours, iconImageUrl, useLogoColour } from "./card-look";
import { valueBox } from "./look.mjs";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const theme = {
  mode: "dark",
  surface: "#1a1b1d",
  text: "#f2f2f3",
  muted: "#a3a6aa",
  accent: "#b299be",
  inkDark: "#141414",
};
const YELLOW = "#ffee00";

describe("where a card's links open", () => {
  it("follows Homepage's own link target over the dashboard's widget defaults, as native cards do", () => {
    expect(dashboardBehaviour({ target: "_self", studioDefaults: { target: "new" } }).target).toBe("same");
    expect(dashboardBehaviour({ target: "_blank", studioDefaults: { target: "same" } }).target).toBe("new");
    expect(dashboardBehaviour({ studioDefaults: { target: "same" } }).target).toBe("same");
  });
});

describe("a Solid card's colours", () => {
  it("read at 4.5:1 on the value box as the browser paints it", () => {
    const light = appearanceTokens({ studioTheme: { mode: "light" } }).tokens;
    const drawn = (colour, strength) =>
      fillColours({ fill: "solid", colour, strength }, null, { ...light, mode: "light", inkDark: "#141414" });
    const red = drawn("#c4554d", "medium");
    expect(red.fill).toBe("#f9bcba");
    expect(contrastRatio(red.muted, "#edb3b1")).toBeGreaterThanOrEqual(4.5);
  });

  it("keep a softer description on a light Medium card of every stock colour and of 216 others", () => {
    const light = appearanceTokens({ studioTheme: { mode: "light" } }).tokens;
    const steps = ["00", "33", "66", "99", "cc", "ff"];
    const others = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
    for (const colour of ["#d9a33b", "#3355aa", "#c4554d", ...ACCENT_PRESETS.map(({ color }) => color), ...others]) {
      const look = { fill: "solid", colour, strength: "medium" };
      const { fill, ink, muted } = fillColours(look, null, { ...light, mode: "light", inkDark: "#141414" });
      expect(muted, colour).not.toBe(ink);
      expect(contrastRatio(muted, valueBox(ink, fill)), colour).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("a logo's colour", () => {
  it("is never looked for in a masked icon, which takes the theme's colour", () => {
    expect(iconImageUrl("mdi-home")).toBeNull();
    expect(iconImageUrl("si-github")).toBeNull();
    expect(iconImageUrl("sh-sonarr")).toBe("/studio-icons/sh/sonarr.webp");
  });

  it("is the brand's hue, not a larger white, grey or see-through area", () => {
    const pixels = (count, rgba) => Array.from({ length: count }, () => rgba).flat();
    expect(
      dominantColour([
        ...pixels(50, [255, 255, 255, 255]),
        ...pixels(50, [128, 128, 128, 255]),
        ...pixels(500, [0, 255, 0, 159]),
        ...pixels(10, [230, 20, 30, 255]),
      ]),
    ).toBe("#e6141e");
    expect(dominantColour(pixels(4, [0, 255, 0, 159]))).toBeNull();
  });

  it("gives way to the accent when the logo's pixels can't be read", async () => {
    const loaded = [];
    vi.stubGlobal(
      "Image",
      class {
        set src(url) {
          loaded.push({ url, load: () => this.onload() });
        }
      },
    );
    const getImageData = vi.fn(() => {
      throw new DOMException("The canvas has been tainted by cross-origin data.", "SecurityError");
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {}, getImageData });
    const { result } = renderHook(() => useLogoColour("https://logos.example.org/app.png", true));
    expect(loaded.map((image) => image.url)).toEqual(["https://logos.example.org/app.png"]);
    await act(async () => expect(loaded[0].load).not.toThrow());
    expect(getImageData).toHaveBeenCalledTimes(1);
    expect(result.current).toBeNull();
    for (const fill of ["tint", "solid"])
      expect(fillColours({ fill, colour: "logo" }, result.current, theme).source).toBe(theme.accent);
  });

  it("is always fitted to the theme; only a colour the widget chose can be used exactly", () => {
    for (const fill of ["tint", "solid"]) {
      const look = { fill, strength: "soft" };
      const exact = { ...look, colourFit: "exact" };
      expect(fillColours({ ...exact, colour: YELLOW }, null, theme)).not.toEqual(
        fillColours({ ...look, colour: YELLOW }, null, theme),
      );
      expect(fillColours({ ...exact, colour: "logo" }, YELLOW, theme)).toEqual(
        fillColours({ ...look, colour: "logo" }, YELLOW, theme),
      );
      expect(fillColours(exact, null, { ...theme, accent: YELLOW })).toEqual(
        fillColours(look, null, { ...theme, accent: YELLOW }),
      );
    }
    expect(fillColours({ fill: "solid", colour: YELLOW, colourFit: "exact" }, null, theme).fill).toBe(YELLOW);
  });
});
