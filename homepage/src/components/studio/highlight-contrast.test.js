// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import useSWR from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCENT_PRESETS, appearanceStyles, appearanceTokens, BASES, contrastRatio } from "./appearance.mjs";
import { STATUS_COLOURS } from "./look.mjs";
import { CardPreview } from "./panel-host";
import { ServiceCard } from "./studio-card";

import Block from "components/services/widget/block";
import Container from "components/services/widget/container";
import { SettingsContext } from "utils/contexts/settings";
import { getDefaultHighlightLevels } from "utils/highlights";

vi.mock("swr", () => ({ default: vi.fn(() => ({})) }));
vi.mock("./native-panel", () => ({ default: () => null }));
vi.mock("components/services/widget", () => ({ default: () => null }));
vi.mock("components/resolvedicon", () => ({ default: () => null }));

const css = readFileSync("src/styles/studio.css", "utf8");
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

describe("cards as they are drawn", () => {
  const h = createElement;
  const VALUES = [
    ["problem", "danger", 12],
    ["warn", "warn", 34],
    ["good", "good", 56],
    ["none", undefined, 7],
  ];
  const LONG = "Transcodes waiting for hardware decoders";
  const fieldsOf = (names) => VALUES.map(([key]) => ({ field: key, label: names?.[key] ?? key, format: "plain" }));
  const historyOf = (names) => ({
    fields: fieldsOf(names),
    points: [[1000, ...VALUES.map(([, , value]) => value)]],
    latest: { at: 1000, values: Object.fromEntries(VALUES.map(([key, , value]) => [key, value])) },
  });
  const numeric = (level) => ({ numeric: { when: "gt", value: 1, level } });
  const HIGHLIGHT = Object.fromEntries(
    VALUES.filter(([, level]) => level).map(([key, level]) => [key, numeric(level)]),
  );
  const rule = (key, level) => ({ field: key, rules: { [level]: 1 } });

  function draw(look, { mode = "light", base = "graphite", highlight, names, child, statusColours } = {}) {
    const settings = { studioTheme: { mode, base }, studioDefaults: { statusColours } };
    document.documentElement.className = mode;
    useSWR.mockImplementation((key) => ({
      data: String(key).startsWith("/studio/api/history") ? historyOf(names) : undefined,
    }));
    const service = { name: "Media server", description: "Films and series", widget: { type: "x", highlight } };
    const values = h(
      Container,
      { service },
      ...VALUES.map(([key, , value]) => h(Block, { key, field: key, label: names?.[key] ?? key, value })),
    );
    const { container } = render(
      h(
        SettingsContext.Provider,
        { value: { settings } },
        h("style", null, `${appearanceStyles(settings)}${css}`),
        h(CardPreview, {
          panel: { id: "w", kind: "serviceWidget", title: "Media server", look: { description: "show", ...look } },
          data: {},
          renderNative: () => h(ServiceCard, { service, groupName: "Home" }, child ?? values),
        }),
      ),
    );
    for (const { id, arrange } of look.blocks ?? [])
      if (arrange) container.querySelector(`[data-block="${id}"]`).dataset.arrange = arrange;
    return container.querySelector(".studio-panel");
  }

  const split = (text) => {
    const parts = [""];
    let depth = 0;
    for (const char of text) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
      if (char === "," && !depth) parts.push("");
      else parts[parts.length - 1] += char;
    }
    return parts.map((part) => part.trim());
  };
  function call(text, name) {
    const start = text.indexOf(`${name}(`);
    if (start < 0) return null;
    let depth = 0;
    for (let end = start; end < text.length; end += 1) {
      if (text[end] === "(") depth += 1;
      if (text[end] === ")" && (depth -= 1) === 0)
        return [text.slice(0, start), text.slice(start + name.length + 1, end), text.slice(end + 1)];
    }
    return null;
  }
  function drawn(node, property) {
    let value = getComputedStyle(node).getPropertyValue(property);
    for (let found = call(value, "var"); found; found = call(value, "var")) {
      const [name, ...fallback] = split(found[1]);
      value = `${found[0]}${getComputedStyle(node).getPropertyValue(name) || fallback.join(", ")}${found[2]}`;
    }
    return value.trim();
  }
  function rgba(text) {
    if (text === "transparent" || !text) return [0, 0, 0, 0];
    if (/^#\w{6}$/.test(text)) return [...channels(text), 1];
    const plain = /^rgba?\(([^)]+)\)$/.exec(text);
    if (plain) return Object.assign([0, 0, 0, 1], plain[1].split(/[ ,/]+/).map(Number));
    const [, inside] = call(text, "color-mix");
    const [, first, second] = split(inside);
    const [, colour, share] = /^(.+) (\d+)%$/.exec(first);
    const [a, b] = [rgba(colour), rgba(second)];
    const part = Number(share) / 100;
    const alpha = a[3] * part + b[3] * (1 - part);
    return [0, 1, 2].map((at) => (alpha ? (a[at] * a[3] * part + b[at] * b[3] * (1 - part)) / alpha : 0)).concat(alpha);
  }
  function fillOf(node) {
    const value = drawn(node, "background");
    const strip = call(value, "linear-gradient");
    return rgba((strip ? strip[2] : value).replace(/^none$/, "").trim());
  }
  function behind(node, panel) {
    const layers = [];
    for (let at = node; at !== panel.parentElement; at = at.parentElement) layers.unshift(fillOf(at));
    return hex(
      layers.reduce((under, top) => under.map((channel, at) => channel * (1 - top[3]) + top[at] * top[3]), [0, 0, 0]),
    );
  }
  const drawnColour = (node) => hex(rgba(drawn(node, "color")).slice(0, 3));
  const contrast = (node, panel) => contrastRatio(drawnColour(node), behind(node, panel));
  const texts = (panel) => [
    ...panel.querySelectorAll(
      ".studio-card-name strong, .studio-card-name small, span.studio-value-number, .studio-value-label, .studio-bar-label, .studio-bar-value",
    ),
  ];
  const valueOf = (panel, key) =>
    [...panel.querySelectorAll(".studio-value")].find(
      (node) => node.querySelector(".studio-value-label").textContent === key,
    );
  const plateOf = (value, panel) => {
    const strip = call(drawn(value, "background"), "linear-gradient");
    const stop = strip && split(strip[1])[1].match(/^(#\w{6}) (\d+)px$/);
    return { ground: behind(value, panel), strip: stop?.[1], wide: Number(stop?.[2]) };
  };
  const NUMBERS = (arrange) => [{ id: "a", type: "numbers", arrange }];
  const ARRANGED = [
    ["grid", NUMBERS("grid")],
    ["list", NUMBERS("list")],
    ["row", NUMBERS("row")],
    ["big", [{ id: "a", type: "big", values: VALUES.map(([key]) => key) }]],
    ["quiet", [{ id: "a", type: "quiet" }]],
  ];
  const MODES = ["light", "dark"];

  beforeEach(() =>
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  );
  afterEach(() => vi.unstubAllGlobals());

  const COLOURS = ["#d9a33b", "#3355aa"];
  const STRENGTHS = ["soft", "medium", "strong"];
  it.each(MODES.flatMap((mode) => STRENGTHS.map((strength) => [strength, mode])))(
    "a Solid card of a custom colour, %s, reads at 4.5:1 in full while it is in alert, in %s mode",
    (strength, mode) => {
      const blocks = [...NUMBERS("grid"), { id: "b", type: "bars" }];
      for (const base of Object.keys(BASES))
        for (const colour of COLOURS) {
          const look = { fill: "solid", colour, strength, blocks, values: [rule("problem", "problem")] };
          const panel = draw(look, { mode, base });
          expect(panel.querySelector("[data-alert]")).not.toBeNull();
          expect(texts(panel).length).toBeGreaterThan(12);
          for (const node of texts(panel))
            expect(contrast(node, panel), `${base} ${colour} ${node.textContent}`).toBeGreaterThanOrEqual(4.5);
          cleanup();
        }
    },
    60000,
  );

  const STOCK = ["#d9a33b", "#3355aa", "#c4554d", "#ffffff", "#000000", ...ACCENT_PRESETS.map(({ color }) => color)];
  it.each(MODES.flatMap((mode) => STRENGTHS.map((strength) => [strength, mode])))(
    "a Solid card of every stock colour, %s, reads at 4.5:1 in full, also in a Grid value's box, in %s mode",
    (strength, mode) => {
      for (const colour of STOCK) {
        const panel = draw({ fill: "solid", colour, strength, blocks: NUMBERS("grid") }, { mode });
        expect(texts(panel).length).toBeGreaterThan(9);
        for (const node of texts(panel))
          expect(contrast(node, panel), `${colour} ${node.textContent}`).toBeGreaterThanOrEqual(4.5);
        cleanup();
      }
    },
    60000,
  );

  it.each(ARRANGED)(
    "a problem number on a Plain or Tint card in alert reads at 4.5:1 and stands out from the other numbers in dark mode: %s",
    (_, blocks) => {
      const values = [rule("problem", "problem"), rule("warn", "warn")];
      for (const base of Object.keys(BASES))
        for (const look of [{}, { fill: "tint" }, { fill: "tint", colour: "#d9a33b", strength: "strong" }]) {
          const at = `${base} ${look.fill} ${look.colour}`;
          const numberOf = (panel, key) => valueOf(panel, key).querySelector(".studio-value-number");
          const panel = draw({ ...look, blocks, values }, { mode: "dark", base });
          expect(panel.querySelector("[data-alert]")).not.toBeNull();
          expect(contrast(numberOf(panel, "problem"), panel), at).toBeGreaterThanOrEqual(4.5);
          expect(
            contrastRatio(drawnColour(numberOf(panel, "problem")), drawnColour(numberOf(panel, "none"))),
            at,
          ).toBeGreaterThanOrEqual(2);
          expect(drawnColour(numberOf(panel, "warn")), at).toBe("#d9a33b");
          cleanup();
          const light = draw({ ...look, blocks, values }, { mode: "light", base });
          expect(drawnColour(numberOf(light, "problem")), at).toBe("#8a2a20");
          cleanup();
        }
    },
    60000,
  );

  it.each(MODES)("a Solid card that can't reach its service reads at 4.5:1 in %s mode", (mode) => {
    const failed = h("div", { className: "studio-card-state studio-card-error studio-card-error-compact" }, [
      h("span", { key: "line", className: "studio-card-error-line" }, [
        h("strong", { key: "heading" }, "Can’t reach NAS"),
        " The service is unavailable",
      ]),
    ]);
    const panel = draw({ fill: "solid", colour: "#d9a33b", strength: "strong" }, { mode, child: failed });
    for (const node of panel.querySelectorAll(".studio-card-name strong, .studio-card-error-line, strong"))
      expect(contrast(node, panel), node.textContent).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["danger", "warn", "good"])(
    "a value highlighted as %s and its label read at 4.5:1 on a Plain card, on every base, light and dark",
    (level) => {
      const key = VALUES.find(([, own]) => own === level)[0];
      for (const base of Object.keys(BASES))
        for (const mode of MODES) {
          const { tokens } = appearanceTokens({ studioTheme: { base, mode } });
          const panel = draw({ blocks: NUMBERS("list") }, { mode, base, highlight: HIGHLIGHT });
          for (const node of valueOf(panel, key).children)
            for (const background of backgrounds(level, mode, tokens))
              expect(
                contrastRatio(drawnColour(node), background),
                `${base} ${mode} ${node.className}`,
              ).toBeGreaterThanOrEqual(4.5);
          cleanup();
        }
    },
    60000,
  );

  const STRIPS = { problem: STATUS_COLOURS.problem, warn: STATUS_COLOURS.warn, good: STATUS_COLOURS.good };
  const TOO_PALE_ON_WHITE = ["light warn", "light good"];
  const CARDS = [
    { fill: "solid", colour: "logo", strength: "medium" },
    { fill: "solid", colour: "#e0a03b", strength: "strong" },
    { fill: "solid", colour: "#3355aa", strength: "strong" },
  ];
  const SOURCES = [
    ["highlighted value", { highlight: HIGHLIGHT }, [], ["problem", "warn", "good"]],
    ["colour rule", {}, [rule("problem", "problem"), rule("warn", "warn")], ["problem", "warn"]],
  ];
  it.each(
    SOURCES.flatMap((source) => ARRANGED.map(([arrange, blocks]) => [source[0], arrange, blocks, ...source.slice(1)])),
  )(
    "a %s on a Solid card, in %s, sits on the same plate with a 5 px strip, where it reads at 4.5:1",
    (_, arrange, blocks, options, values, levels) => {
      for (const mode of MODES)
        for (const look of CARDS) {
          const panel = draw({ ...look, blocks, values }, { mode, ...options });
          const surface = drawn(panel, "--studio-surface");
          for (const level of levels) {
            const value = valueOf(panel, level);
            const at = `${mode} ${look.colour} ${level}`;
            expect(plateOf(value, panel), at).toEqual({ ground: surface, strip: STRIPS[level], wide: 5 });
            if (!TOO_PALE_ON_WHITE.includes(`${mode} ${level}`))
              expect(contrastRatio(STRIPS[level], surface), at).toBeGreaterThanOrEqual(3);
            expect(drawn(value, "border-radius"), at).toMatch(/^calc\(9px \* /);
            for (const node of value.children)
              expect(contrast(node, panel), `${at} ${node.className}`).toBeGreaterThanOrEqual(4.5);
          }
          expect(plateOf(valueOf(panel, "none"), panel).strip).toBeUndefined();
          cleanup();
        }
    },
    60000,
  );

  it("gives a value with both a highlight and a colour rule one plate, marked with the rule's level", () => {
    for (const mode of MODES) {
      const values = [rule("good", "problem"), rule("problem", "warn")];
      const panel = draw({ ...CARDS[1], blocks: NUMBERS("list"), values }, { mode, highlight: HIGHLIGHT });
      const alone = draw(
        { ...CARDS[1], blocks: NUMBERS("list"), values: [rule("problem", "problem"), rule("warn", "warn")] },
        { mode },
      );
      for (const [key, level] of [
        ["good", "problem"],
        ["problem", "warn"],
      ]) {
        expect(plateOf(valueOf(panel, key), panel).strip, `${mode} ${key}`).toBe(STRIPS[level]);
        expect(drawn(valueOf(panel, key).querySelector("span"), "color")).toBe(
          drawn(valueOf(alone, level).querySelector("span"), "color"),
        );
      }
      cleanup();
    }
  });

  it("marks a colour rule's plate with the dashboard's own status colour", () => {
    const panel = draw({ ...CARDS[1], blocks: NUMBERS("list"), values: [rule("warn", "warn")] });
    panel.style.setProperty("--studio-status-warn", "#aa00aa");
    expect(plateOf(valueOf(panel, "warn"), panel).strip).toBe("#aa00aa");
  });

  it("leaves a colour rule on a Plain card without a plate", () => {
    const panel = draw({ blocks: NUMBERS("list"), values: [rule("warn", "warn")] });
    expect(plateOf(valueOf(panel, "warn"), panel).strip).toBeUndefined();
  });

  it.each([
    ...ARRANGED.map(([name, blocks]) => [name, blocks, ".studio-value-label"]),
    ["bars", [{ id: "a", type: "bars" }], ".studio-bar-label"],
    ["pie", [{ id: "a", type: "pie", style: "pie" }], ".studio-chart-legend .studio-chart-name"],
    ["chart", [{ id: "a", type: "chart" }], ".studio-chart-legend .studio-chart-name"],
    ["donut", [{ id: "a", type: "pie", values: ["problem", "warn"] }], ".studio-chart-round .studio-chart-name"],
    ["gauge", [{ id: "a", type: "gauge", values: ["problem"] }], "svg + .studio-chart-name"],
  ])("draws a long name in %s as text that wraps, whole, at 10 px or more", (_, blocks, selector) => {
    const panel = draw({ blocks }, { names: { problem: LONG } });
    const name = [...panel.querySelectorAll(selector)].find((node) => node.textContent === LONG);
    expect(name).toBeDefined();
    panel.querySelector(".studio-card").style.setProperty("--s", "0.4");
    const style = getComputedStyle(name);
    expect([style.textOverflow || "clip", style.overflow || "visible"]).toEqual(["clip", "visible"]);
    expect(style.webkitLineClamp || "none").toBe("none");
    expect(drawn(name, "white-space")).toBe("normal");
    expect(drawn(name, "overflow-wrap")).toBe("anywhere");
    const [, least = drawn(name, "font-size")] = /^max\((\d+px)/.exec(drawn(name, "font-size")) ?? [];
    expect(Number.parseFloat(least)).toBeGreaterThanOrEqual(10);
  });

  it("never draws the percentage inside a donut under 10 px, however small the ring", () => {
    const panel = draw({ blocks: [{ id: "a", type: "pie", legend: "off", values: ["problem", "warn"] }] });
    const size = drawn(panel.querySelector(".studio-chart-hole .studio-chart-centre"), "font-size");
    const least = split(/^max\((.+)\)$/.exec(size)?.[1] ?? size);
    const px = (ring) =>
      Math.max(...least.map((part) => Number.parseFloat(part) * (part.endsWith("cqmin") ? ring / 100 : 1)));
    expect([48, 62, 124].map(px)).toEqual([10, 10, 19.84]);
  });

  it("gives a pie its own place in the row beside its total, instead of the whole row under it", () => {
    const names = { good: "Total" };
    const panel = draw({ blocks: [{ id: "a", type: "pie", style: "pie" }] }, { names });
    const parts = panel.querySelector(".studio-chart-parts");
    expect(parts.nextElementSibling.textContent).toBe("Total56");
    expect(getComputedStyle(parts.parentElement).display).toBe("flex");
    expect(getComputedStyle(parts).position).toBe("relative");
  });

  it("makes room above a name for the whole row beside it, when the logo goes above", () => {
    const panel = draw({ header: "name", logoPos: "above", blocks: [] });
    const [head, tags] = [".studio-card-head", ".studio-card-tags"].map((part) => panel.querySelector(part));
    expect(drawn(tags, "min-height")).toMatch(/^calc\(28px \* /);
    expect(drawn(head, "min-height")).toBe(drawn(tags, "min-height"));
  });
});
