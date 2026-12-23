import { describe, expect, it, vi } from "vitest";

import { ACCENT_PRESETS } from "../../components/studio/appearance.mjs";
import { CENTRED_COLUMNS, COLUMNS, rowHeight } from "../../components/studio/geometry.mjs";
import {
  account,
  admins,
  appCss,
  appSource,
  dashboard,
  deferred,
  openStudioPage,
  overview,
  person,
  Refused,
  settle,
} from "../../test-utils/studio-page";

const PHONE = "(max-width: 760px)";
const TOUCH = "(pointer: coarse)";
const MARKUP = '<img src="x" onerror="alert(1)">';
const TOKEN = "abcdefghijklmnopqrstuvwxyz";
const groupTitles = (page) => page.all(".group-head h2").map((node) => node.textContent);
const before = (first, second) => Boolean(first.compareDocumentPosition(second) & 4);
const factors = (more) => ({ user: person("robin", { factors: { ...person("x").factors, ...more } }) });
const passkey = { id: "k1", name: "Laptop", createdAt: 1, lastUsedAt: null };
const enrollment = { passkeys: [], hasTotp: false, complete: false };

const openAccount = async (answers, options) => {
  const page = openStudioPage("/studio/account", "account", answers, options);
  await vi.waitFor(() => page.one("h1", "My account"));
  await settle();
  return page;
};
const openAdmin = async (section, answers, options) => {
  const page = openStudioPage(`/studio/admin${section}`, "admin", answers, options);
  await vi.waitFor(() => page.one("h1", "Administration"));
  await settle();
  return page;
};
const openDashboards = async (view, answers, options) => {
  const page = openStudioPage(
    "/studio/dashboards",
    "dashboards",
    { "GET /studio/api/overview": view, ...answers },
    options,
  );
  await vi.waitFor(() => page.one("h1", "Dashboards"));
  await settle();
  return page;
};

describe("page building blocks", () => {
  it("a name holding markup shows as text", async () => {
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": admins({ users: [person("sam", { displayName: MARKUP })] }),
    });
    expect(page.one(".nav-title > span").textContent).toBe(MARKUP);
    expect(page.has("img[onerror]")).toBe(false);
    expect(page.parsed).toEqual([]);
  });

  it("a one-time token has left the address bar before anything is asked of the server", async () => {
    const seen = [];
    const page = openStudioPage(`/studio/auth/enroll?from=mail#${TOKEN}`, "enroll", {
      "POST /studio/auth/invite/details": ({ body }) => {
        seen.push([body.invite, page.window.location.href]);
        return { username: "sam", localSignIn: true };
      },
    });
    await vi.waitFor(() => page.one("h1", "Welcome, sam"));
    expect(seen).toEqual([[TOKEN, "https://studio.example.test/studio/auth/enroll?from=mail"]]);
  });

  it("a focused control already moved into its new row keeps focus through the redraw", async () => {
    const page = await openAccount();
    const { h, put } = page.ui;
    const input = h("input", {});
    const holder = h("div", {}, h("div", {}, input));
    page.document.body.append(holder);
    input.focus();
    const row = h("div", {}, input);
    expect(page.active()).toBe(page.document.body);
    put(holder, row);
    expect(page.active()).toBe(input);
  });

  it("empty slots draw nothing", async () => {
    const { ui } = await openAccount();
    const holder = ui.h("div", {});
    ui.put(holder, null, undefined, false, ui.h("p", { text: "Only this" }), [null]);
    expect(holder.childNodes).toHaveLength(1);
    expect(holder.textContent).toBe("Only this");
  });

  it("every way out of a sign-in step is a quiet button", async () => {
    const signIn = openStudioPage("/studio/auth/sign-in", "sign-in", {
      "GET /studio/auth/state": { localSignIn: true, recoveryEmail: true },
      "POST /studio/auth/password": { token: TOKEN, methods: ["totp"] },
    });
    await vi.waitFor(() => signIn.one("a", "Forgot your password?"));
    const exits = [signIn.one("a", "Forgot your password?")];
    signIn.field("Username").value = "sam";
    signIn.field("Password").value = "secret";
    signIn.one("form").dispatchEvent(new signIn.window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => exits.push(signIn.one("a", "Start over")));

    const confirm = openStudioPage("/studio/auth/sign-in?reauth=1", "sign-in", {
      "GET /studio/auth/state": { signedIn: true },
    });
    await vi.waitFor(() => exits.push(confirm.one("a", "Cancel")));

    const recover = openStudioPage("/studio/auth/recover", "recover", {
      "GET /studio/auth/state": { recoveryEmail: true },
    });
    await vi.waitFor(() => exits.push(recover.one("a", "Back to sign-in")));

    expect(exits).toHaveLength(4);
    for (const exit of exits) expect([...exit.classList], exit.textContent).toEqual(["button", "quiet", "block"]);
  });

  it("a field is named by its label alone and described by its hint", async () => {
    const { ui, document } = await openAccount();
    const input = ui.h("input", {});
    document.body.append(ui.field("Passkey name", input, "So you can tell them apart."));
    expect(input.labels[0].textContent).toBe("Passkey name");
    const hint = document.getElementById(input.getAttribute("aria-describedby"));
    expect(hint.textContent).toBe("So you can tell them apart.");
    expect(hint.closest("label")).toBeNull();
  });

  it("a second click while a button works sends nothing more", async () => {
    const made = deferred();
    const page = await openAdmin("#backups", {
      "GET /studio/api/backups": { backups: [] },
      "POST /studio/api/backups": () => made.promise,
    });
    const create = page.one("button", "Create backup");
    create.click();
    create.click();
    await settle();
    expect(create.disabled).toBe(true);
    expect(page.sent("POST /studio/api/backups")).toHaveLength(1);
    made.resolve({ bytes: 1 });
    await vi.waitFor(() => expect(create.disabled).toBe(false));
  });

  it("icons are SVG elements, drawn without parsing markup", async () => {
    const page = await openAccount();
    const icon = page.ui.icon("plus", 20);
    expect(icon.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(icon.firstChild).toBeInstanceOf(page.window.SVGElement);
    expect(icon.firstChild.getAttribute("d")).toBe("M12 5v14M5 12h14");
    expect(page.parsed).toEqual([]);
  });
});

describe("signing in and setting up", () => {
  it("an administrator from the deployment settings adds a second step at the first sign-in", async () => {
    const page = openStudioPage("/studio/auth/sign-in", "sign-in", {
      "GET /studio/auth/state": { localSignIn: true },
      "POST /studio/auth/password": { next: "enroll", token: TOKEN, enrollment, methods: ["totp"] },
    });
    await vi.waitFor(() => page.one("h1", "Sign in"));
    page.one("form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => page.one("h1", "Protect the administrator account"));
    expect(page.visited).toEqual([]);
  });

  it("setup started in another browser shows a warning and the form", async () => {
    const page = openStudioPage("/studio/auth/setup", "setup", {
      "GET /studio/auth/state": { setupRequired: true, setupInProgress: true },
      "POST /studio/auth/setup/resume": new Refused(403, "SETUP_ELSEWHERE", "Not this browser."),
    });
    await vi.waitFor(() => page.one("h1", "Create the administrator"));
    expect(page.one(".notice.warn").textContent).toContain("Setup was started in another browser or tab");
    expect(page.field("Username")).toBeTruthy();
  });

  it("the invitation form tells password managers the username", async () => {
    const page = openStudioPage(`/studio/auth/enroll#${TOKEN}`, "enroll", {
      "POST /studio/auth/invite/details": { username: "sam", localSignIn: true },
    });
    await vi.waitFor(() => page.one("h1", "Welcome, sam"));
    const username = page.one('form input[autocomplete="username"]');
    expect(username).toMatchObject({ value: "sam", hidden: true, readOnly: true });
    expect(before(username, page.one('input[type="password"]'))).toBe(true);
  });
});

describe("page chrome", () => {
  it("a new platform look reaches an open Studio page", async () => {
    const page = await openAccount();
    const theme = page.document.getElementById("studio-theme");
    expect(theme.getAttribute("href")).toBe("/studio/theme.css");
    page.channels.find((channel) => channel.name === "studio-platform").onmessage({ data: "rev 2" });
    expect(theme.getAttribute("href")).toBe("/studio/theme.css?v=rev%202");
  });

  it("redrawing the chrome adds no listeners, and its latest menu still closes", async () => {
    const page = await openAccount();
    const added = vi.spyOn(page.document, "addEventListener");
    const { render, pageChrome } = page.ui;
    for (let index = 0; index < 5; index++) render(...pageChrome("/studio/account", { username: "robin" }));
    expect(added).not.toHaveBeenCalled();
    const button = page.one(".account-menu button");
    const menu = page.one(".account-popover");
    button.click();
    expect(menu.hidden).toBe(false);
    page.document.body.dispatchEvent(new page.window.Event("pointerdown", { bubbles: true }));
    expect(menu.hidden).toBe(true);
    button.click();
    menu.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu.hidden).toBe(true);
    expect(page.active()).toBe(button);
  });

  it("a dialog opened by a working button gives focus back to it", async () => {
    const answer = deferred();
    const page = await openAccount({
      "GET /studio/auth/account": account(factors({ totp: false })),
      "POST /studio/auth/account/totp/start": () => answer.promise,
    });
    const setUp = page.one("button", "Set up");
    setUp.click();
    expect(setUp.disabled).toBe(true);
    expect(page.active()).toBe(page.document.body);
    answer.resolve({ token: TOKEN, qr: "data:,", secret: "ABC" });
    await vi.waitFor(() => expect(page.dialog()).toBeTruthy());
    await settle();
    page.dialog().close();
    await settle();
    expect(page.active()).toBe(setUp);
  });

  it("on a touch screen a dialog takes focus itself", async () => {
    const touch = await openAdmin("#people", {}, { media: [TOUCH] });
    touch.one("button", "Invite a person").click();
    expect(touch.active()).toBe(touch.dialog());
    expect(touch.dialog().tabIndex).toBe(-1);

    const mouse = await openAdmin("#people");
    mouse.one("button", "Invite a person").click();
    expect(mouse.active()).toBe(mouse.field("Username", mouse.dialog()));
  });
});

describe("My account", () => {
  const saved = {
    items: [
      { kind: "look", id: "l", name: "Calm" },
      { kind: "logo", id: "g", name: "Crest" },
    ],
  };

  it("a redraw keeps the Saved list and its filter", async () => {
    const page = await openAccount({
      "GET /studio/auth/account/saved": saved,
      "POST /studio/auth/account/default-dashboard": account(),
    });
    page.one("[role=radio]", "Looks").click();
    page.type(
      page.one("select", undefined, page.one("label", "Opens at studio.example.test").closest(".row-item")),
      "one",
    );
    await vi.waitFor(() => page.one(".notice", "Default dashboard saved."));
    await settle();
    expect(page.one("[role=radio]", "Looks").getAttribute("aria-checked")).toBe("true");
    expect(page.has(".nav-title > span", "Calm")).toBe(true);
    expect(page.has(".nav-title > span", "Crest")).toBe(false);
    expect(page.sent("GET /studio/auth/account/saved")).toHaveLength(1);
  });

  it("Saved comes after Search and before Display", async () => {
    const page = await openAccount({ "GET /studio/auth/account/saved": saved });
    const shown = groupTitles(page).filter((title) => ["Search", "Saved", "Display"].includes(title));
    expect(shown).toEqual(["Search", "Saved", "Display"]);
  });

  const preferences = (stored) => ({
    "GET /studio/auth/account/preferences": { preferences: stored, languages: ["de", "fr"] },
    "POST /studio/auth/account/preferences": ({ body }) => body,
  });

  it("choosing a default again removes the setting", async () => {
    const page = await openAccount(preferences({ searchEngine: "bing", motion: "reduced" }));
    page.type(page.field("Search with"), "google");
    await vi.waitFor(() => expect(page.sent("POST /studio/auth/account/preferences")).toHaveLength(1));
    expect(page.sent("POST /studio/auth/account/preferences")[0].body).toEqual({ preferences: { motion: "reduced" } });
  });

  it("search rows that can't apply stay hidden", async () => {
    const page = await openAccount(
      preferences({ searchEngine: "kagi", searchUrl: "https://search.example.test/?q=%s" }),
    );
    const rows = () => page.all(".row-title > :first-child").map((node) => node.textContent);
    expect(rows()).not.toContain("Search address");
    expect(rows()).not.toContain("Suggestions");
    page.type(page.field("Search with"), "duckduckgo");
    await vi.waitFor(() => expect(rows()).toContain("Suggestions"));
    expect(rows()).not.toContain("Search address");
    page.type(page.field("Search with"), "custom");
    await vi.waitFor(() => expect(rows()).toContain("Search address"));
    expect(rows()).not.toContain("Suggestions");
  });

  it("Custom is saved once it has an address", async () => {
    const page = await openAccount(preferences({}));
    page.type(page.field("Search with"), "custom");
    await settle();
    const address = page.field("Search address");
    expect(page.sent("POST /studio/auth/account/preferences")).toHaveLength(0);
    page.type(address, "https://search.example.test/?q=%s");
    await vi.waitFor(() => expect(page.sent("POST /studio/auth/account/preferences")).toHaveLength(1));
    expect(page.sent("POST /studio/auth/account/preferences")[0].body.preferences).toEqual({
      searchEngine: "custom",
      searchUrl: "https://search.example.test/?q=%s",
    });
  });

  it("each language is listed under its own name", async () => {
    const page = await openAccount();
    const options = page.all("option", page.field("Language")).map((option) => [option.value, option.textContent]);
    expect(options).toEqual([
      ["dashboard", "Dashboard’s language"],
      ["de", "Deutsch"],
      ["fr", "français"],
    ]);
  });

  it("an authenticator app without a passkey can be replaced but not removed", async () => {
    const actions = (page) =>
      page
        .all("button", page.one(".row-title > span", "Authenticator app").closest(".row-item"))
        .map((b) => b.textContent);
    expect(actions(await openAccount())).toEqual(["Replace"]);
    const both = await openAccount({ "GET /studio/auth/account": account(factors({ passkeys: [passkey] })) });
    expect(actions(both)).toEqual(["Remove"]);
  });

  it("the last passkey stays until there is another way to sign in", async () => {
    const manage = async (more) => {
      const page = await openAccount({
        "GET /studio/auth/account": account(factors({ passkeys: [passkey], ...more })),
      });
      page.one(".nav-title > span", "Laptop").closest("button").click();
      return page;
    };
    for (const [more, words] of [
      [{ totp: false }, "Add another passkey or set up an authenticator app before removing it."],
      [{ password: false }, "Add another passkey or a password with an authenticator app before removing it."],
    ]) {
      const page = await manage(more);
      expect(page.has("button", "Remove passkey")).toBe(false);
      expect(page.dialog().textContent).toContain(words);
    }
    expect((await manage({})).has("button", "Remove passkey")).toBe(true);
  });
});

describe("Administration", () => {
  const platform = {
    mode: "system",
    accent: "#b299be",
    base: "graphite",
    baseChoices: [],
    css: "",
    revision: "r1",
  };

  it("offers the same accent colours as a dashboard's own picker", async () => {
    const page = await openAdmin("#appearance", { "GET /studio/api/platform": platform });
    await vi.waitFor(() => page.one(".swatch"));
    const swatches = page
      .all(".swatch:not(.swatch-custom)")
      .map((node) => ({ name: node.getAttribute("aria-label"), color: node.style.getPropertyValue("--swatch") }));
    expect(swatches).toEqual(ACCENT_PRESETS.map(({ name, color }) => ({ name, color })));
  });

  it("a saved default look updates this page and every other open one", async () => {
    const page = await openAdmin("#appearance", {
      "GET /studio/api/platform": platform,
      "POST /studio/api/platform": { ...platform, revision: "r2" },
    });
    await vi.waitFor(() => page.one("button", "Save default look"));
    page
      .one("button", "Save default look")
      .closest("form")
      .dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => page.one(".notice", "Saved."));
    expect(page.document.getElementById("studio-theme").getAttribute("href")).toBe("/studio/theme.css?v=r2");
    expect(page.posted).toEqual([{ name: "studio-platform", data: "r2" }]);
  });

  const backup = { name: "one.tar.gz", createdAt: "2026-01-02T03:04:05Z", bytes: 2048 };

  it("a restore gives up on a hanging check and waits for a Studio with another start id", async () => {
    const timers = [];
    const live = [() => new Promise(() => {}), () => ({ start: "old" }), () => ({ start: "new" })];
    const page = await openAdmin(
      "#backups",
      {
        "GET /studio/api/backups": { backups: [backup] },
        "POST /studio/api/backups": { restarting: true, start: "old" },
        "GET /studio/live": () => live.shift()(),
      },
      { timers },
    );
    const run = async (delay) => {
      const at = timers.findIndex((timer) => timer.delay === delay);
      expect(at, `a timer of ${delay} ms`).toBeGreaterThanOrEqual(0);
      timers.splice(at, 1)[0].work();
      await settle();
    };
    page.one("#admin-panel .nav-row").click();
    page.one("button", "Restore this backup").click();
    page.one("button", "Restore").click();
    await settle();
    const status = page.one("dialog .muted");
    await run(1500);
    expect(page.sent("GET /studio/live")[0].signal.aborted).toBe(false);
    await run(4000);
    expect(page.sent("GET /studio/live")[0].signal.aborted).toBe(true);
    await run(1500);
    expect(page.sent("GET /studio/live")).toHaveLength(2);
    expect(status.textContent).toContain("Studio is restarting");
    await run(1500);
    expect(status.textContent).toBe("Restored. Sign in again.");
  });

  it("Upload and Create backup sit above the backups", async () => {
    const page = await openAdmin("#backups", { "GET /studio/api/backups": { backups: [backup] } });
    const list = page.one("#admin-panel .nav-row");
    for (const name of ["Upload", "Create backup"]) expect(before(page.one("button", name), list), name).toBe(true);
  });

  it("Add certificate sits above the trusted certificates", async () => {
    const page = await openAdmin("#certificates", {
      "GET /studio/api/trusted-certificates": {
        certificates: [{ id: "c", name: "Home CA", source: "added", notAfter: "2036-01-01T00:00:00Z" }],
      },
    });
    expect(before(page.one("button", "Add certificate"), page.one("#admin-panel .nav-row"))).toBe(true);
  });

  it("on a phone a section left for the list opens again as it was", async () => {
    const page = await openAdmin("", {}, { media: [PHONE] });
    const enter = () => page.one(".admin-section", "Sign-in settings").click();
    enter();
    page.type(page.field("Name"), "Unsaved name");
    const shown = page.one("#admin-panel").firstElementChild;
    page.one(".admin-back").click();
    await vi.waitFor(() => expect(page.one(".admin-layout").classList.contains("listing")).toBe(true));
    enter();
    expect(page.one(".admin-layout").classList.contains("listing")).toBe(false);
    expect(page.one("#admin-panel").firstElementChild).toBe(shown);
    expect(page.field("Name").value).toBe("Unsaved name");
  });

  it("a dragged group follows the pointer after its row has moved", async () => {
    const group = (id) => ({ id, name: id, kind: "local", memberCount: 0 });
    const page = await openAdmin("#groups", {
      "GET /studio/auth/admin/overview": admins({ groups: ["a", "b", "c"].map(group) }),
      "POST /studio/auth/admin/group": ({ body }) => admins({ groups: body.ids.map(group) }),
    });
    const list = page.one(".reorder-list");
    const order = () => [...list.children].map((item) => item.dataset.groupId);
    page.window.HTMLLIElement.prototype.getBoundingClientRect = function box() {
      const top = [...this.parentNode.children].indexOf(this) * 50;
      return { top, bottom: top + 50, height: 50 };
    };
    const pointer = (type, target, clientY, pointerId = 7) =>
      target.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, cancelable: true, clientY, pointerId }));
    pointer("pointerdown", page.one(".drag-handle"), 25);
    pointer("pointermove", page.document.body, 95);
    expect(order()).toEqual(["b", "a", "c"]);
    pointer("pointermove", page.document.body, 5, 8);
    expect(order()).toEqual(["b", "a", "c"]);
    pointer("pointermove", page.document.body, 145);
    expect(order()).toEqual(["b", "c", "a"]);
    pointer("pointerup", page.document.body, 145);
    await vi.waitFor(() => expect(page.sent("POST /studio/auth/admin/group")).toHaveLength(1));
    expect(page.sent("POST /studio/auth/admin/group")[0].body).toMatchObject({
      action: "reorder",
      ids: ["b", "c", "a"],
    });
  });

  it("a session policy's limits are checked by Studio, and its message goes when a field changes", async () => {
    const page = await openAdmin("#policies", {
      "POST /studio/auth/admin/policy": new Refused(400, "INVALID", "Idle sign-out is 5 minutes to 90 days."),
    });
    page.one(".nav-title > span", "Default").closest("button").click();
    const form = page.one("dialog form");
    const notice = page.one("dialog .notice");
    expect(form.noValidate).toBe(true);
    for (const change of ["input", "change"]) {
      form.dispatchEvent(new page.window.Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(notice.textContent).toBe("Idle sign-out is 5 minutes to 90 days."));
      await settle();
      page.field("Idle sign-out").dispatchEvent(new page.window.Event(change, { bubbles: true }));
      expect(notice.textContent).toBe("");
    }
  });

  it("only events Studio or the provider record by themselves say Studio itself", async () => {
    const at = (second) => `2026-01-01T00:00:0${second}Z`;
    const page = await openAdmin("#activity", {
      "GET /studio/auth/admin/audit": {
        events: [
          { type: "admin-seeded", at: at(5) },
          { type: "email-failed", at: at(4) },
          { type: "provider-logout", at: at(3) },
          { type: "settings-changed", by: "deployment", at: at(2) },
          { type: "signed-in", at: at(1) },
          { type: "signed-in", ip: "192.0.2.1", at: at(0) },
        ],
      },
    });
    await vi.waitFor(() => page.one(".mono-detail"));
    const sources = page.all(".mono-detail").map((node) => node.textContent.split(" · ").at(-1));
    expect(sources).toEqual(["Studio itself", "Studio itself", "Studio itself", "Studio itself", "", "192.0.2.1"]);
  });
});

describe("Dashboards page", () => {
  it("a preview's tiles have the shape they have on the dashboard", () => {
    const source = appSource();
    const sizes = /const PREVIEW_WIDTH = [^;]+;/.exec(source)[0];
    const rule = /const previewRow = columns => \{[\s\S]*?\n {4}\};/.exec(source)[0];
    const { previewRow, width, gap } = new Function(
      `${sizes}${rule} return { previewRow, width: PREVIEW_WIDTH - 2 * PREVIEW_PAD, gap: GAP };`,
    )();
    for (const columns of [COLUMNS, CENTRED_COLUMNS, 12]) {
      expect(previewRow(columns), `${columns} columns`).toBeCloseTo(rowHeight(width, columns, gap), 1);
    }
  });

  it("an empty preview answer draws nothing and raises nothing", async () => {
    const raised = [];
    const note = (error) => raised.push(error);
    process.on("unhandledRejection", note);
    const answers = { a: {}, b: null };
    const page = await openDashboards(overview({ dashboards: [dashboard("a"), dashboard("b")] }), {
      "GET /studio/api/preview/a": () => answers.a,
      "GET /studio/api/preview/b": () => answers.b,
    });
    await settle();
    process.off("unhandledRejection", note);
    expect(page.sent("GET /studio/api/preview/a")).toHaveLength(1);
    expect(page.sent("GET /studio/api/preview/b")).toHaveLength(1);
    expect(page.has(".preview-canvas")).toBe(false);
    expect(raised).toEqual([]);
  });

  it("a preview is scaled in the next frame, and only when its size changed", async () => {
    let resized;
    const frames = [];
    const page = await openDashboards(
      overview({ dashboards: [dashboard("a")] }),
      {},
      {
        before: ({ window }) => {
          window.ResizeObserver = class {
            constructor(work) {
              resized = work;
            }
            observe() {}
          };
          window.requestAnimationFrame = (work) => frames.push(work);
        },
      },
    );
    const target = page.one(".preview");
    const set = vi.spyOn(target.style, "setProperty");
    const resize = (width) => resized([{ target, contentRect: { width } }]);
    resize(640);
    expect(set).not.toHaveBeenCalled();
    frames.shift()();
    expect(set.mock.calls).toEqual([["--preview-scale", "0.5"]]);
    resize(640);
    frames.shift()();
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("the host sits in front of the address being typed, on its line", async () => {
    const page = await openDashboards(overview());
    page.one("button", "New dashboard").click();
    const slug = page.field("Address", page.dialog());
    const prefix = slug.previousElementSibling;
    expect(prefix.textContent).toBe("studio.example.test/");
    expect([...slug.parentElement.children]).toEqual([prefix, slug]);
    expect(slug.parentElement.className).toBe("address-input");
    expect(appCss()).toMatch(/\.address-input \{ display: flex; (?![^}]*(?:column|wrap))[^}]*\}/);
    expect(slug.closest(".row-label")).toBeNull();
  });

  const unaddressed = (more) =>
    overview({ mainNeedsAddress: true, dashboards: [dashboard("default", { path: null, slug: null })], ...more });

  it("the question for the main address offers a way out when sign-in is on", async () => {
    const page = await openDashboards(unaddressed());
    expect(page.dialog().getAttribute("aria-label")).toBe("Choose the main dashboard’s address");
    expect(page.has("button", "Sign out", page.dialog())).toBe(true);
    const open = await openDashboards(unaddressed({ authEnabled: false, user: null }));
    expect(open.has("button", "Sign out", open.dialog())).toBe(false);
  });

  it("the question for the main address can't be dismissed", async () => {
    const page = await openDashboards(unaddressed());
    const asked = page.dialog();
    const escape = new page.window.Event("cancel", { cancelable: true });
    asked.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    asked.close();
    await vi.waitFor(() => expect(page.dialog()).toBeTruthy());
    expect(page.dialog()).not.toBe(asked);
    expect(page.dialog().getAttribute("aria-label")).toBe("Choose the main dashboard’s address");
  });

  it("until the main dashboard has an address, the other pages lead to the Dashboards page", async () => {
    for (const name of ["admin", "account", "operations"]) {
      const page = openStudioPage(`/studio/${name}`, name, { "GET /studio/api/overview": unaddressed() });
      await settle();
      expect(page.visited, name).toEqual(["/studio/dashboards"]);
      expect(page.has("h1"), name).toBe(false);
    }
  });
});
