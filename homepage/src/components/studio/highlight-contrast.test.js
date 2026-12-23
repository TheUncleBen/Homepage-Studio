import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { appearanceTokens, BASES, contrastRatio } from "./appearance.mjs";

const css = readFileSync(new URL("../../styles/studio.css", import.meta.url), "utf8");
const channels = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

// The colour a highlighted value takes, with the theme's tokens put in.
function highlight(level, tokens) {
  const rule = `.studio-value[data-highlight-level="${level}"] .studio-value-number {`;
  const value = /color: ([^;]+);/
    .exec(css.slice(css.indexOf(rule)))[1]
    .replace(/var\(--studio-([\w-]+)\)/g, (_, name) => tokens[name]);
  const mix = /^color-mix\(in srgb, (#\w{6}) (\d+)%, (#\w{6})\)$/.exec(value);
  if (!mix) return value;
  const [first, second] = [channels(mix[1]), channels(mix[3])];
  const share = mix[2] / 100;
  return `#${first
    .map((channel, at) => Math.round(channel * share + second[at] * (1 - share)))
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
}

describe("highlighted values", () => {
  it.each(["danger", "warn", "good"])("%s reads at 4.5:1 on every base, light and dark", (level) => {
    for (const base of Object.keys(BASES))
      for (const mode of ["light", "dark"]) {
        const { tokens } = appearanceTokens({ studioTheme: { base, mode } });
        for (const card of [tokens.surface, tokens.raised])
          expect(contrastRatio(highlight(level, tokens), card), `${base} ${mode}`).toBeGreaterThanOrEqual(4.5);
      }
  });
});
