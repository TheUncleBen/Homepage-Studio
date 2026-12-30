import { describe, expect, it, vi } from "vitest";

import { ACCENT_PRESETS } from "../../components/studio/appearance.mjs";
import { CENTRED_COLUMNS, COLUMNS, rowHeight } from "../../components/studio/geometry.mjs";
import {
  account,
  admins,
  appCss,
  appSource,
  askedEverywhere,
  asksBeforeDropping,
  dashboard,
  deferred,
  openStudioPage,
  opsSource,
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
const otherDevice = { id: "s2", current: false, userAgent: "", method: "local", ip: "", createdAt: 1, lastSeenAt: 1 };
const withPasskeys = {
  before: ({ window }) => {
    window.SimpleWebAuthnBrowser = { browserSupportsWebAuthn: () => true };
  },
};
const defaultRow = (page, name) => page.one(".row-title > :first-child", name).closest(".row-item");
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

  it("the code step of a password reset asks for the code the way the second sign-in step does", async () => {
    const methods = ["totp", "backup"];
    const code = (page) => {
      const input = page.one(".code-input");
      const attributes = Object.fromEntries(
        [...input.attributes]
          .filter(({ name }) => !["id", "aria-describedby", "data-autofocus"].includes(name))
          .map(({ name, value }) => [name, value]),
      );
      return { attributes, hint: page.document.getElementById(input.getAttribute("aria-describedby"))?.textContent };
    };
    const signIn = openStudioPage("/studio/auth/sign-in", "sign-in", {
      "GET /studio/auth/state": { localSignIn: true },
      "POST /studio/auth/password": { next: "second-factor", token: TOKEN, methods },
    });
    await vi.waitFor(() => signIn.one("h1", "Sign in"));
    signIn.one("form").dispatchEvent(new signIn.window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => signIn.one(".code-input"));
    const asked = [code(signIn)];
    signIn.one("button", "Backup code").click();
    asked.push(code(signIn));
    const reset = openStudioPage(`/studio/auth/recover#${TOKEN}`, "recover", {
      "POST /studio/auth/recover/details": { username: "sam", methods, passkeyOptions: null },
    });
    await vi.waitFor(() => reset.one(".code-input"));
    const resetAsked = [code(reset)];
    reset.one('input[value="backup"]').click();
    resetAsked.push(code(reset));
    expect(asked[0].attributes.inputmode).toBe("numeric");
    expect(resetAsked).toEqual(asked);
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
      "GET /studio/auth/account": account({ sessions: [otherDevice] }),
      "GET /studio/auth/account/saved": saved,
      "POST /studio/auth/account/sessions/revoke": account(),
    });
    page.one("[role=radio]", "Looks").click();
    page.one("button", "Sign out other devices").click();
    await vi.waitFor(() => page.one(".notice", "Other devices were signed out."));
    await settle();
    expect(page.one("[role=radio]", "Looks").getAttribute("aria-checked")).toBe("true");
    expect(page.has(".nav-title > span", "Calm")).toBe(true);
    expect(page.has(".nav-title > span", "Crest")).toBe(false);
    expect(page.sent("GET /studio/auth/account/saved")).toHaveLength(1);
  });

  it("Sign out other devices appears only with another device, and focus stays on the page when it goes", async () => {
    expect((await openAccount()).has("button", "Sign out other devices")).toBe(false);
    const page = await openAccount({
      "GET /studio/auth/account": account({ sessions: [otherDevice] }),
      "POST /studio/auth/account/sessions/revoke": account(),
    });
    const signOut = page.one("button", "Sign out other devices");
    signOut.focus();
    signOut.click();
    await vi.waitFor(() => page.one(".notice", "Other devices were signed out."));
    expect(page.has("button", "Sign out other devices")).toBe(false);
    expect(page.active()).toBe(page.one("h1", "My account"));
  });

  it("Add a passkey appears only in a browser that supports passkeys", async () => {
    const without = await openAccount();
    expect(without.has("button", "Add a passkey")).toBe(false);
    expect(groupTitles(without)).not.toContain("Passkeys");
    const kept = await openAccount({ "GET /studio/auth/account": account(factors({ passkeys: [passkey] })) });
    expect(kept.has(".nav-title > span", "Laptop")).toBe(true);
    expect(kept.has("button", "Add a passkey")).toBe(false);
    expect((await openAccount({}, withPasskeys)).has("button", "Add a passkey")).toBe(true);
  });

  it("the default dashboard is shown, and chosen on the Dashboards page", async () => {
    const shown = async (more) => {
      const page = await openAccount({ "GET /studio/auth/account": account({ user: person("robin", more) }) });
      const row = defaultRow(page, "Opens at studio.example.test");
      expect(row.querySelector("select")).toBeNull();
      const links = page.all("a[href='/studio/dashboards']", row.closest(".group"));
      expect(links.map((link) => link.textContent)).toEqual(["Choose on the Dashboards page"]);
      return row.querySelector(".row-value").textContent;
    };
    expect(await shown({ defaultDashboardId: "one" })).toBe("One");
    expect(await shown({ defaultDashboardId: null })).toBe("My group’s default");
    expect(await shown({ defaultDashboardId: null, role: "admin" })).toBe("Dashboards page");
  });

  it("a saved connection or picture is deleted only after a question", async () => {
    for (const [kind, one] of [
      ["connection", "saved connection"],
      ["logo", "logo"],
      ["background", "background"],
    ]) {
      const page = await openAccount({
        "GET /studio/auth/account/saved": { items: [{ kind, id: "x", name: "Mine" }] },
        "POST /studio/auth/account/saved": { items: [] },
      });
      page.one(".nav-title > span", "Mine").closest("button").click();
      page.one("button", `Delete this ${one}`).click();
      await settle();
      expect(page.dialog().getAttribute("aria-label")).toBe("Delete Mine?");
      expect(page.dialog().textContent).toContain("Dashboards that use a copy of it keep theirs.");
      expect(page.sent("POST /studio/auth/account/saved")).toHaveLength(0);
      page.one("button", "Delete", page.dialog()).click();
      await vi.waitFor(() => expect(page.sent("POST /studio/auth/account/saved")).toHaveLength(1));
    }
  });

  it("Done asks first after a saved item's new name was typed, and never after backup codes were saved", async () => {
    const page = await openAccount({
      "GET /studio/auth/account/saved": { items: [{ kind: "logo", id: "x", name: "Mine" }] },
      "POST /studio/auth/account/backup-codes": { backupCodes: ["AAAAA-AAAAA"] },
    });
    const question = () =>
      page.all("dialog[open]").some((node) => node.textContent.includes("Discard unsaved changes?"));
    page.one(".nav-title > span", "Mine").closest("button").click();
    page.type(page.field("Name", page.dialog()), "Theirs");
    page.one("button", "Done", page.dialog()).click();
    await settle();
    expect(question()).toBe(true);
    page.one("dialog[open] button", "Discard changes").click();
    await settle();
    expect(page.has("dialog[open]")).toBe(false);
    page.one(".pill", "New codes").click();
    page.one("dialog[open] button", "Create new codes").click();
    await vi.waitFor(() => page.one("dialog[open] input[type=checkbox]"));
    page.one("dialog[open] input[type=checkbox]").click();
    page.one("dialog[open] button", "Done").click();
    await settle();
    expect([question(), page.has("dialog[open]")]).toEqual([false, false]);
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
    expect(page.sent("POST /studio/auth/account/preferences")[0].body).toEqual({
      preferences: { motion: "reduced" },
      loaded: { searchEngine: "bing", motion: "reduced" },
    });
  });

  it("a preference someone else changed in another tab is not saved, and its control shows theirs", async () => {
    const page = await openAccount({
      "GET /studio/auth/account/preferences": { preferences: {}, languages: ["de", "fr"] },
      "POST /studio/auth/account/preferences": { preferences: { motion: "full" }, changedElsewhere: ["motion"] },
    });
    page.one("[role=radio]", "Reduced").click();
    await vi.waitFor(() =>
      expect(page.all(".notices .notice > span").map((node) => node.textContent)).toEqual([
        "Not saved. Someone else changed “Motion” while this page was open. It now shows their value. Change it again if you still want yours.",
      ]),
    );
    expect(page.sent("POST /studio/auth/account/preferences")[0].body.loaded).toEqual({});
    expect(page.one("[role=radio][aria-checked=true]", "Full")).toBeTruthy();
    expect(page.has(".notice", "Saved.")).toBe(false);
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

  it("an authenticator app can always be replaced, and removed once there is a passkey", async () => {
    const actions = (page) =>
      page
        .all("button", page.one(".row-title > span", "Authenticator app").closest(".row-item"))
        .map((b) => b.textContent);
    expect(actions(await openAccount())).toEqual(["Replace"]);
    const both = await openAccount({ "GET /studio/auth/account": account(factors({ passkeys: [passkey] })) });
    expect(actions(both)).toEqual(["Replace", "Remove"]);
  });

  it("replacing the authenticator app beside a passkey says it replaces it", async () => {
    const page = await openAccount({
      "GET /studio/auth/account": account(factors({ passkeys: [passkey] })),
      "POST /studio/auth/account/totp/start": {
        token: TOKEN,
        secret: "ABCDEFGH",
        uri: "otpauth://totp/x",
        qr: "data:,",
      },
    });
    page.one("button", "Replace").click();
    await vi.waitFor(() => expect(page.dialog().getAttribute("aria-label")).toBe("Replace your authenticator app"));
  });

  it("the link question says what happens to the name, as it does for the email", async () => {
    const lines = async (displayName) => {
      const page = await openAccount({
        "GET /studio/auth/account": account({
          oidc: { name: "Example SSO" },
          pendingLink: {
            local: { username: "robin", displayName: "Robin", email: "robin@example.test" },
            provider: { name: "Example SSO", username: "r", displayName, email: "robin@example.test" },
            merge: null,
          },
        }),
      });
      return page.all(".link-confirm li").map((node) => node.textContent);
    };
    expect(await lines("Robin Doe")).toContain(
      "Your name changes from Robin to Robin Doe, and follows Example SSO from now on.",
    );
    expect(await lines("Robin")).toContain("Your name stays Robin and follows Example SSO from now on.");
    expect((await lines(null)).join(" ")).not.toContain("Your name");
  });

  it("the limits on staying signed in are called Session policy, and sign-ins Devices", async () => {
    const titles = groupTitles(await openAccount());
    expect(titles).toContain("Session policy");
    expect(titles).toContain("Devices");
    expect(titles).not.toContain("Sign-in policy");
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

  it("Remove passkey and Delete this logo ask over their dialog, and Cancel there keeps the typed name", async () => {
    const page = await openAccount(
      {
        "GET /studio/auth/account": account(factors({ passkeys: [passkey] })),
        "GET /studio/auth/account/saved": { items: [{ kind: "logo", id: "x", name: "Mine" }] },
      },
      withPasskeys,
    );
    const seen = [];
    for (const [name, row, cancel] of [
      ["Laptop", "Remove passkey", "Cancel"],
      ["Mine", "Delete this logo", "Done"],
    ]) {
      page.one(".nav-title > span", name).closest("button").click();
      await settle();
      const dialog = page.dialog();
      page.type(page.field("Name", dialog), "Typed");
      page.one("button", row, dialog).click();
      await settle();
      const asked = page.dialog();
      const over = [dialog.open, asked !== dialog, asked.textContent.includes("Discard unsaved changes?")];
      page.one("button", "Cancel", asked).click();
      await settle();
      seen.push([row, ...over, page.dialog() === dialog, dialog.isConnected ? page.field("Name", dialog).value : null]);
      if (!dialog.isConnected) continue;
      page.one("button", cancel, dialog).click();
      page.one("dialog[open] button", "Discard changes").click();
      await settle();
    }
    expect(seen).toEqual([
      ["Remove passkey", true, true, false, true, "Typed"],
      ["Delete this logo", true, true, false, true, "Typed"],
    ]);
  });
  it.each([
    ["oidc", ["/studio/auth/sign-in?signedOut=1"], false],
    ["local", [], true],
  ])(
    "unlinking single sign-on from a %s session goes to the signed-out page only when it ended this session",
    async (method, visited, said) => {
      const linked = { user: person("robin", { linked: true }), oidc: { name: "Authentik" }, method };
      const page = await openAccount({
        "GET /studio/auth/account": account(linked),
        "POST /studio/auth/account/unlink": account({ oidc: { name: "Authentik" }, method: "local" }),
      });
      page.one("button.action-row", "Unlink Authentik account").click();
      page.one("dialog button", "Unlink").click();
      await settle();
      await settle();
      expect(page.visited).toEqual(visited);
      expect(page.document.body.textContent.includes("Your Authentik account is unlinked.")).toBe(said);
    },
  );
});

describe("Administration", () => {
  it.each([
    ["robin", "oidc", ["/studio/auth/sign-in?signedOut=1"]],
    ["robin", "local", []],
    ["sam", "oidc", []],
  ])(
    "unlinking %s from a %s session leaves for the signed-out page only when it ended this session",
    async (id, method, visited) => {
      const users = [
        person("robin", { role: "admin", manualRole: "admin", linked: true }),
        person("sam", { linked: true }),
      ];
      const view = admins({ oidc: { name: "Authentik" }, users, method });
      const page = await openAdmin("#people", {
        "GET /studio/auth/admin/overview": view,
        "POST /studio/auth/admin/unlink": view,
      });
      page
        .all(".nav-row")
        .find((row) => row.textContent.includes(id))
        .click();
      page.one("dialog button", "Unlink Authentik").click();
      page.one("dialog button", "Unlink", page.one("dialog[aria-label^='Unlink Authentik from']")).click();
      await settle();
      await settle();
      expect(page.sent("POST /studio/auth/admin/unlink").length).toBe(1);
      expect(page.visited).toEqual(visited);
    },
  );
  it("Unlink keeps the person's dialog open with the typed name, and closes it when nothing is typed", async () => {
    const users = [
      person("robin", { role: "admin", manualRole: "admin", linked: true }),
      person("sam", { linked: true }),
    ];
    const view = admins({ oidc: { name: "Authentik" }, users });
    const seen = [];
    for (const typed of ["Samuel", null]) {
      const page = await openAdmin("#people", {
        "GET /studio/auth/admin/overview": view,
        "POST /studio/auth/admin/unlink": view,
      });
      page.one(".nav-title > span", "sam").closest("button").click();
      await settle();
      const dialog = page.dialog();
      if (typed) page.type(page.field("Name", dialog), typed);
      page.one("dialog button", "Unlink Authentik").click();
      page.one("dialog button", "Unlink", page.one("dialog[aria-label^='Unlink Authentik from']")).click();
      await settle();
      await settle();
      seen.push([
        page.sent("POST /studio/auth/admin/unlink").length,
        dialog.isConnected && dialog.open,
        dialog.isConnected ? page.field("Name", dialog).value : null,
        page.has("dialog[aria-label^='Unlink Authentik from']"),
        page.document.body.textContent.includes("Discard unsaved changes?"),
      ]);
    }
    expect(seen).toEqual([
      [1, true, "Samuel", false, false],
      [1, false, null, false, false],
    ]);
  });

  it("what needs email appears once email is set up", async () => {
    for (const email of [false, true]) {
      const answers = { "GET /studio/auth/admin/overview": admins({ email }) };
      const settings = await openAdmin("#sign-in", answers);
      expect(settings.has("[aria-label='Emailed codes as a second step']"), String(email)).toBe(email);
      expect(settings.one(".row-title > span", "Email")).toBeTruthy();
      const people = await openAdmin("#people", answers);
      people.one("button", "Invite a person").click();
      expect(people.has("dialog [aria-label='Email the invitation']"), String(email)).toBe(email);
      expect(people.dialog().textContent.includes("Email is not set up on this server.")).toBe(false);
    }
  });

  it("a person's dialog leaves out what can't apply to them", async () => {
    const users = [
      person("robin", { role: "admin", manualRole: "admin" }),
      person("sam", { sessionCount: 0 }),
      person("alex", { sessionCount: 2 }),
      person("kim", { source: "oidc", sessionCount: 0 }),
      person("lee", { source: "oidc", sessionCount: 1 }),
    ];
    const actions = async (name) => {
      const page = await openAdmin("#people", { "GET /studio/auth/admin/overview": admins({ users }) });
      page.one(".nav-title > span", name).closest("button").click();
      expect(page.all("dialog .group-body").every((body) => body.childElementCount)).toBe(true);
      titles[name] = page.all("dialog .group-head h2").map((node) => node.textContent);
      return page.all("dialog button.action-row").map((button) => button.textContent);
    };
    const titles = {};
    expect(await actions("robin")).toEqual([]);
    expect(await actions("sam")).toEqual(["Reset sign-in", "Disable account", "Delete"]);
    expect(await actions("alex")).toEqual(["Reset sign-in", "Sign out everywhere (2)", "Disable account", "Delete"]);
    expect(await actions("kim")).toEqual(["Disable account", "Delete"]);
    expect(await actions("lee")).toEqual(["Sign out everywhere (1)", "Disable account", "Delete"]);
    expect(titles.kim).toEqual(["Access"]);
    expect(titles.lee).toEqual(["Access", "Sign-in"]);
  });

  it("a person whose sign-in was reset reads Sign-in reset, with a New reset link, and a new person still reads Invited", async () => {
    const users = [
      person("robin", { role: "admin", manualRole: "admin" }),
      person("ana", { status: "invited", invitePending: true, signInReset: true }),
      person("mia", { status: "invited", invitePending: true }),
    ];
    const page = await openAdmin("#people", { "GET /studio/auth/admin/overview": admins({ users }) });
    const seen = {};
    for (const name of ["ana", "mia"]) {
      const row = page.one(".nav-title > span", name).closest("button");
      const badge = page.all(".badge", row).map((node) => node.textContent);
      row.click();
      seen[name] = [badge, page.all("dialog button.action-row").map((button) => button.textContent)[0]];
      page.one("dialog button", "Cancel").click();
      await settle();
    }
    expect(seen).toEqual({ ana: [["Sign-in reset"], "New reset link"], mia: [["Invited"], "New invitation link"] });
  });

  it("a reset person whose link expired reads Reset link expired, and a new reset link asks New reset link?", async () => {
    const users = [
      person("robin", { role: "admin", manualRole: "admin" }),
      person("ana", { status: "invited", invitePending: false, signInReset: true }),
      person("mia", { status: "invited", invitePending: false }),
    ];
    const page = await openAdmin("#people", { "GET /studio/auth/admin/overview": admins({ users }) });
    const seen = {};
    for (const name of ["ana", "mia"]) {
      const row = page.one(".nav-title > span", name).closest("button");
      const badge = page.all(".badge", row).map((node) => node.textContent);
      row.click();
      page.one("dialog button.action-row", name === "ana" ? "New reset link" : "New invitation link").click();
      await settle();
      const question = page.all("dialog").at(-1);
      seen[name] = [badge, question.getAttribute("aria-label") ?? question.querySelector("h2")?.textContent];
      page.one("dialog button", "Cancel", question).click();
      await settle();
      page.one("dialog button", "Cancel").click();
      await settle();
    }
    expect(seen).toEqual({
      ana: [["Reset link expired"], "New reset link?"],
      mia: [["Invite expired"], "Create a new invitation link?"],
    });
  });

  const dialogDefault = (page) => {
    const row = defaultRow(page, "Default dashboard");
    return {
      value: row.querySelector(".row-value")?.textContent ?? null,
      note: row.querySelector(".row-detail")?.textContent ?? null,
      controls: page.all("select, input, button:not(.info-button)", row).map((node) => node.textContent),
      links: page.all("a", row.parentElement).map((link) => [link.textContent, link.getAttribute("href")]),
    };
  };
  const ONLY_THERE = [["Choose on the Dashboards page", "/studio/dashboards"]];
  const saveDialog = async (page) => {
    page.one("dialog form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(page.dialog()).toBeUndefined());
  };
  const openRow = (page, name) => page.one(".nav-title > span", name).closest("button").click();

  it("the person and group dialogs show the default dashboard, and it is changed on the Dashboards page", async () => {
    const grants = {
      one: [
        { subject: "user:sam", level: "view" },
        { subject: "group:family", level: "view" },
      ],
    };
    const view = admins({
      users: [
        person("robin", { role: "admin", manualRole: "admin", defaultDashboardId: "one" }),
        person("ada", { role: "admin", manualRole: "admin" }),
        person("sam", { defaultDashboardId: "one" }),
        person("kim", { defaultDashboardId: "one", effectiveGroups: ["family"] }),
        person("lee"),
      ],
      groups: [
        { id: "family", name: "Family", kind: "local", memberCount: 1, defaultDashboardId: "one" },
        { id: "staff", name: "Staff", kind: "local", memberCount: 0 },
      ],
      dashboards: [dashboard("one", { name: "One" })],
      grants,
    });
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/update": view,
      "POST /studio/auth/admin/group": view,
    });
    const expected = {
      robin: "One",
      ada: "Dashboards page",
      sam: "One",
      kim: "One",
      lee: "Their group’s default",
      Family: "One",
      Staff: "None",
    };
    for (const [name, value] of Object.entries(expected)) {
      if (name === "Family") page.one(".admin-section", "Groups").click();
      openRow(page, name);
      expect(dialogDefault(page), name).toEqual({ value, note: null, controls: [], links: ONLY_THERE });
      await saveDialog(page);
    }
    const bodies = [...page.sent("POST /studio/auth/admin/update"), ...page.sent("POST /studio/auth/admin/group")];
    expect(bodies).toHaveLength(7);
    for (const { body } of bodies) expect(body).not.toHaveProperty("defaultDashboardId");
  });

  it("only a default that is archived is removed there, in one save, and focus goes on to the next control", async () => {
    const one = { kind: "local", memberCount: 1 };
    const view = admins({
      users: [person("sam", { defaultDashboardId: "old" }), person("kim", { defaultDashboardId: "one" })],
      groups: [
        { ...one, id: "family", name: "Family", defaultDashboardId: "old" },
        { ...one, id: "staff", name: "Staff", defaultDashboardId: "one" },
      ],
      dashboards: [dashboard("one", { name: "One" }), dashboard("old", { name: "Old", archived: true })],
      grants: { old: [{ subject: "user:sam", level: "view" }] },
    });
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/update": view,
      "POST /studio/auth/admin/group": view,
    });
    const remove = async (name, request, before, after) => {
      openRow(page, name);
      expect(dialogDefault(page), name).toEqual({ ...before, controls: ["Remove"], links: ONLY_THERE });
      page.one("dialog button", "Remove").focus();
      page.active().click();
      expect(dialogDefault(page), name).toEqual({ value: after, note: null, controls: [], links: ONLY_THERE });
      expect(page.active().textContent).toBe("Choose on the Dashboards page");
      await saveDialog(page);
      const { defaultDashboardId, loaded } = page.sent(request).at(-1).body;
      return [defaultDashboardId, loaded];
    };
    const kept = async (name) => {
      openRow(page, name);
      expect(dialogDefault(page), name).toEqual({ value: "One", note: null, controls: [], links: ONLY_THERE });
      await saveDialog(page);
    };
    const old = { value: "Old", note: "Archived" };
    const PERSON = "POST /studio/auth/admin/update";
    const GROUP = "POST /studio/auth/admin/group";
    expect(await remove("sam", PERSON, old, "Their group’s default")).toEqual([null, { defaultDashboardId: "old" }]);
    await kept("kim");
    page.one(".admin-section", "Groups").click();
    expect(await remove("Family", GROUP, old, "None")).toEqual([null, { defaultDashboardId: "old" }]);
    await kept("Staff");
  });

  it("leaving the page from a person or group dialog asks only while something typed there isn't saved", async () => {
    const view = admins({ groups: [{ id: "family", name: "Family", kind: "local", memberCount: 1 }] });
    const page = await openAdmin("#people", { "GET /studio/auth/admin/overview": view });
    const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
    for (const name of ["sam", "Family"]) {
      if (name === "Family") page.one(".admin-section", "Groups").click();
      openRow(page, name);
      expect(asks(), name).toBe(false);
      page.type(page.field("Name", page.dialog()), "Mine");
      expect(asks(), name).toBe(true);
      page.one("dialog button", "Cancel").click();
      page.one("dialog[open] button", "Discard changes").click();
      await settle();
      expect(asks(), name).toBe(false);
      await settle();
    }
  });

  it("leaving the page from Invite, New group or a session policy asks only while something typed there isn't saved", async () => {
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": admins({ oidc: { name: "Authentik" } }),
      "POST /studio/auth/admin/invite": {
        user: person("mia"),
        link: "https://studio.example.test/x",
        expiresInHours: 24,
      },
      "POST /studio/auth/admin/group": admins({ oidc: { name: "Authentik" } }),
      "POST /studio/auth/admin/policy": admins({ oidc: { name: "Authentik" } }),
    });
    const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
    const submit = async () => {
      page.one("dialog form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
      await settle();
    };
    for (const [section, open, field, other] of [
      ["People", "Invite a person", "Username", "Administrator"],
      ["Groups", "New group", "Name", "Authentik"],
      ["Session policies", "New session policy", "Name", "After the browser closes"],
      ["Session policies", "Default", "Devices at once", "After the browser closes"],
    ]) {
      page.one(".admin-section", section).click();
      const show = async () => {
        page.one(".pill, .nav-row .nav-title > span:first-child", open).click();
        await settle();
        expect(asks(), open).toBe(false);
      };
      await show();
      const empty = page.field(field, page.dialog()).value;
      page.type(page.field(field, page.dialog()), "7");
      expect(asks(), `${open}: typed`).toBe(true);
      page.type(page.field(field, page.dialog()), empty);
      expect(asks(), `${open}: typed back`).toBe(false);
      page.one("dialog [role=radio], dialog [role=switch]", other).click();
      expect(asks(), `${open}: ${other}`).toBe(true);
      page.one("dialog button", "Cancel").click();
      page.one("dialog[open] button", "Discard changes").click();
      await settle();
      expect(asks(), `${open}: cancelled`).toBe(false);
      await settle();
      await show();
      page.type(page.field(field, page.dialog()), "7");
      await submit();
      expect(asks(), `${open}: saved`).toBe(false);
      if (page.dialog()) page.one("dialog button", "Done").click();
      await settle();
    }
  });

  it("Esc, Cancel and leaving the page ask first in every Administration dialog with something typed", async () => {
    const view = admins({ groups: [{ id: "family", name: "Family", kind: "local", memberCount: 1 }] });
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": view,
      "GET /studio/api/trusted-certificates": { certificates: [] },
    });
    const write = (name, text) => (dialog) => page.type(page.field(name, dialog), text);
    const seen = [];
    for (const [section, opener, change] of [
      ["People", () => page.one(".pill", "Invite a person").click(), write("Username", "mia")],
      ["People", () => openRow(page, "sam"), write("Name", "Mine")],
      ["Groups", () => page.one(".pill", "New group").click(), write("Name", "Kids")],
      ["Groups", () => openRow(page, "Family"), write("Name", "Mine")],
      ["Session policies", () => page.one(".pill", "New session policy").click(), write("Name", "Strict")],
      [
        "Trusted certificates",
        () => page.one("button", "Add certificate").click(),
        (dialog) => page.type(page.one("textarea", null, dialog), "-----BEGIN CERTIFICATE-----"),
      ],
    ]) {
      page.one(".admin-section", section).click();
      await settle();
      opener();
      await settle();
      seen.push(await asksBeforeDropping(page, page.dialog().getAttribute("aria-label"), change));
    }
    expect(seen).toEqual(
      ["Invite a person", "sam", "New group", "Family", "New session policy", "Add a trusted certificate"].map(
        askedEverywhere,
      ),
    );
  });

  it("a Delete, Reset or Unlink row in an Administration dialog asks over the dialog, and Cancel there keeps the typed text", async () => {
    const strict = {
      id: "strict",
      name: "Strict",
      idleMinutes: 30,
      absoluteMinutes: null,
      persistent: false,
      stepUpMinutes: 15,
      maxSessions: null,
    };
    const view = admins({
      users: [person("robin", { role: "admin", manualRole: "admin" }), person("sam", { linked: true })],
      groups: [{ id: "family", name: "Family", kind: "local", memberCount: 1 }],
      policies: [...admins().policies, strict],
      oidc: { name: "Authentik" },
    });
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/group": view,
    });
    const seen = [];
    for (const [section, name, row] of [
      ["People", "sam", "Reset sign-in"],
      ["People", "sam", "Unlink Authentik"],
      ["People", "sam", "Delete"],
      ["Groups", "Family", "Delete group"],
      ["Session policies", "Strict", "Delete session policy"],
    ]) {
      page.one(".admin-section", section).click();
      await settle();
      openRow(page, name);
      await settle();
      const dialog = page.dialog();
      page.type(page.field("Name", dialog), "Mine");
      page.one("button", row, dialog).click();
      await settle();
      const asked = page.dialog();
      const over = [dialog.open, asked !== dialog, asked.textContent.includes("Discard unsaved changes?")];
      page.one("button", "Cancel", asked).click();
      await settle();
      seen.push([row, ...over, page.dialog() === dialog, dialog.isConnected ? page.field("Name", dialog).value : null]);
      if (!dialog.isConnected) continue;
      page.one("button", "Cancel", dialog).click();
      page.one("dialog[open] button", "Discard changes").click();
      await settle();
    }
    expect(seen).toEqual(
      ["Reset sign-in", "Unlink Authentik", "Delete", "Delete group", "Delete session policy"].map((row) => [
        row,
        true,
        true,
        false,
        true,
        "Mine",
      ]),
    );
    page.one(".admin-section", "Groups").click();
    await settle();
    openRow(page, "Family");
    await settle();
    page.type(page.field("Name", page.dialog()), "Mine");
    page.one("dialog button", "Delete group").click();
    await settle();
    page.one("dialog[open] button.danger", "Delete").click();
    await vi.waitFor(() => expect(page.dialog()).toBeUndefined());
    expect(page.sent("POST /studio/auth/admin/group").map((item) => item.body)).toEqual([
      { action: "delete", id: "family" },
    ]);
  });

  it("a dialog closes without asking only through a close.done or close.idle call listed here with its reason", () => {
    const listed = {
      "app.js": [
        ["close.done = () => shut()", "the call itself"],
        ["close.idle = () => typed() || shut()", "the call itself: closes only when nothing is typed"],
        ["confirmed = true; close.done()", "a question closes after its action worked"],
        ["password: passwords.password.value }); close.done()", "Change password: the password is saved"],
        ["token: setup.token, code }); close.done()", "authenticator app: the code is confirmed"],
        ["'Passkey removed.', 'ok'); }, { after: close.done }", "Remove passkey: the passkey is removed"],
        ["id: passkey.id, name: name.value }); close.done()", "passkey: the new name is saved"],
        ["name: item.name, confirmed: true })), { after: close.done }", "Restore this backup: the restore started"],
        ["await load('Backup deleted.'); }, { after: close.done }", "Delete backup: the backup is deleted"],
        ["is no longer trusted.`, 'ok'); }, { after: close.done }", "Stop trusting it: the certificate is removed"],
        ["action: 'add', pem: text.value }); close.done()", "Add a trusted certificate: it is added"],
        ["`${item.name} is deleted.`, box), { after: close.done }", "a saved item: it is deleted"],
        ["items = result.items; close.done()", "a saved item: the new name is saved"],
        [
          "{ danger: !invited, after: close.idle }",
          "Reset sign-in or a new link: the person is still there, so typed text keeps the dialog open",
        ],
        [
          "return done; }, { danger: true, after: close.idle }",
          "Unlink: the person is still there, so typed text keeps the dialog open",
        ],
        [
          "'Signed out everywhere.')) close.idle()",
          "Sign out everywhere: the person is still there, so typed text keeps the dialog open",
        ],
        [
          "'Account disabled and signed out.')) close.idle()",
          "Disable or enable the account: the person is still there, so typed text keeps the dialog open",
        ],
        ["box, 'Person deleted.'), { after: close.done }", "Delete a person: the person is deleted"],
        ["id: user.id, ...values, loaded })), box, 'Saved.')) close.done()", "a person: saved"],
        ["'Group created.')) close.done()", "New group: created"],
        ["box, 'Group deleted.'), { after: close.done }", "Delete group: the group is deleted"],
        ["box, 'Group saved.')) close.done()", "a group: saved"],
        ["box, 'Session policy deleted.'), { after: close.done }", "Delete session policy: the policy is deleted"],
        ["box, 'Session policy saved.')) close.done()", "a session policy: saved"],
        ["{ starter: starter.value } : {}) }); close.done()", "New dashboard, Rename or Duplicate: saved"],
        ["theirs.push(item.label); } close.done()", "Set as default for others: saved"],
        ["confirmName: entry.name }); close.done()", "Delete for good: the dashboard is deleted"],
        ["saved = true; close.done()", "the main dashboard's address: saved"],
      ],
      "ops.js": [
        ["views.hidden = false; close.done()", "Save this search: saved"],
        ["revokeObjectURL(link.href), 10000); close.done()", "Export these events: the file is downloaded"],
        ["typeLabel(type) }, changedBars); close.done()", "a monitor: saved"],
        ["kind: 'monitor', action: 'delete', id: existing.id }); close.done()", "Delete this monitor: deleted"],
        [
          "kind: 'monitor', action: 'token', id: existing.id }); close.idle()",
          "Make a new push address: the monitor is still there, so typed text keeps the dialog open",
        ],
        ["rest: changed.some(key => !theirs.includes(key)) }); close.done()", "a card's notifications: saved"],
        ["toLabel, days: 'Days' }, changedBars); close.done()", "a maintenance window: saved"],
        ["kind: 'maintenance', action: 'delete', id: existing.id }); close.done()", "Delete this window: deleted"],
        ["room: 'Room id' }, changedBars); close.done()", "a channel: saved"],
        ["kind: 'channel', action: 'delete', id: existing.id }); close.done()", "Delete this channel: deleted"],
        ["channels: 'Notify' }, changedBars); close.done()", "a log alert: saved"],
        ["kind: 'alert', action: 'delete', id: existing.id }); close.done()", "Delete this alert: deleted"],
        ["resource: 'Shown as' }, changedBars); close.done()", "a log source: saved"],
        [
          "kind: 'source', action: 'token', id: existing.id }); close.idle()",
          "Make a new token: the source is still there, so typed text keeps the dialog open",
        ],
        ["kind: 'source', action: 'delete', id: existing.id }); close.done()", "Delete a log source: deleted"],
      ],
    };
    const wrong = [];
    for (const [file, source] of [
      ["app.js", appSource()],
      ["ops.js", opsSource()],
    ]) {
      const text = source.replace(/\s+/g, " ");
      const covered = new Set();
      for (const [snippet, reason] of listed[file]) {
        const at = [];
        for (let index = text.indexOf(snippet); index >= 0; index = text.indexOf(snippet, index + 1)) at.push(index);
        const calls = snippet.split(/\.(?:done|idle)\b/).length - 1;
        if (at.length !== 1 || calls !== 1 || !reason)
          wrong.push(`${file}: listed ${at.length} times, ${calls} calls: ${snippet}`);
        for (const index of at) covered.add(index + snippet.search(/\.(?:done|idle)\b/));
      }
      for (const hit of text.matchAll(/\.(?:done|idle)\b/g))
        if (!covered.has(hit.index)) wrong.push(`${file}: not listed: …${text.slice(hit.index - 80, hit.index + 8)}`);
    }
    expect(wrong).toEqual([]);
    const opening = appSource().replace(/\s+/g, " ");
    const closing = opening.slice(opening.indexOf("function openDialog("), opening.indexOf("close.done = "));
    expect(closing).toContain("if (typed()) return askDiscard(");
    expect(closing).not.toContain("event &&");
  });

  it("Cancel of Change password asks before the typed password is lost", async () => {
    const page = await openAccount();
    page.one(".pill", "Change").click();
    await settle();
    const seen = await asksBeforeDropping(page, page.dialog().getAttribute("aria-label"), (dialog) =>
      page.type(page.field("Password", dialog), "correct horse battery"),
    );
    expect(seen).toEqual(askedEverywhere("Change password"));
  });

  it("ticking that the backup codes are saved asks nothing on Esc", async () => {
    const page = await openAccount({ "POST /studio/auth/account/backup-codes": { backupCodes: ["AAAAA-AAAAA"] } });
    page.one(".pill", "New codes").click();
    page.one("dialog[open] button", "Create new codes").click();
    await vi.waitFor(() => page.one("dialog[open] input[type=checkbox]"));
    page.one("dialog[open] input[type=checkbox]").click();
    const escape = new page.window.Event("cancel", { cancelable: true });
    page.dialog().dispatchEvent(escape);
    await settle();
    expect([
      escape.defaultPrevented,
      page.all("dialog[open]").some((node) => node.textContent.includes("Discard unsaved changes?")),
      !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true })),
    ]).toEqual([false, false, false]);
  });

  it("leaving Administration asks while the default look isn't saved", async () => {
    const page = await openAdmin("#appearance", {
      "GET /studio/api/platform": {
        mode: "system",
        accent: "#b299be",
        base: "graphite",
        baseChoices: [],
        css: "",
        revision: "r1",
      },
    });
    await vi.waitFor(() => page.one("button", "Save default look"));
    const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
    const css = page.field("Platform CSS");
    expect(asks()).toBe(false);
    page.type(css, "body { color: red; }");
    expect(asks()).toBe(true);
    page.one(".admin-section", "People").click();
    expect(asks()).toBe(true);
    page.one(".admin-section", "Appearance").click();
    page.type(page.field("Platform CSS"), "");
    expect(asks()).toBe(false);
  });

  it("Sign out with something typed asks first, and signs out only after Discard changes", async () => {
    const page = await openAccount({ "POST /studio/auth/sign-out": { ok: true, logoutUrl: null } });
    page.type(page.field("Name"), "Mine");
    const signOut = () => {
      page.one("button", "Account: robin").click();
      page.one("[role=menuitem]", "Sign out").click();
    };
    signOut();
    await settle();
    page.one("dialog[open] button", "Keep editing").click();
    await settle();
    expect([page.sent("POST /studio/auth/sign-out").length, page.visited, page.field("Name").value]).toEqual([
      0,
      [],
      "Mine",
    ]);
    signOut();
    await settle();
    page.one("dialog[open] button", "Discard changes").click();
    await vi.waitFor(() => expect(page.visited).toEqual(["/studio/auth/sign-in?signedOut=1"]));
    expect(page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }))).toBe(true);
    const plain = await openAccount({ "POST /studio/auth/sign-out": { ok: true, logoutUrl: null } });
    plain.one("button", "Account: robin").click();
    plain.one("[role=menuitem]", "Sign out").click();
    await vi.waitFor(() => expect(plain.visited).toEqual(["/studio/auth/sign-in?signedOut=1"]));
    expect(plain.has("dialog[open]")).toBe(false);
  });

  it("leaving Administration asks while a kept setting isn't saved, also from another section", async () => {
    const oidc = {
      name: "Authentik",
      redirectUri: "https://studio.example.test/a",
      backchannelLogoutUri: "https://studio.example.test/b",
      refreshMinutes: 5,
    };
    const stored = admins({ oidc });
    const page = await openAdmin("#sign-in", {
      "GET /studio/auth/admin/overview": () => stored,
      "POST /studio/auth/admin/settings": ({ body }) => {
        if (body.deploymentName) stored.settings.deploymentName = body.deploymentName;
        return stored;
      },
    });
    const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
    expect(asks()).toBe(false);
    page.type(page.field("Name"), "Home");
    expect(asks()).toBe(true);
    page.one(".admin-section", "People").click();
    expect(asks()).toBe(true);
    page.one(".admin-section", "Sign-in settings").click();
    expect(page.field("Name").value).toBe("Home");
    page.field("Name").form.requestSubmit();
    await settle();
    expect(asks()).toBe(false);
    const group = page.field("Add an allowed group");
    page.type(group, "family");
    expect(asks()).toBe(true);
    expect(group.value).toBe("family");
    page.type(group, "");
    expect(asks()).toBe(false);
    const create = page.one("[role=switch]", "Create accounts at first sign-in");
    create.click();
    expect(asks()).toBe(true);
    create.click();
    expect(asks()).toBe(false);
  });

  it("leaving Administration asks only while something in Storage or Syslog isn't saved", async () => {
    const config = {
      dashboards: [],
      channels: [],
      alerts: [],
      sources: [],
      settings: {
        logDays: 30,
        auditDays: 90,
        metricDays: 30,
        budgetMB: 1024,
        syslog: { enabled: true, port: 5514, udp: true, tcp: true },
      },
    };
    const page = await openAdmin("#monitoring", {
      "GET /studio/api/ops/config": () => config,
      "POST /studio/api/ops/config": ({ body }) => {
        const { syslog, ...storage } = body.settings;
        config.settings = { ...config.settings, ...storage, syslog: { ...config.settings.syslog, ...syslog } };
        return { settings: config.settings };
      },
    });
    const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
    const field = (name) => page.one(`input[aria-label="${name}"]`);
    expect(asks()).toBe(false);
    for (const [name, stored] of [
      ["Keep logs for (days)", "30"],
      ["Keep sign-in and audit events for (days)", "90"],
      ["Keep metrics for (days)", "30"],
      ["Disk budget (MB)", "1024"],
      ["Port", "5514"],
    ]) {
      page.type(field(name), "2000");
      expect(asks(), `${name}: typed`).toBe(true);
      page.type(field(name), stored);
      expect(asks(), `${name}: typed back`).toBe(false);
      page.type(field(name), "2000");
      page.one(".admin-section", "People").click();
      expect(asks(), `${name}: from another section`).toBe(true);
      page.one(".admin-section", "Monitoring and logs").click();
      await settle();
      expect(field(name).value).toBe("2000");
      field(name).form.requestSubmit();
      await settle();
      expect(asks(), `${name}: saved`).toBe(false);
    }
    for (const name of ["UDP", "TCP", "Receive syslog"]) {
      page.one("[role=switch]", name).click();
      expect(asks(), `${name}: switched`).toBe(true);
      page.one("[role=switch]", name).click();
      expect(asks(), `${name}: switched back`).toBe(false);
      page.one("[role=switch]", name).click();
      page.one("[role=switch]", "Receive syslog").closest("form").requestSubmit();
      await settle();
      expect(asks(), `${name}: saved`).toBe(false);
    }
  });

  it("leaving My account asks only while something typed in Profile isn't saved", async () => {
    const page = await openAccount({
      "POST /studio/auth/account/profile": ({ body }) =>
        account({ user: person("robin", { displayName: body.displayName }) }),
    });
    const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
    expect(page.has("a", "Choose on the Dashboards page")).toBe(true);
    expect(asks()).toBe(false);
    const stored = page.field("Name").value;
    page.type(page.field("Name"), "Mine");
    expect(asks()).toBe(true);
    page.type(page.field("Name"), stored);
    expect(asks()).toBe(false);
    page.type(page.field("Name"), "Mine");
    page.one(".group-head button", "Save").click();
    await vi.waitFor(() => page.one(".identity-name", "Mine"));
    expect(asks()).toBe(false);
    page.type(page.field("Name"), "Mine again");
    expect(asks()).toBe(true);
  });

  it("every page and Administration section has its own tab title, ending in the deployment's name", async () => {
    expect((await openAccount()).document.title).toBe("My account · Studio");
    expect((await openDashboards(overview())).document.title).toBe("Dashboards · Studio");
    const signIn = openStudioPage("/studio/auth/sign-in", "sign-in", {
      "GET /studio/auth/state": { localSignIn: true },
    });
    await vi.waitFor(() => signIn.one("h1", "Sign in"));
    expect(signIn.document.title).toBe("Sign in · Studio");

    const page = await openAdmin("", { "POST /studio/auth/admin/settings": admins() });
    const titles = page.all(".admin-section").map((_, index) => {
      page.all(".admin-section")[index].click();
      return page.document.title;
    });
    const names = page.all(".admin-section-label").map((node) => node.textContent);
    expect(titles).toEqual(names.map((name) => `${name} · Administration · Studio`));
    expect(new Set(titles).size).toBe(11);

    const phone = await openAdmin("", {}, { media: [PHONE] });
    expect(phone.document.title).toBe("Administration · Studio");
    phone.one(".admin-section", "Groups").click();
    expect(phone.document.title).toBe("Groups · Administration · Studio");
  });

  it("a new deployment name reaches the tab title behind the section's name", async () => {
    const saved = admins();
    const page = await openAdmin("#sign-in", {
      "POST /studio/auth/admin/settings": { ...saved, settings: { ...saved.settings, deploymentName: "Home" } },
    });
    page.type(page.field("Name"), "Home");
    page.field("Name").form.requestSubmit();
    await vi.waitFor(() => page.one(".notice", "Name saved."));
    expect(page.document.title).toBe("Sign-in settings · Administration · Home");
  });

  it("Enter with nothing changed in Profile or the site's name sends nothing and claims nothing", async () => {
    const enter = async (page, request, said) => {
      page.field("Name").form.requestSubmit();
      await settle();
      expect(page.sent(request)).toEqual([]);
      expect(page.has(".notice", said)).toBe(false);
      page.type(page.field("Name"), "Changed");
      page.field("Name").form.requestSubmit();
      await vi.waitFor(() => page.one(".notice", said));
      expect(page.sent(request)).toHaveLength(1);
    };
    const profile = "POST /studio/auth/account/profile";
    await enter(await openAccount({ [profile]: account() }), profile, "Profile saved.");
    const settings = "POST /studio/auth/admin/settings";
    await enter(await openAdmin("#sign-in", { [settings]: admins() }), settings, "Name saved.");
  });

  it("Enter saves a changed Storage or Syslog field, and nothing when nothing changed", async () => {
    const config = {
      dashboards: [],
      channels: [],
      alerts: [],
      sources: [],
      settings: {
        logDays: 30,
        auditDays: 90,
        metricDays: 30,
        budgetMB: 1024,
        syslog: { enabled: true, port: 5514, udp: true, tcp: true },
      },
    };
    const page = await openAdmin("#monitoring", {
      "GET /studio/api/ops/config": config,
      "POST /studio/api/ops/config": {},
    });
    const enter = async (name, value) => {
      const field = page.one(`input[aria-label="${name}"]`);
      expect(field.form, `${name} is in a form`).toBeTruthy();
      expect(field.form.noValidate).toBe(true);
      if (value) page.type(field, value);
      field.form.requestSubmit();
      await settle();
      return page.sent("POST /studio/api/ops/config").map((request) => request.body.settings);
    };
    expect(await enter("Keep logs for (days)")).toEqual([]);
    expect(await enter("Port")).toEqual([]);
    expect(await enter("Keep logs for (days)", "14")).toEqual([{ logDays: "14" }]);
    expect(await enter("Port", "5515")).toEqual([{ logDays: "14" }, { syslog: { port: "5515" } }]);
  });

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

  it("the move to sign-in after a restore doesn't ask about a kept setting", async () => {
    const timers = [];
    const page = await openAdmin(
      "#sign-in",
      {
        "GET /studio/api/backups": { backups: [backup] },
        "POST /studio/api/backups": { restarting: true, start: "old" },
        "GET /studio/live": { start: "new" },
      },
      { timers },
    );
    const asks = () => !page.window.dispatchEvent(new page.window.Event("beforeunload", { cancelable: true }));
    page.type(page.field("Name"), "Home");
    page.one(".admin-section", "Backups").click();
    await settle();
    page.one("#admin-panel .nav-row").click();
    page.one("button", "Restore this backup").click();
    page.one("button", "Restore").click();
    await settle();
    expect(asks()).toBe(true);
    const asked = [];
    page.visited.push = (to) => asked.push([to, asks()]);
    for (const delay of [1500, 800]) {
      timers.find((timer) => timer.delay === delay).work();
      await settle();
    }
    expect(asked).toEqual([["/studio/auth/sign-in?next=%2Fstudio%2Fadmin%23backups", false]]);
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

  it("Administration and Activity use the same names as My account: Session policy and Devices", async () => {
    const at = (second) => `2026-01-01T00:00:0${second}Z`;
    const page = await openAdmin("#activity", {
      "GET /studio/auth/admin/audit": {
        events: [
          { type: "policy-changed", at: at(3) },
          { type: "sessions-revoked", at: at(2) },
          { type: "session-ended", reason: "expired", at: at(1) },
          { type: "signed-in", at: at(0) },
        ],
      },
    });
    await vi.waitFor(() => page.one(".mono-detail"));
    expect(page.all(".item-row .nav-title").map((node) => node.textContent)).toEqual([
      "Session policy changed",
      "Devices signed out",
      "Device signed out",
      "Signed in",
    ]);
    const policies = await openAdmin("#policies");
    expect(policies.has("button", "New session policy")).toBe(true);
    policies.one("button", "New session policy").click();
    expect(policies.dialog().getAttribute("aria-label")).toBe("New session policy");
    expect(policies.dialog().textContent).toContain("Signing in on one more device signs out the oldest one.");
    expect(policies.has("button", "Save session policy")).toBe(true);
  });

  it("Activity shows the name of a backup or certificate beside who did it", async () => {
    const page = await openAdmin("#activity", {
      "GET /studio/auth/admin/overview": admins({ users: [person("sam")] }),
      "GET /studio/auth/admin/audit": {
        events: [
          {
            type: "backup-created",
            name: "studio-example.tar.gz",
            by: "sam",
            ip: "192.0.2.1",
            at: "2026-01-01T00:00:01Z",
          },
          { type: "certificate-trusted", name: "Example CA", by: "sam", ip: "192.0.2.1", at: "2026-01-01T00:00:00Z" },
        ],
      },
    });
    await vi.waitFor(() => page.one(".mono-detail"));
    expect(page.all(".mono-detail").map((node) => node.textContent)).toEqual([
      "studio-example.tar.gz · by sam · 192.0.2.1",
      "Example CA · by sam · 192.0.2.1",
    ]);
  });

  it("Activity names a deleted person by the name stored with the entry, about them and by them", async () => {
    const page = await openAdmin("#activity", {
      "GET /studio/auth/admin/audit": {
        events: [
          {
            type: "user-deleted",
            userId: "ana",
            username: "ana",
            by: "boss",
            byUsername: "boss",
            at: "2026-01-01T00:00:02Z",
          },
          {
            type: "user-updated",
            userId: "ana",
            username: "ana",
            by: "sam",
            byUsername: "old-sam",
            at: "2026-01-01T00:00:01Z",
          },
          { type: "user-invited", userId: "old", by: "gone", at: "2026-01-01T00:00:00Z" },
          {
            type: "profile-changed",
            userId: "ana",
            username: { from: "ana-old", to: "ana" },
            by: "ana",
            at: "2025-12-31T00:00:00Z",
          },
        ],
      },
    });
    await vi.waitFor(() => page.one(".mono-detail"));
    expect(page.all(".mono-detail").map((node) => node.textContent)).toEqual([
      "ana · by boss",
      "ana · by sam",
      "Removed person · by Removed person",
      "ana",
    ]);
  });

  it("Activity lists backup restores and trusted certificate removals; a restore from the command line says Studio itself", async () => {
    const page = await openAdmin("#activity", {
      "GET /studio/auth/admin/overview": admins({ users: [person("sam")] }),
      "GET /studio/auth/admin/audit": {
        events: [
          {
            type: "backup-restored",
            name: "studio-backup-1.json.gz",
            by: "sam",
            ip: "192.0.2.1",
            at: "2026-01-01T00:00:02Z",
          },
          { type: "backup-restored", name: "studio-backup-2.json.gz", at: "2026-01-01T00:00:01Z" },
          { type: "certificate-removed", name: "Example CA", by: "sam", ip: "192.0.2.1", at: "2026-01-01T00:00:00Z" },
        ],
      },
    });
    await vi.waitFor(() => page.one(".mono-detail"));
    expect(
      page
        .all(".item-row")
        .map((row) => [row.querySelector(".nav-title").textContent, row.querySelector(".mono-detail").textContent]),
    ).toEqual([
      ["Backup restored", "studio-backup-1.json.gz · by sam · 192.0.2.1"],
      ["Backup restored", "studio-backup-2.json.gz · Studio itself"],
      ["Certificate removed", "Example CA · by sam · 192.0.2.1"],
    ]);
  });

  it("Activity says which group, session policy, dashboard or saved item changed, and what in it, in the draft words", async () => {
    const entries = [
      { type: "dashboard-created", name: "Garden" },
      { type: "dashboard-duplicated", name: "Garden copy" },
      { type: "dashboard-renamed", name: "Garden" },
      { type: "dashboard-address-changed", name: "Garden" },
      { type: "dashboard-archived", name: "Garden" },
      { type: "dashboard-restored", name: "Garden" },
      { type: "dashboard-deleted", name: "Garden" },
      { type: "dashboard-deleted", name: "Old garden", reason: "archive-time-passed", by: undefined, ip: undefined },
      { type: "retention-changed", days: 30 },
      { type: "retention-changed", days: null },
      { type: "default-look-changed" },
      { type: "platform-css-changed" },
      { type: "dashboard-files-changed", name: "Garden" },
      { type: "dashboard-imported", name: "Garden" },
      { type: "dashboard-exported", name: "Garden" },
      { type: "saved-item-renamed", userId: "ana", username: "ana", name: "Media look" },
      { type: "saved-item-deleted", userId: "ana", username: "ana", name: "Media look" },
      { type: "group-changed", action: "create", name: "Family" },
      { type: "group-changed", action: "delete", name: "Family" },
      { type: "group-changed", action: "update", name: "Family", fields: ["name", "policyId"] },
      { type: "group-changed", action: "move" },
      { type: "group-changed", action: "reorder" },
      { type: "policy-changed", action: "create", name: "Strict" },
      { type: "policy-changed", action: "delete", name: "Strict" },
      { type: "policy-changed", action: "update", name: "Strict", fields: ["maxSessions"] },
      { type: "access-changed", name: "Garden" },
      { type: "settings-changed", fields: ["localSignIn", "deploymentName"] },
      { type: "user-updated", userId: "ana", username: "ana", fields: ["role", "groupIds"] },
      { type: "group-changed", action: "update", name: "Family", fields: ["constructor", "toString", "name"] },
      { type: "dashboard-deleted", name: "Garden", ip: undefined },
      { type: "backup-restored", name: "studio-backup-20261224-051500.json.gz", ip: undefined },
      { type: "snapshot-restored", name: "Garden" },
      { type: "connection-added", name: "Plex", dashboard: "Garden" },
      { type: "connection-changed", name: "Plex", dashboard: "Garden" },
      { type: "connection-deleted", name: "Plex", dashboard: "Garden" },
    ];
    const page = await openAdmin("#activity", {
      "GET /studio/auth/admin/audit": {
        events: entries.map((entry, index) => ({
          by: "sam",
          ip: "192.0.2.1",
          ...entry,
          at: new Date(Date.UTC(2026, 0, 1, 0, 0, 60 - index)).toISOString(),
        })),
      },
    });
    await vi.waitFor(() => page.one(".mono-detail"));
    expect(
      page
        .all(".item-row")
        .map((row) => [row.querySelector(".nav-title").textContent, row.querySelector(".mono-detail").textContent]),
    ).toEqual([
      ["Dashboard created", "Garden · by sam · 192.0.2.1"],
      ["Dashboard duplicated", "Garden copy · by sam · 192.0.2.1"],
      ["Dashboard renamed", "Garden · by sam · 192.0.2.1"],
      ["Dashboard address changed", "Garden · by sam · 192.0.2.1"],
      ["Dashboard archived", "Garden · by sam · 192.0.2.1"],
      ["Dashboard restored", "Garden · by sam · 192.0.2.1"],
      ["Dashboard deleted", "Garden · by sam · 192.0.2.1"],
      ["Dashboard deleted", "Old garden · archive time passed · Studio itself"],
      ["Archive retention changed", "30 days · by sam · 192.0.2.1"],
      ["Archive retention changed", "Never · by sam · 192.0.2.1"],
      ["Default look changed", "by sam · 192.0.2.1"],
      ["Platform CSS changed", "by sam · 192.0.2.1"],
      ["Dashboard files changed", "Garden · by sam · 192.0.2.1"],
      ["Dashboard imported", "Garden · by sam · 192.0.2.1"],
      ["Dashboard exported", "Garden · by sam · 192.0.2.1"],
      ["Saved item renamed", "ana · Media look · by sam · 192.0.2.1"],
      ["Saved item deleted", "ana · Media look · by sam · 192.0.2.1"],
      ["Group created", "Family · by sam · 192.0.2.1"],
      ["Group deleted", "Family · by sam · 192.0.2.1"],
      ["Group changed", "Family · Name, Session policy · by sam · 192.0.2.1"],
      ["Group order changed", "by sam · 192.0.2.1"],
      ["Group order changed", "by sam · 192.0.2.1"],
      ["Session policy created", "Strict · by sam · 192.0.2.1"],
      ["Session policy deleted", "Strict · by sam · 192.0.2.1"],
      ["Session policy changed", "Strict · Devices at once · by sam · 192.0.2.1"],
      ["Access changed", "Garden · by sam · 192.0.2.1"],
      ["Settings changed", "Local sign-in, Name · by sam · 192.0.2.1"],
      ["User updated", "ana · Role, Groups · by sam · 192.0.2.1"],
      ["Group changed", "Family · constructor, toString, Name · by sam · 192.0.2.1"],
      ["Dashboard deleted", "Garden · by sam"],
      ["Backup restored", "studio-backup-20261224-051500.json.gz · by sam"],
      ["Snapshot restored", "Garden · by sam · 192.0.2.1"],
      ["Connection added", "Garden · Plex · by sam · 192.0.2.1"],
      ["Connection changed", "Garden · Plex · by sam · 192.0.2.1"],
      ["Connection deleted", "Garden · Plex · by sam · 192.0.2.1"],
    ]);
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

describe("the default dashboard for others, on the Dashboards page", () => {
  const ENTRY = "Set as default for others";
  const users = (defaults = {}) => [
    person("robin", { role: "admin", manualRole: "admin" }),
    person("ada", { role: "admin", manualRole: "admin" }),
    person("sam", { defaultDashboardId: "one" }),
    person("kim", { defaultDashboardId: "two", effectiveGroups: ["family"] }),
    person("lee"),
    ...Object.entries(defaults).map(([id, more]) => person(id, more)),
  ];
  const team = (id, more) => ({ id, name: id, kind: "local", policyId: null, memberCount: 1, ...more });
  const view = (more = {}) =>
    admins({
      users: users(),
      groups: [team("family", { defaultDashboardId: "one" }), team("guests"), team("staff")],
      grants: {
        one: [
          { subject: "user:sam", level: "view" },
          { subject: "group:family", level: "view" },
          { subject: "group:staff", level: "arrange" },
        ],
      },
      dashboards: [dashboard("one", { name: "One" }), dashboard("two", { name: "Two" })],
      ...more,
    });
  const server = (data = view()) => {
    const update =
      (list) =>
      ({ body: { id, action, loaded, defaultDashboardId } }) => {
        const item = data[list].find((entry) => entry.id === id);
        const theirs = (item.defaultDashboardId ?? null) !== loaded.defaultDashboardId;
        if (!theirs) item.defaultDashboardId = defaultDashboardId;
        return { ...data, changedElsewhere: theirs ? ["defaultDashboardId"] : [] };
      };
    return {
      data,
      answers: {
        "GET /studio/auth/admin/overview": () => data,
        "POST /studio/auth/admin/update": update("users"),
        "POST /studio/auth/admin/group": update("groups"),
      },
    };
  };
  const board = overview({
    dashboards: [
      dashboard("one", { name: "One" }),
      dashboard("two", { name: "Two" }),
      dashboard("old", { name: "Old", archived: true, path: null }),
      dashboard("bare", { name: "Bare", path: null }),
    ],
  });
  const menu = (page) => page.all("[role=menuitem]", page.one(".more-menu")).map((node) => node.textContent);
  const openDefaults = async (page) => {
    expect(menu(page)).toContain(ENTRY);
    page.one("[role=menuitem]", ENTRY).click();
    await vi.waitFor(() => expect(page.has("dialog .group-head h2", "Groups")).toBe(true));
  };
  const shown = (page, title) =>
    page
      .all(".row-item", page.one("dialog .group-head h2", title).closest(".group"))
      .map((item) => [
        item.querySelector(".row-title > span").textContent,
        item.querySelector("[role=switch]").checked,
        item.querySelector(".row-detail")?.textContent ?? null,
      ]);
  const press = (page, name) => page.one("dialog button[role=switch]", name).click();
  const save = async (page) => {
    page.one("dialog form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await settle();
  };
  const sent = (page) =>
    page.requests.filter((item) => item.method === "POST").map((item) => [item.path.split("/").at(-1), item.body]);
  const bars = (page) => page.all(".notices .notice > span").map((node) => node.textContent);

  it("Esc, Cancel and leaving the page ask first in New dashboard, Rename, Duplicate and Set as default for others", async () => {
    const page = await openDashboards(board, server().answers);
    const fromMenu = (name) => () => {
      page.one("[role=menuitem]", name).click();
    };
    const seen = [];
    for (const [opener, change] of [
      [() => page.one("button", "New dashboard").click(), (dialog) => page.type(page.field("Name", dialog), "Garden")],
      [fromMenu("Rename or change address"), (dialog) => page.type(page.field("Name", dialog), "Garden")],
      [fromMenu("Duplicate"), (dialog) => page.type(page.field("Name", dialog), "Garden")],
      [fromMenu(ENTRY), (dialog) => page.one("button[role=switch]", null, dialog).click()],
    ]) {
      opener();
      await vi.waitFor(() => expect(page.dialog().querySelector("input, button[role=switch]")).not.toBeNull());
      seen.push(await asksBeforeDropping(page, page.dialog().getAttribute("aria-label"), change));
    }
    expect(seen).toEqual(["New dashboard", "Rename One", "Duplicate One", "One"].map(askedEverywhere));
  });

  it("Keep it of Delete for good asks before the typed name is lost", async () => {
    const page = await openDashboards(board, server().answers);
    page.one("button", "Delete", page.one(".dashboard-row h2", "Old").closest(".dashboard-row")).click();
    await settle();
    const seen = await asksBeforeDropping(
      page,
      page.dialog().getAttribute("aria-label"),
      (dialog) => page.type(page.field("Type Old to confirm", dialog), "Ol"),
      "Keep it",
    );
    expect(seen).toEqual(askedEverywhere("Delete Old for good?"));
  });

  it("an administrator finds it after Make my default, with every person and group, shared with or not", async () => {
    const page = await openDashboards(board, server().answers);
    expect(menu(page).slice(0, 3)).toEqual(["Make my default", ENTRY, "Rename or change address"]);
    expect(page.all("[role=menuitem]").filter((node) => node.textContent === ENTRY)).toHaveLength(3);
    await openDefaults(page);
    expect(page.dialog().getAttribute("aria-label")).toBe("One");
    expect(page.all("dialog .group-head h2").map((node) => node.textContent)).toEqual(["People", "Groups"]);
    expect(shown(page, "People")).toEqual([
      ["ada", false, null],
      ["kim", false, "Two"],
      ["lee", false, null],
      ["sam", true, null],
    ]);
    expect(shown(page, "Groups")).toEqual([
      ["family", true, null],
      ["guests", false, null],
      ["staff", false, null],
    ]);
    expect(page.all("dialog .info-callout").map((node) => node.textContent)).toEqual([
      "What this site’s address opens for them. They can change it on the Dashboards page. It only opens if they can see that dashboard.",
      "What this site’s address opens for members of the group who haven’t chosen their own. It only opens if they can see that dashboard.",
    ]);
  });

  it("a dashboard shared with nobody, or without an address yet, can be set for a person and a group", async () => {
    const { answers } = server();
    const page = await openDashboards(board, answers);
    const bare = page.one(".dashboard-title h2", "Bare").closest("article");
    expect(page.all("[role=menuitem]", bare).map((node) => node.textContent)).toContain(ENTRY);
    page.one("[role=menuitem]", ENTRY, bare).click();
    await vi.waitFor(() => expect(page.has("dialog .group-head h2", "Groups")).toBe(true));
    press(page, "lee");
    press(page, "guests");
    await save(page);
    expect(sent(page).map(([, body]) => [body.id, body.defaultDashboardId])).toEqual([
      ["lee", "bare"],
      ["guests", "bare"],
    ]);
  });

  it("people and groups with one name are told apart, also in the notices", async () => {
    const { data, answers } = server(
      view({
        users: [
          person("robin", { role: "admin", manualRole: "admin" }),
          person("alex1", { displayName: "Alex Kim" }),
          person("alex2", { displayName: "Alex Kim", defaultDashboardId: "two" }),
          person("bo", { displayName: "Bo" }),
        ],
        groups: [team("g1", { name: "Family" }), team("g2", { name: "Family", kind: "idp" })],
        oidc: { name: "Authentik" },
      }),
    );
    const page = await openDashboards(board, answers);
    await openDefaults(page);
    expect(shown(page, "People")).toEqual([
      ["Alex Kim", false, "alex1"],
      ["Alex Kim", false, "alex2 · Two"],
      ["Bo", false, "bo"],
    ]);
    expect(shown(page, "Groups")).toEqual([
      ["Family", false, null],
      ["Family", false, "Authentik"],
    ]);
    const switches = page.all("dialog [role=switch]").map((node) => node.getAttribute("aria-label"));
    expect(switches).toEqual(["Alex Kim (alex1)", "Alex Kim (alex2)", "Bo", "Family", "Family (Authentik)"]);
    data.users[1].defaultDashboardId = "two";
    data.users[2].defaultDashboardId = null;
    page
      .all("dialog [role=switch]")
      .slice(0, 2)
      .forEach((node) => node.click());
    await save(page);
    expect(bars(page).map((text) => text.match(/“(.*)”/)[1])).toEqual(["Alex Kim (alex1)", "Alex Kim (alex2)"]);
  });

  it("the dialog opens at once with Loading…, then puts focus on its first switch", async () => {
    const { data, answers } = server();
    const loading = deferred();
    const page = await openDashboards(board, {
      ...answers,
      "GET /studio/auth/admin/overview": () => loading.promise,
    });
    page.one("[role=menuitem]", ENTRY).click();
    await settle();
    expect(page.all("dialog[open] .empty-row").map((node) => node.textContent)).toEqual(["Loading…"]);
    loading.resolve(data);
    await vi.waitFor(() => expect(page.has("dialog .group-head h2", "Groups")).toBe(true));
    expect(page.has("dialog .empty-row")).toBe(false);
    expect(page.active().getAttribute("aria-label")).toBe("ada");
    page.one("dialog button", "Cancel").click();
    await settle();
    expect(page.active().getAttribute("aria-label")).toBe("More for One");
  });

  it("a list that can't be loaded says so in the dialog, which still closes", async () => {
    const page = await openDashboards(board, {
      "GET /studio/auth/admin/overview": new Refused(503, "UNAVAILABLE", "Studio is busy."),
    });
    page.one("[role=menuitem]", ENTRY).click();
    await settle();
    expect(page.all("dialog[open] .notice").map((node) => node.textContent)).toEqual(["Studio is busy."]);
    page.one("dialog button", "Cancel").click();
    expect(page.dialog()).toBeUndefined();
  });

  it("sets and clears it for a person and for a group", async () => {
    const { data, answers } = server();
    const page = await openDashboards(board, answers);
    await openDefaults(page);
    for (const name of ["kim", "sam", "family", "staff"]) press(page, name);
    await save(page);
    expect(sent(page)).toEqual([
      ["update", { id: "kim", defaultDashboardId: "one", loaded: { defaultDashboardId: "two" } }],
      ["update", { id: "sam", defaultDashboardId: null, loaded: { defaultDashboardId: "one" } }],
      ["group", { id: "family", action: "update", defaultDashboardId: null, loaded: { defaultDashboardId: "one" } }],
      ["group", { id: "staff", action: "update", defaultDashboardId: "one", loaded: { defaultDashboardId: null } }],
    ]);
    expect(page.dialog()).toBeUndefined();
    expect(page.has(".notice", "Saved.")).toBe(true);
    expect(page.active().getAttribute("aria-label")).toBe("More for One");
    expect(data.users.map((user) => user.defaultDashboardId ?? null)).toEqual([null, null, null, "one", null]);
    await openDefaults(page);
    expect(shown(page, "People").map(([, on]) => on)).toEqual([false, true, false, false]);
    expect(shown(page, "Groups").map(([, on]) => on)).toEqual([false, false, true]);
  });

  it("a switched row says Unsaved at once, switched back it doesn't, and the other rows stay as they are", async () => {
    const page = await openDashboards(board, server().answers);
    await openDefaults(page);
    const rows = page.all("dialog .row-item");
    const labels = page.all("dialog .row-label");
    const person = page.one("dialog button[role=switch]", "kim");
    person.focus();
    person.click();
    expect(shown(page, "People")).toEqual([
      ["ada", false, null],
      ["kim", true, "Two · Unsaved"],
      ["lee", false, null],
      ["sam", true, null],
    ]);
    expect(page.active()).toBe(person);
    press(page, "family");
    expect(shown(page, "Groups")[0]).toEqual(["family", false, "Unsaved"]);
    expect(page.all("dialog .row-item")).toEqual(rows);
    expect(labels.filter((node) => !node.isConnected)).toHaveLength(2);
    person.click();
    expect(shown(page, "People")[1]).toEqual(["kim", false, "Two"]);
  });

  it("nothing changed sends nothing and claims nothing", async () => {
    const page = await openDashboards(board, server().answers);
    await openDefaults(page);
    await save(page);
    expect(page.dialog()).toBeUndefined();
    expect(sent(page)).toEqual([]);
    expect(page.has(".notice", "Saved.")).toBe(false);
  });

  it("someone who isn't an administrator, or a Studio without sign-in, has no such entry", async () => {
    const member = overview({
      user: { username: "sam", displayName: "Sam", role: "member", defaultDashboardId: null },
      dashboards: [dashboard("one", { name: "One", level: "arrange" })],
    });
    expect(menu(await openDashboards(member))).toEqual(["Make my default"]);
    const open = overview({ authEnabled: false, user: null, dashboards: board.dashboards });
    expect(menu(await openDashboards(open))).not.toContain(ENTRY);
  });

  it("the first of two administrators wins, and the second is told whose default was left out", async () => {
    const { data, answers } = server();
    const page = await openDashboards(board, answers);
    await openDefaults(page);
    data.users.find((user) => user.id === "sam").defaultDashboardId = "two";
    data.groups[0].defaultDashboardId = null;
    press(page, "sam");
    await save(page);
    const rest = " while this page was open. It now shows their value. Change it again if you still want yours.";
    const nothing = (name) => `Not saved. Someone else changed “${name}”${rest}`;
    expect(bars(page)).toEqual([nothing("sam")]);
    expect(page.has(".notice", "Saved.")).toBe(false);
    await openDefaults(page);
    expect(shown(page, "People").at(-1)).toEqual(["sam", false, "Two"]);

    data.groups[2].defaultDashboardId = "two";
    press(page, "staff");
    press(page, "kim");
    await save(page);
    expect(bars(page)).toEqual([nothing("sam"), `Saved, except “staff”. Someone else changed it${rest}`]);
    expect(data.users.find((user) => user.id === "kim").defaultDashboardId).toBe("one");
  });

  it("a save that stops half way keeps the dialog, and Save again sends only what is left", async () => {
    const { answers } = server();
    let refuse = true;
    const page = await openDashboards(board, {
      ...answers,
      "POST /studio/auth/admin/group": (request) =>
        refuse ? new Refused(503, "UNAVAILABLE", "Studio is busy.") : answers["POST /studio/auth/admin/group"](request),
    });
    await openDefaults(page);
    press(page, "kim");
    press(page, "staff");
    await save(page);
    expect(page.one("dialog .notice").textContent).toBe("Studio is busy.");
    refuse = false;
    await save(page);
    expect(page.dialog()).toBeUndefined();
    expect(sent(page).map(([, body]) => body.id)).toEqual(["kim", "staff", "staff"]);
  });

  it("after a save that stops half way, each row shows what is stored and what isn't saved, with the notice in the dialog", async () => {
    const { data, answers } = server();
    const page = await openDashboards(board, {
      ...answers,
      "POST /studio/auth/admin/group": new Refused(503, "UNAVAILABLE", "Studio is busy."),
    });
    await openDefaults(page);
    data.users.find((user) => user.id === "sam").defaultDashboardId = "two";
    for (const name of ["kim", "sam", "family", "staff"]) press(page, name);
    await save(page);
    expect(shown(page, "People")).toEqual([
      ["ada", false, null],
      ["kim", true, null],
      ["lee", false, null],
      ["sam", false, "Two"],
    ]);
    expect(shown(page, "Groups")).toEqual([
      ["family", false, "Unsaved"],
      ["guests", false, null],
      ["staff", true, "Unsaved"],
    ]);
    const inside = page.all(".notices .notice > span", page.dialog()).map((node) => node.textContent);
    expect(inside).toEqual([expect.stringMatching(/^Saved, except “sam”\. /)]);
    expect(bars(page)).toEqual(inside);
    press(page, "staff");
    expect(shown(page, "Groups")[2]).toEqual(["staff", false, null]);
    expect(page.active()).not.toBe(page.document.body);
  });
});

describe("someone else changed the same setting while the page was open", () => {
  const except = (name) =>
    `Saved, except “${name}”. Someone else changed it while this page was open. It now shows their value. Change it again if you still want yours.`;
  const nothing = (name) =>
    `Not saved. Someone else changed “${name}” while this page was open. It now shows their value. Change it again if you still want yours.`;
  const bars = (page) => page.all(".notices .notice > span").map((node) => node.textContent);
  const saves = (page) => page.all("button", page.document).filter((node) => node.textContent === "Save");
  const sso = { name: "Example SSO", redirectUri: "", backchannelLogoutUri: "", refreshMinutes: 5 };

  it("Sign-in settings show the stored value and a notice that stays until it is closed", async () => {
    const theirs = admins();
    theirs.settings.deploymentName = "Theirs";
    const page = await openAdmin("#sign-in", {
      "POST /studio/auth/admin/settings": ({ body }) =>
        "deploymentName" in body ? { ...theirs, changedElsewhere: ["deploymentName"] } : theirs,
    });
    page.type(page.field("Name"), "Mine");
    page.field("Name").form.requestSubmit();
    await vi.waitFor(() => expect(bars(page)).toEqual([nothing("Name")]));
    expect(page.sent("POST /studio/auth/admin/settings")[0].body).toEqual({
      deploymentName: "Mine",
      loaded: { deploymentName: "" },
    });
    expect(page.field("Name").value).toBe("Theirs");
    expect(page.has(".notice", "Name saved.")).toBe(false);
    expect(page.one(".notices").getAttribute("role")).toBe("status");

    page.one("button[role=switch]", "Emailed codes as a second step").click();
    await vi.waitFor(() => page.one(".notice", "Saved."));
    expect(page.sent("POST /studio/auth/admin/settings")[1].body).toEqual({
      emailCode: true,
      loaded: { emailCode: false },
    });
    page.one(".admin-section", "Groups").click();
    expect(bars(page)).toEqual([nothing("Name")]);
    page.one(".notices button", "Close").click();
    expect(bars(page)).toEqual([]);
    expect(page.active()).not.toBe(page.document.body);
  });

  it("each single sign-on list has its own notice, and an entry typed meanwhile stays", async () => {
    const view = admins({ oidc: sso });
    const stored = admins({ oidc: sso });
    stored.settings.oidc = { adminGroups: ["theirs"], allowedGroups: ["family"], autoCreate: true };
    const answer = deferred();
    const page = await openAdmin("#sign-in", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/settings": () => answer.promise,
    });
    const add = (name, text) => {
      const input = page.one("input", name);
      input.value = text;
      input.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    };
    add("Add an administrator group", "mine");
    page.one("button[role=switch]", "Create accounts at first sign-in").click();
    saves(page).at(-1).click();
    await settle();
    expect(page.sent("POST /studio/auth/admin/settings")[0].body).toEqual({
      oidc: { adminGroups: ["mine"], autoCreate: true },
      loaded: { oidc: { adminGroups: [], autoCreate: false } },
    });
    add("Add an allowed group", "typed later");
    answer.resolve({ ...stored, changedElsewhere: ["adminGroups"] });
    await vi.waitFor(() => expect(bars(page)).toEqual([except("Administrator groups")]));
    expect(page.all(".chip").map((node) => node.textContent)).toEqual(["theirs", "typed later"]);
  });

  it("the storage status shows its reason once, and says Paused only without one", async () => {
    const settings = { logDays: 30, auditDays: 90, metricDays: 30, budgetMB: 1024, syslog: { enabled: false } };
    const status = async (health) => {
      const page = await openAdmin("#monitoring", {
        "GET /studio/api/ops/config": {
          dashboards: [],
          channels: [],
          alerts: [],
          sources: [],
          settings,
          storage: { health },
        },
      });
      const row = defaultRow(page, "Status");
      return [row.querySelector(".row-value").textContent, row.querySelector(".info-callout")?.textContent ?? null];
    };
    const reason = "History and logs are paused: the disk is full. Monitoring keeps running.";
    expect(await status({ storage: "full", reason })).toEqual([reason, null]);
    expect(await status({ storage: "failed", reason: null })).toEqual(["Paused: unavailable", null]);
    expect(await status({ storage: "ok", reason: null })).toEqual(["Working", null]);
    expect(await status({ storage: "ok", reason: "Slower." })).toEqual(["Working (slower mode)", "Slower."]);
  });

  it("Storage and Syslog name every field that was left out", async () => {
    const settings = {
      logDays: 30,
      auditDays: 90,
      metricDays: 30,
      budgetMB: 1024,
      syslog: { enabled: true, port: 5514, udp: true, tcp: true },
    };
    const config = { dashboards: [], channels: [], alerts: [], sources: [], settings };
    const page = await openAdmin("#monitoring", {
      "GET /studio/api/ops/config": () => config,
      "POST /studio/api/ops/config": ({ body }) => {
        const port = body.settings.syslog ? 6000 : 5514;
        config.settings = { ...settings, logDays: 7, metricDays: 8, syslog: { ...settings.syslog, port } };
        return {
          settings: config.settings,
          changedElsewhere: body.settings.syslog ? ["port"] : ["logDays", "metricDays"],
        };
      },
    });
    const field = (name) => page.one(`input[aria-label="${name}"]`);
    page.type(field("Keep logs for (days)"), "14");
    page.type(field("Keep metrics for (days)"), "15");
    page.type(field("Disk budget (MB)"), "2048");
    saves(page)[0].click();
    const storage = [except("Keep logs for (days)"), except("Keep metrics for (days)")];
    await vi.waitFor(() => expect(bars(page)).toEqual(storage));
    expect(page.sent("POST /studio/api/ops/config")[0].body.loaded).toEqual({
      logDays: "30",
      metricDays: "30",
      budgetMB: "1024",
    });
    await vi.waitFor(() => expect(field("Keep logs for (days)").value).toBe("7"));
    page.type(field("Port"), "5515");
    saves(page)[1].click();
    await vi.waitFor(() => expect(bars(page)).toEqual([...storage, nothing("Port")]));
    expect(page.sent("POST /studio/api/ops/config")[1].body.loaded.syslog).toEqual({ port: "5514" });
    await vi.waitFor(() => expect(field("Port").value).toBe("6000"));
  });

  it("a notice still open stays when another conflict has the same label", async () => {
    const group = { id: "family", name: "Family", kind: "local", policyId: null, memberCount: 0 };
    const view = admins({ groups: [group] });
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/update": { ...view, changedElsewhere: ["displayName"] },
      "POST /studio/auth/admin/group": { ...view, changedElsewhere: ["name"] },
    });
    await openEntry(page, "sam");
    page.type(page.field("Name"), "Mine");
    page.type(page.field("Username"), "mine");
    await submit(page);
    page.one(".admin-section", "Groups").click();
    for (const _ of [1, 2]) {
      await openEntry(page, "Family");
      page.type(page.field("Name"), "Mine");
      await submit(page);
    }
    expect(bars(page)).toEqual([except("Name"), nothing("Name")]);
  });

  it("My account keeps the stored name and saves the rest", async () => {
    const page = await openAccount({
      "POST /studio/auth/account/profile": account({
        user: person("robin", { displayName: "Theirs", email: "robin@example.com" }),
        changedElsewhere: ["displayName"],
      }),
    });
    page.type(page.field("Name"), "Mine");
    page.type(page.field("Email"), "robin@example.com");
    page.field("Name").form.requestSubmit();
    await vi.waitFor(() => expect(bars(page)).toEqual([except("Name")]));
    expect(page.sent("POST /studio/auth/account/profile")[0].body.loaded).toEqual({ displayName: "robin", email: "" });
    expect(page.field("Name").value).toBe("Theirs");
    expect(page.has(".notice", "Profile saved.")).toBe(false);
  });

  const openEntry = async (page, name) => {
    page.one(".nav-title > span", name).closest("button").click();
    await settle();
  };
  const submit = async (page) => {
    page.one("dialog form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(page.dialog()).toBeUndefined());
  };

  it("the session policy dialog sends only what was changed and names each field left out", async () => {
    const view = admins();
    const [policy] = view.policies;
    const stored = { ...policy, absoluteMinutes: 1440, maxSessions: 2 };
    const answers = [["absoluteMinutes"], ["maxSessions"], []];
    const page = await openAdmin("#policies", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/policy": () => ({ ...view, policies: [stored], changedElsewhere: answers.shift() }),
    });
    const sent = () => page.sent("POST /studio/auth/admin/policy").at(-1).body;
    await openEntry(page, "Default");
    page.type(page.field("Maximum session"), "2");
    page.one("dialog button[role=switch]", "After the browser closes").click();
    await submit(page);
    expect(sent()).toEqual({
      action: "update",
      id: "default",
      absoluteMinutes: 2880,
      persistent: !policy.persistent,
      loaded: { absoluteMinutes: policy.absoluteMinutes, persistent: policy.persistent },
    });
    expect(bars(page)).toEqual([except("Maximum session")]);
    expect(page.has(".notice", "Session policy saved.")).toBe(false);

    await openEntry(page, "Default");
    expect(page.field("Maximum session").value).toBe("1");
    page.type(page.field("Devices at once"), "5");
    await submit(page);
    expect(sent().loaded).toEqual({ maxSessions: 2 });
    expect(bars(page)).toEqual([except("Maximum session"), nothing("Devices at once")]);

    await openEntry(page, "Default");
    await submit(page);
    expect(sent()).toEqual({ action: "update", id: "default", loaded: {} });
    expect(page.has(".notice", "Session policy saved.")).toBe(true);
  });

  it("the person dialog sends only what was changed and names each field left out", async () => {
    const groups = [{ id: "family", name: "Family", kind: "local", policyId: null, memberCount: 0 }];
    const dashboards = [dashboard("one", { name: "One" }), dashboard("old", { name: "Old", archived: true })];
    const sam = person("sam", { defaultDashboardId: "old" });
    const view = admins({ users: [sam], groups, dashboards });
    const all = ["displayName", "username", "email", "role", "policyId", "defaultDashboardId", "groupIds"];
    const page = await openAdmin("#people", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/update": () => ({ ...view, changedElsewhere: all }),
    });
    await openEntry(page, "sam");
    page.type(page.field("Name"), "Mine");
    page.type(page.field("Username"), "mine");
    page.type(page.field("Email"), "mine@example.com");
    page.one("dialog [role=radio]", "Administrator").click();
    page.type(defaultRow(page, "Session policy").querySelector("select"), "default");
    expect(page.has("dialog button", "Remove")).toBe(true);
    page.one("dialog button", "Remove").click();
    page.one("dialog button[role=switch]", "Family").click();
    await submit(page);
    expect(page.sent("POST /studio/auth/admin/update")[0].body).toEqual({
      id: "sam",
      displayName: "Mine",
      username: "mine",
      email: "mine@example.com",
      role: "admin",
      policyId: "default",
      defaultDashboardId: null,
      groupIds: ["family"],
      loaded: {
        displayName: "sam",
        username: "sam",
        email: null,
        role: "member",
        policyId: null,
        defaultDashboardId: "old",
        groupIds: [],
      },
    });
    const labels = ["Name", "Username", "Email", "Role", "Session policy", "Default dashboard", "Groups"];
    expect(bars(page)).toEqual(labels.map(nothing));

    await openEntry(page, "sam");
    page.type(page.field("Name"), "Again");
    await submit(page);
    expect(page.sent("POST /studio/auth/admin/update")[1].body).toEqual({
      id: "sam",
      displayName: "Again",
      loaded: { displayName: "sam" },
    });
  });

  it("the group dialog sends only what was changed and names each field left out", async () => {
    const group = { id: "family", name: "Family", kind: "local", policyId: null, memberCount: 0 };
    const view = admins({ groups: [group] });
    const theirs = { ...group, name: "Theirs", policyId: "default" };
    const page = await openAdmin("#groups", {
      "GET /studio/auth/admin/overview": view,
      "POST /studio/auth/admin/group": { ...view, groups: [theirs], changedElsewhere: ["name"] },
    });
    await openEntry(page, "Family");
    page.type(page.field("Name"), "Mine");
    page.type(defaultRow(page, "Session policy").querySelector("select"), "default");
    await submit(page);
    expect(page.sent("POST /studio/auth/admin/group")[0].body).toEqual({
      action: "update",
      id: "family",
      name: "Mine",
      policyId: "default",
      loaded: { name: "Family", policyId: null },
    });
    expect(bars(page)).toEqual([except("Name")]);
    expect(page.has(".notice", "Group saved.")).toBe(false);
    await openEntry(page, "Theirs");
    expect(page.field("Name").value).toBe("Theirs");
  });

  it("a group order from an older list is not saved, the list shows theirs, and both ways send the order shown", async () => {
    const group = (id) => ({ id, name: id, kind: "local", memberCount: 0 });
    const theirs = admins({ groups: ["c", "a", "b"].map(group) });
    const page = await openAdmin("#groups", {
      "GET /studio/auth/admin/overview": admins({ groups: ["a", "b", "c"].map(group) }),
      "POST /studio/auth/admin/group": { ...theirs, changedElsewhere: ["groups"] },
    });
    page.one("button", "Move down: a").click();
    await vi.waitFor(() => expect(bars(page)).toEqual([nothing("Groups")]));
    expect(page.sent("POST /studio/auth/admin/group")[0].body).toEqual({
      action: "move",
      id: "a",
      direction: "down",
      loaded: ["a", "b", "c"],
    });
    expect(page.all(".reorder-list > li").map((item) => item.dataset.groupId)).toEqual(["c", "a", "b"]);
    expect(page.has(".notice", "Group order saved.")).toBe(false);
  });

  it("a saved item renamed from an older list is not saved, and the list shows their name", async () => {
    const item = (name) => ({
      kind: "widget",
      id: "w1",
      name,
      detail: "pfSense",
      place: { type: "everyone", name: "Everyone" },
      canChange: true,
    });
    const page = await openAdmin("#saved", {
      "GET /studio/api/saved-items": { items: [item("Router")] },
      "POST /studio/api/saved-items": { items: [item("Theirs")], changedElsewhere: ["name"] },
    });
    await vi.waitFor(() => page.one(".nav-title > span", "Router"));
    page.one(".nav-title > span", "Router").closest("button").click();
    page.type(page.one("dialog input[type=text]"), "Mine");
    page.one("dialog button", "Save name").click();
    await vi.waitFor(() => expect(bars(page)).toEqual([nothing("Router")]));
    expect(page.sent("POST /studio/api/saved-items")[0].body).toMatchObject({
      action: "rename",
      name: "Mine",
      loaded: { name: "Router" },
    });
    expect(page.has(".nav-title > span", "Theirs")).toBe(true);
    expect(page.has(".notice", "Renamed.")).toBe(false);
  });

  it("on the account page, a saved item renamed from an older list is not saved, and the list shows their name", async () => {
    const item = (name) => ({ kind: "connection", id: "c1", name, detail: "media.example.org" });
    const page = await openAccount({
      "GET /studio/auth/account/saved": { items: [item("Media")] },
      "POST /studio/auth/account/saved": { items: [item("Theirs")], changedElsewhere: ["name"] },
    });
    await vi.waitFor(() => page.one(".nav-title > span", "Media"));
    page.one(".nav-title > span", "Media").closest("button").click();
    page.type(page.one("dialog input[type=text]"), "Mine");
    page.one("dialog button", "Save name").click();
    await vi.waitFor(() => expect(bars(page)).toEqual([nothing("Media")]));
    expect(page.sent("POST /studio/auth/account/saved")[0].body).toMatchObject({
      action: "rename",
      name: "Mine",
      loaded: { name: "Media" },
    });
    expect(page.has(".nav-title > span", "Theirs")).toBe(true);
  });

  it("dashboard access shows the other administrator's list, with people added since", async () => {
    const view = admins({ dashboards: [dashboard("one", { name: "Home" }), dashboard("two", { name: "Lab" })] });
    const later = { ...view, users: [...view.users, person("kim", { displayName: "Kim" })] };
    let opened = false;
    const grants = [{ subject: "user:kim", level: "arrange" }];
    const page = await openAdmin("#access", {
      "GET /studio/auth/admin/overview": () => (opened ? later : view),
      "POST /studio/auth/admin/grants": { grants, changedElsewhere: ["grants"] },
    });
    opened = true;
    for (const name of ["Home", "Lab"]) page.type(page.one("select", `Add a person or group to ${name}`), "user:sam");
    saves(page)[0].click();
    await vi.waitFor(() => expect(bars(page)).toEqual([nothing("Home")]));
    expect(page.sent("POST /studio/auth/admin/grants")[0].body).toEqual({
      dashboardId: "one",
      grants: [{ subject: "user:sam", level: "view" }],
      loaded: [],
    });
    expect(page.all(".grant-name").map((node) => node.textContent)).toEqual(["Kim", "sam"]);
    expect(page.has(".notice", "Access saved.")).toBe(false);
    expect(saves(page)[1].hidden).toBe(false);
  });
});
