// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PREFERENCE_DEFAULTS, PreferencesContext, usePreferences } from "./preferences";

const read = (stored) =>
  renderHook(() => usePreferences(), {
    wrapper: ({ children }) => <PreferencesContext.Provider value={stored}>{children}</PreferencesContext.Provider>,
  }).result.current;

describe("the viewer's preferences", () => {
  it("read as their default until the person stores another choice", () => {
    expect(read({})).toEqual(PREFERENCE_DEFAULTS);
    expect(read(null)).toEqual(PREFERENCE_DEFAULTS);
    expect(read({ searchSuggestions: false, clock: "24" })).toEqual({
      ...PREFERENCE_DEFAULTS,
      searchSuggestions: false,
      clock: "24",
    });
  });
});
