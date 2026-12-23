// @vitest-environment jsdom

import { act, render, screen } from "@testing-library/react";
import { useContext } from "react";
import { expect, it, vi } from "vitest";

import { ColorContext } from "./color";
import { SettingsContext } from "./settings";
import { StudioRevisionContext } from "./studio-revision";
import { ThemeContext } from "./theme";

const { native } = vi.hoisted(() => ({ native: { data: null } }));

vi.mock("next/head", () => ({ default: () => null }));
vi.mock("next/script", () => ({ default: () => null }));
vi.mock("next-i18next/pages/serverSideTranslations", () => ({ serverSideTranslations: vi.fn() }));
vi.mock("utils/config/config", () => ({ getSettings: () => ({}) }));
vi.mock("utils/config/api-response", () => ({
  servicesResponse: vi.fn(),
  bookmarksResponse: vi.fn(),
  widgetsResponse: vi.fn(),
}));
vi.mock("utils/logger", () => ({ default: () => ({ error() {} }) }));
vi.mock("components/studio/api.mjs", () => ({ studioRequest: vi.fn() }));
vi.mock("swr", () => ({
  SWRConfig: ({ children }) => children,
  default: (key, _fetcher, options) => ({
    data: key === "/api/studio/data" ? native.data : options?.fallbackData,
    mutate: vi.fn(),
  }),
  useSWRConfig: () => ({ mutate: vi.fn() }),
}));
vi.mock("components/studio/board", () => ({
  default: function BoardFixture() {
    return <output>{useContext(StudioRevisionContext)}</output>;
  },
}));

it("gives widgets a new revision only when the native files' fingerprint changes", async () => {
  const { default: Page } = await import("pages/index.jsx");
  const setters = { setSettings: vi.fn(), setTheme: vi.fn(), setColor: vi.fn() };
  const show = async (view, data) => {
    native.data = { settings: {}, services: [], widgets: [], bookmarks: [], ...data };
    const page = (
      <SettingsContext.Provider value={setters}>
        <ThemeContext.Provider value={setters}>
          <ColorContext.Provider value={setters}>
            <Page initialSettings={{}} fallback={{}} studioDashboard={{ id: "default", basePath: "" }} />
          </ColorContext.Provider>
        </ThemeContext.Provider>
      </SettingsContext.Provider>
    );
    let shown = view;
    await act(async () => {
      if (shown) shown.rerender(page);
      else shown = render(page);
    });
    return shown;
  };

  const view = await show(null, { configurationRevision: "first" });
  expect(screen.getByRole("status")).toHaveTextContent("first");
  await show(view, { configurationRevision: "first", revision: "moved-a-panel", platformRevision: "other" });
  expect(screen.getByRole("status")).toHaveTextContent(/^first$/);
  await show(view, { configurationRevision: "second" });
  expect(screen.getByRole("status")).toHaveTextContent("second");
});
