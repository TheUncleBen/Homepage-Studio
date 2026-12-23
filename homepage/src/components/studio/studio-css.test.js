import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { appearanceTokens, BASES, contrastRatio } from "./appearance.mjs";

const css = readFileSync(new URL("../../styles/studio.css", import.meta.url), "utf8");
const rule = (selector) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0];

describe("menus", () => {
  it("Delete reads at 4.5:1 on every base, light and dark, also under the pointer", () => {
    const token = /color: var\(--studio-([\w-]+)\);/.exec(rule(".studio-menu > .studio-menu-danger svg"))?.[1];
    for (const base of Object.keys(BASES))
      for (const mode of ["light", "dark"]) {
        const { tokens } = appearanceTokens({ studioTheme: { base, mode } });
        for (const background of [tokens.surface, tokens.raised])
          expect(contrastRatio(tokens[token] ?? "#e0796f", background), `${base} ${mode}`).toBeGreaterThanOrEqual(4.5);
      }
  });
});

describe("long names without a space", () => {
  it("take at most three lines of a dialog's title, which stays in view", () => {
    const title = rule(".studio-dialog-header h2");
    expect(title).toMatch(/-webkit-line-clamp: 3;/);
    expect(title).toMatch(/overflow: hidden;/);
  });
  it("wrap in notes, and leave a saved widget's buttons in its row", () => {
    for (const selector of [".studio-note", ".studio-callout", ".studio-saved-widget-row > span"])
      expect(rule(selector), selector).toMatch(/overflow-wrap: anywhere;/);
    expect(rule(".studio-saved-widget-row > span")).toMatch(/min-width: 0;/);
  });
  it("wrap in the message about a page name, inside a tab that doesn't wrap", () => {
    expect(rule(".studio-page-tab")).toMatch(/white-space: nowrap;/);
    expect(rule(".studio-page-problem")).toMatch(/white-space: normal;/);
    expect(rule(".studio-page-problem")).toMatch(/max-width: min\(360px, calc\(100vw - 32px\)\);/);
  });
});

describe("widget dialog", () => {
  it("leaves the preview caption clear of the tab bar, which reaches up over the gap", () => {
    const gap = Number(/gap: (\d+)px;/.exec(rule(".studio-widget-layout"))[1]);
    const reach = Number(/margin: -(\d+)px/.exec(rule(".studio-editor-tabbar"))[1]);
    expect(gap).toBeGreaterThanOrEqual(reach);
  });
});
