// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import StudioBoard from "./board";

vi.mock("./native-panel", () => ({ default: () => null }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }) => <a {...props}>{children}</a>,
}));

const REVISION = "a".repeat(64);
const state = {
  revision: "before",
  configurationRevision: REVISION,
  board: {
    version: 3,
    columns: 24,
    panels: [{ id: "clock", title: "Clock", kind: "informationWidget", rect: { x: 0, y: 0, w: 8, h: 6 } }],
    stacks: [],
  },
  settingsConfig: { title: "My dashboard" },
  servicesYaml: "[]\n",
  widgetsYaml: "[]\n",
  settingsYaml: "title: My dashboard\n",
  services: [],
  infoWidgets: [{ id: "clock", type: "datetime", config: { locale: "en-US" } }],
};
const catalog = {
  info: [{ type: "datetime", name: "Clock", fields: [{ key: "locale", label: "Locale", type: "string" }] }],
  service: [],
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path) => {
      let value = state;
      if (path === "/studio/catalog.json") value = catalog;
      else if (path === "/studio/api/access") value = { authEnabled: false, level: "admin", user: null };
      else if (path === "/studio/api/backups") value = [];
      return { ok: true, status: 200, json: async () => value };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Duplicate in a widget's dialog", () => {
  const openClock = async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <StudioBoard
          nativeData={{ configurationRevision: REVISION }}
          settings={{ title: "My dashboard" }}
          onNativeChange={vi.fn()}
          onSearch={vi.fn()}
          onInteractionBlocked={vi.fn()}
          mode="edit"
          onLeave={vi.fn()}
        />
      </SWRConfig>,
    );
    await waitFor(() => expect(screen.getByText("Done", { selector: "button" })).toBeEnabled());
    fireEvent.click(screen.getByLabelText(/^Edit Clock/));
    return screen.findByLabelText("Locale");
  };
  const duplicate = () => {
    fireEvent.click(screen.getByLabelText("More actions"));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Duplicate"));
  };

  it("asks before it discards changes that aren't saved", async () => {
    const locale = await openClock();
    fireEvent.change(locale, { target: { value: "sv-SE" } });
    duplicate();
    expect(screen.queryByText("Add to dashboard")).toBeNull();
    expect(screen.getByLabelText("Locale")).toHaveValue("sv-SE");
    fireEvent.click(screen.getByText(/^Discard/, { selector: "button" }));
    expect(await screen.findByText("Add to dashboard")).toBeInTheDocument();
    expect(screen.getByLabelText("Locale")).toHaveValue("en-US");
  });

  it("opens the copy at once when nothing has changed", async () => {
    await openClock();
    duplicate();
    expect(await screen.findByText("Add to dashboard")).toBeInTheDocument();
  });
});
