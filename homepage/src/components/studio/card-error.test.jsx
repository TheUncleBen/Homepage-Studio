// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import CardError, { errorSummary } from "./card-error";

vi.mock("next-i18next/pages", () => ({ useTranslation: () => ({ t: (key) => key }) }));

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
