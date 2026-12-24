// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const script = readFileSync("../server/auth/ui/app.js", "utf8");

HTMLDialogElement.prototype.showModal ??= function showModal() {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function close() {
  if (!this.open) return;
  this.open = false;
  this.dispatchEvent(new Event("close"));
};

function answer(body, status = 200) {
  return { ok: status < 400, status, json: async () => structuredClone(body) };
}

async function openPage(page, routes, { hash = "" } = {}) {
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push([path, body]);
      const route = routes[path];
      if (typeof route === "function") return route(body);
      return answer(route ?? {});
    }),
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  );
  window.history.replaceState(null, "", "/studio/" + page + hash);
  document.body.dataset.page = page;
  document.body.dataset.deploymentName = "Studio";
  document.body.innerHTML = '<main id="app"></main>';
  new Function(script)();
  document.dispatchEvent(new Event("DOMContentLoaded"));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  delete document.body.dataset.page;
  delete document.body.dataset.deploymentName;
});

const admin = { id: "u-admin", username: "admin", displayName: "Admin", role: "admin" };
const adminRoutes = (extra = {}) => ({
  "/studio/api/overview": { authEnabled: true, dashboards: [] },
  "/studio/auth/admin/overview": { users: [admin], groups: [], policies: [], grants: {}, settings: {} },
  "/studio/auth/state": { user: admin },
  ...extra,
});

async function activityRows(events) {
  await openPage("admin", adminRoutes({ "/studio/auth/admin/audit": { events } }), { hash: "#activity" });
  return waitFor(() => {
    const rows = [...document.querySelectorAll("#admin-panel .item-row")];
    expect(rows.length).toBe(events.length);
    return rows.map((row) => [row.querySelector(".nav-title").textContent, row.querySelector("small").textContent]);
  });
}

describe("Activity", () => {
  it("names a deleted person by the name stored with the entry, about them and by them", async () => {
    const rows = await activityRows([
      { at: "2026-12-24T10:00:00Z", type: "user-deleted", userId: "u-ana", username: "ana", by: "u-boss", byUsername: "boss" },
      { at: "2026-12-24T09:00:00Z", type: "user-updated", userId: "u-ana", username: "ana", by: "u-admin", byUsername: "admin" },
      { at: "2026-12-24T08:00:00Z", type: "user-invited", userId: "u-old", by: "u-gone" },
    ]);
    expect(rows).toEqual([
      ["User deleted", "ana · by boss"],
      ["User updated", "ana · by Admin"],
      ["User invited", "Removed person · by Removed person"],
    ]);
  });
});


describe("My account", () => {
  const account = (method) => ({
    user: { id: "u-ann", username: "ann", displayName: "Ann", role: "member", source: "local", linked: true, email: null, factors: { password: true, totp: true, passkeys: [], backupCodesLeft: 2 } },
    policy: {},
    sessions: [],
    fresh: true,
    method,
    localSignIn: true,
    oidc: { name: "Example ID" },
    email: false,
    groups: [],
    pendingLink: null,
  });
  const accountRoutes = (method, assign) => {
    vi.stubGlobal("location", Object.assign(new URL(window.location.href), { assign, reload() {} }));
    return {
      "/studio/auth/account": account(method),
      "/studio/auth/dashboards": { dashboards: [] },
      "/studio/auth/account/preferences": { preferences: {}, languages: [] },
      "/studio/auth/account/unlink": { ...account("local"), user: { ...account("local").user, linked: false } },
    };
  };
  async function unlink(method) {
    const assign = vi.fn();
    const routes = accountRoutes(method, assign);
    await openPage("account", routes);
    const button = await waitFor(() => {
      const found = [...document.querySelectorAll("button")].find((item) => item.textContent.includes("Unlink Example ID account"));
      expect(found).toBeTruthy();
      return found;
    });
    fireEvent.click(button);
    const confirm = await waitFor(() => {
      const found = [...document.querySelectorAll("dialog button")].find((item) => item.textContent === "Unlink");
      expect(found).toBeTruthy();
      return found;
    });
    fireEvent.click(confirm);
    return assign;
  }

  it("goes to the signed-out page after unlinking the sign-in method of this session", async () => {
    const assign = await unlink("oidc");
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/studio/auth/sign-in?signedOut=1"));
  });

  it("stays on the page after unlinking from a session that signed in another way", async () => {
    const assign = await unlink("local");
    await waitFor(() => expect(document.body.textContent).toContain("Your Example ID account is unlinked."));
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("the code step of a password reset", () => {
  const describeCode = () => {
    const input = document.querySelector(".code-input");
    const attributes = Object.fromEntries(
      [...input.attributes]
        .filter(({ name }) => !["id", "aria-describedby", "data-autofocus"].includes(name))
        .map(({ name, value }) => [name, value]),
    );
    return { attributes, hint: document.getElementById(input.getAttribute("aria-describedby"))?.textContent ?? null };
  };
  const methods = ["totp", "backup"];

  async function atSignIn() {
    await openPage("sign-in", {
      "/studio/auth/state": { localSignIn: true, signedIn: false },
      "/studio/auth/password": { next: "second-factor", token: "t", methods },
    });
    const form = await waitFor(() => {
      const found = document.querySelector("form");
      expect(found).not.toBeNull();
      return found;
    });
    fireEvent.submit(form);
    await waitFor(() => expect(document.querySelector(".code-input")).not.toBeNull());
    const seen = [describeCode()];
    fireEvent.click([...document.querySelectorAll("button")].find((button) => button.textContent === "Backup code"));
    seen.push(describeCode());
    return seen;
  }

  async function atReset() {
    await openPage("recover", { "/studio/auth/recover/details": { username: "ann", methods, passkeyOptions: null } }, { hash: "#" + "a".repeat(32) });
    await waitFor(() => expect(document.querySelector(".code-input")).not.toBeNull());
    const seen = [describeCode()];
    fireEvent.click(document.querySelector('input[value="backup"]'));
    seen.push(describeCode());
    return seen;
  }

  it("asks for the code the way the second sign-in step does", async () => {
    const signIn = await atSignIn();
    document.body.innerHTML = "";
    const reset = await atReset();
    expect(signIn[0].attributes.inputmode).toBe("numeric");
    expect(reset).toEqual(signIn);
  });
});
