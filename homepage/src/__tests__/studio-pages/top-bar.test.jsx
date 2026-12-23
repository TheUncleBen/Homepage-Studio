// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import StudioTopBar from "../../components/studio/top-bar";
import { dashboard, openStudioPage, overview } from "../../test-utils/studio-page";

afterEach(() => vi.unstubAllGlobals());

const describeBar = (bar) => ({
  logo: bar.querySelector("img").closest("a"),
  buttons: [...bar.querySelectorAll("button[aria-haspopup]")].map((button) => [
    button.getAttribute("aria-label"),
    button.querySelector("path").getAttribute("d"),
  ]),
  items: [...bar.querySelectorAll("[role=menuitem]")].map((item) => [
    item.textContent,
    item.getAttribute("href"),
    item.querySelector("path")?.getAttribute("d"),
  ]),
});

it("a dashboard's top bar and the Studio pages' have the same menus", async () => {
  const user = { username: "robin", displayName: "Robin", role: "admin" };
  const view = overview({ operations: true, user, dashboards: [dashboard("kitchen", { name: "Kitchen" })] });

  const page = openStudioPage("/studio/dashboards", "dashboards", { "GET /studio/api/overview": view });
  await vi.waitFor(() => page.one("h1", "Dashboards"));
  page.one(".top-bar .switcher-button").click();
  await vi.waitFor(() => page.one("[role=menuitem]", "Kitchen"));
  const studio = describeBar(page.one(".top-bar"));

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => view })),
  );
  const { container } = render(<StudioTopBar title="Studio" access={{ authEnabled: true, user }} />);
  fireEvent.click(screen.getByRole("button", { name: "Studio. Open the menu" }));
  await screen.findByRole("menuitem", { name: "Kitchen" });
  const named = describeBar(container.querySelector("header"));
  fireEvent.click(screen.getByRole("button", { name: "Account: Robin" }));
  const personal = describeBar(container.querySelector("header"));

  expect(studio.logo).toBeNull();
  expect(studio.items.filter(([, href]) => href === "/studio/dashboards")).toHaveLength(1);
  expect({ ...named, items: [...named.items, ...personal.items.slice(-2)] }).toEqual(studio);
  expect(studio.items.map(([name]) => name)).toEqual([
    "All dashboards",
    "Administration",
    "Operations",
    "Kitchen",
    "My account",
    "Sign out",
  ]);
});
