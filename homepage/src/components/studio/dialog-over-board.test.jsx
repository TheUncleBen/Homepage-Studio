// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import StudioBoard from "./board";

vi.mock("./native-panel", () => ({
  default: ({ panel }) => <input aria-label={`Native state ${panel.id}`} />,
}));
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
    panels: ["clock", "search"].map((id, index) => ({
      id,
      title: id,
      group: "Information",
      kind: "informationWidget",
      rect: { x: index * 8, y: 0, w: 8, h: 6 },
    })),
    stacks: [],
  },
  settingsConfig: {},
  servicesYaml: "[]\n",
  widgetsYaml: "[]\n",
  settingsYaml: "{}\n",
  services: [],
  infoWidgets: [
    { id: "clock", type: "datetime", config: {} },
    { id: "search", type: "search", config: {} },
  ],
};
const answers = {
  "/studio/catalog.json": { info: [], service: [] },
  "/studio/api/access": { authEnabled: false, level: "admin", user: null },
  "/studio/api/backups": [],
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
    vi.fn(async (path) => ({ ok: true, status: 200, json: async () => answers[path] ?? state })),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("a dialog over the dashboard", () => {
  it("leaves every widget behind it mounted, with what was typed there, while it opens and closes", async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <StudioBoard
          nativeData={{ configurationRevision: REVISION }}
          settings={{}}
          onNativeChange={vi.fn()}
          onSearch={vi.fn()}
          onInteractionBlocked={vi.fn()}
          mode="edit"
          onLeave={vi.fn()}
        />
      </SWRConfig>,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Done", exact: true })).toBeEnabled());
    const widgets = () => ["clock", "search"].map((id) => screen.getByLabelText(`Native state ${id}`));
    const before = widgets();
    fireEvent.change(before[1], { target: { value: "half typed" } });
    const unchanged = () => {
      widgets().forEach((widget, index) => expect(widget).toBe(before[index]));
      expect(before[1]).toHaveValue("half typed");
    };

    fireEvent.click(screen.getByRole("checkbox", { name: "Select clock" }));
    fireEvent.click(screen.getByRole("button", { name: "Size" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    unchanged();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    unchanged();
  });
});
