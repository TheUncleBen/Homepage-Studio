// @vitest-environment jsdom

import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "test-utils/render-with-providers";
import { expectBlockValue } from "test-utils/widget-assertions";

const { useWidgetAPI } = vi.hoisted(() => ({ useWidgetAPI: vi.fn() }));
vi.mock("utils/proxy/use-widget-api", () => ({ default: useWidgetAPI }));

import Component from "./component";

describe("widgets/wallos/component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("defaults fields to 4 and filters loading placeholders accordingly", () => {
    useWidgetAPI.mockReturnValue({ data: undefined, error: undefined });

    const service = { widget: { type: "wallos" } };
    const { container } = renderWithProviders(<Component service={service} />, { settings: { hideErrors: false } });

    expect(service.widget.fields).toBeUndefined();
    expect(container.querySelectorAll(".service-block")).toHaveLength(4);
    expect(screen.getByText("wallos.activeSubscriptions")).toBeInTheDocument();
    expect(screen.getByText("wallos.nextRenewingSubscription")).toBeInTheDocument();
    expect(screen.getByText("wallos.thisMonthlyCost")).toBeInTheDocument();
    expect(screen.getByText("wallos.nextMonthlyCost")).toBeInTheDocument();
    expect(screen.queryByText("wallos.previousMonthlyCost")).toBeNull();
  });

  it("renders subscription and monthly cost values when loaded", () => {
    useWidgetAPI.mockImplementation((_widget, endpoint) => {
      if (endpoint === "get_subscriptions") return { data: { subscriptions: [{ name: "Sub" }] }, error: undefined };
      if (endpoint === "get_monthly_cost") return { data: { localized_monthly_cost: "$10" }, error: undefined };
      return { data: undefined, error: undefined };
    });

    const service = {
      widget: {
        type: "wallos",
        fields: ["activeSubscriptions", "nextRenewingSubscription", "thisMonthlyCost", "nextMonthlyCost"],
      },
    };
    const { container } = renderWithProviders(<Component service={service} />, { settings: { hideErrors: false } });

    expectBlockValue(container, "wallos.activeSubscriptions", 1);
    expectBlockValue(container, "wallos.nextRenewingSubscription", "Sub");
    expectBlockValue(container, "wallos.thisMonthlyCost", "$10");
    expectBlockValue(container, "wallos.nextMonthlyCost", "$10");
  });

  it.each([
    ["2026-01-15T12:00:00", [12, 2025], [1, 2026], [2, 2026]],
    ["2026-06-15T12:00:00", [5, 2026], [6, 2026], [7, 2026]],
    ["2026-12-15T12:00:00", [11, 2026], [12, 2026], [1, 2027]],
  ])("asks for months numbered from 1 and crosses the year on %s", async (today, previous, current, next) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(today) });
    vi.resetModules();
    try {
      const { default: Wallos } = await import("./component");
      const { renderWithProviders: renderFresh } = await import("test-utils/render-with-providers");
      useWidgetAPI.mockReturnValue({ data: undefined, error: undefined });
      const fields = ["previousMonthlyCost", "thisMonthlyCost", "nextMonthlyCost"];
      renderFresh(<Wallos service={{ widget: { type: "wallos", fields } }} />);

      const asked = useWidgetAPI.mock.calls
        .filter(([, endpoint]) => endpoint === "get_monthly_cost")
        .map(([, , { month, year }]) => [month, year]);
      expect(asked).toEqual([current, next, previous]);
    } finally {
      vi.useRealTimers();
    }
  });
});
