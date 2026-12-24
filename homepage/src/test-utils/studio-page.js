import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";

const ui = path.resolve(import.meta.dirname, "../../../server/auth/ui");
export const appSource = () => readFileSync(path.join(ui, "app.js"), "utf8");
export const opsSource = () => readFileSync(path.join(ui, "ops.js"), "utf8");
export const appCss = () => readFileSync(path.join(ui, "app.css"), "utf8");

export class Refused {
  constructor(status, code, error) {
    this.status = status;
    this.body = { code, error };
  }
}

export const person = (id, more = {}) => ({
  id,
  username: id,
  displayName: id,
  role: "member",
  manualRole: "member",
  source: "local",
  status: "active",
  groupIds: [],
  oidcGroups: [],
  effectiveGroups: [],
  sessionCount: 1,
  createdAt: 1,
  factors: { password: true, totp: true, passkeys: [], backupCodesLeft: 10 },
  ...more,
});
const policy = {
  id: "default",
  name: "Default",
  idleMinutes: 60,
  absoluteMinutes: null,
  persistent: true,
  stepUpMinutes: 15,
  maxSessions: null,
};
export const admins = (more = {}) => ({
  users: [person("robin", { role: "admin", manualRole: "admin" }), person("sam")],
  groups: [],
  policies: [policy],
  settings: {
    localSignIn: true,
    emailCode: false,
    deploymentName: "",
    oidc: { adminGroups: [], allowedGroups: [], autoCreate: false },
  },
  grants: {},
  dashboards: [],
  oidc: null,
  deploymentNameDefault: "Studio",
  email: true,
  keyConfigured: true,
  currentUserId: "robin",
  canDisableLocal: false,
  ...more,
});
export const overview = (more = {}) => ({
  authEnabled: true,
  mainNeedsAddress: false,
  revision: "r1",
  archiveRetention: 30,
  suggestedSlug: "dashboard",
  operations: false,
  landingId: null,
  user: { username: "robin", displayName: "Robin", role: "admin", defaultDashboardId: null },
  dashboards: [],
  ...more,
});
export const dashboard = (id, more = {}) => ({
  id,
  name: id,
  slug: id,
  path: `/${id}`,
  archived: false,
  level: "admin",
  audience: { groups: [], people: [] },
  ...more,
});
export const account = (more = {}) => ({
  user: person("robin", { defaultDashboardId: null }),
  policy,
  sessions: [],
  fresh: true,
  oidc: null,
  email: true,
  localSignIn: true,
  pendingLink: null,
  ...more,
});

const defaults = () => ({
  "GET /studio/api/overview": overview(),
  "GET /studio/auth/state": { user: { username: "robin", displayName: "Robin", role: "admin" } },
  "GET /studio/auth/account": account(),
  "GET /studio/auth/dashboards": { dashboards: [{ id: "one", name: "One" }] },
  "GET /studio/auth/account/preferences": { preferences: {}, languages: ["de", "fr"] },
  "GET /studio/auth/account/saved": { items: [] },
  "GET /studio/auth/admin/overview": admins(),
});

export function openStudioPage(address, name, answers = {}, { media = [], timers = null, before } = {}) {
  const known = { ...defaults(), ...answers };
  const dom = new JSDOM(
    `<!doctype html><html lang="en"><head><title>Studio</title><link rel="stylesheet" href="/studio/theme.css" id="studio-theme"></head><body data-page="${name}" data-deployment-name="Studio"><main id="app"></main></body></html>`,
    {
      url: `https://studio.example.test${address}`,
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole(),
    },
  );
  const { window } = dom;
  const { document } = window;
  const page = { window, document, requests: [], visited: [], parsed: [], channels: [], posted: [] };

  window.fetch = async (url, { method = "GET", body, signal } = {}) => {
    const target = new URL(url, window.location.href);
    const request = {
      method,
      path: target.pathname,
      query: target.searchParams,
      body: typeof body === "string" ? JSON.parse(body) : body,
      signal,
    };
    page.requests.push(request);
    const answer = known[`${method} ${target.pathname}`];
    const given = Promise.resolve(
      typeof answer === "function" ? answer(request) : (answer ?? new Refused(404, "NOT_FOUND", "Not found.")),
    );
    const aborted = new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    const value = await Promise.race([given, aborted]);
    const refused = value instanceof Refused;
    const text = JSON.stringify(refused ? value.body : value);
    return {
      ok: !refused,
      status: refused ? value.status : 200,
      json: async () => window.JSON.parse(text),
    };
  };
  window.matchMedia = (query) => ({ matches: media.includes(query), addEventListener() {}, removeEventListener() {} });
  window.BroadcastChannel = class {
    constructor(channel) {
      this.name = channel;
      page.channels.push(this);
    }
    postMessage(data) {
      page.posted.push({ name: this.name, data });
    }
    close() {}
  };
  window.CSS ??= { escape: String };
  window.scrollTo = () => {};
  const visible = (node) => node.isConnected && !node.closest("[hidden]");
  window.Element.prototype.getClientRects = function getClientRects() {
    return visible(this) ? [{}] : [];
  };
  const Dialog = window.HTMLDialogElement.prototype;
  Dialog.showModal = function showModal() {
    this.setAttribute("open", "");
  };
  Dialog.close = function close() {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    queueMicrotask(() => this.dispatchEvent(new window.Event("close")));
  };

  const watched = (prototype, property) => {
    const { get, set } = Object.getOwnPropertyDescriptor(prototype, property);
    Object.defineProperty(prototype, property, {
      configurable: true,
      get,
      set(markup) {
        page.parsed.push(markup);
        set.call(this, markup);
      },
    });
  };
  watched(window.Element.prototype, "innerHTML");
  watched(window.Element.prototype, "outerHTML");
  for (const [target, method] of [
    [window.Element.prototype, "insertAdjacentHTML"],
    [window.Document.prototype, "write"],
    [window.Range.prototype, "createContextualFragment"],
    [window.DOMParser.prototype, "parseFromString"],
  ]) {
    const original = target[method];
    target[method] = function parse(...args) {
      page.parsed.push(args);
      return original.apply(this, args);
    };
  }

  const go = (to) => page.visited.push(to);
  page.location = new Proxy(
    {},
    {
      get: (_, key) => {
        if (key === "assign") return go;
        if (key === "reload") return () => go("reload");
        return window.location[key];
      },
      set: (_, key, value) => {
        window.location[key] = value;
        return true;
      },
    },
  );
  const later = timers
    ? (work, delay = 0) => {
        timers.push({ work, delay });
        return timers.at(-1);
      }
    : window.setTimeout.bind(window);
  const cancel = timers ? (timer) => timers.splice(timers.indexOf(timer) >>> 0, 1) : window.clearTimeout.bind(window);

  before?.(page);
  const run = (source) =>
    window.eval(`(function (location, setTimeout, clearTimeout) {${source}\n})`)(page.location, later, cancel);
  run(appSource());
  run(opsSource());
  document.dispatchEvent(new window.Event("DOMContentLoaded"));

  page.ui = window.StudioUI;
  page.all = (selector, root = document) => [...root.querySelectorAll(selector)];
  page.one = (selector, text, root = document) => {
    const found = page.all(selector, root).find((node) => !text || label(node) === text || node.textContent === text);
    if (!found) throw new Error(`No ${selector}${text ? ` “${text}”` : ""} on the page`);
    return found;
  };
  page.has = (selector, text, root) => page.all(selector, root).some((node) => !text || node.textContent === text);
  page.field = (name, root = document) => {
    const named = page.all("label", root).find((node) => node.textContent.trim() === name);
    const found = named ? document.getElementById(named.htmlFor) : root.querySelector(`[aria-label="${name}"]`);
    if (!found) throw new Error(`No field “${name}”`);
    return found;
  };
  page.type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  page.sent = (request) => page.requests.filter((item) => `${item.method} ${item.path}` === request);
  page.dialog = () => page.all("dialog[open]").at(-1);
  page.active = () => document.activeElement;
  return page;
}
const label = (node) => node.getAttribute("aria-label");

export function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

export async function asksBeforeDropping(page, label, change, cancel = "Cancel") {
  const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
  const question = () => page.all("dialog[open]").find((node) => node.textContent.includes("Discard unsaved changes?"));
  const dialog = page.dialog();
  const seen = { untouched: asks() };
  change(dialog);
  await settle();
  seen.typed = asks();
  const escape = new page.window.Event("cancel", { cancelable: true });
  dialog.dispatchEvent(escape);
  seen.escapeKept = escape.defaultPrevented && Boolean(question());
  page.one("button", "Keep editing", question()).click();
  await settle();
  seen.keptEditing = dialog.isConnected && !question() && asks();
  page.one("button", cancel, dialog).click();
  await settle();
  seen.cancelAsked = dialog.isConnected && Boolean(question());
  page.one("button", "Discard changes", question()).click();
  await settle();
  seen.discarded = !dialog.isConnected && !asks();
  return [label, seen];
}
export const askedEverywhere = (label) => [
  label,
  { untouched: false, typed: true, escapeKept: true, keptEditing: true, cancelAsked: true, discarded: true },
];
