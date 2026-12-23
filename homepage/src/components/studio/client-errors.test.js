// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { enableClientErrors, reportClientError, resetClientErrorsForTests } from "./client-errors.mjs";

afterEach(() => {
  resetClientErrorsForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("browser widget errors", () => {
  it("sends nothing unless sign-in turned it on", () => {
    vi.useFakeTimers();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    reportClientError({ panel: "a", message: "Sonarr: 401" });
    vi.advanceTimersByTime(5000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends each widget's message once, in batches", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => ({ ok: true, status: 202, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetch);
    enableClientErrors(true);
    reportClientError({ panel: "a", widget: "sonarr", message: "Sonarr: 401" });
    reportClientError({ panel: "a", widget: "sonarr", message: "Sonarr: 401" });
    reportClientError({ panel: "b", widget: "plex", message: "Plex: refused" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [path, options] = fetch.mock.calls[0];
    expect(path).toMatch(/\/studio\/api\/client-errors$/);
    expect(JSON.parse(options.body).errors).toEqual([
      { panel: "a", widget: "sonarr", message: "Sonarr: 401" },
      { panel: "b", widget: "plex", message: "Plex: refused" },
    ]);
  });

  it("sends long messages whole, in requests the controller accepts, and never part of one", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => ({ ok: true, status: 202, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetch);
    enableClientErrors(true);
    const key = "savedkey-0123456789-abcdefghij";
    // The key begins 15 characters before the 500th.
    const crossing = `${"x".repeat(484)} ${key} tail`;
    // Three bytes a character: the request's limit is in bytes.
    const long = Array.from({ length: 11 }, (_, index) => `${index} ${"€".repeat(1500)} ${key}`);
    const short = Array.from({ length: 11 }, (_, index) => `Sonarr: ${index}`);
    reportClientError({ panel: "a", message: `${"x".repeat(16 * 1024)} ${key}` });
    for (const message of [crossing, ...long, ...short]) reportClientError({ panel: "a", message });
    await vi.advanceTimersByTimeAsync(60000);
    const bodies = fetch.mock.calls.map(([, options]) => options.body);
    const batches = bodies.map((body) => JSON.parse(body).errors.map((report) => report.message));
    expect(batches.flat()).toEqual([crossing, ...long, ...short]);
    for (const body of bodies) expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(16 * 1024);
    expect(batches.map((batch) => batch.length)).toEqual([4, 3, 3, 10, 3]);
  });
});
