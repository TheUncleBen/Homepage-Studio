// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import StudioTopBar from "./top-bar";

afterEach(() => vi.unstubAllGlobals());

describe("top bar", () => {
  it("shows the dashboard's logo and name, and the name switches between addressed dashboards", async () => {
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        dashboards: [
          { id: "default", name: "Home", path: "/dashboard", archived: false },
          { id: "b", name: "Kitchen", path: "/kitchen", archived: false },
          { id: "c", name: "Old", path: "/old", archived: true },
          { id: "d", name: "Unaddressed", path: null, archived: false },
        ],
      }),
    }));
    vi.stubGlobal("fetch", fetch);
    const { container } = render(
      <StudioTopBar
        title="Home"
        dashboardId="default"
        logo="/dashboard/studio/logo?v=1"
        access={{ authEnabled: false, level: "admin" }}
      />,
    );
    expect(container.querySelector(".studio-brand-logo").getAttribute("src")).toBe("/dashboard/studio/logo?v=1");
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Home. Open the menu" }));
    expect(screen.getByRole("menuitem", { name: "All dashboards" })).toHaveAttribute("href", "/studio/dashboards");
    // Sign-in off: everyone is an administrator, so Administration is in the menu.
    expect(screen.getByRole("menuitem", { name: "Administration" })).toHaveAttribute("href", "/studio/admin");
    expect(await screen.findByRole("menuitem", { name: "Kitchen" })).toHaveAttribute("href", "/kitchen");
    expect(screen.getByRole("menuitem", { name: "Home" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("menuitem", { name: "Old" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Unaddressed" })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // There is no account menu without sign-in, and no other top links.
    expect(screen.queryByRole("button", { name: /^Account:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Administration" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Menu" })).not.toBeInTheDocument();
  });

  it("says when the list can't load and hides Administration from members", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    render(
      <StudioTopBar
        title="Kitchen"
        dashboardId="b"
        access={{ authEnabled: true, level: "view", user: { displayName: "Sam", role: "member" } }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Kitchen. Open the menu" }));
    expect(await screen.findByText("Couldn’t load your dashboards.")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "All dashboards" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Administration" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Account: Sam" }));
    expect(screen.getByRole("menuitem", { name: "My account" })).toHaveAttribute("href", "/studio/account");
    expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
  });

  it("offers Operations to people the server says may use it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ operations: true, dashboards: [] }) })),
    );
    render(
      <StudioTopBar
        title="Kitchen"
        dashboardId="b"
        access={{ authEnabled: true, level: "view", user: { displayName: "Sam", role: "member" } }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Kitchen. Open the menu" }));
    expect(await screen.findByRole("menuitem", { name: "Operations" })).toHaveAttribute("href", "/studio/operations");
  });

  it("gives both menus focus and menu keys, and returns focus to their buttons", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ dashboards: [] }) })),
    );
    render(
      <StudioTopBar
        title="Kitchen"
        dashboardId="b"
        access={{ authEnabled: true, level: "admin", user: { displayName: "Sam", role: "admin" } }}
      />,
    );
    const press = (key) => fireEvent.keyDown(document.activeElement, { key });
    for (const [button, first, last] of [
      ["Kitchen. Open the menu", "All dashboards", "Administration"],
      ["Account: Sam", "My account", "Sign out"],
    ]) {
      const opener = screen.getByRole("button", { name: button });
      const item = (name) => screen.getByRole("menuitem", { name });
      fireEvent.click(opener);
      expect(item(first)).toHaveFocus();
      press("ArrowDown");
      expect(item(last)).toHaveFocus();
      press("ArrowDown");
      expect(item(first)).toHaveFocus();
      press("End");
      expect(item(last)).toHaveFocus();
      press("Home");
      expect(item(first)).toHaveFocus();
      press("Escape");
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(opener).toHaveFocus();
      fireEvent.click(opener);
      press("Tab");
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(opener).toHaveFocus();
      fireEvent.click(opener);
      act(() => screen.getByRole("link", { name: "All dashboards" }).focus());
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    }
  });
});
