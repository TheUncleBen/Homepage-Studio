// @vitest-environment jsdom
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contrastRatio } from "./appearance.mjs";
import { cardFits, publishFit } from "./card-look";
import PanelHost, { CardPreview } from "./panel-host";

import { SettingsContext } from "utils/contexts/settings";

vi.mock("./native-panel", () => ({ default: () => null }));

const PANEL = 200;
const BOX = 180;
let natural;
let observers;
beforeEach(() => {
  natural = 100;
  observers = [];
  cardFits.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        this.callback = callback;
        this.seen = new Set();
        observers.push(this);
      }
      observe(element) {
        this.seen.add(element);
      }
      disconnect() {
        this.seen.clear();
      }
    },
  );
  const size = (prototype, key, read) =>
    vi.spyOn(prototype, key, "get").mockImplementation(function measured() {
      return read(this);
    });
  size(HTMLElement.prototype, "offsetHeight", (element) => (element.matches(".studio-panel") ? PANEL : 0));
  size(Element.prototype, "clientHeight", (element) => (element.matches(".studio-native-content") ? BOX : 0));
  size(Element.prototype, "scrollHeight", (element) => {
    if (!element.matches(".studio-native-content")) return 0;
    return element.style.height === "0px" ? natural : Math.max(natural, BOX);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const resized = (element) =>
  act(() => observers.filter((one) => one.seen.has(element)).forEach((one) => one.callback([])));

const information = (type, id = "info") => ({
  id,
  title: "Info",
  kind: "informationWidget",
  nativeLocator: { type, index: 0 },
});
const Native = () => <div data-testid="content">content</div>;
const host = (panel, props = {}) => (
  <PanelHost panel={panel} data={{}} rect={{ width: 320, height: PANEL }} renderNative={Native} {...props} />
);
const need = (id = "info") => cardFits.get(id)?.need;

describe("how tall an information widget needs to be", () => {
  it("is asked for by widgets without a card, not by those that scroll or fill theirs", () => {
    natural = 300;
    render(host(information("resources")));
    expect(cardFits.get("info")).toEqual({ need: 320, fits: false });
    for (const type of ["kubernetes", "longhorn", "picture", "spacer"]) {
      render(host(information(type, type)));
      expect(cardFits.has(type), type).toBe(false);
    }
    render(host({ ...information("resources", "service"), kind: "service" }));
    expect(cardFits.has("service")).toBe(false);
    render(host(information("resources", "carded"), { renderNative: () => <div className="studio-card" /> }));
    expect(cardFits.has("carded")).toBe(false);
  });

  it("is the content's own height, never the box it was given, and goes down again", () => {
    render(host(information("resources")));
    const content = screen.getByTestId("content");
    expect(need()).toBe(PANEL - BOX + 100);
    natural = 400;
    resized(content);
    expect(need()).toBe(PANEL - BOX + 400);
    natural = 120;
    resized(content);
    expect(need()).toBe(PANEL - BOX + 120);
    expect(content.parentElement.style.height).toBe("");
  });

  it("follows content that takes the place of what was first drawn", async () => {
    render(host(information("resources")));
    const body = screen.getByTestId("content").parentElement;
    const late = document.createElement("div");
    await act(async () => body.replaceChildren(late));
    natural = 260;
    resized(late);
    expect(need()).toBe(PANEL - BOX + 260);
    expect(body.dataset.studioScrollY).toBe("");
    natural = 100;
    resized(late);
    expect(body.dataset.studioScrollY).toBeUndefined();
  });

  it("is asked for once the same panel turns into a widget that should grow", () => {
    natural = 300;
    const { rerender } = render(host(information("picture")));
    expect(need()).toBeUndefined();
    rerender(host(information("resources")));
    expect(need()).toBe(320);
  });
});

describe("the widget dialog's preview", () => {
  it("grows past the widget's height when its settings need more, and only then", () => {
    render(
      <CardPreview
        panel={{ ...information("resources", "shown"), rect: { w: 6, h: 4 } }}
        data={{}}
        renderNative={Native}
      />,
    );
    const preview = screen.getByRole("region", { name: "Preview of Info" });
    const given = Number.parseFloat(preview.style.height);
    expect(given).toBeGreaterThan(0);
    act(() => publishFit("preview:shown", { need: given + 75 }));
    expect(preview.style.height).toBe(`${given + 75}px`);
    act(() => publishFit("preview:shown", { need: given - 10 }));
    expect(preview.style.height).toBe(`${given}px`);
  });
});

describe("holding a widget in the editor", () => {
  const Content = () => (
    <>
      <p>plain</p>
      <button type="button">native button</button>
      <div data-testid="sideways" style={{ overflowX: "auto" }}>
        <span>wide</span>
      </div>
    </>
  );
  const mount = (props) => {
    vi.useFakeTimers();
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function width() {
      return this.matches('[data-testid="sideways"]') ? 900 : 0;
    });
    const onLongPress = vi.fn();
    const view = render(
      host(
        { id: "held", title: "Held", kind: "service" },
        { editing: true, onLongPress, onManipulate: vi.fn(), renderNative: Content, ...props },
      ),
    );
    const hold = (target, pointerType = "touch") => {
      const pointer = { pointerId: 1, pointerType, isPrimary: true, button: 0, clientX: 5, clientY: 6 };
      fireEvent.pointerDown(target, pointer);
      act(() => vi.advanceTimersByTime(500));
      fireEvent.pointerUp(target, pointer);
      const calls = onLongPress.mock.calls.map(([id]) => id);
      onLongPress.mockClear();
      return calls;
    };
    return { ...view, onLongPress, hold };
  };

  it("selects it by a touch on its body, but not by a mouse or on content that uses the touch itself", () => {
    const { container, hold } = mount();
    expect(hold(screen.getByText("plain"))).toEqual(["held"]);
    expect(hold(screen.getByText("plain"), "mouse")).toEqual([]);
    expect(hold(screen.getByText("native button"))).toEqual([]);
    expect(hold(screen.getByText("wide"))).toEqual([]);
    expect(hold(container.querySelector(".studio-resize-handle"))).toEqual([]);
    expect(hold(container.querySelector(".studio-panel-header"))).toEqual(["held"]);
  });

  it("selects the stack when the widget is in one", () => {
    const stack = { id: "stack", panelIds: ["held", "other"], playback: { transition: "none" } };
    expect(mount({ stack }).hold(screen.getByText("plain"))).toEqual(["stack"]);
  });

  it("opens nothing more for the context menu that follows a touch hold", () => {
    const { hold, onLongPress } = mount();
    const plain = screen.getByText("plain");
    const contextMenu = () => {
      const event = createEvent.contextMenu(plain);
      fireEvent(plain, event);
      return event.defaultPrevented;
    };
    expect(hold(plain)).toEqual(["held"]);
    expect(contextMenu()).toBe(true);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(contextMenu()).toBe(true);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it.each(["soft", "medium", "strong"])("gives status text 4.5:1 on a %s solid card in light mode", (strength) => {
    for (const colour of ["#3355aa", "#d9a33b", "#3fb27f", "#c4554d", "#888888"]) {
      const { unmount } = render(
        <SettingsContext.Provider value={{ settings: { studioTheme: { mode: "light" } } }}>
          <CardPreview
            panel={{ ...information("resources"), rect: { w: 6, h: 4 }, look: { fill: "solid", colour, strength } }}
            data={{}}
            renderNative={Native}
          />
        </SettingsContext.Provider>,
      );
      const { style } = screen.getByRole("region", { name: "Preview of Info" });
      const fill = style.getPropertyValue("--card-fill");
      expect(fill).toMatch(/^#\w{6}$/);
      for (const name of ["good", "warn", "problem"]) {
        const text = style.getPropertyValue(`--card-${name}`);
        expect(text, name).toMatch(/^#\w{6}$/);
        expect(contrastRatio(text, fill), `${colour} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
      unmount();
    }
  });
});
