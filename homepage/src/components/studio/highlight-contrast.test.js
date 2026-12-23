import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { appearanceTokens, BASES, contrastRatio } from "./appearance.mjs";

import { getDefaultHighlightLevels } from "utils/highlights";

const css = readFileSync(new URL("../../styles/studio.css", import.meta.url), "utf8");
const channels = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

const hex = (rgb) => `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
const over = (top, share, under) =>
  hex(channels(top).map((channel, at) => channel * share + channels(under)[at] * (1 - share)));
// The palette colours of Homepage's level classes, as a browser paints them.
const PALETTE = {
  "emerald-500": "#00bc7d",
  "emerald-900": "#004f3b",
  "amber-300": "#ffd230",
  "amber-900": "#7b3306",
  "rose-700": "#c70036",
  "rose-950": "#4d0218",
};

// The colour a rule gives its text, with the theme's tokens put in.
function colour(rule, tokens) {
  const value = /color: ([^;]+);/
    .exec(css.slice(css.indexOf(rule)))[1]
    .replace("var(--card-text)", tokens.text)
    .replace(/var\(--studio-([\w-]+)\)/g, (_, name) => tokens[name]);
  const mix = /^color-mix\(in srgb, (#\w{6}) (\d+)%, (#\w{6})\)$/.exec(value);
  return mix ? over(mix[1], mix[2] / 100, mix[3]) : value;
}
// What the text sits on: the level's own tint over the card, or in a grid of
// numbers 5% of the text colour (studio.css), which replaces the tint.
function backgrounds(level, mode, tokens) {
  const tint = getDefaultHighlightLevels()[level].match(mode === "dark" ? /dark:bg-(\S+)\/(\d+)/ : /^bg-(\S+)\/(\d+)/);
  return [tokens.surface, tokens.raised].flatMap((card) => [
    over(PALETTE[tint[1]], tint[2] / 100, card),
    over(tokens.text, 0.05, card),
  ]);
}

describe("highlighted values", () => {
  it.each(["danger", "warn", "good"])("%s and its label read at 4.5:1 on every base, light and dark", (level) => {
    const number = `.studio-value[data-highlight-level="${level}"] .studio-value-number {`;
    const label = ".studio-value[data-highlight-level] :is(.studio-value-label, .studio-value-unit) {";
    for (const base of Object.keys(BASES))
      for (const mode of ["light", "dark"]) {
        const { tokens } = appearanceTokens({ studioTheme: { base, mode } });
        for (const background of backgrounds(level, mode, tokens))
          for (const rule of [number, label])
            expect(contrastRatio(colour(rule, tokens), background), `${base} ${mode} ${rule}`).toBeGreaterThanOrEqual(
              4.5,
            );
      }
  });
});
