import { describe, expect, it } from "vitest";

import { formatValue, splitValue } from "./value-format.mjs";

describe("card value formats", () => {
  it("splits the number from its unit", () => {
    expect(splitValue("21.4%")).toEqual({ number: "21.4", unit: "%" });
    expect(splitValue("18.2 MB/s")).toEqual({ number: "18.2", unit: "MB/s" });
    expect(splitValue("84,210")).toEqual({ number: "84,210", unit: "" });
    expect(splitValue("Up")).toEqual({ number: "Up", unit: "" });
  });
  it("shortens plain numbers and leaves text alone", () => {
    expect(formatValue("84,210", "full")).toBe("84,210");
    expect(formatValue("84,210", "short")).toBe("84.2k");
    expect(formatValue("84,210", "compact")).toBe("84k");
    expect(formatValue("1,234", "short")).toBe("1,234");
    expect(formatValue("1,234", "compact")).toBe("1k");
    expect(formatValue("21.47%", "short")).toBe("21.5%");
    expect(formatValue("1200000 ms", "compact")).toBe("1M ms");
    expect(formatValue("Up", "compact")).toBe("Up");
  });
  it("reads numbers the way the dashboard's language writes them", () => {
    expect(formatValue("12.345", "short", "de")).toBe("12,3k");
    expect(formatValue("12.345", "compact", "de")).toBe("12k");
    expect(formatValue("1.234.567,8", "short", "pt_BR")).toBe("1,2M");
    expect(formatValue("12\u202f345,6", "short", "fr")).toBe("12,3k");
    expect(formatValue("21,47\u00a0%", "short", "de")).toBe("21,5%");
    // Numbers and text the language didn't write keep their decimal point.
    expect(formatValue(1.234, "compact", "de")).toBe("1");
    expect(formatValue("12.57", "short", "de")).toBe("12,6");
    expect(formatValue("84,210", "short", "not a language")).toBe("84.2k");
  });

  it("shortens negative numbers written with the language's own minus sign", () => {
    expect(formatValue("\u221245\u00a0678,9", "short", "sv")).toBe("\u221245,7k");
    expect(formatValue("\u221245.678,9", "compact", "hr")).toBe("\u221246k");
    expect(formatValue("\u221221,47\u00a0%", "short", "fi")).toBe("\u221221,5%");
    expect(formatValue("\u200e-45,678.9", "short", "he")).toBe("\u200e-45.7k");
    expect(formatValue("-45,678.9", "short", "en")).toBe("-45.7k");
    expect(formatValue("-0.04", "compact", "en")).toBe("0");
  });
});
