// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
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
    expect(screen.getByRole("menuitem", { name: "Administration" })).toHaveAttribute("href", "/studio/admin");
    expect(await screen.findByRole("menuitem", { name: "Kitchen" })).toHaveAttribute("href", "/kitchen");
    expect(screen.getByRole("menuitem", { name: "Home" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("menuitem", { name: "Old" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Unaddressed" })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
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
      <>
        <StudioTopBar
          title="Kitchen"
          dashboardId="b"
          access={{ authEnabled: true, level: "admin", user: { displayName: "Sam", role: "admin" } }}
        />
        <a href="#after">After</a>
      </>,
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
      act(() => screen.getByRole("link", { name: "After" }).focus());
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    }
  });
});

describe("the bar Studio's own pages draw", () => {
  const answer = {
    authEnabled: true,
    operations: true,
    user: { displayName: "Sam", role: "admin" },
    dashboards: [
      { id: "a", name: "Home", path: "/home", archived: false },
      { id: "b", name: "Kitchen", path: "/kitchen", archived: false },
    ],
  };
  const items = (menu) =>
    [...menu.querySelectorAll('[role="menuitem"]')].map((item) => [item.textContent, item.getAttribute("href")]);
  const icons = (menu) => [...menu.querySelectorAll("a > svg:first-child")].map((icon) => icon.getAttribute("width"));

  it("has the same items in the same order and the same sizes as a dashboard's", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => structuredClone(answer) })),
    );
    const dashboard = render(
      <StudioTopBar title="Studio" access={{ authEnabled: true, level: "admin", user: answer.user }} />,
    );
    const describeBar = async (bar) => {
      const [switcher, account] = bar.querySelectorAll('button[aria-haspopup="menu"]');
      fireEvent.click(switcher);
      const list = bar.querySelector('[role="menu"]');
      await waitFor(() => expect(list.textContent).toContain("Kitchen"));
      const navigation = { items: items(list), icons: icons(list) };
      fireEvent.click(account);
      return {
        navigation,
        account: items([...bar.querySelectorAll('[role="menu"]')].at(-1)),
        labels: [switcher, account].map((button) => button.getAttribute("aria-label")),
        brand: bar.querySelector("img").parentElement.tagName,
        logo: bar.querySelector("img").getAttribute("width"),
        buttons: [switcher, account].map((button) => button.querySelector("svg").getAttribute("width")),
      };
    };
    const ours = await describeBar(dashboard.container.querySelector("header"));
    expect(ours.navigation.items.map(([name]) => name)).toEqual([
      "All dashboards",
      "Administration",
      "Operations",
      "Home",
      "Kitchen",
    ]);
    dashboard.unmount();
    document.body.dataset.page = "dashboards";
    document.body.dataset.deploymentName = "Studio";
    document.body.innerHTML = '<main id="app"></main>';
    try {
      new Function(readFileSync("../server/auth/ui/app.js", "utf8"))();
      document.dispatchEvent(new Event("DOMContentLoaded"));
      const bar = await waitFor(() => {
        const found = document.querySelector("header.top-bar");
        expect(found).not.toBeNull();
        return found;
      });
      expect(await describeBar(bar)).toEqual(ours);
    } finally {
      document.body.innerHTML = "";
      delete document.body.dataset.page;
      delete document.body.dataset.deploymentName;
    }
  });
  it("drops a failed load's note once the dashboards load, in both bars", async () => {
    let failing = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        failing
          ? { ok: false, status: 500, json: async () => ({ error: "No" }) }
          : { ok: true, status: 200, json: async () => structuredClone(answer) },
      ),
    );
    const notes = async (bar) => {
      const switcher = bar.querySelector('button[aria-haspopup="menu"]');
      const menu = () => bar.querySelector('[role="menu"]');
      failing = true;
      fireEvent.click(switcher);
      await waitFor(() => expect(menu().textContent).toContain("Couldn’t load your dashboards."));
      fireEvent.click(switcher);
      failing = false;
      fireEvent.click(switcher);
      await waitFor(() => expect(menu().textContent).toContain("Kitchen"));
      return [...menu().querySelectorAll("p")].map((note) => note.textContent);
    };
    const dashboard = render(
      <StudioTopBar title="Studio" access={{ authEnabled: true, level: "admin", user: answer.user }} />,
    );
    expect(await notes(dashboard.container.querySelector("header"))).toEqual([]);
    dashboard.unmount();
    document.body.dataset.page = "dashboards";
    document.body.dataset.deploymentName = "Studio";
    document.body.innerHTML = '<main id="app"></main>';
    try {
      new Function(readFileSync("../server/auth/ui/app.js", "utf8"))();
      document.dispatchEvent(new Event("DOMContentLoaded"));
      const bar = await waitFor(() => {
        const found = document.querySelector("header.top-bar");
        expect(found).not.toBeNull();
        return found;
      });
      expect(await notes(bar)).toEqual([]);
    } finally {
      document.body.innerHTML = "";
      delete document.body.dataset.page;
      delete document.body.dataset.deploymentName;
    }
  });
});

describe("leaving the dashboard from the bar", () => {
  const access = { authEnabled: true, level: "admin", user: { displayName: "Sam", role: "admin" } };

  it("loads Studio's own pages in full, never through this app's router", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ operations: true, dashboards: [] }) })),
    );
    const router = { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(async () => {}) };
    render(
      <RouterContext.Provider value={router}>
        <StudioTopBar title="Home" access={access} />
      </RouterContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Home. Open the menu" }));
    await screen.findByRole("menuitem", { name: "Operations" });
    const followed = [];
    const follow = (event) => {
      followed.push([event.target.closest("a").getAttribute("href"), event.defaultPrevented]);
      event.preventDefault();
    };
    window.addEventListener("click", follow);
    try {
      for (const link of screen.getAllByRole("menuitem")) fireEvent.click(link);
      window.removeEventListener("click", follow);
      fireEvent.click(screen.getByRole("button", { name: "Account: Sam" }));
      window.addEventListener("click", follow);
      fireEvent.click(screen.getByRole("menuitem", { name: "My account" }));
    } finally {
      window.removeEventListener("click", follow);
    }
    expect(followed).toEqual(
      ["/studio/dashboards", "/studio/admin", "/studio/operations", "/studio/account"].map((href) => [href, false]),
    );
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  async function signOut(fetch) {
    const assign = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("location", { assign });
    render(<StudioTopBar title="Home" access={access} />);
    fireEvent.click(screen.getByRole("button", { name: "Account: Sam" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    return assign.mock.calls[0][0];
  }

  it("goes on to the identity provider's sign-out page when there is one", async () => {
    const logoutUrl = "https://id.example.org/end-session";
    expect(await signOut(vi.fn(async () => ({ ok: true, json: async () => ({ logoutUrl }) })))).toBe(logoutUrl);
  });

  it.each([
    ["is refused", async () => ({ ok: false, json: async () => ({ error: "No" }) })],
    ["answers with something else", async () => ({ ok: false, json: async () => Promise.reject(new Error("html")) })],
    ["can't be reached", async () => Promise.reject(new Error("offline"))],
  ])("shows the sign-in page even when signing out %s", async (_, fetch) => {
    expect(await signOut(vi.fn(fetch))).toBe("/studio/auth/sign-in?signedOut=1");
  });
});
