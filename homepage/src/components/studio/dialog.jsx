import { useEffect, useLayoutEffect, useRef } from "react";

import StudioIcon from "./icons";

const CONTROL = ':is(button, input, select, textarea, a[href]):not([tabindex="-1"])';

function nearestControls(dialog, box, next) {
  const found = [];
  for (; dialog.contains(box); next = box.nextSibling, box = box.parentElement) {
    const nodes = [...box.childNodes];
    const at = nodes.includes(next) ? nodes.indexOf(next) : nodes.length;
    found.push(...[...nodes.slice(0, at).reverse(), ...nodes.slice(at)].flatMap(controlsIn));
  }
  return found;
}
const controlsIn = (node) =>
  [...(node.matches?.(CONTROL) ? [node] : []), ...(node.querySelectorAll?.(CONTROL) ?? [])].filter(
    (control) => !control.closest("[hidden]"),
  );

export default function StudioDialog({
  title,
  eyebrow,
  children,
  onClose,
  onBack,
  onReturnFocus,
  wide = false,
  docked = false,
  busy = false,
}) {
  const ref = useRef(null);
  const close = useRef(onClose);
  const pendingFocus = useRef(null);
  useLayoutEffect(() => {
    close.current = busy ? null : onClose;
  }, [onClose, busy]);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (busy) {
      pendingFocus.current = dialog?.contains(document.activeElement) ? document.activeElement : null;
      dialog?.focus();
    } else if (pendingFocus.current) {
      const previous = pendingFocus.current;
      pendingFocus.current = null;
      if (dialog?.contains(previous) && !previous.matches(":disabled,[inert]")) previous.focus();
    }
  }, [busy]);
  const mode = useRef(null);
  const previousFocus = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const want = docked ? "docked" : "modal";
    if (mode.current === want) return;
    if (mode.current === null) previousFocus.current = document.activeElement;
    if (!dialog.showModal) dialog.setAttribute("open", "");
    else {
      if (dialog.open) dialog.close();
      if (docked) dialog.show();
      else dialog.showModal();
    }
    mode.current = want;
  }, [docked]);
  useEffect(() => {
    const previous = previousFocus.current;
    const dialog = ref.current;
    const cancel = (event) => {
      if (event.target !== dialog) return;
      event.preventDefault();
      close.current?.();
    };
    const closed = () => {
      if (!dialog.open && mode.current === "modal") dialog.showModal();
    };
    dialog.addEventListener("cancel", cancel);
    dialog.addEventListener("close", closed);
    return () => {
      dialog.removeEventListener("cancel", cancel);
      dialog.removeEventListener("close", closed);
      dialog.close?.();
      previous?.focus?.();
      onReturnFocus?.(previous);
    };
  }, [onReturnFocus]);
  useEffect(() => {
    const dialog = ref.current;
    let last = null;
    let waiting = null;
    const settle = () => {
      waiting = null;
    };
    const focused = ({ target }) => {
      settle();
      last = dialog.contains(target) ? target : null;
    };
    const pressed = ({ target }) => {
      if (!waiting || waiting.contains(target)) return;
      if (last === waiting) last = null;
      settle();
    };
    const typed = () => {
      if (waiting && last !== waiting) settle();
    };
    const dropped = () => last && [document.body, last].includes(document.activeElement);
    const wait = (control) => {
      waiting = control;
    };
    const observer = new MutationObserver((records) => {
      if (!dropped()) return;
      const from = waiting ?? last;
      if (from.isConnected) {
        if (from.matches(":disabled")) {
          if (!last.isConnected || last.matches(":disabled")) wait(from);
        } else if (waiting) {
          settle();
          from.focus({ preventScroll: true });
        }
        return;
      }
      let place = from;
      let next = null;
      let gone = null;
      for (const { removedNodes, target, nextSibling } of records) {
        const removed = [...removedNodes];
        const taken = removed.find((node) => node.contains(place));
        if (taken) {
          gone = taken;
          place = target;
          next = nextSibling;
        } else if (removed.includes(next)) next = nextSibling;
      }
      settle();
      if (!dialog.contains(place)) return;
      const fresh = records.filter(({ target }) => target === place);
      const inPlace = fresh.filter(({ nextSibling }) => nextSibling === next);
      const following = next && next.nodeName === gone.nodeName && next.className === gone.className ? [next] : [];
      const spots = [inPlace, fresh].map((some) => some.flatMap(({ addedNodes }) => [...addedNodes]));
      const near = [...spots[0], ...following, ...spots[1]].flatMap(controlsIn);
      for (const control of [...near, ...nearestControls(dialog, place, next)]) {
        if (!dialog.contains(control)) continue;
        if (control.matches(":disabled")) {
          if (!last.isConnected) last = control;
          wait(control);
          return;
        }
        control.focus();
        if (document.activeElement === control) return;
      }
      last = null;
    });
    document.addEventListener("focusin", focused);
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("keydown", typed, true);
    observer.observe(dialog, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
    return () => {
      settle();
      document.removeEventListener("focusin", focused);
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("keydown", typed, true);
      observer.disconnect();
    };
  }, []);
  const shownTitle = useRef(title);
  useLayoutEffect(() => {
    if (shownTitle.current === title) return;
    shownTitle.current = title;
    if (mode.current === "modal" && document.activeElement === document.body) ref.current.focus();
  }, [title]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={`studio-dialog${wide ? " studio-dialog-wide" : ""}${docked ? " studio-dialog-docked" : ""}`}
      aria-labelledby="studio-dialog-title"
      aria-busy={busy || undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          close.current?.();
          return;
        }
        if (busy && event.key === "Tab") {
          event.preventDefault();
          event.currentTarget.focus();
        }
      }}
    >
      <header
        className={`studio-dialog-header${onBack ? " studio-dialog-header-back" : ""}${title?.length > 80 ? " studio-dialog-header-long" : ""}`}
      >
        {onBack && (
          <button className="studio-icon-button" aria-label="Back" disabled={busy} onClick={onBack}>
            <StudioIcon name="chevron" className="studio-back-chevron" />
          </button>
        )}
        <div>
          {eyebrow && <p className="studio-eyebrow">{eyebrow}</p>}
          <h2 id="studio-dialog-title">{title}</h2>
        </div>
        <button className="studio-icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}>
          <StudioIcon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

function signInAction(error) {
  const code = error?.details?.code;
  if (typeof window === "undefined" || (code !== "REAUTH_REQUIRED" && code !== "AUTH_REQUIRED")) return null;
  return code === "REAUTH_REQUIRED"
    ? {
        heading: "Confirm it’s you",
        href: `/studio/auth/sign-in?reauth=1&next=${encodeURIComponent("/studio/account?confirmed=1")}`,
        label: "Confirm in a new tab",
        after: "Your changes stay here. Once you have confirmed, try again.",
      }
    : {
        heading: "Your session has ended",
        href: `/studio/auth/sign-in?next=${encodeURIComponent("/studio/account?confirmed=1")}`,
        label: "Sign in again in a new tab",
        after: "Your changes stay here. Once you have signed in, try again.",
      };
}

export function ErrorMessage({ error, onReload, heading, arrangement = false, viewing = false }) {
  if (!error) return null;
  const action = signInAction(error);
  if (action)
    return (
      <div className="studio-error" role="alert">
        <strong>{action.heading}</strong>
        <p>
          {error.message}{" "}
          <a className="studio-text-button" href={action.href} target="_blank" rel="noopener noreferrer">
            {action.label}
          </a>
        </p>
        {!viewing && <p>{action.after}</p>}
      </div>
    );
  const conflict = error.status === 409 && !/_NAME_TAKEN$/.test(error.details?.code ?? "");
  return (
    <div className="studio-error" role="alert">
      <strong>{heading || (conflict ? "Another change was saved" : "This change could not be saved")}</strong>
      <p>{error.message || String(error)}</p>
      {conflict && (
        <p>
          {arrangement
            ? "Your unsaved arrangement is still shown. Reloading the current configuration discards it; afterwards, repeat any moves you still want."
            : "Your draft is still here. Copy any changes you need before reloading the current configuration."}
          {onReload && (
            <>
              {" "}
              <button type="button" className="studio-text-button" onClick={onReload}>
                Reload current configuration
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}
