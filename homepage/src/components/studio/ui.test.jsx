// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Disclosure, Section } from "./ui";

describe("a row that opens more below it", () => {
  it("keeps what was typed while closed, and opens when a field in it stops a save", () => {
    render(
      <form>
        <Disclosure title="Advanced">
          <input aria-label="Path" required />
        </Disclosure>
      </form>,
    );
    const toggle = screen.getByRole("button", { name: "Advanced" });
    const field = screen.getByLabelText("Path");
    fireEvent.click(toggle);
    fireEvent.change(field, { target: { value: "/health" } });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("Path")).toBe(field);
    expect(field).toHaveValue("/health");
    expect(field).not.toBeVisible();
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.invalid(field);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(field).toBeVisible();
  });
});

describe("a section of a dialog", () => {
  it("keeps what was typed in it while closed", () => {
    const Dialog = () => {
      const [open, setOpen] = useState(true);
      return (
        <Section title="Connection" open={open} onToggle={() => setOpen(!open)}>
          <input aria-label="Address" />
        </Section>
      );
    };
    render(<Dialog />);
    const field = screen.getByLabelText("Address");
    fireEvent.change(field, { target: { value: "https://example.org" } });
    const toggle = screen.getByRole("button", { name: "Connection" });
    fireEvent.click(toggle);
    expect(field).not.toBeVisible();
    fireEvent.click(toggle);
    expect(screen.getByLabelText("Address")).toBe(field);
    expect(field).toHaveValue("https://example.org");
  });

  it("opens for the first field in it that stops a save, and only for that one", () => {
    const onToggle = vi.fn();
    const section = (open) => (
      <Section title="Connection" open={open} onToggle={onToggle}>
        <input aria-label="Good" defaultValue="set" required />
        <input aria-label="First" required />
        <input aria-label="Second" required />
      </Section>
    );
    const { rerender } = render(section(false));
    fireEvent.invalid(screen.getByLabelText("Second"));
    expect(onToggle).not.toHaveBeenCalled();
    fireEvent.invalid(screen.getByLabelText("First"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(section(true));
    fireEvent.invalid(screen.getByLabelText("First"));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
