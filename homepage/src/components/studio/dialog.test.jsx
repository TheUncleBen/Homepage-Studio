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

describe("focus on a control that stays disabled, or goes from a list", () => {
  const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
  const button = (name) => screen.getByRole("button", { name });
  const dropFocus = () =>
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => document.body });
  const restore = () => delete document.activeElement;
  const view = (off) => (
    <StudioDialog title="Looks" onClose={vi.fn()} docked>
      <button type="button">First</button>
      <div>
        <button type="button">Rename</button>
        <button type="button" disabled={off}>
          Update
        </button>
        <button type="button">Delete</button>
      </div>
    </StudioDialog>
  );

  it("stays with a button while it works, however long, so a second Enter does nothing", async () => {
    const { rerender } = render(view(false));
    const beside = vi.fn();
    button("Rename").addEventListener("click", beside);
    button("Update").focus();
    rerender(view(true));
    await settle(300);
    document.activeElement.click();
    expect(beside).not.toHaveBeenCalled();
    expect(button("Update")).toHaveFocus();
    const focus = vi.spyOn(button("Update"), "focus");
    dropFocus();
    try {
      rerender(view(false));
      await settle();
    } finally {
      restore();
    }
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("does not come back after a press on a spot that takes no focus", async () => {
    const { rerender } = render(view(false));
    button("Update").focus();
    rerender(view(true));
    await settle();
    const focus = vi.spyOn(button("Update"), "focus");
    dropFocus();
    try {
      fireEvent.pointerDown(document.body);
      rerender(view(false));
      await settle();
    } finally {
      restore();
    }
    expect(focus).not.toHaveBeenCalled();
  });

  it("goes to the next item of the list, else to the one before, also while they are disabled", async () => {
    const list = (names, busy = false) => (
      <StudioDialog title="Connections" onClose={vi.fn()}>
        <section>
          <button type="button">About</button>
          {names.map((name) => (
            <div key={name} className="row">
              <button type="button" disabled={busy}>{`Remove ${name}`}</button>
            </div>
          ))}
          {names.length < 4 && <button type="button">Add</button>}
        </section>
      </StudioDialog>
    );
    const { rerender } = render(list(["A", "B", "C", "D"]));
    button("Remove B").focus();
    rerender(list(["A", "C", "D"]));
    await waitFor(() => expect(button("Remove C")).toHaveFocus());
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      rerender(list(["A", "C", "D"], true));
      await settle(300);
      rerender(list(["A", "D"], true));
      await settle();
      rerender(list(["A", "D"]));
      await waitFor(() => expect(button("Remove D")).toHaveFocus());
      expect(focus.mock.contexts.map((control) => control.textContent)).toEqual(["Remove D"]);
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      focus.mockRestore();
    }
    rerender(list(["A"]));
    await waitFor(() => expect(button("Remove A")).toHaveFocus());
  });
});

describe("Dialog dismissal", () => {
  it("stays open when a file field's picker is cancelled", () => {
    const onClose = vi.fn();
    render(
      <StudioDialog title="Images" onClose={onClose}>
        <input type="file" aria-label="Picture" />
      </StudioDialog>,
    );
    fireEvent(screen.getByLabelText("Picture"), new Event("cancel", { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("answers every Esc itself, so the browser never closes a dialog whose form is still mounted", () => {
    const onClose = vi.fn();
    render(
      <StudioDialog title="Unsaved editor" onClose={onClose}>
        <input aria-label="Draft" />
      </StudioDialog>,
    );
    const input = screen.getByRole("textbox", { name: "Draft" });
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
  it.each(["LIBRARY_NAME_TAKEN", "CONNECTION_NAME_TAKEN"])("gives the server's own sentence for %s", (code) => {
    const message = "There is already a saved widget called “Clock” here.";
    render(<ErrorMessage error={{ status: 409, message, details: { error: message, code } }} />);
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

describe("moving on to another view", () => {
  it("keeps focus on the dialog, named by its new title, when the focused control goes with the old view", () => {
    const view = (title, control) => (
      <StudioDialog title={title} onClose={vi.fn()}>
        {control}
      </StudioDialog>
    );
    const { rerender } = render(view("Dashboard settings", <button type="button">Images</button>));
    screen.getByRole("button", { name: "Images" }).focus();
    rerender(view("Images", <p>No images yet</p>));
    expect(screen.getByRole("dialog", { name: "Images" })).toHaveFocus();
  });
});

describe("a save that needs the person to sign in", () => {
  it.each([
    ["REAUTH_REQUIRED", "Confirm in a new tab"],
    ["AUTH_REQUIRED", "Sign in again in a new tab"],
  ])("opens the sign-in page in a new tab, so unsaved work here stays: %s", (code, name) => {
    render(<ErrorMessage error={{ status: 401, message: "Sign in.", details: { code } }} />);
    expect(screen.getByRole("link", { name })).toHaveAttribute("target", "_blank");
  });
});

describe("a dialog's title", () => {
  it("shows a long name in full, without a tooltip, in a header that scrolls away with the rest", () => {
    const name = "W".repeat(200);
    const { rerender } = render(<StudioDialog title={name} onClose={vi.fn()} />);
    const heading = screen.getByRole("heading", { name });
    expect(heading).not.toHaveAttribute("title");
    expect(heading.closest("header")).toHaveClass("studio-dialog-header-long");
    rerender(<StudioDialog title="Edit Media server" onClose={vi.fn()} />);
    expect(heading.closest("header")).not.toHaveClass("studio-dialog-header-long");
  });
});
