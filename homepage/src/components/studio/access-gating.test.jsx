// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import StudioBoard from "./board";

vi.mock("./native-panel", () => ({ default: () => <output>native</output> }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }) => <a {...props}>{children}</a>,
}));

const CONFIG = "a".repeat(64);
const boardState = {
  revision: "before",
  configurationRevision: CONFIG,
  board: {
    version: 2,
    columns: 12,
    panels: [
      {
        id: "clock",
        title: "Clock",
        group: "Information",
        kind: "informationWidget",
        rect: { x: 0, y: 0, w: 4, h: 3 },
      },
      {
        id: "found",
        title: "Found",
        group: "Discovered",
        kind: "service",
        rect: { x: 4, y: 0, w: 4, h: 3 },
        nativeLocator: { discovered: true },
      },
    ],
    stacks: [],
  },
  discoveredSources: [],
  hiddenDiscoveredIds: [],
};

function mount(access, mode = "live", state = boardState) {
  const fetch = vi.fn(async (path, options) => {
    let value = state;
    if (path === "/studio/api/access") value = access;
    if (path === "/studio/api/library" && !options?.method)
      value = {
        scopes: ["me", "dashboard", "everyone"],
        looks: [],
        widgets: [{ id: "w1", scope: "everyone", name: "Edge firewall", type: "pfsense" }],
      };
    if (path === "/studio/catalog.json") value = { service: [{ type: "pfsense", name: "pfSense" }], info: [] };
    if (path === "/studio/api/appearance" && !options?.method)
      value = { revision: "before", settings: { theme: "dark" } };
    return { ok: true, status: 200, json: async () => value };
  });
  vi.stubGlobal("fetch", fetch);
  const onLeave = vi.fn();
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <StudioBoard
        nativeData={{ configurationRevision: CONFIG }}
        settings={{ title: "Shared dashboard" }}
        onNativeChange={async () => ({ configurationRevision: CONFIG })}
        onSearch={vi.fn()}
        mode={mode}
        onLeave={onLeave}
      />
    </SWRConfig>,
  );
  return { fetch, onLeave };
}
const user = { displayName: "Sam", username: "sam", role: "member" };

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("dashboard controls follow the sign-in access level", () => {
  it("every level sees a live dashboard with the top bar and no editing controls", async () => {
    for (const access of [
      { authEnabled: true, level: "view", user, dashboard: { name: "Family" } },
      { authEnabled: true, level: "admin", user: { ...user, role: "admin" }, dashboard: { name: "Family" } },
    ]) {
      const view = mount(access);
      await waitFor(() => expect(screen.getAllByLabelText("Search")[0]).toBeEnabled());
      expect(screen.getByText("Family", { selector: ".studio-switcher-name" })).toBeInTheDocument();
      for (const name of ["Edit dashboard", "Add widget", "Done"]) expect(screen.queryByText(name)).toBeNull();
      expect(screen.queryByLabelText("Dashboard settings")).toBeNull();
      expect(screen.queryByLabelText("Edit Found")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Family. Open the menu" }));
      expect(screen.getByRole("menuitem", { name: "All dashboards" })).toHaveAttribute("href", "/studio/dashboards");
      expect(Boolean(screen.queryAllByRole("menuitem", { name: "Administration" }).length)).toBe(
        access.level === "admin",
      );
      fireEvent.click(screen.getByLabelText("Account: Sam"));
      expect(screen.getByRole("menuitem", { name: "My account" })).toHaveAttribute("href", "/studio/account");
      expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
      view.onLeave.mockClear();
      cleanup();
    }
  });

  it("a viewer who opens the editor page is sent back without seeing edit controls", async () => {
    const { onLeave } = mount({ authEnabled: true, level: "view", user }, "edit");
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("an arranger can move panels on the editor page and change the appearance on the settings page, but not edit widgets", async () => {
    const edit = mount({ authEnabled: true, level: "arrange", user }, "edit");
    await waitFor(() => expect(screen.getByText("Done", { selector: "button" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Widgets" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Saved widgets" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a saved widget" });
    expect(await within(dialog).findByText("Edge firewall")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Integrations" })).toBeNull();
    expect(within(dialog).queryByText("Manage saved widgets")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByLabelText("Edit Clock")).toBeNull();
    expect(screen.getByLabelText("Edit Found")).toBeInTheDocument();
    expect(edit.fetch.mock.calls.some(([path]) => path === "/studio/api/state")).toBe(false);
    cleanup();
    const settings = mount({ authEnabled: true, level: "arrange", user }, "settings");
    expect(await screen.findByText("Save appearance")).toBeInTheDocument();
    expect(settings.fetch.mock.calls.some(([path]) => path === "/studio/api/state")).toBe(false);
  });

  it("Edit stack offers Configure only for the widgets this level may edit", async () => {
    const stacked = structuredClone(boardState);
    stacked.board.stacks = [
      {
        id: "pair",
        panelIds: ["clock", "found"],
        rect: { x: 0, y: 0, w: 4, h: 3 },
        playback: { intervalMs: 5000, manualHoldMs: 30000, transition: "slide", autoplay: false },
      },
    ];
    stacked.board.panels[1].rect = { ...stacked.board.panels[0].rect };
    for (const [access, offered] of [
      [{ authEnabled: true, level: "arrange", user }, ["Configure Found"]],
      [{ authEnabled: false, level: "admin", user: null }, ["Configure Clock", "Configure Found"]],
    ]) {
      mount(access, "edit", stacked);
      await waitFor(() => expect(screen.getByText("Done", { selector: "button" })).toBeEnabled());
      fireEvent.click(screen.getAllByRole("button", { name: /^Edit stack/ })[0]);
      const dialog = await screen.findByRole("dialog", { name: "Edit widget stack" });
      const configure = within(dialog)
        .queryAllByRole("button", { name: /^Configure / })
        .map((button) => button.getAttribute("aria-label"));
      expect(configure, access.level).toEqual(offered);
      cleanup();
    }
  });

  it("an administrator, or a server without sign-in, gets every editor control and no account menu without sign-in", async () => {
    mount({ authEnabled: false, level: "admin", user: null }, "edit");
    await waitFor(() => expect(screen.getByRole("button", { name: "Widgets" })).toBeEnabled());
    expect(screen.getByLabelText("Edit Clock")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Account/)).toBeNull();
    expect(screen.queryByText("Dashboards", { selector: "a" })).toBeNull();
  });
});
