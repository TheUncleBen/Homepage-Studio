// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const script = readFileSync("../server/auth/ui/app.js", "utf8");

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

