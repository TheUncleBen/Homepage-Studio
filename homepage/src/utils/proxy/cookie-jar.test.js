import { beforeEach, describe, expect, it, vi } from "vitest";

describe("utils/proxy/cookie-jar", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("adds cookies to the jar and sets Cookie header on subsequent requests", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");

    const url = new URL("http://example.test/path");
    addCookieToJar(url, { "set-cookie": ["a=b; Path=/"] });

    const params = { headers: {} };
    setCookieHeader(url, params);

    expect(params.headers.Cookie).toContain("a=b");
  });

  it("supports custom cookie header names via params.cookieHeader", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");

    const url = new URL("http://example2.test/path");
    addCookieToJar(url, { "set-cookie": ["sid=1; Path=/"] });

    const params = { headers: {}, cookieHeader: "X-Auth-Token" };
    setCookieHeader(url, params);

    expect(params.headers["X-Auth-Token"]).toContain("sid=1");
  });

  it("supports Headers instances passed as response headers", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");

    const url = new URL("http://example3.test/path");
    const headers = new Headers();
    headers.set("set-cookie", "c=d; Path=/");
    addCookieToJar(url, headers);

    const params = { headers: {} };
    setCookieHeader(url, params);

    expect(params.headers.Cookie).toContain("c=d");
  });

  it("does not overwrite an explicit cookie header", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");

    const url = new URL("http://example4.test/path");
    addCookieToJar(url, { "set-cookie": ["sid=1; Path=/"] });

    const params = { headers: { Cookie: "manual=1" } };
    setCookieHeader(url, params);

    expect(params.headers.Cookie).toBe("manual=1");
  });

  it("overwrites an existing cookie header when requested", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");

    const url = new URL("http://example5.test/path");
    addCookieToJar(url, { "set-cookie": ["sid=1; Path=/"] });

    const params = { headers: { Cookie: "stale=1" } };
    setCookieHeader(url, params, { overwrite: true });

    expect(params.headers.Cookie).toContain("sid=1");
    expect(params.headers.Cookie).not.toContain("stale=1");
  });

  it("ignores malformed upstream cookies instead of throwing from an HTTP callback", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");
    const url = "http://malformed.example.test/";
    expect(() => addCookieToJar(url, { "set-cookie": ["not-a-cookie", "valid=kept; Path=/"] })).not.toThrow();
    const params = { headers: {} };
    setCookieHeader(url, params);
    expect(params.headers.Cookie).toBe("valid=kept");
  });

  it("honors deletion cookies instead of extending their lifetime", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");
    const url = "http://expiry.example.test/";
    addCookieToJar(url, { "set-cookie": "sid=old; Path=/" });
    addCookieToJar(url, { "set-cookie": "sid=; Path=/; Max-Age=0" });
    const params = { headers: {} };
    setCookieHeader(url, params);
    expect(params.headers.Cookie).toBeUndefined();
  });

  it("forgets a long-lived cookie after an hour without use", async () => {
    const { addCookieToJar, setCookieHeader } = await import("./cookie-jar");
    const [early, late] = ["http://early.example.test/", "http://late.example.test/"];
    const sent = (url) => {
      const params = { headers: {} };
      setCookieHeader(url, params);
      return params.headers.Cookie;
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const url of [early, late]) addCookieToJar(url, { "set-cookie": "sid=1; Path=/; Max-Age=86400" });
      vi.advanceTimersByTime(59 * 60 * 1000);
      expect(sent(early)).toBe("sid=1");
      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(sent(late)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
