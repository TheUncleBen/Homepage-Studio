import { useEffect, useRef, useState } from "react";

import StudioIcon from "./icons";
import { MENU_ITEMS, menuKeyDown } from "./menu";

// The Studio pages served by the controller (Dashboards, account and
// administration) draw the same bar from server/auth/ui/app.js. Keep the two
// in step: same items, same order, same sizes.
export const DASHBOARDS_PAGE = "/studio/dashboards";
const ACCOUNT_PAGE = "/studio/account";
const ADMIN_PAGE = "/studio/admin";
const OVERVIEW = "/studio/api/overview";
export const STUDIO_LOGO = "/studio/brand/logo.svg";
// Studio pages, not pages of this Next.js app, so they load in full.
const SIGNED_OUT_PAGE = "/studio/auth/sign-in?signedOut=1";

async function signOut() {
  let next = SIGNED_OUT_PAGE;
  try {
    const response = await fetch("/studio/auth/sign-out", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-studio-request": "1" },
      body: "{}",
    });
    const result = await response.json().catch(() => ({}));
    // An identity provider sign-out page ends that session too.
    if (result.logoutUrl) next = result.logoutUrl;
  } catch {
    // Signed out locally or not, the sign-in page shows where things stand.
  }
  window.location.assign(next);
}

// Closes a popover on an outside press or Escape, returning focus to its button.
// Returns the popover's own handlers: it takes focus and keys like any menu.
function useDismiss(open, setOpen, holder) {
  useEffect(() => {
    if (!open) return undefined;
    holder.current?.querySelector(MENU_ITEMS)?.focus();
    const outside = (event) => {
      if (!holder.current?.contains(event.target)) setOpen(false);
    };
    const key = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
        holder.current?.querySelector("button")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open, setOpen, holder]);
  return {
    onKeyDown: (event) =>
      menuKeyDown(event, () => {
        setOpen(false);
        holder.current?.querySelector("button")?.focus();
      }),
    onBlur: (event) => {
      if (event.relatedTarget && !holder.current?.contains(event.relatedTarget)) setOpen(false);
    },
  };
}

// The name at the top left opens Studio's one navigation menu: All
// dashboards, Administration for administrators, then the dashboards this
// person can open.
function DashboardSwitcher({ name, currentId, isAdmin }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(false);
  const [operations, setOperations] = useState(false);
  const holder = useRef(null);
  const menuProps = useDismiss(open, setOpen, holder);
  useEffect(() => {
    if (!open || list) return;
    fetch(OVERVIEW, { credentials: "same-origin", headers: { accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("unavailable"))))
      .then((view) => {
        setOperations(Boolean(view.operations));
        setList(view.dashboards.filter((entry) => !entry.archived && entry.path));
      })
      .catch(() => setFailed(true));
  }, [open, list]);
  return (
    <div className="studio-switcher" ref={holder}>
      <button
        type="button"
        className="studio-switcher-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${name}. Open the menu`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="studio-switcher-name">{name}</span>
        <StudioIcon name="down" size={16} />
      </button>
      {open && (
        <div className="studio-switcher-popover" role="menu" {...menuProps}>
          <a role="menuitem" href={DASHBOARDS_PAGE}>
            <StudioIcon name="grid" size={16} />
            <span>All dashboards</span>
          </a>
          {isAdmin && (
            <a role="menuitem" href={ADMIN_PAGE}>
              <StudioIcon name="settings" size={16} />
              <span>Administration</span>
            </a>
          )}
          {/* Monitoring and logs, for administrators and anyone given them on a dashboard. */}
          {operations && (
            <a role="menuitem" href="/studio/operations">
              <StudioIcon name="pulse" size={16} />
              <span>Operations</span>
            </a>
          )}
          <hr />
          {!list && !failed && <p className="studio-switcher-note">Loading…</p>}
          {failed && <p className="studio-switcher-note">Couldn’t load your dashboards.</p>}
          {list?.map((entry) => (
            <a
              key={entry.id}
              role="menuitem"
              href={entry.path}
              aria-current={entry.id === currentId ? "page" : undefined}
            >
              <span>{entry.name}</span>
              {entry.id === currentId && <StudioIcon name="check" size={16} />}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export default function StudioTopBar({ title, dashboardId, logo, access, onSearch, searchDisabled = false, children }) {
  const [open, setOpen] = useState(false);
  const menu = useRef(null);
  const menuProps = useDismiss(open, setOpen, menu);
  const user = access?.authEnabled ? access.user : null;
  const isAdmin = !access?.authEnabled || user?.role === "admin";
  const name = user ? user.displayName || user.username : "";
  return (
    <header className={`studio-topbar${onSearch ? " studio-topbar-search" : ""}`}>
      <div className="studio-top-start">
        <a className="studio-brand" href={DASHBOARDS_PAGE} aria-label="All dashboards">
          <img className="studio-brand-logo" src={logo || STUDIO_LOGO} alt="" width={30} height={30} />
        </a>
        <DashboardSwitcher name={title} currentId={dashboardId} isAdmin={isAdmin} />
        {/* A dashboard's page tabs. Studio's own pages have none. */}
        {children}
      </div>
      {/* Search (F2): a centred bar on wider screens, the icon on phones. */}
      {onSearch && (
        <button
          type="button"
          className="studio-search-bar"
          aria-label="Search"
          aria-keyshortcuts="Control+K Meta+K"
          title="Search this dashboard and the web (or just start typing, / or Ctrl / ⌘ K)"
          disabled={searchDisabled}
          onClick={onSearch}
        >
          <StudioIcon name="search" size={16} />
          <span>Start typing…</span>
        </button>
      )}
      <nav className="studio-top-actions" aria-label="Studio">
        {onSearch && (
          <button
            type="button"
            className="studio-icon-button studio-search-icon"
            aria-label="Search"
            aria-keyshortcuts="Control+K Meta+K"
            title="Search (/ or Ctrl / ⌘ K)"
            disabled={searchDisabled}
            onClick={onSearch}
          >
            <StudioIcon name="search" size={17} />
          </button>
        )}
        {user && (
          <div className="studio-account-menu" ref={menu}>
            <button
              type="button"
              className="studio-icon-button studio-account-button"
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={`Account: ${name}`}
              title={name}
              onClick={() => setOpen((value) => !value)}
            >
              <StudioIcon name="user" size={17} />
            </button>
            {open && (
              <div className="studio-account-popover" role="menu" {...menuProps}>
                <p className="studio-account-name">{name}</p>
                <a role="menuitem" href={ACCOUNT_PAGE}>
                  My account
                </a>
                <button type="button" role="menuitem" onClick={signOut}>
                  Sign out
                </button>
              </div>
            )}
          </div>
        )}
      </nav>
    </header>
  );
}
