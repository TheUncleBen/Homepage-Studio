// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CardLookContext } from "./card-look";
import NativePanel from "./native-panel";

import { SettingsContext } from "utils/contexts/settings";

vi.mock("components/widgets/widget", () => ({ default: () => <div>native widget</div> }));
vi.mock("components/services/widget", () => ({
  default: ({ widget }) => <div>{`fields ${widget.fields?.join(" ") ?? "as usual"}`}</div>,
}));
vi.mock("components/resolvedicon", () => ({ default: ({ icon }) => <span>{`icon ${icon}`}</span> }));
vi.mock("./preferences", () => ({ usePreferences: () => ({}), withDisplayPreferences: (widget) => widget }));

function renderResources(options) {
  const panel = { id: "info-1", kind: "informationWidget", nativeLocator: { type: "resources", index: 0 } };
  const data = { widgets: [{ type: "resources", options: { index: 0, ...options } }] };
  return render(
    <CardLookContext.Provider value={{ header: "name" }}>
      <NativePanel panel={panel} data={data} />
    </CardLookContext.Provider>,
  );
}

describe("Resources card", () => {
  it("says how to fill it when nothing is chosen, instead of drawing an empty card", () => {
    renderResources({});
    expect(screen.getByText("Nothing chosen to show")).toBeInTheDocument();
    expect(screen.queryByText("native widget")).not.toBeInTheDocument();
  });

  it("draws the readings once one is chosen", () => {
    renderResources({ cpu: true });
    expect(screen.getByText("native widget")).toBeInTheDocument();
    renderResources({ disk: ["/"] });
    expect(screen.getAllByText("native widget")).toHaveLength(2);
  });
});

describe("Unsaved changes on a card", () => {
  const view = (panel, data, override) =>
    render(
      <SettingsContext.Provider value={{ settings: {} }}>
        <CardLookContext.Provider value={{ look: { header: "logo-name" }, description: "show", statusCheck: "off" }}>
          <NativePanel panel={panel} data={data} override={override} />
        </CardLookContext.Provider>
      </SettingsContext.Provider>,
    );
  const locator = { name: "Media", groupPath: ["Home"] };
  const saved = { name: "Media", icon: "saved.png", description: "Saved words", href: "https://media.example.org" };

  it("draws a link field cleared in the draft as gone", () => {
    const panel = { id: "s", kind: "service", nativeLocator: locator };
    const data = { services: [{ name: "Home", services: [saved] }] };
    const { unmount } = view(panel, data);
    expect(screen.getByText("Saved words")).toBeInTheDocument();
    expect(screen.getByText("icon saved.png")).toBeInTheDocument();
    unmount();
    view(panel, data, { name: "Media", href: saved.href, description: undefined, icon: undefined });
    expect(screen.getByText("Media")).toBeInTheDocument();
    expect(screen.queryByText("Saved words")).toBeNull();
    expect(screen.queryByText("icon saved.png")).toBeNull();
  });

  it("gives an integration widget its unsaved fields, logo and description", () => {
    const panel = {
      id: "w",
      kind: "serviceWidget",
      nativeLocator: {
        ...locator,
        widgetIndex: 0,
        type: "jellyfin",
        sourceKey: "widgets",
        sourceIndex: 0,
        proxyIndex: 0,
      },
    };
    const data = {
      services: [{ name: "Home", services: [{ ...saved, widgets: [{ type: "jellyfin", fields: ["movies"] }] }] }],
    };
    const { unmount } = view(panel, data);
    expect(screen.getByText("fields movies")).toBeInTheDocument();
    unmount();
    const usual = view(panel, data, { icon: "saved.png", description: "Saved words", fields: undefined });
    expect(screen.queryByText("fields as usual")).toBeInTheDocument();
    usual.unmount();
    view(panel, data, { icon: "typed.png", description: "Typed words", fields: ["movies", "series"] });
    expect(screen.getByText("fields movies series")).toBeInTheDocument();
    expect(screen.getByText("Typed words")).toBeInTheDocument();
    expect(screen.getByText("icon typed.png")).toBeInTheDocument();
  });
});
