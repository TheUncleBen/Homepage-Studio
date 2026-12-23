// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLASS_SENTENCES } from "../../utils/studio/error-classes.mjs";

import CardError, { errorClassOf, errorSummary } from "./card-error";
import { lastValues } from "./card-values";
import { reportClientError } from "./client-errors.mjs";
import { PreferencesContext } from "./preferences";

vi.mock("./client-errors.mjs", () => ({ reportClientError: vi.fn() }));

vi.mock("next-i18next/pages", () => ({
  useTranslation: () => ({ t: (key) => key, i18n: { language: "fi" } }),
}));

describe("the time of a card's last value", () => {
  const card = { id: "last", errors: "hide" };
  const failed = <CardError card={card} service={{ name: "NAS" }} error={{ message: "HTTP 503" }} />;
  const at = new Date(2026, 11, 23, 15, 4);
  const time = (options) =>
    at.toLocaleTimeString("fi", { hour: "2-digit", minute: "2-digit", ...options }).replace(/\s/g, " ");
  beforeEach(() => lastValues.set("last", { items: [<p key="a">7 TB</p>], at: at.getTime() }));
  afterEach(() => lastValues.clear());

  it("is written in the dashboard's language", () => {
    render(failed);
    expect(time()).toBe("15.04");
    expect(screen.getByText(/^Last value/)).toHaveTextContent("Last value · 15.04");
  });

  it("follows the viewer's own clock", () => {
    render(<PreferencesContext.Provider value={{ clock: "12" }}>{failed}</PreferencesContext.Provider>);
    expect(screen.getByText(/^Last value/)).toHaveTextContent(`Last value · ${time({ hour12: true })}`);
  });
});

describe("card states", () => {
  it("says a new widget is not set up yet and opens its settings", () => {
    const onFix = vi.fn();
    render(
      <CardError
        card={{ id: "w", onFix }}
        service={{ name: "NAS" }}
        error={{ message: "This widget has no service address yet.", code: "WIDGET_NOT_SET_UP" }}
      />,
    );
    expect(screen.getByText("Not set up yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open setup" }));
    expect(onFix).toHaveBeenCalled();
  });

  it("keeps saying what failed for other errors", () => {
    render(<CardError card={{ id: "w" }} service={{ name: "NAS" }} error={{ message: "HTTP 401" }} />);
    expect(screen.getByText("Can’t reach NAS")).toBeTruthy();
    expect(screen.getByText("401 · the API key or password was refused")).toBeTruthy();
  });

  it("never reads a port as a status", () => {
    for (const [message, sentence] of [
      ["connect ECONNREFUSED 192.0.2.7:500", "Connection refused · check the address and port"],
      ["connect ECONNREFUSED ::1:503", "Connection refused · check the address and port"],
      ["connect EHOSTUNREACH nas.example.com:404", "The network or host can’t be reached"],
      ["read ECONNRESET [2001:db8::1]:503", "The service didn’t answer as expected"],
    ])
      expect(errorSummary({ error: { message } }), message).toBe(sentence);
  });

  it.each(["HTTP 404", "HTTP Error: 404", "HTTP Error:404", "Request failed, status:404", "(404) Not Found"])(
    "still reads the status in “%s”",
    (message) => {
      expect(errorSummary({ message })).toBe("404 · the address or API path wasn't found");
    },
  );

  it.each([
    "connect ECONNREFUSED 192.0.2.7:500",
    "connect ECONNREFUSED ::1:503",
    "read ECONNRESET [2001:db8::1]:503",
    "connect ECONNREFUSED nas.status:500",
    "connect ECONNREFUSED my-status:500",
    "errorCode:404",
    "request to http://status:500/api failed, reason: connect ECONNREFUSED",
    "request to http://code:502/ failed, reason: socket hang up",
    "connect ETIMEDOUT nas.error:504",
    "getaddrinfo ENOTFOUND app.http:404",
    "socket closed by uptime-status:503",
    "fetch http://grafana.code:500/api/health failed",
  ])("reads no status in “%s”, like its class", (message) => {
    expect(errorSummary({ message })).not.toMatch(/^[45]\d\d ·/);
    expect(["http-status", "auth", "permission", "not-found"]).not.toContain(errorClassOf({ message }));
  });

  it.each([
    ["HTTP 404", 404],
    ["HTTP Error: 404", 404],
    ["HTTP Error:404", 404],
    ["Request failed, status:404", 404],
    ["(404) Not Found", 404],
    ['{"status":401}', 401],
    ["statusCode:503", 503],
    ["StatusCode:401", 401],
    ["status code:403", 403],
    ["status=502", 502],
    ["error=500", 500],
    ["connect ECONNREFUSED status:503", 503],
    ["connect EHOSTUNREACH code:404", 404],
    ["code=401", 401],
    ["192.0.2.7:443 answered 502", 502],
    ["API Error: 500", 500],
    ["Error 503", 503],
    ["returned 404!", 404],
    ["got status 500.", 500],
    ["HTTP/1.1 502 Bad Gateway", 502],
  ])("reads the status in “%s”", (message, status) => {
    expect(errorSummary({ message })).toMatch(new RegExp(`^${status} ·`));
  });

  it("names a certificate problem and opens the Connection to fix it", () => {
    const onFix = vi.fn();
    render(
      <CardError
        card={{ id: "w", onFix }}
        service={{ name: "Glances" }}
        error={{ error: "HTTP 500 getting data from glances API", errorClass: "tls-untrusted" }}
      />,
    );
    expect(screen.queryByText(/^500/)).toBeNull();
    expect(screen.getByText(/certificate isn’t trusted/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Fix/ }));
    expect(onFix).toHaveBeenCalledWith("settings");
  });

  it("fits an information widget's short card on one line", () => {
    render(
      <CardError
        compact
        card={{ id: "w", onFix: vi.fn() }}
        service={{ name: "Glances" }}
        error={{ error: "x", errorClass: "tls-untrusted" }}
      />,
    );
    const line = screen.getByTitle("Can’t reach Glances · The certificate isn’t trusted");
    expect(line.className).toBe("studio-card-error-line");
    expect(screen.getByRole("button", { name: /Fix/ })).toBeTruthy();
  });
});

describe("the words and the log of a failure", () => {
  it.each([
    ["getaddrinfo ENOTFOUND nas.example.org", "dns"],
    ["connect ECONNREFUSED 192.0.2.7:80", "refused"],
    ["connect ETIMEDOUT 192.0.2.7:80", "timeout"],
    ["self-signed certificate", "tls-untrusted"],
    ["certificate has expired", "tls-expired"],
    ["Hostname/IP does not match certificate's altnames", "tls-name"],
    ["connect EHOSTUNREACH 192.0.2.7:80", "unreachable"],
    ["socket hang up", "bad-response"],
  ])("says “%s” in the sentence monitors, Check now and the logs use for %s", (message, cls) => {
    expect(errorClassOf({ message })).toBe(cls);
    expect(errorSummary({ message })).toBe(CLASS_SENTENCES[cls]);
  });

  const card = { id: "w-1" };
  const service = { name: "NAS", widget: { type: "truenas" } };
  const show = (error) => <CardError card={card} service={service} error={error} />;

  it("reports what failed to the dashboard's logs, but not a widget that isn't set up yet", () => {
    reportClientError.mockClear();
    render(show({ message: "Not configured", code: "WIDGET_NOT_SET_UP" }));
    expect(reportClientError).not.toHaveBeenCalled();
    render(show({ message: "connect ECONNREFUSED 192.0.2.7:80" }));
    expect(reportClientError).toHaveBeenCalledExactlyOnceWith({
      panel: "w-1",
      widget: "truenas",
      message: `NAS: ${CLASS_SENTENCES.refused}`,
      errorClass: "refused",
    });
  });

  it("reports again when the failure changes, not when the same one arrives as a new object", () => {
    reportClientError.mockClear();
    const { rerender } = render(show({ message: "HTTP 500" }));
    rerender(show({ message: "HTTP 500" }));
    expect(reportClientError).toHaveBeenCalledTimes(1);
    rerender(show({ message: "HTTP 503" }));
    expect(reportClientError).toHaveBeenCalledTimes(2);
    expect(reportClientError.mock.lastCall[0].message).toBe("NAS: 503 · the service is unavailable");
  });

  it("reports the cause of a failure when only the cause changes", () => {
    reportClientError.mockClear();
    const { rerender } = render(show({ message: "HTTP 502" }));
    rerender(show({ message: "HTTP 502", rawError: { code: "ECONNREFUSED" } }));
    expect(reportClientError.mock.calls.map(([report]) => [report.message, report.errorClass])).toEqual([
      ["NAS: 502 · a proxy in front of it didn't get an answer", "http-status"],
      ["NAS: 502 · a proxy in front of it didn't get an answer", "refused"],
    ]);
  });
});
