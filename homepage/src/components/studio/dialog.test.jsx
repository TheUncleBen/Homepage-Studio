// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import StudioDialog, { ErrorMessage } from "./dialog";

describe("Dialog pending focus", () => {
  it("contains focus while controls are disabled, blocks dismissal, then restores a retained field", () => {
    const onClose = vi.fn();
    const view = (busy) => (
      <StudioDialog title="Pending editor" onClose={onClose} busy={busy}>
        <input aria-label="Draft" disabled={busy} />
      </StudioDialog>
    );
    const { rerender } = render(view(false));
    const input = screen.getByRole("textbox", { name: "Draft" });
    input.focus();
    rerender(view(true));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveFocus();
    expect(fireEvent.keyDown(dialog, { key: "Tab" })).toBe(false);
    expect(dialog).toHaveFocus();
    expect(fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true })).toBe(false);
    expect(dialog).toHaveFocus();
    fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Close dialog" })).toBeDisabled();
    rerender(view(false));
    expect(input).toHaveFocus();
    fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("focus on a control that goes away", () => {
  function Steps() {
    const [step, setStep] = useState("list");
    return (
      <StudioDialog title="Steps" onClose={vi.fn()}>
        <div className="studio-dialog-body">
          <button type="button">Upload</button>
          <div>
            {step === "list" && (
              <>
                <button type="button" onClick={() => setStep("ask")}>
                  Delete
                </button>
                <button type="button" onClick={() => setStep("gone")}>
                  Remove
                </button>
              </>
            )}
            {step === "ask" && (
              <p>
                <button type="button" onClick={() => setStep("list")}>
                  Keep it
                </button>
              </p>
            )}
          </div>
        </div>
      </StudioDialog>
    );
  }
  const press = (name) => {
    const button = screen.getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
  };

  it("moves to what took its place, else to the nearest control left", async () => {
    render(<Steps />);
    press("Delete");
    await waitFor(() => expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus());
    press("Keep it");
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus());
    press("Remove");
    await waitFor(() => expect(screen.getByRole("button", { name: "Upload" })).toHaveFocus());
  });

  it("returns to a control that was disabled while it worked, unless focus has moved on", async () => {
    const view = (busy) => (
      <StudioDialog title="Save" onClose={vi.fn()}>
        <button type="button" disabled={busy}>
          Save
        </button>
        <input aria-label="Name" />
      </StudioDialog>
    );
    const { rerender } = render(view(false));
    const save = screen.getByRole("button", { name: "Save" });
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    save.focus();
    rerender(view(true));
    await settle();
    // A browser takes focus from a control as it is disabled; this DOM doesn't.
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => document.body });
    const focus = vi.spyOn(save, "focus");
    rerender(view(false));
    await settle();
    delete document.activeElement;
    expect(focus).toHaveBeenCalledTimes(1);
    rerender(view(true));
    await settle();
    screen.getByRole("textbox", { name: "Name" }).focus();
    rerender(view(false));
    await settle();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  });
});

describe("Dialog dismissal", () => {
  it("answers every Esc itself, so the browser never closes a dialog whose form is still mounted", () => {
    const onClose = vi.fn();
    render(
      <StudioDialog title="Unsaved editor" onClose={onClose}>
        <input aria-label="Draft" />
      </StudioDialog>,
    );
    const input = screen.getByRole("textbox", { name: "Draft" });
    // A prevented key press is not a close request to the browser.
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("opens again when the browser closes it anyway, and stays closed once unmounted", () => {
    const proto = HTMLDialogElement.prototype;
    const native = { showModal: proto.showModal, close: proto.close };
    proto.showModal = vi.fn(function showModal() {
      this.open = true;
    });
    proto.close = function close() {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
    try {
      const { unmount } = render(<StudioDialog title="Unsaved editor" onClose={vi.fn()} />);
      const dialog = screen.getByRole("dialog");
      dialog.close();
      expect(dialog.open).toBe(true);
      unmount();
      expect(dialog.open).toBe(false);
      expect(proto.showModal).toHaveBeenCalledTimes(2);
    } finally {
      Object.assign(proto, native);
    }
  });
});

describe("Conflict message", () => {
  const conflict = { status: 409, message: "Fixture revision changed" };
  it("tells editors with copyable drafts to copy their changes", () => {
    render(<ErrorMessage error={conflict} onReload={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Copy any changes you need");
  });
  it("gives the server's own sentence for a saved widget's name that is taken", () => {
    const message = "There is already a saved widget called “Clock” here.";
    render(<ErrorMessage error={{ status: 409, message, details: { error: message, code: "LIBRARY_NAME_TAKEN" } }} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(message);
    expect(alert).not.toHaveTextContent(/Another change was saved|reloading/);
  });
  it("does not ask for an arrangement draft to be copied and says reloading discards it", () => {
    const onReload = vi.fn();
    render(<ErrorMessage arrangement error={conflict} onReload={onReload} />);
    const alert = screen.getByRole("alert");
    expect(alert).not.toHaveTextContent(/copy/i);
    expect(alert).toHaveTextContent(
      "Your unsaved arrangement is still shown. Reloading the current configuration discards it",
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload current configuration" }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
