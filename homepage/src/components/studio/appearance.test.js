import { describe, expect, it } from "vitest";

import {
  ACCENT_PRESETS,
  BASES,
  appearanceConfig,
  appearanceStyles,
  appearanceTokens,
  applyPlatformDefaults,
  contrastRatio,
  hexColor,
  ownAppearance,
} from "./appearance.mjs";

describe("appearance settings", () => {
  it("follows the device on an empty dashboard and respects an existing native light theme", () => {
    expect(appearanceConfig()).toEqual({ mode: "system", accent: "#b299be", base: "graphite" });
    expect(appearanceTokens({ theme: "light" }).mode).toBe("light");
    expect(appearanceTokens({ theme: "light", studioTheme: { mode: "dark" } }).mode).toBe("dark");
  });

  it("uses bounded colors and never interpolates raw configuration into CSS", () => {
    expect(hexColor("#AbC")).toBe("#aabbcc");
    expect(hexColor("red;}</style><script>")).toBeNull();
    expect(hexColor({ color: "#fff" })).toBeNull();
    expect(
      appearanceStyles({
        studioTheme: {
          mode: "</style>",
          accent: "</style><script>alert(1)</script>",
        },
      }),
    ).toBe(appearanceStyles({}));
  });

  it("emits both device schemes in server-rendered CSS without browser storage", () => {
    const settings = { studioTheme: { mode: "system", accent: "#81a8c8" } };
    expect(appearanceStyles(settings)).toContain("@media(prefers-color-scheme:light)");
    expect(appearanceTokens(settings, true).mode).toBe("dark");
    expect(appearanceTokens(settings, false).mode).toBe("light");
  });

  it("keeps normal text and chosen accents readable across both palettes", () => {
    for (const base of Object.keys(BASES))
      for (const mode of ["light", "dark"]) {
        for (const accent of [
          ...ACCENT_PRESETS.map((preset) => preset.color),
          "#000000",
          "#ffffff",
          "#ff0000",
          "#00ff00",
          "#0000ff",
          "#ffff00",
          "#7788aa",
          "#aa00ee",
        ]) {
          const { tokens } = appearanceTokens({ studioTheme: { mode, accent, base } });
          for (const background of [tokens.bg, tokens.surface, tokens.raised, tokens.input, tokens["accent-soft"]]) {
            for (const text of [tokens.text, tokens.muted, tokens.accent])
              expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(tokens.focus, background)).toBeGreaterThanOrEqual(3);
          }
          for (const background of [tokens["accent-solid"], tokens["accent-hover"]])
            expect(contrastRatio(tokens["accent-contrast"], background)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["danger-contrast"], tokens["danger-solid"])).toBeGreaterThanOrEqual(4.5);
        }
      }
  });

  it("moves the edge colour used in dialogs only where it reads under 3:1 on a dialog", () => {
    const moved = [];
    for (const base of Object.keys(BASES))
      for (const mode of ["light", "dark"]) {
        const { tokens } = appearanceTokens({ studioTheme: { mode, base } });
        expect(contrastRatio(tokens["line-raised"], tokens.raised)).toBeGreaterThanOrEqual(3);
        if (contrastRatio(tokens["line-strong"], tokens.raised) >= 3)
          expect(tokens["line-raised"]).toBe(tokens["line-strong"]);
        else moved.push(`${base} ${mode}`);
      }
    expect(moved).toEqual(["slate light"]);
  });
});

describe("platform defaults", () => {
  const platform = { mode: "light", accent: "#91b09e", background: { source: "builtin", id: "dunes" } };

  it("fills in only what the dashboard does not set itself", () => {
    expect(applyPlatformDefaults({ title: "A" }, platform)).toEqual({
      title: "A",
      theme: "light",
      studioTheme: { mode: "light", accent: "#91b09e", pageBackground: { source: "builtin", id: "dunes" } },
    });
    const own = {
      theme: "dark",
      studioTheme: { mode: "dark", accent: "#81a8c8", pageBackground: { source: "none" } },
    };
    expect(applyPlatformDefaults(own, platform)).toEqual(own);
    expect(applyPlatformDefaults({ studioTheme: { accent: "#81a8c8" } }, platform).studioTheme).toEqual({
      accent: "#81a8c8",
      mode: "light",
      pageBackground: { source: "builtin", id: "dunes" },
    });
  });

  it("counts a native light or dark theme as the dashboard's own mode", () => {
    expect(ownAppearance({ theme: "light" })).toEqual({ mode: true, accent: false, base: false, background: false });
    expect(applyPlatformDefaults({ theme: "dark" }, platform).theme).toBe("dark");
  });

  it("follows the device without a fixed native theme, and leaves settings alone without a platform", () => {
    const followed = applyPlatformDefaults({ theme: "light" }, { mode: "system" });
    expect(followed.theme).toBe("light");
    expect(applyPlatformDefaults({}, { mode: "system" })).not.toHaveProperty("theme");
    const settings = { title: "B" };
    expect(applyPlatformDefaults(settings, null)).toBe(settings);
  });
});
