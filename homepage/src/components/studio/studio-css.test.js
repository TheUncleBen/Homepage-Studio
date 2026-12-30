import { readFileSync } from "node:fs";

import postcss from "postcss";
import { describe, expect, it } from "vitest";

import { appearanceTokens, BASES, contrastRatio } from "./appearance.mjs";

import { studioCss } from "test-utils/studio-css.mjs";

const css = studioCss();
const rule = (selector) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0];

const tidy = (text) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");
const rulesOf = (text) =>
  postcss
    .parse(text)
    .nodes.flatMap((node) =>
      node.type === "rule"
        ? [{ node, media: "" }]
        : node.type === "atrule"
          ? (node.nodes ?? [])
              .filter(({ type }) => type === "rule")
              .map((inner) => ({ node: inner, media: node.params }))
          : [],
    )
    .map(({ node, media }) => ({
      media,
      selectors: node.selectors.map(tidy),
      values: Object.fromEntries(
        node.nodes.filter(({ type }) => type === "decl").map(({ prop, value }) => [prop, tidy(value)]),
      ),
      important: node.nodes.filter((decl) => decl.important).map(({ prop }) => prop),
    }));
const rules = rulesOf(css);
const declared = (selector, media = "", from = rules) =>
  Object.assign(
    {},
    ...from.filter((entry) => entry.media === media && entry.selectors.includes(selector)).map(({ values }) => values),
  );
const PHONE = "(max-width: 680px)";
const TOUCH = "(pointer: coarse)";
const NO_HOVER = "(hover: none)";
const PANEL_IN_EDIT = ".studio-edit-mode .studio-panel";
const SINGLE_IN_EDIT = `${PANEL_IN_EDIT}:not(.studio-stacked-panel)`;

describe("touch areas", () => {
  const size = (value) => Number.parseFloat(value);
  it("are at least 24 by 24 for stack dots, Play/Pause, refresh and the page grip", () => {
    for (const selector of [
      ".studio-stack-dots button",
      ".studio-stack-play",
      ".studio-freshness-refresh",
      ".studio-page-grip",
    ]) {
      const { width, height } = declared(selector);
      expect(size(width), `${selector} width`).toBeGreaterThanOrEqual(24);
      expect(size(height), `${selector} height`).toBeGreaterThanOrEqual(24);
    }
  });
  it("do not reach a neighbour's", () => {
    const play = declared(".studio-stack-play");
    const [, side] = declared(".studio-stack-footer").padding.split(" ");
    expect(size(side)).toBeGreaterThanOrEqual(size(play.right) + size(play.width));
    expect(declared(".studio-stack-dots button").margin).toBeUndefined();
    const [, right, , left] = declared(".studio-page-grip").margin.split(" ").map(size);
    const tab = declared(".studio-pages-editing .studio-page-tab");
    expect(-left).toBeLessThanOrEqual(size(tab.padding.split(" ").at(-1)));
    expect(-right).toBeLessThanOrEqual(size(tab.gap));
  });
  it("leave the marks as they were", () => {
    expect(declared(".studio-stack-dots button span")).toMatchObject({ width: "5px", height: "5px" });
    expect(declared(".studio-stack-dots .studio-dot-active span").width).toBe("15px");
    expect(declared(".studio-stack-play").background).toBe("transparent");
  });
});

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
  it("show in full in a dialog's title, breaking inside a word", () => {
    const title = declared(".studio-dialog-header h2");
    expect(title["overflow-wrap"]).toBe("anywhere");
    for (const cut of ["-webkit-line-clamp", "overflow", "text-overflow", "max-height"])
      expect(title[cut], cut).toBeUndefined();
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

describe("names a person gave", () => {
  const appCss = readFileSync(new URL("../../../../server/auth/ui/app.css", import.meta.url), "utf8");
  const NOT_NAMES = {
    "studio.css": [
      ".studio-search-bar > span",
      ".studio-panel-title strong",
      ".studio-snapshot small",
      ".studio-row-label > :is(label, span)",
      ".studio-section-summary",
      ".studio-action-detail",
      ".studio-block .studio-chart-note",
      ".studio-log-source",
      ".studio-log-message",
      ".studio-edit-bar-note",
      ".studio-filler-heading .studio-filler-text",
      ".studio-card-error-compact .studio-card-error-line",
    ],
    "app.css": [".preview-tile-head > span:last-child"],
  };
  const cutting = (text) =>
    rulesOf(text)
      .filter(
        ({ values }) =>
          values["text-overflow"]?.includes("ellipsis") || values["-webkit-line-clamp"] || values["line-clamp"],
      )
      .flatMap(({ selectors }) => selectors);
  it("are cut with an ellipsis or a line clamp nowhere but in the listed text that is not a name", () => {
    expect(cutting(css)).toEqual(NOT_NAMES["studio.css"]);
    expect(cutting(appCss)).toEqual(NOT_NAMES["app.css"]);
  });
  it.each([
    ".studio-card-name strong",
    ".studio-card .studio-card-name strong",
    ".studio-card-name small",
    ".studio-card-name .studio-card-note",
    ".studio-icon-option span",
    ".studio-icon-value",
    ".studio-background-name",
    ".studio-select-text",
    ".studio-select-list > li",
    ".studio-find-text strong",
    ".studio-find-text small",
  ])("wrap in %s, also inside a narrow card", (selector) => {
    for (const { selectors, values } of rules.filter((entry) =>
      entry.selectors.some((each) => each === selector || each.endsWith(` ${selector}`)),
    )) {
      expect(values["white-space"], selectors.join()).not.toBe("nowrap");
      for (const cut of ["text-overflow", "-webkit-line-clamp", "line-clamp"]) expect(values[cut], cut).toBeUndefined();
    }
  });
  it("wraps a Heading that no longer fits on one line instead of cutting it", () => {
    const wrapped = declared(".studio-filler-heading[data-wrap] .studio-filler-text");
    expect(wrapped).toMatchObject({ "white-space": "normal", "text-overflow": "clip", overflow: "visible" });
    expect(declared(".studio-filler-heading[data-wrap]")).toMatchObject({ "container-type": "normal", height: "auto" });
  });
});

describe("widget dialog", () => {
  it("leaves the preview caption clear of the tab bar, which reaches up over the gap", () => {
    const gap = Number(/gap: (\d+)px;/.exec(rule(".studio-widget-layout"))[1]);
    const reach = Number(/margin: -(\d+)px/.exec(rule(".studio-editor-tabbar"))[1]);
    expect(gap).toBeGreaterThanOrEqual(reach);
  });
});

describe("one look on the dashboard and on Studio's own pages", () => {
  const pages = rulesOf(readFileSync(new URL("../../../../server/auth/ui/app.css", import.meta.url), "utf8"));
  const pick = (values, names) => names.map((name) => values[name]);

  it("loads the shared control styles before the editor's own", () => {
    const app = readFileSync(new URL("../../pages/_app.jsx", import.meta.url), "utf8");
    const shared = app.indexOf('import "styles/studio-ui.css";\n');
    expect(shared).toBeGreaterThan(-1);
    expect(shared).toBeLessThan(app.indexOf('import "styles/studio.css";\n'));
  });

  it("draws the top bar with the same height, padding and font, across the whole window", () => {
    const bar = declared(".studio-topbar");
    const theirs = declared(".top-bar", "", pages);
    const shared = ["min-height", "display", "align-items", "gap", "padding"];
    expect(bar["min-height"]).toBe("56px");
    expect([bar.height, theirs.height]).toEqual([undefined, undefined]);
    expect(pick(bar, shared)).toEqual(pick(theirs, shared));
    expect(declared(".studio-topbar", PHONE).padding).toBe(declared(".top-bar", PHONE, pages).padding);
    expect(declared("body", "", pages).font).toContain(bar["font-family"]);
    expect(bar).toMatchObject({ width: "100vw", "margin-left": "calc(50% - 50vw)" });
  });
  it("draws grouped lists with the same heading row, corners and hairlines", () => {
    const head = ["display", "align-items", "gap", "min-height", "padding"];
    expect(declared(".studio-group-head")["min-height"]).toBe("28px");
    expect(pick(declared(".studio-group-head"), head)).toEqual(pick(declared(".group-head", "", pages), head));
    const body = ["overflow", "border-radius"];
    expect(declared(".studio-group-body")["border-radius"]).toBe("14px");
    expect(pick(declared(".studio-group-body"), body)).toEqual(pick(declared(".group-body", "", pages), body));
    expect(declared(".studio-group-body > * + *")["border-top"]).toBe("1px solid var(--studio-line)");
    expect(declared(".group-body > * + *", "", pages)["border-top"]).toBe("1px solid var(--line)");
  });
});

describe("top bar", () => {
  it("narrows the search bar for the page tabs before they fold into the more menu", () => {
    expect(declared(".studio-search-bar").flex).toBe(
      "0 1 clamp(240px, calc(100% - 2 * var(--studio-start-need, 0px) - 24px), min(44%, 560px))",
    );
  });
  it("puts the start group's items on the bar's own row on a phone, with the page tabs on the next", () => {
    expect(declared(".studio-top-start", PHONE).display).toBe("contents");
    expect(declared(".studio-topbar:has(.studio-pages)", PHONE)["flex-wrap"]).toBe("wrap");
    expect(declared(".studio-topbar .studio-pages", PHONE)).toMatchObject({
      order: "3",
      flex: "1 0 calc(100% + 24px)",
    });
  });
});

describe("Homepage's own widgets inside a card", () => {
  const BODY = ".studio-native-content";

  it("keep a vertical swipe to themselves only when their content scrolls", () => {
    expect(declared(`${BODY}[data-studio-scroll-y]`)["overscroll-behavior"]).toBe("contain");
    const others = rules.filter(
      ({ selectors, values }) =>
        Object.keys(values).some((name) => name.startsWith("overscroll-behavior")) &&
        selectors.some((selector) => selector.endsWith(BODY)),
    );
    expect(others).toEqual([]);
  });
  it("sit in the middle, yet scroll from their top when taller than the card", () => {
    const holder = declared(`${BODY}:has(> .widget-container)`);
    expect(holder).toEqual({ display: "flex", "flex-direction": "column" });
    expect(declared(`${BODY} > .widget-container`)["margin-block"]).toBe("auto");
  });
  it("start no text selection when held on a touch screen, except in a field", () => {
    expect(declared(BODY, TOUCH)).toMatchObject({
      "-webkit-user-select": "none",
      "user-select": "none",
      "-webkit-touch-callout": "none",
    });
    expect(
      declared(`${BODY} :is(input, textarea, [contenteditable]:not([contenteditable="false"]))`, TOUCH),
    ).toMatchObject({ "-webkit-user-select": "text", "user-select": "text" });
  });
  it("keep the iOS preview menu on their links", () => {
    expect(declared(`${BODY} a[href]`, TOUCH)["-webkit-touch-callout"]).toBe("default");
  });
  it("break a greeting's long word inside the card", () => {
    expect(declared(`${BODY} .information-widget-greeting`)["overflow-wrap"]).toBe("anywhere");
  });
});

describe("dialogs", () => {
  it("wrap a staged backup's long file name in the discard prompt", () => {
    expect(declared(".studio-discard-prompt :is(h3, p)")["overflow-wrap"]).toBe("anywhere");
  });
  it("drop the appearance preview when it would cut off a row of five choices", () => {
    const narrow = "(max-width: 820px)";
    expect(declared(".studio-appearance-layout", narrow)["grid-template-columns"]).toBe("minmax(0, 1fr)");
    expect(declared(".studio-appearance-preview", narrow).display).toBe("none");
  });
  it("keep a section's heading free of the dialog's own heading margins", () => {
    expect(declared(".studio-dialog h3").margin).toBe("27px 0 13px");
    expect(declared(".studio-dialog .studio-section-heading").margin).toBe("0");
    const at = (selector) => rules.findIndex(({ selectors }) => selectors.includes(selector));
    expect(at(".studio-dialog .studio-section-heading")).toBeGreaterThan(at(".studio-dialog h3"));
  });
  it("keep the line above an action row that follows another row", () => {
    expect(declared(".studio-action-row").border).toBe("0");
    expect(declared(".studio-group-body > * + .studio-action-row")["border-top"]).toBe("1px solid var(--studio-line)");
  });
  it("shorten a long icon name so the Choose button stays in the panel", () => {
    expect(declared(".studio-icon-current")["min-width"]).toBe("0");
    expect(declared(".studio-icon-value")["min-width"]).toBe("0");
  });
  it("bring a form that just opened clear of the sticky header and footer", () => {
    for (const form of [".studio-save-as", ".studio-connection-form"])
      expect(declared(form)["scroll-margin"], form).toBe("96px 0 96px");
  });
  it("keep a choice's options on one line on a phone, each wrapping inside its own button", () => {
    const phone = "(max-width: 560px)";
    const row = ":is(.studio-look-editor, .studio-appearance, .studio-dialog) .studio-row-control > .studio-segmented";
    expect(declared(row, phone)).toMatchObject({ "flex-wrap": "nowrap", "justify-self": "stretch" });
    for (const button of [
      ".studio-look-editor .studio-segmented > button",
      ":is(.studio-appearance, .studio-dialog) .studio-row-control > .studio-segmented > button",
    ]) {
      expect(declared(button, phone), button).toMatchObject({
        flex: "1 1 auto",
        "min-width": "0",
        "white-space": "normal",
      });
    }
  });
  it("give up the side padding of a choice's buttons on the narrowest phones", () => {
    for (const button of [
      ".studio-look-editor .studio-segmented > button",
      ":is(.studio-appearance, .studio-dialog) .studio-row-control > .studio-segmented > button",
    ])
      expect(declared(button, "(max-width: 380px)")["padding-inline"], button).toBe("2px");
  });
  it("float a dropdown's list over the dialog, so a group's rounded corners never cut it off", () => {
    expect(declared(".studio-group-body").overflow).toBe("hidden");
    expect(declared(".studio-select-list").position).toBe("fixed");
  });
});

describe("reduced motion", () => {
  it("stops movement when the viewer chose it, or their device asks and they didn't choose full motion", () => {
    const still = { "scroll-behavior": "auto", transition: "none", animation: "none" };
    for (const part of [".studio-app *", ".studio-dialog *"])
      for (const [selector, media] of [
        [`:root[data-motion="reduced"] ${part}`, ""],
        [`:root:not([data-motion="full"]) ${part}`, "(prefers-reduced-motion: reduce)"],
      ]) {
        expect(declared(selector, media), selector).toEqual(still);
        const [own] = rules.filter((entry) => entry.media === media && entry.selectors.includes(selector));
        expect(own.important.sort(), selector).toEqual(Object.keys(still).sort());
      }
  });
});

describe("cards", () => {
  it("underline a title only under a real pointer, never after a tap", () => {
    const underlined = rules.filter(
      ({ selectors, values }) =>
        values["text-decoration"] === "underline" &&
        selectors.some((selector) => /studio-card-(identity|name)/.test(selector)),
    );
    expect(underlined.map(({ media }) => media)).toEqual(["(hover: hover)"]);
  });
  it("scale every size in a block with the card's text", () => {
    const sizes = /^(font-size|padding|margin|gap|row-gap|column-gap|height|min-height)/;
    const blocks = rules.filter(({ selectors }) =>
      selectors.some((selector) =>
        /\.studio-(blocks?|value(-number|-label|-unit)?|log-(line|level|source|message))(?![-\w:])/.test(selector),
      ),
    );
    const found = blocks.flatMap(({ selectors, values }) =>
      Object.entries(values)
        .filter(([name, value]) => sizes.test(name) && /\d(px|rem)\b/.test(value))
        .map(([name, value]) => ({
          where: `${selectors[0]} ${name}: ${value}`,
          scaled: value.includes("var(--s, 1)"),
        })),
    );
    expect(found.length).toBeGreaterThan(9);
    expect(found.filter(({ scaled }) => !scaled).map(({ where }) => where)).toEqual([]);
  });
  it("wrap a name before its number in a list of values", () => {
    const list = '.studio-block[data-type="numbers"][data-arrange="list"]';
    expect(declared(`${list} .studio-value-number`).flex).toBe("none");
    expect(declared(".studio-value-label")).toMatchObject({ "min-width": "0", "overflow-wrap": "anywhere" });
  });
  it("show an arrow after a log line that opens, on screens that can't hover", () => {
    expect(declared("a.studio-log-line::after", NO_HOVER).content).toBe('"›"');
  });
  it("never scroll when made of blocks, while a widget's own content still does", () => {
    expect(declared(".studio-native-content").overflow).toBe("auto");
    expect(
      declared(".studio-native-content:has(> .studio-card .studio-blocks):not(:has(.studio-card-content))").overflow,
    ).toBe("clip");
  });
  it("wrap a chart's legend onto more lines", () => {
    expect(declared(".studio-chart-foot .studio-chart-legend")).toMatchObject({
      "flex-wrap": "wrap",
      "min-width": "0",
    });
  });
  it("keep the time of the last reading off a chart, a status history and a stack's buttons", () => {
    for (const card of [".studio-stacked-panel", ".studio-panel:has(.studio-chart, .studio-status-history)"])
      expect(declared(`${card} .studio-freshness`), card).toEqual({ top: "8px", bottom: "auto" });
  });
  it("hide an empty note or picture from everyone who isn't editing", () => {
    expect(declared(".studio-app:not(.studio-edit-mode) .studio-panel:has(.studio-filler-hint)").visibility).toBe(
      "hidden",
    );
  });
});

describe("editing a dashboard", () => {
  const CONTROLS = ":is(.studio-panel-header, .studio-resize-handle, .studio-select-corner)";
  const NO_LOGO = `${SINGLE_IN_EDIT}:not(:has(.studio-card-head:not([data-logo="above"]) .studio-card-logo))`;

  it("keeps the status message clear of the canvas's dashed outline", () => {
    const outline = Number.parseFloat(declared(".studio-edit-mode .studio-canvas")["outline-offset"]);
    expect(outline).toBeGreaterThan(0);
    const margin = Number.parseFloat(declared(".studio-edit-mode .studio-status-message")["margin-bottom"]);
    expect(margin).toBeGreaterThan(outline);
  });
  it("places the select box from the same size that Move and Edit have", () => {
    const button = declared(".studio-edit-mode .studio-panel-header .studio-icon-button");
    expect(button).toMatchObject({ width: "var(--studio-card-tool)", "min-width": "var(--studio-card-tool)" });
    expect(declared(".studio-edit-mode")["--studio-card-tool"]).toBe("36px");
    expect(declared(".studio-edit-mode", TOUCH)["--studio-card-tool"]).toBe("44px");
  });
  it("moves the select box beside Move and Edit on a card with no logo in its corner", () => {
    const box = "> .studio-panel-slide > .studio-select-corner";
    expect(declared(`${NO_LOGO} ${box}`)).toEqual({
      "--studio-card-tools": "2",
      top: "var(--studio-card-tool-edge)",
      left: "auto",
      right: "calc(var(--studio-card-tool-edge) + var(--studio-card-tools) * (var(--studio-card-tool) + 4px))",
    });
    expect(declared(`${NO_LOGO}:not(:has(.studio-panel-header > button + button)) ${box}`)["--studio-card-tools"]).toBe(
      "1",
    );
  });
  it("hides the response time and the logo in place under the controls, so the name keeps its width", () => {
    const shown = ":is(:focus-within, .studio-selected, .studio-tools-shown)";
    const logo = '.studio-card-head:not([data-logo="above"]) .studio-card-logo';
    expect(declared(`${PANEL_IN_EDIT}${shown} .studio-card-tags`)).toEqual({ visibility: "hidden" });
    expect(declared(`${SINGLE_IN_EDIT}${shown} ${logo}`)).toEqual({ opacity: "0" });
    expect(declared(`${PANEL_IN_EDIT}:hover .studio-card-tags`, "(hover: hover)")).toEqual({ visibility: "hidden" });
    expect(declared(`${SINGLE_IN_EDIT}:hover ${logo}`, "(hover: hover)")).toEqual({ opacity: "0" });
  });
  it("shows controls on a touch screen only on the widget last tapped, selected or focused", () => {
    const resting = ":not(.studio-tools-shown):not(:focus-within):not(.studio-selected)";
    expect(declared(`${SINGLE_IN_EDIT}${resting} > .studio-panel-slide > ${CONTROLS}`, NO_HOVER)).toEqual({
      opacity: "0",
      "pointer-events": "none",
    });
  });
  it("hides Tidy up's word but not its name on a phone, and keeps the word Widgets", () => {
    const hidden = rules.filter(({ selectors }) =>
      selectors.includes(".studio-edit-bar .studio-edit-bar-label:not(.studio-edit-bar-label-kept)"),
    );
    expect(hidden).toHaveLength(1);
    expect(hidden[0].media).toMatch(/max-width/);
    expect(hidden[0].values).toMatchObject({ position: "absolute", width: "1px", "clip-path": "inset(50%)" });
    expect(hidden[0].values).not.toHaveProperty("display");
    expect(hidden[0].values).not.toHaveProperty("visibility");
  });
  it("selects widgets without selecting their text, while a field inside still takes text", () => {
    expect(declared(PANEL_IN_EDIT)).toMatchObject({ "-webkit-user-select": "none", "user-select": "none" });
    expect(declared(`${PANEL_IN_EDIT} :is(input, textarea)`)).toMatchObject({
      "-webkit-user-select": "text",
      "user-select": "text",
    });
  });
  it("makes the controls 44px targets on touch, with a resize corner low enough to miss them", () => {
    const target = { width: "44px", height: "44px" };
    expect(declared(".studio-select-target.studio-select-corner", TOUCH)).toMatchObject(target);
    expect(declared(".studio-edit-mode", TOUCH)["--studio-card-tool"]).toBe("44px");
    expect(declared(".studio-edit-mode .studio-panel-header .studio-icon-button", TOUCH).height).toBe("44px");
    expect(declared(".studio-edit-mode .studio-resize-handle", TOUCH)).toMatchObject({ width: "44px", height: "36px" });
  });
  it("leaves room beside a stacked widget's name for the stack's Move and Edit", () => {
    expect(declared(".studio-edit-mode .studio-stacked-panel .studio-card-tags")).toEqual({
      visibility: "hidden",
      "min-width": "calc(var(--studio-stack-tool, 30px) * 2 + 4px)",
    });
    expect(declared(".studio-stack-tools .studio-icon-button").width).toBe("30px");
  });
  it("clears the controls off a widget while it is being resized", () => {
    expect(
      declared(
        ".studio-edit-mode.studio-resizing .studio-panel > .studio-panel-slide > :is(.studio-panel-header, .studio-select-corner)",
      ),
    ).toEqual({ opacity: "0", "pointer-events": "none" });
  });
});

describe("fields on a touch screen", () => {
  it("have text of at least 16px, so iOS doesn't zoom the page into them", () => {
    const touch = "(hover: none) and (pointer: coarse)";
    const typed = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])';
    for (const field of [typed, "select", "textarea"])
      expect(declared(field, touch)["font-size"], field).toBe("max(16px, 1em)");
    expect(css).toMatch(/font-size: max\(16px, 1em\) !important;/);
  });
});

describe("the Investigate button on a card", () => {
  const button = declared(".studio-investigate-button.studio-icon-button");
  const room = declared(".studio-investigable");
  it("has the size of the editor's Edit button, with a mouse and on a touch screen", () => {
    const edit = declared(".studio-edit-mode .studio-panel-header .studio-icon-button");
    expect(button.width).toBe(edit.width);
    expect(room["--studio-card-tool"]).toBe("36px");
    expect(room["--studio-card-tool-height"]).toBe(edit.height);
    const touch = declared(".studio-investigable", TOUCH);
    expect(touch["--studio-card-tool"]).toBe("44px");
    expect(touch["--studio-card-tool-height"]).toBe(
      declared(".studio-edit-mode .studio-panel-header .studio-icon-button", TOUCH).height,
    );
  });
  it("gives the status dot a row with the same centre at every text size", () => {
    const tags = declared(".studio-investigable .studio-card .studio-card-tags");
    expect(tags.height).toBe("var(--studio-investigate-row)");
    expect(tags["min-height"]).toBe("0");
    expect(declared(".studio-panel .studio-native-content").padding).toBe("14px 16px 14px");
    expect(room["--studio-investigate-row"]).toBe(
      "calc(2 * var(--studio-card-tool-edge) + var(--studio-card-tool-height) - 28px)",
    );
  });
});
