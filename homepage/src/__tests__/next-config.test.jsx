// @vitest-environment jsdom

import { createRequire } from "node:module";

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const nextConfig = require("../../next.config.js");
const { version } = require("../../package.json");

describe("next.config", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("copies the translation settings into the standalone server for every page", () => {
    expect(nextConfig.output).toBe("standalone");
    expect(nextConfig.outputFileTracingIncludes["/**"]).toContain("./next-i18next.config.js");
  });

  it("names the Homepage release this build is based on in About", async () => {
    vi.stubEnv("NEXT_PUBLIC_HOMEPAGE_VERSION", nextConfig.env?.NEXT_PUBLIC_HOMEPAGE_VERSION);
    const { default: SettingsEditor } = await import("components/studio/settings-editor");
    render(<SettingsEditor state={{ revision: "r", settingsConfig: {} }} onSaved={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText("Homepage", { selector: "*" }).closest(".studio-row")).toHaveTextContent(version);
  });
});
