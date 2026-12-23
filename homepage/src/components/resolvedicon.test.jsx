// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SettingsContext } from "utils/contexts/settings";
import { ThemeContext } from "utils/contexts/theme";

vi.mock("next/image", () => ({
  default: ({ src, alt, onError }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img data-testid="next-image" data-src={src} data-alt={alt} alt={alt} onError={onError} />
  ),
}));

import ResolvedIcon from "./resolvedicon";

function renderWithContexts(ui, { settings = {}, theme = "dark" } = {}) {
  return render(
    <SettingsContext.Provider value={{ settings, setSettings: () => {} }}>
      <ThemeContext.Provider value={{ theme, setTheme: vi.fn() }}>{ui}</ThemeContext.Provider>
    </SettingsContext.Provider>,
  );
}

describe("components/resolvedicon", () => {
  it("renders direct URL icons via next/image", () => {
    renderWithContexts(<ResolvedIcon icon="http://example.com/x.png" alt="x" />);
    expect(screen.getByTestId("next-image").getAttribute("data-src")).toBe("http://example.com/x.png");
  });

  it("renders relative URL icons via next/image", () => {
    renderWithContexts(<ResolvedIcon icon="/icons/x.png" alt="x" />);
    expect(screen.getByTestId("next-image").getAttribute("data-src")).toBe("/icons/x.png");
  });

  it("shows a selfh.st icon's WebP picture from Studio, whatever format the name gives", () => {
    for (const icon of ["sh-test", "sh-test.svg", "sh-test.png", "sh-test.webp"])
      renderWithContexts(<ResolvedIcon icon={icon} alt="x" />);
    expect(screen.getAllByTestId("next-image").map((image) => image.getAttribute("data-src"))).toEqual(
      Array(4).fill("/studio-icons/sh/test.webp"),
    );
  });

  it("renders mdi icons as a masked div and supports custom hex colors", () => {
    const { container } = renderWithContexts(<ResolvedIcon icon="mdi-home-#ff00ff" />, {
      settings: { iconStyle: "theme" },
      theme: "dark",
    });

    const div = container.querySelector("div");
    expect(div.style.background).toMatch(/(#ff00ff|rgb\(255, 0, 255\))/);
    expect(div.getAttribute("style")).toContain("/studio-icons/mdi/home.svg");
    expect(div.getAttribute("style")).not.toContain("https:");
  });

  it("renders si icons with a masked div using the configured icon style", () => {
    const { container } = renderWithContexts(<ResolvedIcon icon="si-github" />, {
      settings: { iconStyle: "gradient" },
      theme: "light",
    });

    const div = container.querySelector("div");
    expect(div.getAttribute("style")).toContain("/studio-icons/si/github.svg");
    expect(div.getAttribute("style")).not.toContain("https:");
    expect(div.style.background).toContain("linear-gradient");
  });

  it("shows the offline copy of a built-in logo", () => {
    renderWithContexts(<ResolvedIcon icon="foo.svg" />);
    expect(screen.getByTestId("next-image").getAttribute("data-src")).toContain("/studio-icons/webp/foo.webp");
  });

  it("asks only Studio for a built-in logo, also when it has none", () => {
    for (const icon of ["foo.svg", "foo.webp", "foo.png"]) renderWithContexts(<ResolvedIcon icon={icon} />);
    for (const image of screen.getAllByTestId("next-image")) {
      fireEvent.error(image);
      expect(image.getAttribute("data-src")).toBe("/studio-icons/webp/foo.webp");
    }
  });

  it("picks a built-in logo's light or dark version from Studio's mode, not Homepage's theme", () => {
    renderWithContexts(<ResolvedIcon icon="amazon.webp" />, {
      settings: { studioTheme: { mode: "light" } },
      theme: "dark",
    });
    expect(screen.getAllByTestId("next-image")[0].getAttribute("data-src")).toBe("/studio-icons/webp/amazon.webp");

    renderWithContexts(<ResolvedIcon icon="amazon.webp" />, {
      settings: { studioTheme: { mode: "dark" } },
      theme: "light",
    });
    expect(screen.getAllByTestId("next-image")[1].getAttribute("data-src")).toBe(
      "/studio-icons/webp/amazon-light.webp",
    );
  });

  it("requests uploaded images under the dashboard's address and leaves other addresses alone", () => {
    const meta = document.createElement("meta");
    meta.name = "studio-dashboard-base";
    meta.content = "/family";
    document.head.append(meta);
    try {
      for (const icon of ["/studio/api/images/abc.png", "/icons/x.png", "https://example.com/x.png"])
        renderWithContexts(<ResolvedIcon icon={icon} />);
      expect(screen.getAllByTestId("next-image").map((image) => image.getAttribute("data-src"))).toEqual([
        "/family/studio/api/images/abc.png",
        "/icons/x.png",
        "https://example.com/x.png",
      ]);
    } finally {
      meta.remove();
    }
  });
});
