// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import StudioBoard from "./board";
import ConfigForm from "./config-form";
import {
  certificateRemedy,
  ConnectionChooser,
  connectionPlaceholder,
  ConnectionSave,
  ConnectionsEditor,
  withConnection,
  withoutConnection,
} from "./connections";
import { EditorDraftContext } from "./draft-guard";

vi.mock("./native-panel", () => ({ default: () => null }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }) => <a {...props}>{children}</a>,
}));

const ID = "ABCDEF0123456789";
const MINE = "0123456789ABCDEF";
const router = { id: ID, name: "Router", url: "https://router.example.org", has: { key: true }, usedBy: ["Router"] };
const media = { id: MINE, name: "Media", url: "https://media.example.org", has: { key: true, password: false } };
const fields = [
  { key: "type", type: "string" },
  { key: "url", label: "URL", type: "string" },
  { key: "key", label: "API key", type: "string", sensitive: true },
  { key: "fields", label: "Fields", type: "string" },
];

function stub({ dashboard = [router], mine = [media], authEnabled = true, fail } = {}) {
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, options) => {
      const body = options?.body ? JSON.parse(options.body) : undefined;
      const where = String(path);
      calls.push({ path: where, body });
      let value;
      let status = 200;
      if (where.endsWith("/studio/api/access"))
        value = authEnabled ? { authEnabled: true, level: "admin", user: { username: "sam" } } : { authEnabled: false };
      else if (fail && where.endsWith(fail.path) && body) [status, value] = [fail.status, fail.value];
      else if (where.endsWith("/my-connections/use")) value = { connection: { ...media } };
      else if (where.endsWith("/my-connections") && body) value = { connection: { ...media, id: MINE } };
      else if (where.endsWith("/my-connections")) value = { connections: mine };
      else if (where.endsWith("/connections") && body?.action === "add")
        value = {
          connection: { id: "1111111111111111", name: body.name, url: body.url, has: { key: Boolean(body.key) } },
        };
      else if (where.endsWith("/connections") && body) value = { removed: true };
      else value = { connections: [...dashboard] };
      return { ok: status < 400, status, json: async () => value };
    }),
  );
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

function Form({ initial, onChange, testable }) {
  const [value, setValue] = useState(initial);
  return (
    <ConfigForm
      value={value}
      fields={fields}
      connections
      testable={testable}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}
const mount = (initial, onChange = vi.fn(), testable = false) => {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Form initial={initial} onChange={onChange} testable={testable} />
    </SWRConfig>,
  );
  return onChange;
};

describe("a saved connection's name", () => {
  const value = { url: connectionPlaceholder(ID, "url"), key: connectionPlaceholder(ID, "key") };
  const choose = (connections) => {
    vi.stubGlobal(
      "fetch",
      vi.fn((path) =>
        String(path).endsWith("/studio/api/access")
          ? Promise.resolve({ ok: true, status: 200, json: async () => ({ authEnabled: false }) })
          : connections(),
      ),
    );
    return render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ConnectionChooser value={value} keys={["url", "key"]} saved onSaved={vi.fn()} onChange={vi.fn()} />
      </SWRConfig>,
    ).container;
  };
  const answer = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });

  it("says a connection is gone only once the list has loaded without it", async () => {
    const loading = choose(() => new Promise(() => {}));
    expect(loading.textContent).not.toMatch(/no longer exists/);
    const failed = choose(answer(503, { error: "The dashboard is busy." }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(failed.textContent).not.toMatch(/no longer exists/);
    expect(failed.querySelector('[role="alert"]')).toHaveTextContent("The dashboard is busy.");
    const gone = choose(answer(200, { connections: [] }));
    await waitFor(() => expect(gone.textContent).toMatch(/A connection that no longer exists/));
  });
});

describe("placeholders", () => {
  it("points a widget at a connection and back", () => {
    const value = withConnection({ type: "x", url: "https://a.example.org", key: "k", fields: "a" }, router, [
      "url",
      "key",
    ]);
    expect(value).toEqual({
      type: "x",
      url: connectionPlaceholder(ID, "url"),
      key: connectionPlaceholder(ID, "key"),
      fields: "a",
    });
    expect(withoutConnection(value)).toEqual({ type: "x", fields: "a" });
    expect(withConnection({}, { ...router, has: {} }, ["url", "key"])).toEqual({
      url: connectionPlaceholder(ID, "url"),
    });
  });
});

describe("widget dialog connection", () => {
  it("uses a saved connection and hides the address and key rows", async () => {
    stub();
    const onChange = mount({ type: "x", url: "https://typed.example.org", key: "typed" });
    fireEvent.click(await screen.findByRole("radio", { name: "Saved connection" }));
    expect(screen.queryByLabelText("URL")).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: "Connection" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Router/ }));
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith({
        type: "x",
        url: connectionPlaceholder(ID, "url"),
        key: connectionPlaceholder(ID, "key"),
      }),
    );
    expect(await screen.findByText(/router\.example\.org · Used by 1 widget$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Enter here" }));
    expect(onChange).toHaveBeenLastCalledWith({ type: "x" });
    expect(screen.getByLabelText("URL")).toBeTruthy();
  });

  it("copies a personal connection to the dashboard before using it", async () => {
    const calls = stub();
    const onChange = mount({ type: "x", url: connectionPlaceholder(ID, "url") });
    const select = await screen.findByRole("combobox", { name: "Connection" });
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole("option", { name: /^Media.*Just me/ }));
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith({
        type: "x",
        url: connectionPlaceholder(MINE, "url"),
        key: connectionPlaceholder(MINE, "key"),
      }),
    );
    expect(calls.find((call) => call.path.endsWith("/my-connections/use")).body).toEqual({ id: MINE });
  });

  it("offers to confirm it's you when using a personal connection needs a recent sign-in", async () => {
    stub({
      fail: {
        path: "/my-connections/use",
        status: 401,
        value: { error: "Confirm it’s you to continue.", code: "REAUTH_REQUIRED" },
      },
    });
    const onChange = mount({ type: "x", url: connectionPlaceholder(ID, "url") });
    fireEvent.click(await screen.findByRole("combobox", { name: "Connection" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Media.*Just me/ }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Confirm it’s you")).toBeTruthy();
    expect(within(alert).getByRole("link", { name: "Confirm in a new tab" }).getAttribute("href")).toContain(
      "/studio/auth/sign-in?reauth=1",
    );
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ url: connectionPlaceholder(MINE, "url") }));
  });

  it("is hidden while nothing is saved, and saves typed settings as a connection", async () => {
    const calls = stub({ dashboard: [], mine: [], authEnabled: false });
    const onChange = mount({ type: "x", url: "https://nas.example.org", key: "secret" });
    fireEvent.click(await screen.findByRole("button", { name: "Save as a connection…" }));
    expect(screen.queryByRole("radio", { name: "Saved connection" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Just me" })).toBeNull();
    expect(screen.getByLabelText("Name").value).toBe("nas.example.org");
    fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith({
        type: "x",
        url: connectionPlaceholder("1111111111111111", "url"),
        key: connectionPlaceholder("1111111111111111", "key"),
      }),
    );
    expect(calls.find((call) => call.body?.action === "add").body).toEqual({
      action: "add",
      name: "nas.example.org",
      url: "https://nas.example.org",
      key: "secret",
    });
    expect(screen.queryByLabelText("API key")).toBeNull();
  });
});

describe("saved connections in dashboard settings", () => {
  it("lists both places and explains a connection still in use", async () => {
    stub({
      fail: {
        path: "/studio/api/connections",
        status: 409,
        value: {
          error: "Widgets still use this connection.",
          code: "CONNECTION_IN_USE",
          details: { usedBy: ["Router"] },
        },
      },
    });
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConnectionsEditor onClose={() => {}} />
      </SWRConfig>,
    );
    expect(await screen.findByText(/key saved · Used by 1 widget/)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Change Media" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Router" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Router is still used by Router. Change those widgets first.",
    );
  });

  describe("when the sign-in is no longer recent", () => {
    const fail = {
      path: "/studio/api/connections",
      status: 401,
      value: { error: "Confirm it’s you to continue.", code: "REAUTH_REQUIRED" },
    };
    const confirms = async () => {
      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText("Confirm it’s you")).toBeTruthy();
      expect(within(alert).getByRole("link", { name: "Confirm in a new tab" }).getAttribute("href")).toContain(
        "/studio/auth/sign-in?reauth=1",
      );
    };
    const editor = () =>
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConnectionsEditor onClose={() => {}} />
        </SWRConfig>,
      );

    it("removing a connection offers to confirm it's you", async () => {
      stub({ fail });
      editor();
      fireEvent.click(await screen.findByRole("button", { name: "Remove Router" }));
      await confirms();
    });

    it("changing a connection offers it too and keeps what was typed", async () => {
      stub({ fail });
      editor();
      fireEvent.click(await screen.findByRole("button", { name: "Change Router" }));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Main router" } });
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await confirms();
      expect(screen.getByLabelText("Name")).toHaveValue("Main router");
    });

    it("saving a widget's address as a connection offers it too", async () => {
      stub({ authEnabled: false, fail });
      mount({ type: "x", url: "https://nas.example.org" });
      fireEvent.click(await screen.findByRole("button", { name: "Save as a connection…" }));
      fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
      await confirms();
      expect(screen.getByLabelText("Name")).toHaveValue("nas.example.org");
    });
  });

  it("asks before it removes one of your own", async () => {
    const calls = stub();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConnectionsEditor onClose={vi.fn()} />
      </SWRConfig>,
    );
    const removed = () => calls.filter((call) => call.path.endsWith("/my-connections") && call.body);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Media" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Remove Media?It is removed from your account. Dashboards that use it keep their own copy.",
    );
    expect(removed()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Media" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removed().map((call) => call.body)).toEqual([{ action: "delete", id: MINE }]));
  });

  it("changes a connection without sending the saved key back", async () => {
    const calls = stub();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConnectionsEditor onClose={() => {}} />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Change Router" }));
    const form = screen.getByRole("form", { name: "Change Router" });
    expect(within(form).getByLabelText("Key").placeholder).toBe("Saved. Type to replace it.");
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Main router" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((call) => call.body?.action === "update")).toBe(true));
    expect(calls.find((call) => call.body?.action === "update").body).toEqual({
      action: "update",
      id: ID,
      name: "Main router",
      url: "https://router.example.org",
      loaded: { name: "Router", url: "https://router.example.org" },
    });
  });

  it("says which field someone else changed while the form was open", async () => {
    const theirs = { ...router, name: "Their router", url: "https://new.example.org" };
    const calls = stub({
      fail: { path: "/studio/api/connections", status: 200, value: { connection: theirs, changedElsewhere: ["name"] } },
    });
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConnectionsEditor onClose={() => {}} />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Change Router" }));
    const form = screen.getByRole("form", { name: "Change Router" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Main router" } });
    fireEvent.change(within(form).getByLabelText("Address"), { target: { value: "https://main.example.org" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Saved, except “Name”. Someone else changed it while this page was open. It now shows their value. Change it again if you still want yours.",
    );
    expect(calls.find((call) => call.body?.action === "update").body.loaded).toEqual({
      name: "Router",
      url: "https://router.example.org",
    });
  });
  it("says so when someone else renamed one of your own connections while the form was open", async () => {
    const calls = stub({
      fail: {
        path: "/my-connections",
        status: 200,
        value: { connection: { ...media, name: "Theirs" }, changedElsewhere: ["name"] },
      },
    });
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConnectionsEditor onClose={() => {}} />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Change Media" }));
    const form = screen.getByRole("form", { name: "Change Media" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "My media" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Not saved. Someone else changed “Name” while this page was open. It now shows their value. Change it again if you still want yours.",
    );
    expect(calls.find((call) => call.path.endsWith("/my-connections") && call.body).body.loaded).toEqual({
      name: "Media",
      url: "https://media.example.org",
    });
  });

  it("sends the values the form opened with, even when the list was read again while it was open", async () => {
    const dashboard = [router];
    const calls = stub({ dashboard });
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, focusThrottleInterval: 0 }}>
        <ConnectionsEditor onClose={() => {}} />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Change Router" }));
    dashboard[0] = { ...router, name: "Their router" };
    fireEvent.focus(window);
    const form = await screen.findByRole("form", { name: "Change Their router" });
    expect(within(form).getByLabelText("Name")).toHaveValue("Router");
    fireEvent.change(within(form).getByLabelText("Address"), { target: { value: "https://main.example.org" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((call) => call.body?.action === "update")).toBe(true));
    expect(calls.find((call) => call.body?.action === "update").body.loaded).toEqual({
      name: "Router",
      url: "https://router.example.org",
    });
  });
});

describe("Test connection", () => {
  it("shows once there is an address, sends the dialog's widget and reads out the result", async () => {
    const calls = stub({
      fail: {
        path: "/connection-test",
        status: 200,
        value: { ok: false, kind: "key", message: "The service refused the key or login. Check them." },
      },
    });
    mount({ type: "sonarr", url: "https://tv.example.org", key: "k" }, vi.fn(), true);
    fireEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("status")).toHaveTextContent("The service refused the key or login.");
    expect(calls.find((call) => call.path.endsWith("/studio/api/connection-test")).body).toEqual({
      widget: { type: "sonarr", url: "https://tv.example.org", key: "k" },
    });
  });

  it("is not offered without an address", () => {
    stub();
    mount({ type: "sonarr", url: "" }, vi.fn(), true);
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
  });

  it("is not offered where the widget can't be tested", () => {
    stub();
    mount({ type: "sonarr", url: "https://tv.example.org" });
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
  });
});

describe("a certificate that isn't trusted", () => {
  it("offers both ways out, and names Administration only to people who can open it", () => {
    expect(certificateRemedy(true)).toBe(
      "Add its authority in Administration › Trusted certificates, or turn off Check its certificate.",
    );
    const other = certificateRemedy(false, " below");
    expect(other).toBe(
      "Turn off Check its certificate below, or ask an administrator to add its authority in Trusted certificates.",
    );
    expect(other).not.toContain("Administration ›");
  });
});

describe("the Save as a connection form", () => {
  it("comes into view, with its name ready to type, when it opens", async () => {
    stub({ authEnabled: false });
    const scrolled = [];
    Element.prototype.scrollIntoView = function scrollIntoView() {
      scrolled.push(this);
    };
    try {
      mount({ type: "x", url: "https://nas.example.org" });
      fireEvent.click(await screen.findByRole("button", { name: "Save as a connection…" }));
      expect(scrolled).toEqual([screen.getByRole("group", { name: "Save as a connection" })]);
      expect(screen.getByLabelText("Name")).toHaveFocus();
    } finally {
      delete Element.prototype.scrollIntoView;
    }
  });

  it("opens for an address that isn't one, and leaves it to the server to say so on saving", async () => {
    const message = "The address must start with http:// or https://.";
    stub({
      authEnabled: false,
      fail: { path: "/studio/api/connections", status: 400, value: { error: message } },
    });
    mount({ type: "x", url: "nas and router" });
    fireEvent.click(await screen.findByRole("button", { name: "Save as a connection…" }));
    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "NAS" } });
    fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });
});

describe("closing Saved connections", () => {
  it("reports a half-filled connection, so the dialog asks before it closes", async () => {
    stub();
    const report = vi.fn();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <EditorDraftContext.Provider value={report}>
          <ConnectionsEditor onClose={vi.fn()} />
        </EditorDraftContext.Provider>
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Change Router" }));
    expect(report.mock.lastCall?.[0].dirty ?? false).toBe(false);
    fireEvent.change(screen.getByLabelText("Key"), { target: { value: "typed" } });
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
  });

  it("reports a changed name while a widget's address is saved as a connection", async () => {
    stub({ authEnabled: false });
    const report = vi.fn();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <EditorDraftContext.Provider value={report}>
          <ConnectionSave
            value={{ type: "x", url: "https://nas.example.org" }}
            keys={["url", "key"]}
            onChange={vi.fn()}
            onSaved={vi.fn()}
          />
        </EditorDraftContext.Provider>
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save as a connection…" }));
    expect(report.mock.lastCall?.[0].dirty ?? false).toBe(false);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Storage" } });
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
  });
});

describe("leaving a saved connection that is being changed", () => {
  const REVISION = "a".repeat(64);
  const state = {
    revision: "before",
    configurationRevision: REVISION,
    board: { version: 3, columns: 24, panels: [], stacks: [] },
    settingsConfig: { title: "My dashboard" },
    servicesYaml: "[]\n",
    widgetsYaml: "[]\n",
    settingsYaml: "title: My dashboard\n",
    services: [],
    infoWidgets: [],
  };
  const open = async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    stub();
    const connections = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, options) => {
        if (/access|connections/.test(path)) return connections(path, options);
        const value = path === "/studio/catalog.json" ? { info: [], service: [] } : /backups/.test(path) ? [] : state;
        return { ok: true, status: 200, json: async () => value };
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <StudioBoard
          nativeData={{ configurationRevision: REVISION }}
          settings={{ title: "My dashboard" }}
          onNativeChange={vi.fn()}
          onSearch={vi.fn()}
          onInteractionBlocked={vi.fn()}
          mode="settings"
          onLeave={vi.fn()}
        />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Saved connections/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Change Router" }));
  };
  const question = () => screen.queryByRole("heading", { name: "Discard unsaved changes?" });

  it("asks before Change on another one drops what is typed", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Main router" } });
    fireEvent.click(screen.getByRole("button", { name: "Change Media" }));
    expect(question()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(question()).toBeNull();
    expect(screen.getByRole("form", { name: "Change Router" })).toBeVisible();
    expect(screen.getByLabelText("Name")).toHaveValue("Main router");
    fireEvent.click(screen.getByRole("button", { name: "Change Media" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("form", { name: "Change Media" })).toBeVisible();
    expect(screen.getByLabelText("Name")).toHaveValue("Media");
  });

  it("opens another one at once when nothing is typed", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Change Media" }));
    expect(question()).toBeNull();
    expect(screen.getByRole("form", { name: "Change Media" })).toBeVisible();
  });
});
