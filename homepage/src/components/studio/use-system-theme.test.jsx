// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import useSystemTheme from "./use-system-theme";

afterEach(() => vi.unstubAllGlobals());

describe("the device's light or dark scheme", () => {
  it("is followed when it changes after the page has loaded", () => {
    const media = new EventTarget();
    media.matches = false;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => media),
    );
    const { result } = renderHook(() => useSystemTheme());
    expect(matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
    expect(result.current).toBe(false);
    act(() => {
      media.matches = true;
      media.dispatchEvent(new Event("change"));
    });
    expect(result.current).toBe(true);
  });
});
