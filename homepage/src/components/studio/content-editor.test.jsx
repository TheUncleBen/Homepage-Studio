// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cardFits, publishFit, widgetFields } from "./card-look";
import ContentEditor, { ContentPicker, customApiMappingsMissing, duplicateEntry, ResizeCorner } from "./content-editor";
import StudioDialog from "./dialog";
import { EditorDraftContext } from "./draft-guard";

vi.mock("components/resolvedicon", () => ({ default: () => null }));

const media = (matches) => () => ({ matches, addEventListener() {}, removeEventListener() {} });
beforeEach(() => vi.stubGlobal("matchMedia", media(false)));

const customApi = {
  kind: "serviceWidget",
  type: "customapi",
  name: "Custom API",
  defaults: { url: "http://api.example.test/status" },
  fields: [{ key: "url", label: "API URL", type: "string" }],
};

function renderEditor(entry, catalog = { service: [entry], info: [] }) {
  return render(
    <ContentEditor
      state={{ revision: "r1", services: [], groups: [], bookmarks: [] }}
      catalog={catalog}
      entry={entry}
      onSaved={vi.fn()}
      onCancel={vi.fn()}
      onReload={vi.fn()}
      onDuplicate={vi.fn()}
    />,
  );
}

describe("Custom API empty mappings hint", () => {
  it("detects missing or empty mappings only for Custom API", () => {
    expect(customApiMappingsMissing("customapi", {})).toBe(true);
    expect(customApiMappingsMissing("customapi", { mappings: [] })).toBe(true);
    expect(customApiMappingsMissing("customapi", { mappings: {} })).toBe(true);
    expect(customApiMappingsMissing("customapi", { mappings: null })).toBe(true);
    expect(
      customApiMappingsMissing("customapi", {
        mappings: [{ field: "status", label: "Status" }],
      }),
    ).toBe(false);
    expect(
      customApiMappingsMissing("customapi", {
        mappings: { status: { label: "Status" } },
      }),
    ).toBe(false);
    expect(customApiMappingsMissing("glances", {})).toBe(false);
  });

  it("shows a non-blocking hint while mappings are empty and hides it once one is added", () => {
    renderEditor(customApi);
    expect(screen.getByRole("button", { name: "Test connection" })).toBeInTheDocument();
    expect(screen.getByText(/has no/)).toHaveTextContent(
      "This Custom API widget has no mappings yet, so it will show nothing.",
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Status API" },
    });
    const save = screen.getByRole("button", { name: /^(Add|Save)/ });
    expect(save).toBeEnabled();

    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: {
        value: "url: http://api.example.test/status\nmappings:\n  - field: status\n    label: Status\n",
      },
    });
    expect(screen.queryByText(/has no/)).not.toBeInTheDocument();
    expect(save).toBeEnabled();
  });

  it("shows the same hint for the Custom API information widget", () => {
    const info = { ...customApi, kind: "informationWidget" };
    renderEditor(info, { service: [], info: [info] });
    expect(screen.getByRole("status")).toHaveTextContent(
      "This Custom API widget has no mappings yet, so it will show nothing.",
    );
  });

  it("does not show the hint for other integration widgets", () => {
    renderEditor({ ...customApi, type: "glances", name: "Glances" });
    expect(screen.queryByText(/has no/)).not.toBeInTheDocument();
  });
});

describe("Adding with starting settings", () => {
  it("sends a new widget's starting settings, as a duplicate's copied settings, not only what was changed", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: "r2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi.fn();
    const copy = {
      kind: "informationWidget",
      type: "greeting",
      name: "Greeting",
      defaults: { text: "Hello", text_size: "xl" },
      fields: [{ key: "text", label: "Text", type: "string" }],
    };
    render(
      <ContentEditor
        state={{ revision: "r1", services: [], groups: [], bookmarks: [] }}
        catalog={{ service: [], info: [copy] }}
        entry={copy}
        onSaved={onSaved}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Add/ }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls.find(([, options]) => options?.method === "POST");
    expect(JSON.parse(init.body)).toMatchObject({
      action: "add",
      type: "greeting",
      config: { text: "Hello", text_size: "xl" },
    });
    vi.unstubAllGlobals();
  });
});

describe("Content picker names", () => {
  it("starts a new Resources widget showing CPU and memory, not an empty card", () => {
    const onChoose = vi.fn();
    render(
      <ContentPicker
        catalog={{ info: [{ type: "resources", name: "Resources", defaults: {} }], service: [] }}
        state={{ hiddenDiscoveredIds: [] }}
        onChoose={onChoose}
        onRestore={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Resources/ }));
    expect(onChoose.mock.calls[0][0].defaults).toEqual({ cpu: true, memory: true });
  });

  it("tells apart an information and an integration widget that share a name by their subtitle", () => {
    render(
      <ContentPicker
        catalog={{
          info: [
            { type: "customapi", name: "Custom API" },
            { type: "datetime", name: "Date & Time" },
          ],
          service: [{ type: "customapi", name: "Custom API" }],
        }}
        state={{ hiddenDiscoveredIds: [] }}
        onChoose={vi.fn()}
        onRestore={vi.fn()}
      />,
    );
    const customApi = screen.getAllByRole("button", { name: /^Custom API/ });
    expect(customApi.map((item) => item.textContent)).toEqual([
      "Custom APIStands on its own, no app needed.",
      "Custom APILive numbers from one of your apps.",
    ]);
    expect(screen.queryByText(/\(information widget\)/)).not.toBeInTheDocument();
    expect(screen.getByText("Date & Time")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Information", exact: true }));
    expect(screen.getByText("Custom API")).toBeInTheDocument();
  });
});

describe("widget look in the widget dialog", () => {
  const bookmark = { id: "bm-1", name: "Docs", group: "Links", config: { href: "https://docs.example.com" } };
  const board = {
    version: 3,
    columns: 24,
    pages: [{ id: "home", name: "Home" }],
    panels: [
      {
        id: "bm-1",
        kind: "bookmark",
        title: "Docs",
        pageId: "home",
        rect: { x: 0, y: 0, w: 6, h: 2 },
        look: { edge: "shadow" },
      },
    ],
    stacks: [],
  };
  function renderBookmark(fetchMock, source = bookmark) {
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi.fn();
    render(
      <ContentEditor
        state={{ revision: "r1", services: [], groups: [], bookmarks: [source] }}
        catalog={{ service: [], info: [] }}
        panel={board.panels[0]}
        wholeBoard={board}
        renderPreview={(panel, override) => (
          <>
            <output data-testid="preview">{JSON.stringify(panel.look ?? null)}</output>
            <output data-testid="preview-link">{JSON.stringify(override)}</output>
          </>
        )}
        onSaved={onSaved}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    return onSaved;
  }
  const ok = () =>
    vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: "r2", board }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

  it("previews the change and saves a look-only edit as the arrangement", async () => {
    const fetchMock = ok();
    const onSaved = renderBookmark(fetchMock);
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    fireEvent.click(screen.getByRole("radio", { name: "Line" }));
    expect(screen.getByTestId("preview")).toHaveTextContent("null");
    fireEvent.click(screen.getByRole("radio", { name: "Round" }));
    expect(screen.getByTestId("preview")).toHaveTextContent('{"corners":"round"}');
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls.find(([, options]) => options?.method === "POST");
    expect(String(url)).toContain("/studio/api/board");
    const body = JSON.parse(init.body);
    expect(body.board.panels[0].look).toEqual({ corners: "round" });
    vi.unstubAllGlobals();
  });

  it("docked beside the board, sends the draft to the board's own card instead of a preview", async () => {
    vi.stubGlobal("fetch", ok());
    const onLiveDraft = vi.fn();
    render(
      <ContentEditor
        state={{ revision: "r1", services: [], groups: [], bookmarks: [bookmark] }}
        catalog={{ service: [], info: [] }}
        panel={board.panels[0]}
        wholeBoard={board}
        renderPreview={() => <output data-testid="preview" />}
        docked
        onLiveDraft={onLiveDraft}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("preview")).toBeNull();
    await vi.waitFor(() => expect(onLiveDraft).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    fireEvent.click(screen.getByRole("radio", { name: "Round" }));
    await vi.waitFor(() =>
      expect(onLiveDraft.mock.lastCall[0].panel.look).toEqual(expect.objectContaining({ corners: "round" })),
    );
    expect(onLiveDraft.mock.lastCall[0].panel.id).toBe(board.panels[0].id);
  });

  it("docked, sends a cleared link field as cleared, not as left alone", async () => {
    vi.stubGlobal("fetch", ok());
    const onLiveDraft = vi.fn();
    const link = { ...bookmark, config: { ...bookmark.config, description: "Saved words" } };
    render(
      <ContentEditor
        state={{ revision: "r1", services: [], groups: [], bookmarks: [link] }}
        catalog={{ service: [], info: [] }}
        panel={board.panels[0]}
        wholeBoard={board}
        renderPreview={() => null}
        docked
        onLiveDraft={onLiveDraft}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(onLiveDraft.mock.lastCall?.[0].override.description).toBe("Saved words"));
    fireEvent.click(screen.getByRole("tab", { name: "Data" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "" } });
    await vi.waitFor(() => expect(onLiveDraft.mock.lastCall[0].override.description).toBeUndefined());
    const { override } = onLiveDraft.mock.lastCall[0];
    expect({ description: "Saved words", href: "https://docs.example.com", ...override }).toMatchObject({
      description: undefined,
      href: "https://docs.example.com",
    });
    vi.unstubAllGlobals();
  });

  it("shows the link as it is typed in the preview", () => {
    renderBookmark(ok());
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Docs site" } });
    expect(JSON.parse(screen.getByTestId("preview-link").textContent)).toEqual({
      name: "Docs site",
      href: "https://docs.example.com",
    });
    vi.unstubAllGlobals();
  });

  it("won't save or drop a card colour it can't read, and shows it from any tab", () => {
    const fetchMock = ok();
    const report = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const panel = { ...board.panels[0], look: { fill: "tint", colour: "#3fb27f" } };
    render(
      <EditorDraftContext.Provider value={report}>
        <ContentEditor
          state={{ revision: "r1", services: [], groups: [], bookmarks: [bookmark] }}
          catalog={{ service: [], info: [] }}
          panel={panel}
          wholeBoard={{ ...board, panels: [panel] }}
          onSaved={vi.fn()}
          onCancel={vi.fn()}
          onReload={vi.fn()}
          onDuplicate={vi.fn()}
        />
      </EditorDraftContext.Provider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    const colour = screen.getByRole("textbox", { name: "Card colour" });
    fireEvent.change(colour, { target: { value: "#22aa5" } });
    expect(report.mock.lastCall[0].dirty).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Behaviour" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByRole("tab", { name: "Look" })).toHaveAttribute("aria-selected", "true");
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    fireEvent.change(colour, { target: { value: "#3fb27f" } });
    expect(report.mock.lastCall[0].dirty).toBe(false);
    vi.unstubAllGlobals();
  });

  it("keeps a chart colour it can't read when More is closed, and opens it on save", async () => {
    const fetchMock = vi.fn(async (url) =>
      String(url).includes("/history/probe")
        ? new Response(JSON.stringify({ values: [{ field: "app.cpu", format: "number" }] }), { status: 200 })
        : new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const report = vi.fn();
    const panel = {
      id: "sw-1",
      kind: "serviceWidget",
      title: "App",
      pageId: "home",
      rect: { x: 0, y: 0, w: 6, h: 2 },
    };
    widgetFields.set("sw-1", [{ field: "app.cpu", label: "CPU" }]);
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <EditorDraftContext.Provider value={report}>
          <ContentEditor
            state={{
              revision: "r1",
              services: [{ id: "s1", name: "App", group: "G", config: {} }],
              serviceWidgets: [{ id: "sw-1", serviceId: "s1", type: "app", config: {} }],
              groups: [],
              bookmarks: [],
            }}
            catalog={{ service: [{ type: "app", name: "App" }], info: [] }}
            panel={panel}
            wholeBoard={{ ...board, panels: [panel] }}
            onSaved={vi.fn()}
            onCancel={vi.fn()}
            onReload={vi.fn()}
            onDuplicate={vi.fn()}
          />
        </EditorDraftContext.Provider>
      </SWRConfig>,
    );
    const more = screen.getByRole("button", { name: /^More: each value/ });
    fireEvent.click(more);
    const colour = await screen.findByRole("textbox", { name: "Chart colour for CPU" });
    fireEvent.change(colour, { target: { value: "#22aa5" } });
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(report.mock.lastCall[0].dirty).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(colour).toHaveValue("#22aa5");
    expect(fetchMock.mock.calls.some(([url]) => /\/(board|service-widget)$/.test(url))).toBe(false);
    widgetFields.delete("sw-1");
    vi.unstubAllGlobals();
  });

  it("sends the arrangement along with a content edit", async () => {
    const fetchMock = ok();
    renderBookmark(fetchMock);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Docs site" } });
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    fireEvent.click(screen.getByRole("radio", { name: "Round" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(true));
    const [url, init] = fetchMock.mock.calls.find(([, options]) => options?.method === "POST");
    expect(String(url)).toContain("/studio/api/bookmark");
    const body = JSON.parse(init.body);
    expect(body.name).toBe("Docs site");
    expect(body.board.panels[0].look).toEqual({ edge: "shadow", corners: "round" });
    vi.unstubAllGlobals();
  });

  it("keeps On click as the only link-target control and hides the panel id", () => {
    renderBookmark(ok(), {
      ...bookmark,
      config: { href: "https://docs.example.com", target: "_self", id: "studio-abc" },
    });
    expect(screen.queryByText("Open target")).toBeNull();
    expect(screen.queryByText("More options")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Behaviour" }));
    expect(screen.getByRole("radiogroup", { name: "On click" })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});

describe("a self-contained widget", () => {
  it("adds a widget with only its name: no Group, no Service picker", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: "r2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderEditor(customApi);
    expect(screen.queryByLabelText("Group")).toBeNull();
    expect(screen.queryByLabelText("Service")).toBeNull();
    expect(screen.getByLabelText("Name")).toHaveValue("Custom API");
    fireEvent.change(screen.getByLabelText("Link"), { target: { value: "https://api.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    const post = () => fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    await vi.waitFor(() => expect(post()).toBeTruthy());
    expect(String(post()[0])).toContain("/studio/api/service-widget");
    const body = JSON.parse(post()[1].body);
    expect(body.newService).toEqual({ name: "Custom API" });
    expect(body.service).toEqual({ href: "https://api.example.test" });
    expect(body).not.toHaveProperty("serviceId");
    expect(body).not.toHaveProperty("group");
    vi.unstubAllGlobals();
  });
});

describe("widget dialog sections", () => {
  const board = {
    version: 3,
    columns: 24,
    pages: [
      { id: "home", name: "Home" },
      { id: "media", name: "Media" },
    ],
    panels: [
      {
        id: "bm-1",
        kind: "bookmark",
        title: "Docs",
        pageId: "media",
        rect: { x: 0, y: 0, w: 6, h: 2 },
        look: { fill: "tint", corners: "round" },
      },
    ],
    stacks: [],
  };
  const renderBookmark = () =>
    render(
      <ContentEditor
        state={{
          revision: "r1",
          services: [],
          groups: [],
          bookmarks: [{ id: "bm-1", name: "Docs", group: "Links", config: { href: "https://docs.example.com/a" } }],
        }}
        catalog={{ service: [], info: [] }}
        panel={board.panels[0]}
        wholeBoard={board}
        renderPreview={() => null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

  it("edits an existing item in tabs, keeping every tab's settings while another is open", () => {
    renderBookmark();
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Data", "Look", "Behaviour"]);
    expect(screen.getByRole("tab", { name: "Data" })).toHaveAttribute("aria-selected", "true");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Docs site" } });
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    expect(screen.getByRole("radiogroup", { name: "Fill" })).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Behaviour" }));
    expect(screen.getByRole("combobox", { name: "Page" })).toHaveTextContent("Media");
    expect(screen.queryByRole("radiogroup", { name: "Fill" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Data" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Docs site");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Data" }), { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Behaviour" })).toHaveAttribute("aria-selected", "true");
  });

  it.each([
    [false, "smooth"],
    [true, "auto"],
  ])("scrolls to the setting of a tapped part (reduced motion: %s)", async (reduced, behavior) => {
    vi.stubGlobal("matchMedia", media(reduced));
    vi.stubGlobal("CSS", { escape: String });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      renderBookmark();
      render(
        <div data-panel-id="bm-1">
          <span data-pick="header">Header on the board</span>
        </div>,
      );
      fireEvent.click(screen.getByText("Header on the board"));
      await vi.waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior }));
    } finally {
      delete Element.prototype.scrollIntoView;
      vi.unstubAllGlobals();
    }
  });

  it("resizes from the preview's corner, never below the smallest size, and saves it", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: "r2", board }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ContentEditor
        state={{
          revision: "r1",
          services: [],
          groups: [],
          bookmarks: [{ id: "bm-1", name: "Docs", group: "Links", config: { href: "https://docs.example.com/a" } }],
        }}
        catalog={{ service: [], info: [] }}
        panel={board.panels[0]}
        wholeBoard={board}
        renderPreview={(panel, override, extra) => (
          <section className="studio-card-preview">
            <output data-testid="rect">{JSON.stringify(panel.rect)}</output>
            {extra}
          </section>
        )}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    expect(screen.getByText(/Desktop size/)).toHaveTextContent(
      "6 × 2 Desktop size. Drag the corner to change it; it stops at the smallest size these settings allow.",
    );
    const corner = screen.getByRole("button", { name: /^Resize/ });
    fireEvent.keyDown(corner, { key: "ArrowLeft" });
    fireEvent.keyDown(corner, { key: "ArrowLeft" });
    expect(JSON.parse(screen.getByTestId("rect").textContent)).toMatchObject({ w: 5, h: 2 });
    fireEvent.keyDown(corner, { key: "ArrowRight" });
    fireEvent.keyDown(corner, { key: "ArrowRight" });
    fireEvent.keyDown(corner, { key: "ArrowRight" });
    fireEvent.keyDown(corner, { key: "ArrowDown" });
    expect(corner).toHaveAccessibleName(/8 columns wide, 3 rows tall/);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(true));
    const [url, init] = fetchMock.mock.calls.find(([, options]) => options?.method === "POST");
    expect(String(url)).toContain("/studio/api/board");
    expect(JSON.parse(init.body).board.panels[0].rect).toEqual({ x: 0, y: 0, w: 8, h: 3 });
    vi.unstubAllGlobals();
  });

  it("keeps Duplicate and Delete in the More actions menu beside the tabs", () => {
    renderBookmark();
    expect(screen.queryByRole("menuitem", { name: "Duplicate" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Save as a saved widget" })).toBeNull();
  });

  it("a new widget opens on its connection, with the setup guide in its own section", () => {
    renderEditor({
      ...customApi,
      guide: [{ type: "p", text: "Turn on the API." }],
      secrets: [
        {
          key: "key",
          label: "API key",
          secret: "homepage_customapi_key",
          variable: "HOMEPAGE_FILE_CUSTOMAPI_KEY",
          reference: "{{HOMEPAGE_FILE_CUSTOMAPI_KEY}}",
        },
      ],
    });
    const connection = screen.getByRole("button", { name: /^Connection/ });
    expect(connection).toHaveAttribute("aria-expanded", "true");
    expect(connection).toHaveTextContent("api.example.test");
    const guide = screen.getByRole("button", { name: /^Setting up Custom API/ });
    expect(guide).toHaveTextContent("how to name its secrets");
    fireEvent.click(guide);
    expect(connection).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Turn on the API.")).toBeVisible();
  });

  it("opens a closed section whose field stops the save", () => {
    renderEditor(customApi);
    const link = screen.getByRole("button", { name: /^Link/ });
    fireEvent.click(link);
    fireEvent.change(document.getElementById("studio-widget-link"), { target: { value: "status.example.com" } });
    fireEvent.click(link);
    expect(link).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    expect(link).toHaveAttribute("aria-expanded", "true");
  });

  it("flags a closed section whose settings need fixing", () => {
    renderEditor({
      ...customApi,
      fields: [...customApi.fields, { key: "refreshInterval", label: "Refresh interval", type: "number" }],
    });
    const connection = screen.getByRole("button", { name: /^Connection/ });
    expect(connection).not.toHaveTextContent("Needs a fix");
    fireEvent.change(screen.getByLabelText("Refresh interval"), { target: { value: "soon" } });
    fireEvent.click(connection);
    expect(connection).toHaveAttribute("aria-expanded", "false");
    expect(connection).toHaveTextContent("Needs a fix");
  });
});

describe("a saved look updated from the widget dialog", () => {
  it("can move the other widgets using it to its new version when the dialog saves", async () => {
    const night = { fill: "tint" };
    const board = {
      version: 3,
      columns: 24,
      pages: [{ id: "home", name: "Home" }],
      panels: [
        {
          id: "bm-1",
          kind: "bookmark",
          title: "Docs",
          pageId: "home",
          rect: { x: 0, y: 0, w: 6, h: 2 },
          look: { corners: "round" },
        },
        { id: "bm-2", kind: "bookmark", title: "Wiki", pageId: "home", rect: { x: 6, y: 0, w: 6, h: 2 }, look: night },
      ],
      stacks: [],
      looks: [{ id: "n", name: "Night", look: night }],
    };
    const fetchMock = vi.fn(async (url) =>
      String(url).includes("/studio/api/library")
        ? new Response(JSON.stringify({ scopes: ["dashboard", "everyone"], looks: [], widgets: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response(JSON.stringify({ revision: "r2", board }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ContentEditor
        state={{
          revision: "r1",
          services: [],
          groups: [],
          bookmarks: [
            { id: "bm-1", name: "Docs", group: "Links", config: { href: "https://docs.example.com" } },
            { id: "bm-2", name: "Wiki", group: "Links", config: { href: "https://wiki.example.com" } },
          ],
        }}
        catalog={{ service: [], info: [] }}
        panel={board.panels[0]}
        wholeBoard={board}
        renderPreview={() => null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    fireEvent.click(screen.getByRole("button", { name: "None picked" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage saved looks" }));
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "1 other widget on this dashboard uses “Night”. Update it too?",
    );
    fireEvent.click(screen.getByRole("button", { name: "Update it" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(true));
    const body = JSON.parse(fetchMock.mock.calls.find(([, options]) => options?.method === "POST")[1].body);
    expect(body.board.looks).toEqual([{ id: "n", name: "Night", look: { corners: "round" } }]);
    expect(body.board.panels.find((item) => item.id === "bm-2").look).toEqual({ corners: "round" });
    vi.unstubAllGlobals();
  });
});

describe("adding a widget", () => {
  const catalog = {
    info: [{ type: "datetime", name: "Date & Time" }],
    service: [{ type: "pfsense", name: "pfSense", description: "Firewall. WAN status and IP." }],
  };
  const json = (value) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

  it("keeps links together, passes the search on for Back and restores it", () => {
    const onChoose = vi.fn();
    const { unmount } = render(
      <ContentPicker catalog={catalog} state={{ hiddenDiscoveredIds: [] }} onChoose={onChoose} onRestore={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Links", exact: true }));
    expect(screen.getAllByRole("button", { name: /^(Service tile|Bookmark)/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "All", exact: true }));
    fireEvent.change(screen.getByLabelText("Find a tile or widget"), { target: { value: "pf" } });
    fireEvent.click(screen.getByRole("button", { name: /^pfSense/ }));
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ type: "pfsense" }), {
      query: "pf",
      category: "all",
    });
    unmount();
    render(
      <ContentPicker
        catalog={catalog}
        state={{ hiddenDiscoveredIds: [] }}
        initial={{ query: "pf", category: "serviceWidget" }}
        onChoose={onChoose}
        onRestore={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Find a tile or widget")).toHaveValue("pf");
    expect(screen.getByRole("button", { name: "Integrations" })).toHaveAttribute("aria-pressed", "true");
  });

  it("lists saved widgets by name, type and who can use them, and places one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          scopes: ["dashboard", "everyone"],
          looks: [],
          widgets: [
            {
              id: "a1",
              kind: "widget",
              name: "Edge firewall",
              scope: "everyone",
              widgetKind: "serviceWidget",
              type: "pfsense",
            },
          ],
        }),
      ),
    );
    const onPlace = vi.fn(async () => {});
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ContentPicker
          catalog={catalog}
          state={{ hiddenDiscoveredIds: [] }}
          onChoose={vi.fn()}
          onRestore={vi.fn()}
          onPlace={onPlace}
        />
      </SWRConfig>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    const entry = await screen.findByRole("button", { name: /^Edge firewall/ });
    expect(entry).toHaveTextContent("pfSense · Everyone");
    fireEvent.click(entry);
    await vi.waitFor(() =>
      expect(onPlace).toHaveBeenCalledWith(expect.objectContaining({ id: "a1", scope: "everyone" })),
    );
    vi.unstubAllGlobals();
  });

  it("keeps focus on a saved widget's row as it is renamed or deleted", async () => {
    let widgets = ["Edge", "Lab"].map((name) => ({
      id: name,
      kind: "widget",
      name,
      scope: "everyone",
      type: "pfsense",
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = init?.body && JSON.parse(init.body);
        if (body?.action === "delete") widgets = widgets.filter((entry) => entry.id !== body.id);
        return json({ scopes: ["everyone"], looks: [], widgets });
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <StudioDialog title="Add" onClose={vi.fn()}>
          <ContentPicker
            catalog={catalog}
            state={{ hiddenDiscoveredIds: [] }}
            initial={{ category: "saved" }}
            onChoose={vi.fn()}
            onRestore={vi.fn()}
            onPlace={vi.fn()}
          />
        </StudioDialog>
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Manage saved widgets" }));
    const press = async (name, next) => {
      const button = screen.getAllByRole("button", { name })[0];
      button.focus();
      fireEvent.click(button);
      await vi.waitFor(() => expect(document.activeElement).toHaveTextContent(next));
      expect(document.activeElement.tagName).toBe("BUTTON");
    };
    fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0]);
    await press("Cancel", /^Rename$/);
    fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0]);
    await press("Save", /^Rename$/);
    await press("Delete saved widget Edge", /^Keep it$/);
    await press("Keep it", /^Rename$/);
    await press("Delete saved widget Edge", /^Keep it$/);
    await press("Delete", /^Rename$/);
    expect(screen.queryByText("Edge")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("asks before it closes on a half-typed new name for a saved widget", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          scopes: ["everyone"],
          looks: [],
          widgets: [{ id: "a1", kind: "widget", name: "Edge", scope: "everyone", type: "pfsense" }],
        }),
      ),
    );
    const report = vi.fn();
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <EditorDraftContext.Provider value={report}>
          <ContentPicker
            catalog={catalog}
            state={{ hiddenDiscoveredIds: [] }}
            initial={{ category: "saved" }}
            onChoose={vi.fn()}
            onRestore={vi.fn()}
            onPlace={vi.fn()}
          />
        </EditorDraftContext.Provider>
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Manage saved widgets" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(report.mock.lastCall?.[0].dirty ?? false).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "New name for Edge" }), { target: { value: "Edge two" } });
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    vi.unstubAllGlobals();
  });

  it("saves a widget as a saved widget from Management, for the chosen people", async () => {
    const fetchMock = vi.fn(async (url, init) =>
      init?.method === "POST"
        ? json({ entry: { id: "b2", name: "Clock", scope: "everyone" } })
        : json({ scopes: ["dashboard", "everyone"], looks: [], widgets: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const board = {
      version: 3,
      columns: 24,
      pages: [{ id: "home", name: "Home" }],
      panels: [
        { id: "info-1", kind: "informationWidget", title: "Clock", pageId: "home", rect: { x: 0, y: 0, w: 6, h: 2 } },
      ],
      stacks: [],
    };
    const report = vi.fn();
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <EditorDraftContext.Provider value={report}>
          <StudioDialog title="Edit Clock" onClose={vi.fn()}>
            <ContentEditor
              state={{
                revision: "r1",
                services: [],
                groups: [],
                bookmarks: [],
                infoWidgets: [{ id: "info-1", type: "datetime", config: {} }],
              }}
              catalog={catalog}
              panel={{ ...board.panels[0], nativeLocator: { index: 0, type: "datetime" } }}
              wholeBoard={board}
              renderPreview={() => null}
              onSaved={vi.fn()}
              onCancel={vi.fn()}
              onReload={vi.fn()}
              onDuplicate={vi.fn()}
            />
          </StudioDialog>
        </EditorDraftContext.Provider>
      </SWRConfig>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Save as a saved widget" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Clock" } });
    fireEvent.click(screen.getByRole("radio", { name: "Everyone" }));
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    screen.getByLabelText("Name").focus();
    expect(fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" })).toBe(false);
    await screen.findByText(/Saved as “Clock” for everyone/);
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("button", { name: "More actions" })).toHaveFocus();
    const body = JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === "POST")[1].body);
    expect(body).toEqual({ action: "add", kind: "widget", scope: "everyone", name: "Clock", panelId: "info-1" });
    vi.unstubAllGlobals();
  });
  it("starts with a name the saved widget may have when the widget's own name is longer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ scopes: ["dashboard", "everyone"], looks: [], widgets: [] })),
    );
    const title = "Media server in the cellar rack, number seven of the eleven in that row";
    const board = {
      version: 3,
      columns: 24,
      pages: [{ id: "home", name: "Home" }],
      panels: [{ id: "info-1", kind: "informationWidget", title, pageId: "home", rect: { x: 0, y: 0, w: 6, h: 2 } }],
      stacks: [],
    };
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <StudioDialog title="Edit" onClose={vi.fn()}>
          <ContentEditor
            state={{
              revision: "r1",
              services: [],
              groups: [],
              bookmarks: [],
              infoWidgets: [{ id: "info-1", type: "datetime", config: {} }],
            }}
            catalog={catalog}
            panel={{ ...board.panels[0], nativeLocator: { index: 0, type: "datetime" } }}
            wholeBoard={board}
            renderPreview={() => null}
            onSaved={vi.fn()}
            onCancel={vi.fn()}
            onReload={vi.fn()}
            onDuplicate={vi.fn()}
          />
        </StudioDialog>
      </SWRConfig>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Save as a saved widget" }));
    expect(await screen.findByLabelText("Name")).toHaveValue(title.slice(0, 60).trim());
    vi.unstubAllGlobals();
  });
});

describe("the preview's resize corner", () => {
  const drag = (dx, dy) => {
    let rect = { x: 12, y: 30, w: 6, h: 4 };
    const onChange = (update) => {
      rect = update(rect);
    };
    const view = render(
      <div className="studio-card-preview" data-testid="card">
        <ResizeCorner rect={rect} minimum={{ w: 2, h: 2 }} columns={24} onChange={onChange} />
      </div>,
    );
    view.getByTestId("card").getBoundingClientRect = () => ({ width: 240, height: 192, left: 0, top: 0 });
    const corner = view.getByRole("button", { name: /^Resize:/ });
    fireEvent.pointerDown(corner, { clientX: 500, clientY: 400, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 500 + dx, clientY: 400 + dy });
    fireEvent.pointerUp(window);
    view.unmount();
    return rect;
  };

  it("measures a drag from where the pointer pressed, not from the widget's place", () => {
    expect(drag(0, 0)).toMatchObject({ w: 6, h: 4 });
    expect(drag(30, 0)).toMatchObject({ w: 7, h: 4 });
    expect(drag(0, 40)).toMatchObject({ w: 6, h: 5 });
  });
});

describe("values a widget names in full", () => {
  it("takes the widget's own prefix, not that of a choice with a dot", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })),
    );
    const panel = {
      id: "w-1",
      kind: "serviceWidget",
      title: "Homebridge",
      pageId: "home",
      rect: { x: 0, y: 0, w: 6, h: 4 },
      look: { blocks: [{ id: "a", type: "numbers", values: ["widget.status"] }] },
    };
    const config = { type: "homebridge", url: "http://homebridge.example.com" };
    widgetFields.set(panel.id, [
      { field: "widget.status", label: "widget.status" },
      { field: "homebridge.updates", label: "homebridge.updates" },
    ]);
    render(
      <ContentEditor
        state={{
          revision: "r1",
          groups: [],
          bookmarks: [],
          services: [{ id: "s-1", name: "Homebridge", config: {} }],
          serviceWidgets: [{ id: "w-1", type: "homebridge", serviceId: "s-1", serviceName: "Homebridge", config }],
        }}
        catalog={{
          service: [
            {
              kind: "serviceWidget",
              type: "homebridge",
              name: "Homebridge",
              fields: [{ key: "fields", type: "array", choices: ["updates", "child_bridges", "widget.status"] }],
            },
          ],
          info: [],
        }}
        panel={panel}
        wholeBoard={{ version: 3, columns: 24, pages: [{ id: "home", name: "Home" }], panels: [panel], stacks: [] }}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Show" }));
    fireEvent.click(screen.getByRole("combobox", { name: /^Add a value/ }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "homebridge.updates",
      "homebridge.child_bridges",
    ]);
    widgetFields.delete(panel.id);
    vi.unstubAllGlobals();
  });
});

describe("editing a widget that is on the board", () => {
  const app = {
    panel: { id: "w-1", kind: "serviceWidget", title: "NAS", pageId: "home", rect: { x: 0, y: 0, w: 6, h: 4 } },
    catalog: {
      service: [
        {
          type: "truenas",
          name: "TrueNAS",
          fields: [
            { key: "url", label: "Address", type: "string" },
            { key: "fields", label: "Visible fields", type: "array", choices: ["load", "uptime", "alerts"] },
          ],
        },
      ],
      info: [],
    },
    state: {
      revision: "r1",
      groups: [],
      bookmarks: [],
      services: [{ id: "s-1", name: "NAS", config: { href: "https://nas.example.org" } }],
      serviceWidgets: [
        { id: "w-1", type: "truenas", serviceId: "s-1", config: { type: "truenas", url: "https://api.example.org" } },
      ],
    },
  };
  const tile = {
    panel: { id: "s-2", kind: "service", title: "Router", pageId: "home", rect: { x: 0, y: 0, w: 6, h: 2 } },
    catalog: { service: [], info: [] },
    state: {
      revision: "r1",
      groups: [],
      bookmarks: [],
      services: [{ id: "s-2", name: "Router", config: { href: "https://router.example.org" } }],
    },
  };
  const note = {
    panel: {
      id: "i-1",
      kind: "informationWidget",
      title: "Note",
      pageId: "home",
      rect: { x: 0, y: 0, w: 6, h: 2 },
      nativeLocator: { index: 0, type: "note" },
    },
    catalog: {
      service: [],
      info: [{ type: "note", name: "Note", fields: [{ key: "text", label: "Text", type: "string" }] }],
    },
    state: {
      revision: "r1",
      services: [],
      groups: [],
      bookmarks: [],
      infoWidgets: [{ id: "i-1", type: "note", config: { text: "Old" } }],
    },
  };
  const boardOf = (panel, stacks = []) => ({
    version: 3,
    columns: 24,
    pages: [{ id: "home", name: "Home" }],
    panels: [panel],
    stacks,
  });
  let fetchMock;
  let scrolled;
  beforeEach(() => {
    fetchMock = vi.fn(async (url) => {
      const value = String(url).includes("/library")
        ? { scopes: ["dashboard"], looks: [], widgets: [] }
        : { revision: "r2" };
      return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("CSS", { escape: String });
    scrolled = [];
    Element.prototype.scrollIntoView = function scrollIntoView() {
      scrolled.push(this);
    };
    widgetFields.set("w-1", [{ field: "truenas.load", label: "truenas.load" }]);
  });
  afterEach(() => {
    delete Element.prototype.scrollIntoView;
    widgetFields.delete("w-1");
    cardFits.clear();
    vi.unstubAllGlobals();
  });
  it("previews the usual set of values as soon as the saved choice of values is taken out", () => {
    const [widget] = app.state.serviceWidgets;
    const chosen = { ...widget, config: { ...widget.config, fields: ["load"] } };
    const item = { ...app, state: { ...app.state, serviceWidgets: [chosen] } };
    const renderPreview = vi.fn(() => null);
    render(<Open item={item} renderPreview={renderPreview} />);
    const shown = () => renderPreview.mock.lastCall[1];
    expect(shown().fields).toEqual(["load"]);
    fireEvent.click(screen.getByRole("tab", { name: "Data" }));
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    const yaml = screen.getByLabelText("Item configuration YAML");
    fireEvent.change(yaml, { target: { value: "url: https://api.example.org\n" } });
    expect(Object.entries(shown())).toContainEqual(["fields", undefined]);
  });

  function Open({ item, board = boardOf(item.panel), report, ...props }) {
    return (
      <SWRConfig value={{ provider: () => new Map() }}>
        <EditorDraftContext.Provider value={report}>
          <StudioDialog title="Edit" onClose={vi.fn()}>
            <ContentEditor
              state={item.state}
              catalog={item.catalog}
              panel={item.panel}
              wholeBoard={board}
              renderPreview={() => null}
              onSaved={vi.fn()}
              onCancel={vi.fn()}
              onReload={vi.fn()}
              onDuplicate={vi.fn()}
              {...props}
            />
          </StudioDialog>
        </EditorDraftContext.Provider>
      </SWRConfig>
    );
  }
  const tab = (name) => fireEvent.click(screen.getByRole("tab", { name }));
  const action = (name) => {
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name }));
  };
  const requests = (path) => fetchMock.mock.calls.filter(([url]) => String(url).includes(path));
  const saved = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const isSave = ([url, init]) => init?.method === "POST" && !String(url).includes("/probe");
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(isSave)).toBe(true));
    const [url, init] = fetchMock.mock.calls.find(isSave);
    return { url: String(url), body: JSON.parse(init.body) };
  };

  it("goes back to the last size that fitted when the settings no longer fit at a smaller one", () => {
    function Corner() {
      const [rect, setRect] = useState({ x: 0, y: 0, w: 6, h: 4 });
      return <ResizeCorner rect={rect} minimum={{ w: 2, h: 2 }} columns={24} onChange={setRect} fitId="preview:w-1" />;
    }
    render(<Corner />);
    const corner = screen.getByRole("button", { name: /^Resize:/ });
    const step = (key, fits) => {
      fireEvent.keyDown(corner, { key });
      act(() => publishFit("preview:w-1", { fits: true, squeezed: !fits, relaxed: false }));
    };
    step("ArrowLeft", true);
    expect(corner).toHaveAccessibleName(/5 columns wide, 4 rows tall/);
    step("ArrowLeft", false);
    expect(corner).toHaveAccessibleName(/5 columns wide, 4 rows tall/);
    step("ArrowUp", false);
    expect(corner).toHaveAccessibleName(/5 columns wide, 4 rows tall/);
  });

  it("brings the Save as a saved widget form into view once the library has loaded, ready to name", async () => {
    render(<Open item={app} />);
    action("Save as a saved widget");
    const scope = await screen.findByRole("radiogroup", { name: "Who can use it" });
    const form = scope.closest(".studio-save-as");
    expect(scrolled).toEqual([form]);
    expect(within(form).getByLabelText("Name")).toHaveFocus();
  });

  it.each([
    ["glances", true],
    ["customapi", true],
    ["unifi_console", true],
    ["longhorn", false],
  ])(
    "offers the certificate switch only where an information widget holds its own address: %s, %s",
    (type, offered) => {
      const entry = {
        kind: "informationWidget",
        type,
        name: type,
        defaults: {},
        fields: [{ key: "url", label: "Address", type: "string" }],
      };
      renderEditor(entry, { service: [], info: [entry] });
      expect(screen.queryAllByRole("switch", { name: "Check its certificate" })).toHaveLength(offered ? 1 : 0);
    },
  );

  it("copies a widget with an entry of its own that has the same link and status check", () => {
    const state = structuredClone(app.state);
    Object.assign(state.services[0].config, { id: "s-1", siteMonitor: "https://nas.example.org/health" });
    const copy = duplicateEntry(app.panel, state, app.catalog);
    expect(copy.seed.name).toBe("NAS copy");
    expect(copy.seed.service).toMatchObject({
      href: "https://nas.example.org",
      siteMonitor: "https://nas.example.org/health",
    });
    expect(copy.defaults).toEqual(state.serviceWidgets[0].config);
    expect(JSON.stringify(copy)).not.toContain("s-1");
  });

  it("docked, waits for the board beside it to settle and saves on its latest revision", async () => {
    let settle;
    const beforeSave = vi.fn(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    render(<Open item={app} docked beforeSave={beforeSave} />);
    tab("Data");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Storage" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(beforeSave).toHaveBeenCalledTimes(1);
    await act(async () => {});
    expect(requests("/service-widget")).toHaveLength(0);
    await act(async () => settle("r7"));
    expect(requests("/service-widget")).toHaveLength(1);
    expect(JSON.parse(requests("/service-widget")[0][1].body).revision).toBe("r7");
  });

  it("offers no size of its own to a widget in a stack, which takes the stack's", () => {
    const stack = { id: "st", panelIds: ["w-1", "other"], rect: { x: 0, y: 0, w: 6, h: 4 } };
    const renderPreview = (panel, override, corner) => corner;
    const { unmount } = render(<Open item={app} renderPreview={renderPreview} />);
    expect(screen.getByRole("button", { name: /^Resize:/ })).toBeInTheDocument();
    expect(screen.getByText(/Desktop size/)).toBeInTheDocument();
    unmount();
    render(<Open item={app} board={boardOf(app.panel, [stack])} renderPreview={renderPreview} />);
    expect(screen.queryByRole("button", { name: /^Resize:/ })).toBeNull();
    expect(screen.queryByText(/Desktop size/)).toBeNull();
  });

  it("docked, never takes a resize on the board as its own change nor sends the old size", async () => {
    const report = vi.fn();
    const { rerender } = render(<Open item={app} docked report={report} />);
    const rect = { x: 2, y: 1, w: 9, h: 5 };
    const board = boardOf({ ...app.panel, rect });
    rerender(<Open item={app} docked report={report} board={board} />);
    expect(report.mock.lastCall[0].dirty).toBe(false);
    tab("Look");
    fireEvent.click(screen.getByRole("radio", { name: "Round" }));
    const { url, body } = await saved();
    expect(url).toContain("/studio/api/board");
    expect(body.board.panels[0]).toMatchObject({ look: { corners: "round" }, rect });
  });

  it.each([
    ["the Look tab", () => tab("Look")],
    ["Save as a saved widget", () => action("Save as a saved widget")],
  ])("reads saved looks and widgets only once they are wanted: %s", async (_, want) => {
    render(<Open item={app} />);
    tab("Data");
    tab("Behaviour");
    await act(async () => {});
    expect(requests("/studio/api/library")).toHaveLength(0);
    want();
    await vi.waitFor(() => expect(requests("/studio/api/library")).toHaveLength(1));
  });

  it("brings the delete question into view on its safe answer, clear of the footer, and returns to the menu after it", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function offsetHeight() {
      return this.matches(".studio-dialog-footer") ? 60 : 0;
    });
    try {
      render(<Open item={app} />);
      action("Delete");
      const question = screen.getByText("Delete NAS?").closest('[role="alert"]');
      expect(scrolled).toEqual([question]);
      expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
      expect(question.style.scrollMarginBottom).toBe("72px");
      fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
      expect(screen.getByRole("button", { name: "More actions" })).toHaveFocus();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("opens the setting of the part under the pointer, though the preview itself takes no taps", () => {
    render(
      <Open
        item={app}
        renderPreview={() => (
          <section className="studio-card-preview" data-testid="preview">
            <div inert>
              <span data-pick="header" />
              <span data-pick="block-a" />
            </div>
          </section>
        )}
      />,
    );
    const preview = screen.getByTestId("preview");
    const [header, block] = preview.querySelectorAll("[data-pick]");
    header.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 20 });
    block.getBoundingClientRect = () => ({ left: 0, right: 100, top: 30, bottom: 90 });
    const selected = () => screen.getByRole("tab", { selected: true }).textContent;
    tab("Data");
    fireEvent.click(preview, { clientX: 50, clientY: 25 });
    expect(selected()).toBe("Data");
    fireEvent.click(preview, { clientX: 50, clientY: 10 });
    expect(selected()).toBe("Look");
    fireEvent.click(preview, { clientX: 50, clientY: 60 });
    expect(selected()).toBe("Show");
  });

  it("picks an integration's values in the Values list only, which keeps the widget's own list of fields", async () => {
    const item = structuredClone(app);
    item.panel.look = { blocks: [{ id: "a", type: "numbers", values: ["truenas.load"] }] };
    render(<Open item={item} />);
    expect(screen.queryByRole("heading", { name: "Values it includes", hidden: true })).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: /^Add a value/ }));
    fireEvent.click(screen.getByRole("option", { name: "truenas.uptime" }));
    const { body } = await saved();
    expect(body.config).toEqual({ fields: ["load", "uptime"] });
  });

  it("saves an integration's logo and description on the entry around it, not in its own settings", async () => {
    const item = structuredClone(app);
    item.state.services[0].config.icon = "truenas.png";
    render(<Open item={item} />);
    tab("Look");
    fireEvent.click(screen.getByRole("button", { name: "Remove logo" }));
    fireEvent.change(screen.getByLabelText("Description text"), { target: { value: "Storage in the attic" } });
    const { url, body } = await saved();
    expect(url).toContain("/studio/api/service-widget");
    expect(body.service).toEqual({ description: "Storage in the attic", icon: null });
    expect(body.config).toEqual({});
  });

  it("puts a plain tile's certificate switch beside its status check, and an integration's in Connection only", async () => {
    const { unmount } = render(<Open item={app} />);
    const shown = () => screen.queryAllByRole("switch", { name: "Check its certificate" });
    tab("Data");
    expect(shown()).toHaveLength(1);
    tab("Behaviour");
    expect(shown()).toHaveLength(0);
    unmount();
    const item = structuredClone(tile);
    item.panel.behaviour = { status: "web" };
    render(<Open item={item} />);
    tab("Data");
    expect(shown()).toHaveLength(0);
    tab("Behaviour");
    fireEvent.click(shown()[0]);
    const { url, body } = await saved();
    expect(url).toMatch(/\/studio\/api\/service$/);
    expect(body.config).toEqual({ skipCertificateCheck: true });
  });

  it.each([
    ["an address of its own", "https://api.example.org", "https://api.example.org", "From the Connection"],
    [
      "a saved connection",
      "{{STUDIO_CONNECTION_ABCDEF0123456789_URL}}",
      "The saved connection's address",
      "From the Connection",
    ],
    ["another placeholder", "{{HOMEPAGE_VAR_NAS}}", "https://nas.example.org", "From the link"],
  ])("checks the Connection's address, else the link: %s", (_, address, shown, from) => {
    const item = structuredClone(app);
    item.panel.behaviour = { status: "web" };
    item.state.serviceWidgets[0].config.url = address;
    render(<Open item={item} />);
    tab("Behaviour");
    const field = screen.getByRole("textbox", { name: "Address" });
    expect(field).toHaveAttribute("placeholder", shown);
    expect(field).toHaveAccessibleDescription(from);
  });

  it("has nothing to check without an address or a link", () => {
    const item = structuredClone(app);
    item.panel.behaviour = { status: "web" };
    item.state.services[0].config = {};
    item.state.serviceWidgets[0].config.url = "{{HOMEPAGE_VAR_NAS}}";
    render(<Open item={item} />);
    tab("Behaviour");
    expect(screen.getByRole("textbox", { name: "Address" })).toHaveAccessibleDescription("Nothing to check yet");
  });

  it("leaves existing content on its own page", async () => {
    render(<Open item={app} pageId="media" />);
    tab("Data");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Storage" } });
    expect((await saved()).body).not.toHaveProperty("pageId");
  });

  it("adds new content to the page being edited", async () => {
    render(
      <ContentEditor
        state={app.state}
        catalog={app.catalog}
        entry={customApi}
        pageId="media"
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onReload={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    await vi.waitFor(() => expect(requests("/service-widget")).toHaveLength(1));
    expect(JSON.parse(requests("/service-widget")[0][1].body).pageId).toBe("media");
  });

  it("shows a filler's text in the preview as it is typed", () => {
    render(
      <Open
        item={note}
        renderPreview={(panel, override) => <output data-testid="override">{JSON.stringify(override)}</output>}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: "Bins out on Monday" } });
    expect(JSON.parse(screen.getByTestId("override").textContent)).toEqual({ options: { text: "Bins out on Monday" } });
  });
});

describe("renaming a saved widget", () => {
  it("saves the new name on Enter, and not an empty one", async () => {
    const calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (init?.body) calls.push(JSON.parse(init.body));
        const widgets = [{ id: "a1", kind: "widget", name: "Edge", scope: "dashboard", type: "pfsense" }];
        return new Response(JSON.stringify({ scopes: ["dashboard"], looks: [], widgets }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ContentPicker
          initial={{ category: "saved" }}
          catalog={{ info: [], service: [] }}
          state={{ hiddenDiscoveredIds: [] }}
          onChoose={vi.fn()}
          onRestore={vi.fn()}
          onPlace={vi.fn()}
        />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Manage saved widgets" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const field = screen.getByLabelText("New name for Edge");
    fireEvent.change(field, { target: { value: " " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(calls).toEqual([]);
    fireEvent.change(field, { target: { value: "Border" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await vi.waitFor(() =>
      expect(calls).toEqual([
        {
          action: "rename",
          kind: "widget",
          scope: "dashboard",
          id: "a1",
          name: "Border",
          loaded: { name: "Edge" },
        },
      ]),
    );
    await vi.waitFor(() => expect(screen.queryByLabelText("New name for Edge")).toBeNull());
    vi.unstubAllGlobals();
  });

  it("says so when someone else renamed it first, and the list shows their name", async () => {
    let theirs = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (init?.body) theirs = true;
        const widgets = [
          { id: "a1", kind: "widget", name: theirs ? "Their edge" : "Edge", scope: "dashboard", type: "pfsense" },
        ];
        const value = init?.body
          ? { entry: widgets[0], changedElsewhere: ["name"] }
          : { scopes: ["dashboard"], looks: [], widgets };
        return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ContentPicker
          initial={{ category: "saved" }}
          catalog={{ info: [], service: [] }}
          state={{ hiddenDiscoveredIds: [] }}
          onChoose={vi.fn()}
          onRestore={vi.fn()}
          onPlace={vi.fn()}
        />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Manage saved widgets" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("New name for Edge"), { target: { value: "Border" } });
    fireEvent.keyDown(screen.getByLabelText("New name for Edge"), { key: "Enter" });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Not saved. Someone else changed “Edge” while this page was open. It now shows their value. Change it again if you still want yours.",
    );
    expect(await screen.findByText("Their edge")).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("sends the name the rename field opened with, even when the list was read again while it was open", async () => {
    let theirs = false;
    const posts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (init?.body) posts.push(JSON.parse(init.body));
        const widgets = [
          { id: "a1", kind: "widget", name: theirs ? "Their edge" : "Edge", scope: "dashboard", type: "pfsense" },
        ];
        const value = init?.body
          ? { entry: widgets[0], changedElsewhere: [] }
          : { scopes: ["dashboard"], looks: [], widgets };
        return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ContentPicker
          initial={{ category: "saved" }}
          catalog={{ info: [], service: [] }}
          state={{ hiddenDiscoveredIds: [] }}
          onChoose={vi.fn()}
          onRestore={vi.fn()}
          onPlace={vi.fn()}
        />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Manage saved widgets" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    theirs = true;
    fireEvent(window, new Event("online"));
    const field = await screen.findByLabelText("New name for Their edge");
    fireEvent.change(field, { target: { value: "Border" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ action: "rename", id: "a1", name: "Border", loaded: { name: "Edge" } });
    vi.unstubAllGlobals();
  });
});

describe("an integration that needs an address", () => {
  const SENTENCE = "Enter the address. This widget can’t work without one.";
  const entry = {
    kind: "serviceWidget",
    type: "truenas",
    name: "TrueNAS",
    defaults: { type: "truenas" },
    fields: [{ key: "url", label: "Service URL", type: "string", required: true }],
  };
  const panel = { id: "w-1", kind: "serviceWidget", title: "NAS", rect: { x: 0, y: 0, w: 4, h: 3 } };
  const board = {
    version: 3,
    columns: 24,
    pages: [{ id: "home", name: "Home" }],
    panels: [panel],
    stacks: [],
  };
  const state = {
    revision: "r1",
    services: [{ id: "s-1", name: "NAS", config: {} }],
    serviceWidgets: [{ id: "w-1", serviceId: "s-1", type: "truenas", config: { type: "truenas" } }],
    groups: [],
    bookmarks: [],
  };
  let answer;
  let onSaved;
  const posts = () => fetch.mock.calls.filter(([url, init]) => init?.method === "POST" && !/probe/.test(url));
  beforeEach(() => {
    answer = { status: 200, value: { revision: "r2" } };
    onSaved = vi.fn();
    vi.stubGlobal("CSS", { escape: String });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(answer.value), {
            status: answer.status,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  const open = (props) =>
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ContentEditor
          state={state}
          catalog={{ service: [entry], info: [] }}
          onSaved={onSaved}
          onCancel={vi.fn()}
          onReload={vi.fn()}
          onDuplicate={vi.fn()}
          {...props}
        />
      </SWRConfig>,
    );

  it("is not added without one: the field says so and takes the focus, also in a closed section", async () => {
    open({ entry });
    const address = screen.getByLabelText("Service URL (required)");
    expect(screen.queryByText(SENTENCE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Connection/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    expect(address).toHaveFocus();
    expect(address).toBeInvalid();
    expect(address).toHaveAccessibleDescription(SENTENCE);
    expect(screen.getByRole("button", { name: /^Connection/ })).toHaveAttribute("aria-expanded", "true");
    expect(posts()).toEqual([]);
    fireEvent.change(address, { target: { value: "https://nas.example.com" } });
    expect(screen.queryByText(SENTENCE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("says so in the YAML view too", () => {
    open({ entry });
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    expect(screen.getByLabelText("Item configuration YAML")).toHaveAccessibleDescription(SENTENCE);
    expect(posts()).toEqual([]);
  });

  it("already on the board without one, keeps its look changes and asks when its settings are edited", async () => {
    const view = open({ panel, wholeBoard: board });
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    fireEvent.click(screen.getByRole("radio", { name: "Round" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    view.unmount();
    fetch.mockClear();
    open({ panel, wholeBoard: board });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Storage" } });
    fireEvent.click(screen.getByRole("tab", { name: "Look" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByRole("tab", { name: /^Data/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(SENTENCE)).toBeVisible();
    expect(posts()).toEqual([]);
  });

  it("shows the server's refusal of a changed type in the YAML view", async () => {
    const refusal = "A widget's type can't be changed. Add a new widget instead.";
    answer = { status: 422, value: { error: refusal, code: "WIDGET_TYPE_FIXED" } };
    open({ panel, wholeBoard: board });
    fireEvent.click(screen.getByRole("tab", { name: "Data" }));
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    const yaml = screen.getByLabelText("Item configuration YAML");
    fireEvent.change(yaml, { target: { value: "type: sonarr\nurl: https://nas.example.com\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(refusal);
    expect(JSON.parse(posts()[0][1].body).config.type).toBe("sonarr");
    expect(yaml.value).toContain("type: sonarr");
    expect(onSaved).not.toHaveBeenCalled();
  });
});
