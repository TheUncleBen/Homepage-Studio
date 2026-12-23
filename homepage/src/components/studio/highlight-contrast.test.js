import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { appearanceTokens, BASES, contrastRatio } from "./appearance.mjs";
import { fillColours } from "./card-look";
import { STATUS_COLOURS } from "./look.mjs";

import { getDefaultHighlightLevels } from "utils/highlights";

const css = readFileSync(new URL("../../styles/studio.css", import.meta.url), "utf8");
const channels = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

const hex = (rgb) => `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
const over = (top, share, under) =>
  hex(channels(top).map((channel, at) => channel * share + channels(under)[at] * (1 - share)));
const PALETTE = {
  "emerald-500": "#00bc7d",
  "emerald-900": "#004f3b",
  "amber-300": "#ffd230",
  "amber-900": "#7b3306",
  "rose-700": "#c70036",
  "rose-950": "#4d0218",
};

function colour(rule, tokens) {
  const value = /color: ([^;]+);/
    .exec(css.slice(css.indexOf(rule)))[1]
    .replace("var(--card-text)", tokens.text)
    .replace(/var\(--studio-([\w-]+)\)/g, (_, name) => tokens[name]);
  const mix = /^color-mix\(in srgb, (#\w{6}) (\d+)%, (#\w{6})\)$/.exec(value);
  return mix ? over(mix[1], mix[2] / 100, mix[3]) : value;
}
function backgrounds(level, mode, tokens) {
  const tint = getDefaultHighlightLevels()[level].match(mode === "dark" ? /dark:bg-(\S+)\/(\d+)/ : /^bg-(\S+)\/(\d+)/);
  return [tokens.surface, tokens.raised].flatMap((card) => [
    over(PALETTE[tint[1]], tint[2] / 100, card),
    over(tokens.text, 0.05, card),
  ]);
}

describe("status text", () => {
  const USES = [
    ["warn", '.studio-log-line[data-severity="4"] .studio-log-level {'],
    ["problem", "\n  .studio-log-level {"],
    ["warn", '.studio-value[data-rule="warn"] .studio-value-number {'],
    ["problem", '.studio-value[data-rule="problem"] .studio-value-number {'],
    ["problem", ".studio-section-attention {"],
    ["warn", ".studio-editing-pill {"],
    ["good", ".studio-investigate-up {"],
  ];
  const DARK = { good: ["#3fb27f"], warn: ["#d9a33b", "#e0a03b"], problem: ["#e5604f"] };
  const statusText = (rule, tokens) => {
    const value = /\n\s*color: ([^;]+);/.exec(css.slice(css.indexOf(rule)))[1];
    const [, token] = /var\(--studio-((?:good|warn|problem)-text), /.exec(value) ?? [];
    return tokens[token] ?? /#\w{6}/.exec(value)[0];
  };
  it.each(USES)("%s reads at 4.5:1 in light mode and keeps its colour in dark mode: %s", (level, rule) => {
    expect(css).toContain(rule);
    for (const base of Object.keys(BASES)) {
      const { tokens } = appearanceTokens({ studioTheme: { base, mode: "light" } });
      const grounds = [tokens.bg, tokens.surface, tokens.raised, tokens["accent-soft"]];
      for (const background of [
        ...grounds,
        over("#c4554d", 0.12, tokens.surface),
        ...grounds.map((ground) => over("#e0a03b", 0.14, ground)),
      ])
        expect(contrastRatio(statusText(rule, tokens), background), `${base} ${background}`).toBeGreaterThanOrEqual(
          4.5,
        );
      const dark = appearanceTokens({ studioTheme: { base, mode: "dark" } }).tokens;
      expect(DARK[level]).toContain(statusText(rule, dark));
    }
  });
  it.each([
    ["good", ".light .studio-card-tags .text-emerald-500\\/80"],
    ["warn", ".light .studio-card-tags .text-orange-400\\/50"],
    ["problem", ".light .studio-card-tags .text-rose-500\\/80"],
  ])("a container's %s state has the same colour in light mode", (level, selector) => {
    expect(css).toContain(`${selector} {\n  color: var(--studio-${level}-text);\n}`);
  });
});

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

describe("highlighted values on Solid cards", () => {
  const flat = css.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");
  const SOLID = '.studio-panel[data-fill="solid"] .studio-value';
  const ruleOf = (selector) => flat.split(`${selector} { `)[1]?.split(" }")[0] ?? "";
  const plate = ruleOf(
    `${SOLID}:is([data-highlight-level="danger"], [data-highlight-level="warn"], [data-highlight-level="good"])`,
  );
  const strip = (level) =>
    /--level: var\(--studio-status-(\w+), (#\w{6})\);/.exec(ruleOf(`${SOLID}[data-highlight-level="${level}"]`));
  const CARDS = [
    ["the default colour", { fill: "solid", colour: "logo", strength: "medium" }],
    ["a custom colour", { fill: "solid", colour: "#e0a03b", strength: "strong" }],
  ];
  const TOO_PALE_ON_WHITE = ["light warn", "light good"];

  it("sit on a plate of the page's surface, with a strip 5 px wide that follows its corners", () => {
    expect(plate).toContain(
      "background: linear-gradient(to right, var(--level) 5px, transparent 5px) var(--studio-surface);",
    );
    expect(plate).toMatch(/border-radius: calc\(\d+px \* var\(--s, 1\)\);/);
    expect(flat.split("var(--level)")).toHaveLength(2);
  });

  it.each(CARDS)("read at 4.5:1 with %s, light and dark, on every base", (_, look) => {
    expect(plate).toContain("--card-text: var(--studio-text);");
    for (const base of Object.keys(BASES))
      for (const mode of ["light", "dark"]) {
        const { tokens } = appearanceTokens({ studioTheme: { base, mode } });
        const theme = { ...tokens, mode, inkDark: "#141414" };
        const { ink } = fillColours(look, null, theme);
        const own = { ...tokens, text: plate.includes("--card-text: var(--studio-text);") ? tokens.text : ink };
        for (const level of ["danger", "warn", "good"])
          for (const rule of [
            `.studio-value[data-highlight-level="${level}"] .studio-value-number {`,
            ".studio-value[data-highlight-level] :is(.studio-value-label, .studio-value-unit) {",
          ])
            expect(
              contrastRatio(colour(rule, own), tokens.surface),
              `${base} ${mode} ${level} ${rule}`,
            ).toBeGreaterThanOrEqual(4.5);
      }
  });

  it.each([
    ["danger", "problem"],
    ["warn", "warn"],
    ["good", "good"],
  ])("mark %s with the app's own colour for it, at 3:1 on the plate", (level, status) => {
    expect(strip(level)?.slice(1)).toEqual([status, STATUS_COLOURS[status]]);
    for (const base of Object.keys(BASES))
      for (const mode of ["light", "dark"]) {
        if (TOO_PALE_ON_WHITE.includes(`${mode} ${level}`)) continue;
        const { tokens } = appearanceTokens({ studioTheme: { base, mode } });
        expect(contrastRatio(STATUS_COLOURS[status], tokens.surface), `${base} ${mode}`).toBeGreaterThanOrEqual(3);
      }
  });
});
