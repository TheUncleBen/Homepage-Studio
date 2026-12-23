// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_RETENTION_DAYS, RETENTION_DAYS } from "../../../../server/history.mjs";

import WidgetDefaults from "./widget-defaults";

function Draft({ initial, onChange, pageCount }) {
  const [settings, setSettings] = useState(initial);
  return (
    <WidgetDefaults
      settings={settings}
      pageCount={pageCount}
      onChange={(next) => {
        setSettings(next);
        onChange(next);
      }}
    />
  );
}
const pick = (group, name) =>
  fireEvent.click(within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name }));

describe("dashboard widget defaults", () => {
  it("stores a default only while it differs from the built-in one", () => {
    const onChange = vi.fn();
    render(<Draft initial={{ title: "Lab" }} onChange={onChange} />);
    pick("Refresh", "1 min");
    expect(onChange).toHaveBeenLastCalledWith({ title: "Lab", studioDefaults: { refresh: "1m" } });
    const showOn = within(screen.getByRole("group", { name: "Show on" }));
    fireEvent.click(showOn.getByRole("button", { name: "Phone" }));
    expect(onChange.mock.lastCall[0].studioDefaults).toEqual({ refresh: "1m", showOn: "desktop+tablet" });
    fireEvent.click(showOn.getByRole("button", { name: "Tablet" }));
    expect(onChange.mock.lastCall[0].studioDefaults).toEqual({ refresh: "1m", showOn: "desktop" });
    // The last layout left on stays on.
    fireEvent.click(showOn.getByRole("button", { name: "Desktop" }));
    expect(onChange.mock.lastCall[0].studioDefaults).toEqual({ refresh: "1m", showOn: "desktop" });
    pick("Refresh", "Auto");
    fireEvent.click(showOn.getByRole("button", { name: "Tablet" }));
    fireEvent.click(showOn.getByRole("button", { name: "Phone" }));
    expect(onChange).toHaveBeenLastCalledWith({ title: "Lab" });
  });

  it("writes link targets to Homepage's own target setting", () => {
    const onChange = vi.fn();
    render(<Draft initial={{}} onChange={onChange} />);
    pick("Links open in", "Same tab");
    expect(onChange).toHaveBeenLastCalledWith({ target: "_self" });
    pick("Links open in", "New tab");
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("asks which page to open on only with two or more pages", () => {
    const onChange = vi.fn();
    const { unmount } = render(<Draft initial={{}} onChange={onChange} pageCount={1} />);
    expect(screen.queryByRole("radiogroup", { name: "Opens on" })).toBeNull();
    unmount();
    render(<Draft initial={{}} onChange={onChange} pageCount={3} />);
    pick("Opens on", "Last page viewed");
    expect(onChange).toHaveBeenLastCalledWith({ studioDefaults: { opensOn: "last" } });
    pick("Opens on", "First page");
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("keeps status colours and background updates sparse", () => {
    const onChange = vi.fn();
    render(<Draft initial={{}} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Problem colour"), { target: { value: "#ff8800" } });
    expect(onChange).toHaveBeenLastCalledWith({ studioDefaults: { statusColours: { problem: "#ff8800" } } });
    pick("Background updates", "Keep updating");
    expect(onChange.mock.lastCall[0].studioDefaults).toEqual({
      statusColours: { problem: "#ff8800" },
      updates: "keep",
    });
    fireEvent.change(screen.getByLabelText("Problem colour"), { target: { value: "#e5604f" } });
    pick("Background updates", "Pause when hidden");
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("keeps the form from saving while a status colour can't be read", () => {
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Draft initial={{}} onChange={vi.fn()} />
        <button>Save settings</button>
      </form>,
    );
    const save = () => fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    const input = screen.getByLabelText("Good colour");
    fireEvent.change(input, { target: { value: "zzz" } });
    save();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.validationMessage).toMatch(/^Use hex/);
    // A colour from the picker replaces the text, so saving works again.
    fireEvent.change(screen.getByLabelText("Pick Good colour"), { target: { value: "#22aa55" } });
    save();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: "zzz" } });
    fireEvent.change(input, { target: { value: "rgb(1, 2, 3)" } });
    save();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});

describe("chart history", () => {
  it("offers exactly the days the collector keeps, starting from its default", () => {
    render(<WidgetDefaults settings={{}} onChange={vi.fn()} hasCharts />);
    const days = within(screen.getByRole("radiogroup", { name: "Chart history" })).getAllByRole("radio");
    expect(days.map((day) => day.textContent)).toEqual(RETENTION_DAYS.map((count) => `${count} days`));
    expect(days.filter((day) => day.getAttribute("aria-checked") === "true").map((day) => day.textContent)).toEqual([
      `${DEFAULT_RETENTION_DAYS} days`,
    ]);
  });
});
