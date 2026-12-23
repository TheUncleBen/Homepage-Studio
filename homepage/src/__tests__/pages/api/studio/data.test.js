import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import createMockRes from "test-utils/create-mock-res";

const { state, getSettings, servicesResponse, bookmarksResponse, widgetsResponse } = vi.hoisted(() => ({
  state: { directory: "" },
  getSettings: vi.fn(),
  servicesResponse: vi.fn(),
  bookmarksResponse: vi.fn(),
  widgetsResponse: vi.fn(),
}));
vi.mock("utils/config/config", () => ({
  get CONF_DIR() {
    return state.directory;
  },
  getSettings,
}));
vi.mock("utils/config/api-response", () => ({ servicesResponse, bookmarksResponse, widgetsResponse }));

import handler from "pages/api/studio/data";

const FILES = [
  "services.yaml",
  "bookmarks.yaml",
  "widgets.yaml",
  "settings.yaml",
  "docker.yaml",
  "kubernetes.yaml",
  "proxmox.yaml",
  "custom.css",
  "custom.js",
];
const file = (name) => join(state.directory, name);
const read = async () => {
  const res = createMockRes();
  await handler({ method: "GET", query: {}, headers: { host: "localhost:3000" }, cookies: {} }, res);
  return res;
};
const CHANGED = {
  error: "Native configuration changed while refreshing. Retry the refresh.",
  code: "CONFIGURATION_CHANGED",
  retryable: true,
};

beforeEach(() => {
  state.directory = mkdtempSync(join(tmpdir(), "studio-data-"));
  for (const name of FILES) writeFileSync(file(name), `${name}\n`);
  vi.stubEnv("STUDIO_PLATFORM_FILE", "");
  getSettings.mockReset().mockReturnValue({ title: "Home", providers: { longhorn: { password: "fixture-secret" } } });
  servicesResponse.mockReset().mockResolvedValue([{ name: "Media" }]);
  bookmarksResponse.mockReset().mockResolvedValue([]);
  widgetsResponse.mockReset().mockResolvedValue([]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(state.directory, { recursive: true, force: true });
});

describe("dashboard data", () => {
  it("answers with the widgets and settings, never the providers or anything about the files", async () => {
    const res = await read();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      services: [{ name: "Media" }],
      bookmarks: [],
      widgets: [],
      settings: { title: "Home" },
      protocolVersion: 1,
      configurationRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
      platformRevision: null,
    });
  });

  it("carries the revision of the default look, so open dashboards notice a new one", async () => {
    const platform = file("platform.json");
    writeFileSync(platform, JSON.stringify({ revision: "look-2" }));
    vi.stubEnv("STUDIO_PLATFORM_FILE", platform);
    expect((await read()).body.platformRevision).toBe("look-2");
  });

  it("asks for a retry without naming the file or the error when a file is missing", async () => {
    rmSync(file("widgets.yaml"));
    const res = await read();
    expect(res.statusCode).toBe(503);
    expect(res.headers["Retry-After"]).toBe("1");
    expect(res.body).toEqual(CHANGED);
  });

  it("asks for a retry when a file changes while the widgets are read", async () => {
    servicesResponse.mockImplementation(async () => {
      writeFileSync(file("services.yaml"), "other\n");
      return [];
    });
    const res = await read();
    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual(CHANGED);
  });

  it("asks for a retry when a file is replaced by one with the same content", async () => {
    servicesResponse.mockImplementation(async () => {
      writeFileSync(file("services.yaml.new"), "services.yaml\n");
      renameSync(file("services.yaml.new"), file("services.yaml"));
      return [];
    });
    const res = await read();
    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual(CHANGED);
  });
});
