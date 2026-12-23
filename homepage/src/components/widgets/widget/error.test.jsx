// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CardLookContext } from "components/studio/card-look";
import { renderWithProviders } from "test-utils/render-with-providers";

import Error from "./error";

describe("components/widgets/widget/error", () => {
  it("renders the api_error message", () => {
    renderWithProviders(<Error options={{}} />, { settings: { target: "_self" } });
    expect(screen.getByText("widget.api_error")).toBeInTheDocument();
  });

  it("names the failure in one line inside a Studio card, with the fix link for people who can edit", () => {
    const onFix = vi.fn();
    const { container } = renderWithProviders(
      <CardLookContext.Provider value={{ title: "Weather", onFix }}>
        <Error options={{}} error={{ message: "HTTP Error 401" }} />
      </CardLookContext.Provider>,
      { settings: {} },
    );
    expect(container.querySelector(".studio-card-error-compact")).toHaveTextContent(
      "Can’t reach Weather · 401 · the API key or password was refused",
    );
    expect(screen.queryByText("widget.api_error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fix in widget settings" }));
    expect(onFix).toHaveBeenCalledTimes(1);
  });

  it("offers no fix link inside a Studio card to people who can't edit", () => {
    const { container } = renderWithProviders(
      <CardLookContext.Provider value={{ title: "Weather" }}>
        <Error options={{}} error={{ message: "HTTP Error 401" }} />
      </CardLookContext.Provider>,
      { settings: {} },
    );
    expect(container.querySelector(".studio-card-error-compact")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
