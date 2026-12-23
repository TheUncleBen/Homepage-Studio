// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BulkSizeEditor } from "./bulk-bar";
import StudioDialog from "./dialog";
import StackEditor, { PositionEditor } from "./stack-editor";

const pressEnter = () => {
  const target = document.activeElement;
  if (fireEvent.keyDown(target, { key: "Enter" }) && target.matches("button")) fireEvent.click(target);
};

describe("Stack playback editor", () => {
  it("explains a resize when stacking widgets that already share a size", () => {
    const panel = (id, h) => ({
      id,
      kind: "informationWidget",
      title: id,
      group: "",
      nativeLocator: { type: "greeting" },
      rect: { x: 0, y: 0, w: 5, h },
    });
    const stack = {
      id: "stack",
      panelIds: ["a", "b"],
      rect: { x: 0, y: 0, w: 5, h: 5 },
      playback: {
        mode: "manual",
        intervalMs: 10000,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const callbacks = { onApply: vi.fn(), onClose: vi.fn(), onPanelEdit: vi.fn() };
    const same = { version: 3, panels: [panel("a", 3), panel("b", 3)], stacks: [] };
    const { unmount } = render(<StackEditor stack={stack} board={same} fitting {...callbacks} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "A stack needs room for its controls, so these widgets will be 5 × 5.",
    );
    unmount();
    const mixed = { version: 3, panels: [panel("a", 3), panel("b", 4)], stacks: [] };
    render(<StackEditor stack={stack} board={mixed} fitting {...callbacks} />);
    expect(screen.getByRole("status")).toHaveTextContent("These widgets have different sizes. They will all be 5 × 5.");
  });

  it("applies and reopens the selected manual delay without shortening a longer normal interval", () => {
    const stack = {
      id: "stack",
      panelIds: ["clock", "greeting"],
      rect: { x: 0, y: 0, w: 4, h: 3 },
      playback: {
        mode: "manual",
        intervalMs: 60000,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const board = {
      version: 2,
      columns: 12,
      panels: ["clock", "greeting"].map((id) => ({
        id,
        kind: "informationWidget",
        title: id,
        group: "",
        nativeLocator: { type: id === "clock" ? "datetime" : "greeting" },
        rect: { x: 0, y: 0, w: 4, h: 2 },
      })),
      stacks: [stack],
    };
    const onApply = vi.fn();
    const callbacks = { onApply, onClose: vi.fn(), onPanelEdit: vi.fn() };
    const { unmount } = render(<StackEditor stack={stack} board={board} {...callbacks} />);
    const delay = screen.getByRole("spinbutton", {
      name: "Manual navigation delay (seconds)",
    });
    expect(delay).toHaveValue(30);
    expect(delay).toHaveAttribute("min", "1");
    expect(delay).toHaveAttribute("max", "3600");

    fireEvent.change(delay, { target: { value: "45" } });
    expect(onApply).not.toHaveBeenCalled();
    expect(stack.playback.manualHoldMs).toBe(30000);
    fireEvent.click(screen.getByRole("button", { name: "About Manual navigation delay (seconds)" }));
    expect(screen.getByText(/while the stack plays waits 60 seconds/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const appliedBoard = onApply.mock.calls[0][0];
    expect(appliedBoard.stacks[0].playback).toEqual({
      ...stack.playback,
      manualHoldMs: 45000,
    });

    unmount();
    render(<StackEditor stack={appliedBoard.stacks[0]} board={appliedBoard} {...callbacks} />);
    expect(
      screen.getByRole("spinbutton", {
        name: "Manual navigation delay (seconds)",
      }),
    ).toHaveValue(45);
    fireEvent.click(screen.getByRole("button", { name: "About Manual navigation delay (seconds)" }));
    expect(screen.getByText(/while the stack plays waits 60 seconds/)).toBeInTheDocument();
  });

  it("keeps raw position text while typing and validates without rewriting other fields", () => {
    const onApply = vi.fn();
    render(
      <PositionEditor
        unit={{ id: "clock", rect: { x: 16, y: 2, w: 8, h: 6 }, minimum: { w: 5, h: 2 } }}
        onApply={onApply}
        onClose={vi.fn()}
      />,
    );
    const column = screen.getByRole("spinbutton", { name: "Column" });
    const width = screen.getByRole("spinbutton", { name: "Width" });
    const apply = screen.getByRole("button", { name: "Apply to arrangement" });

    fireEvent.change(width, { target: { value: "" } });
    expect(width).toHaveValue(null);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a width.");
    expect(width).toHaveAttribute("aria-invalid", "true");
    expect(apply).toBeDisabled();

    fireEvent.change(width, { target: { value: "1" } });
    fireEvent.change(width, { target: { value: "24" } });
    expect(width).toHaveValue(24);
    expect(column).toHaveValue(16);
    expect(screen.getByRole("alert")).toHaveTextContent("Column plus width cannot exceed 24");
    expect(apply).toBeDisabled();

    fireEvent.change(column, { target: { value: "0" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(apply).toBeEnabled();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Height" }), { target: { value: "1" } });
    fireEvent.blur(screen.getByRole("spinbutton", { name: "Height" }));
    expect(screen.getByRole("spinbutton", { name: "Height" })).toHaveValue(2);
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith({ x: 0, y: 2, w: 24, h: 2 });
  });

  it("clamps an out-of-range value only on blur and still applies an unchanged position", () => {
    const onApply = vi.fn();
    const rect = { x: 0, y: 0, w: 4, h: 3 };
    render(<PositionEditor unit={{ id: "clock", rect }} onApply={onApply} onClose={vi.fn()} />);
    const width = screen.getByRole("spinbutton", { name: "Width" });
    fireEvent.change(width, { target: { value: "38" } });
    expect(width).toHaveValue(38);
    expect(screen.getByRole("alert")).toHaveTextContent("Width must be between 1 and 24.");
    expect(screen.getByRole("spinbutton", { name: "Column" })).toHaveValue(0);
    fireEvent.blur(width);
    expect(width).toHaveValue(24);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.change(width, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    expect(onApply).toHaveBeenCalledWith(rect);
  });

  it("accepts a saved size below what the content needs, and raises it only on leaving the field", () => {
    const onApply = vi.fn();
    const rect = { x: 0, y: 0, w: 4, h: 1 };
    render(
      <PositionEditor unit={{ id: "clock", rect, minimum: { w: 5, h: 2 } }} onApply={onApply} onClose={vi.fn()} />,
    );
    const width = screen.getByRole("spinbutton", { name: "Width" });
    const height = screen.getByRole("spinbutton", { name: "Height" });
    const apply = screen.getByRole("button", { name: "Apply to arrangement" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(apply).toBeEnabled();
    expect(width).toHaveValue(4);
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith(rect);
    fireEvent.blur(width);
    expect(width).toHaveValue(5);
    expect(height).toHaveValue(1);
    fireEvent.blur(height);
    expect(height).toHaveValue(2);
  });

  it("sizes a widget on the grid it is on, not always 24 columns", () => {
    const onApply = vi.fn();
    const rect = { x: 0, y: 0, w: 25, h: 3 };
    const { unmount } = render(
      <PositionEditor unit={{ id: "clock", rect }} columns={25} onApply={onApply} onClose={vi.fn()} />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    expect(onApply).toHaveBeenCalledWith(rect);
    unmount();

    const units = ["a", "b"].map((id) => ({ id, rect: { x: 0, y: 0, w: 4, h: 3 } }));
    const bulk = render(<BulkSizeEditor units={units} columns={25} onApply={onApply} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Width"), { target: { value: "25" } });
    expect(screen.getByRole("button", { name: "Apply to 2 widgets" })).toBeEnabled();
    bulk.unmount();
    render(<BulkSizeEditor units={units} columns={8} onApply={onApply} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Width"), { target: { value: "9" } });
    expect(screen.getByRole("button", { name: "Apply to 2 widgets" })).toBeDisabled();
  });

  it("keeps raw slideshow timing text while typing and validates on blur and apply without rewriting other fields", () => {
    const stack = {
      id: "stack",
      panelIds: ["clock", "greeting"],
      rect: { x: 0, y: 0, w: 4, h: 3 },
      playback: {
        mode: "manual",
        intervalMs: 2500,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const board = {
      version: 2,
      columns: 12,
      panels: ["clock", "greeting"].map((id) => ({
        id,
        kind: "informationWidget",
        title: id,
        group: "",
        rect: { x: 0, y: 0, w: 4, h: 2 },
      })),
      stacks: [stack],
    };
    const onApply = vi.fn();
    render(<StackEditor stack={stack} board={board} onApply={onApply} onClose={vi.fn()} onPanelEdit={vi.fn()} />);
    const interval = screen.getByRole("spinbutton", { name: "Seconds per widget" });
    const delay = screen.getByRole("spinbutton", { name: "Manual navigation delay (seconds)" });
    const duration = screen.getByRole("spinbutton", { name: "Animation duration (ms)" });
    const apply = screen.getByRole("button", { name: "Apply to arrangement" });
    expect(interval).toHaveValue(2.5);

    fireEvent.change(interval, { target: { value: "" } });
    expect(interval).toHaveValue(null);
    expect(interval).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the seconds per widget.");
    expect(apply).toBeDisabled();
    expect(delay).toHaveValue(30);
    expect(duration).toHaveValue(250);

    fireEvent.change(interval, { target: { value: "0" } });
    expect(interval).toHaveValue(0);
    expect(screen.getByRole("alert")).toHaveTextContent("between 1 and 3600 seconds");
    fireEvent.change(interval, { target: { value: "15" } });
    expect(interval).toHaveValue(15);
    expect(interval).not.toHaveAttribute("aria-invalid");
    expect(apply).toBeEnabled();

    fireEvent.change(duration, { target: { value: "5000" } });
    expect(duration).toHaveValue(5000);
    expect(duration).toHaveAttribute("aria-invalid", "true");
    expect(apply).toBeDisabled();
    expect(interval).toHaveValue(15);
    fireEvent.blur(duration);
    expect(duration).toHaveValue(2000);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.change(delay, { target: { value: "1.5" } });
    expect(delay).toHaveValue(1.5);
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].stacks[0].playback).toEqual({
      ...stack.playback,
      intervalMs: 15000,
      manualHoldMs: 1500,
      transitionDurationMs: 2000,
    });
  });

  it("keeps focus in the row when a move button turns off at the end of the stack", () => {
    const stack = {
      id: "stack",
      panelIds: ["clock", "greeting"],
      rect: { x: 0, y: 0, w: 4, h: 3 },
      playback: {
        mode: "manual",
        intervalMs: 10000,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const board = {
      version: 2,
      columns: 12,
      panels: ["clock", "greeting"].map((id) => ({
        id,
        kind: "informationWidget",
        title: id === "clock" ? "Clock" : "Greeting",
        group: "",
        rect: { x: 0, y: 0, w: 4, h: 2 },
      })),
      stacks: [stack],
    };
    render(
      <StudioDialog title="Edit" onClose={vi.fn()}>
        <StackEditor stack={stack} board={board} onApply={vi.fn()} onClose={vi.fn()} onPanelEdit={vi.fn()} />
      </StudioDialog>,
    );
    const up = screen.getByRole("button", { name: "Move Greeting earlier in stack" });
    const down = screen.getByRole("button", { name: "Move Greeting later in stack" });
    up.focus();
    pressEnter();
    expect(up).toBeDisabled();
    pressEnter();
    expect(up).toBeDisabled();
    expect(screen.getByRole("group", { name: "Greeting" })).toHaveFocus();
    down.focus();
    pressEnter();
    expect(down).toBeDisabled();
    pressEnter();
    expect(down).toBeDisabled();
    expect(screen.getByRole("group", { name: "Greeting" })).toHaveFocus();
  });

  it("names every Move out button after its member", () => {
    const stack = {
      id: "stack",
      panelIds: ["clock", "greeting"],
      rect: { x: 0, y: 0, w: 4, h: 3 },
      playback: {
        mode: "manual",
        intervalMs: 10000,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const board = {
      version: 2,
      columns: 12,
      panels: ["clock", "greeting"].map((id) => ({
        id,
        kind: "informationWidget",
        title: id === "clock" ? "Clock" : "Greeting",
        group: "",
        rect: { x: 0, y: 0, w: 4, h: 2 },
      })),
      stacks: [stack],
    };
    render(<StackEditor stack={stack} board={board} onApply={vi.fn()} onClose={vi.fn()} onPanelEdit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Move out Clock from stack" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Move out Greeting from stack" }));
    expect(screen.queryByRole("button", { name: "Move out Greeting from stack" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Move out .* from stack$/ })).toHaveLength(1);
  });

  it("draws each member's focus ring inside its row, where the list can't clip it", () => {
    const stack = {
      id: "stack",
      panelIds: ["clock", "greeting"],
      rect: { x: 0, y: 0, w: 4, h: 3 },
      playback: {
        mode: "manual",
        intervalMs: 10000,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const board = {
      version: 2,
      columns: 12,
      panels: ["clock", "greeting"].map((id) => ({
        id,
        kind: "informationWidget",
        title: id === "clock" ? "Clock" : "Greeting",
        group: "",
        rect: { x: 0, y: 0, w: 4, h: 2 },
      })),
      stacks: [stack],
    };
    render(<StackEditor stack={stack} board={board} onApply={vi.fn()} onClose={vi.fn()} onPanelEdit={vi.fn()} />);
    for (const name of ["Clock", "Greeting"])
      expect(screen.getByRole("group", { name })).toHaveStyle({ outlineOffset: "-2px" });
  });

  it("uses grouped rows: choices are segmented, Loop is a switch and Unstack all sits in the body", () => {
    const stack = {
      id: "stack",
      panelIds: ["clock", "greeting"],
      rect: { x: 0, y: 0, w: 4, h: 3 },
      playback: {
        mode: "manual",
        intervalMs: 10000,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const board = {
      version: 2,
      columns: 12,
      panels: ["clock", "greeting"].map((id) => ({
        id,
        kind: "informationWidget",
        title: id,
        group: "",
        rect: { x: 0, y: 0, w: 4, h: 2 },
      })),
      stacks: [stack],
    };
    const onApply = vi.fn();
    const { container } = render(
      <StackEditor stack={stack} board={board} onApply={onApply} onClose={vi.fn()} onPanelEdit={vi.fn()} />,
    );
    expect(container.querySelector("select, input[type=checkbox]")).toBeNull();
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Start behavior" })).getByRole("radio", { name: "Automatic" }),
    );
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Transition" })).getByRole("radio", { name: "Fade" }),
    );
    fireEvent.click(screen.getByRole("switch", { name: "Loop after the last widget" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to arrangement" }));
    expect(onApply.mock.calls[0][0].stacks[0].playback).toMatchObject({
      mode: "automatic",
      transition: "fade",
      loop: false,
    });
    const unstack = screen.getByRole("button", { name: "Unstack all" });
    expect(unstack.closest(".studio-dialog-body")).not.toBeNull();
    expect(unstack.closest(".studio-dialog-footer")).toBeNull();
  });
});

const enter = (field) => {
  if (!fireEvent.keyDown(field, { key: "Enter" })) return;
  const button = field.form?.querySelector('button:not([type="button"])');
  if (button && !button.disabled) fireEvent.click(button);
};

describe("Enter in a field", () => {
  const rect = { x: 0, y: 0, w: 4, h: 3 };

  it("applies Size and position, and not while a field is wrong", () => {
    const onApply = vi.fn();
    render(<PositionEditor unit={{ id: "clock", rect }} onApply={onApply} onClose={vi.fn()} />);
    const width = screen.getByRole("spinbutton", { name: "Width" });
    fireEvent.change(width, { target: { value: "" } });
    enter(width);
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(width, { target: { value: "7" } });
    enter(width);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith({ ...rect, w: 7 });
  });

  it("applies Edit stack, with a duration the arrows would step over", () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    const stack = {
      id: "stack",
      panelIds: ["a", "b"],
      rect,
      playback: {
        mode: "manual",
        intervalMs: 10000,
        manualHoldMs: 30000,
        transition: "horizontal",
        transitionDurationMs: 250,
        loop: true,
      },
    };
    const panels = ["a", "b"].map((id) => ({ id, kind: "informationWidget", title: id, group: "", rect }));
    render(
      <StackEditor
        stack={stack}
        board={{ version: 3, panels, stacks: [stack] }}
        onApply={onApply}
        onClose={onClose}
        onPanelEdit={vi.fn()}
      />,
    );
    const duration = screen.getByRole("spinbutton", { name: "Animation duration (ms)" });
    fireEvent.change(duration, { target: { value: "255" } });
    enter(duration);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].stacks[0].playback.transitionDurationMs).toBe(255);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledTimes(1);
  });
});
