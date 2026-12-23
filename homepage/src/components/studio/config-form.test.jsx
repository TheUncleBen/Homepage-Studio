// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import ConfigForm from "./config-form";
import StudioDialog from "./dialog";

// Enter as a browser gives it: the focused button is clicked unless the key was handled.
const pressEnter = () => {
  const target = document.activeElement;
  if (fireEvent.keyDown(target, { key: "Enter" }) && target.matches("button")) fireEvent.click(target);
};

function Fixture({ fields, initial, onChange = () => {} }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <ConfigForm
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
        fields={fields}
      />
      <output data-testid="config-value">{JSON.stringify(value)}</output>
    </>
  );
}

describe("Coherent native option drafts", () => {
  it("synchronizes adjacent settings changes into valid YAML without discarding an incomplete edit", () => {
    const props = { onChange: vi.fn(), fields: [] };
    const { rerender } = render(<ConfigForm {...props} value={{ title: "Before" }} />);
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    rerender(<ConfigForm {...props} value={{ title: "Before", studioTheme: { mode: "light" } }} />);
    expect(screen.getByLabelText("Item configuration YAML")).toHaveValue(
      "title: Before\nstudioTheme:\n  mode: light\n",
    );
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: "studioTheme: [" },
    });
    rerender(<ConfigForm {...props} value={{ title: "Other setting", studioTheme: { mode: "light" } }} />);
    expect(screen.getByLabelText("Item configuration YAML")).toHaveValue("studioTheme: [");
    expect(screen.getByRole("radio", { name: "Options" })).toBeDisabled();
  });
  it("preserves unknown nested options and literal secret references while editing common fields", () => {
    render(
      <Fixture
        initial={{
          url: "http://example.invalid",
          secret: "{{HOMEPAGE_FILE_API_KEY}}",
          extra: { enabled: false, fields: ["one"] },
        }}
        fields={[{ key: "url", label: "Service URL", type: "string" }]}
      />,
    );
    fireEvent.change(screen.getByLabelText(/Service URL/), {
      target: { value: "http://changed.invalid" },
    });
    const value = JSON.parse(screen.getByTestId("config-value").textContent);
    expect(value).toEqual({
      url: "http://changed.invalid",
      secret: "{{HOMEPAGE_FILE_API_KEY}}",
      extra: { enabled: false, fields: ["one"] },
    });
  });
  it("keeps number and on/off entries of a list while others are edited", () => {
    render(
      <Fixture
        initial={{ ports: [80, 443], mixed: [8080, true, "auto"] }}
        fields={[
          { key: "ports", label: "Ports", type: "array" },
          { key: "mixed", label: "Mixed", type: "array" },
        ]}
      />,
    );
    const saved = () => JSON.parse(screen.getByTestId("config-value").textContent);
    const type = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    type("Mixed 3", "manual");
    expect(saved().mixed).toEqual([8080, true, "manual"]);
    // Neither a typing mistake nor a new row turns the numbers into text.
    type("Ports 2", "44x");
    type("Ports 2", "444");
    fireEvent.click(screen.getAllByRole("button", { name: "Add" })[0]);
    type("Ports 3", "8443");
    expect(saved().ports).toEqual([80, 444, 8443]);
  });
  it("keeps on/off, number and empty entries of a name/value option while others are edited", () => {
    render(
      <Fixture
        initial={{ cluster: { show: false, digits: 1, unset: null, label: "cluster" } }}
        fields={[{ key: "cluster", label: "Cluster", type: "object" }]}
      />,
    );
    const saved = () => JSON.parse(screen.getByTestId("config-value").textContent).cluster;
    const type = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    type("Cluster 4 value", "homelab");
    expect(saved()).toEqual({ show: false, digits: 1, unset: null, label: "homelab" });
    // Clearing and retyping an entry keeps its kind of value.
    type("Cluster 1 value", "");
    type("Cluster 1 value", "true");
    type("Cluster 2 value", "");
    type("Cluster 2 value", "2");
    type("Cluster 2 name", "decimals");
    expect(saved()).toEqual({ show: true, decimals: 2, unset: null, label: "homelab" });
  });
  it("offers a text box for a text option left empty in YAML", () => {
    render(
      <Fixture
        initial={{ description: null }}
        fields={[{ key: "description", label: "Description", type: "string" }]}
      />,
    );
    expect(screen.queryByRole("group", { name: "Description" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("");
    expect(screen.getByTestId("config-value")).toHaveTextContent('{"description":null}');
  });
  it("saves nothing for a number field holding only a space", () => {
    render(<Fixture initial={{}} fields={[{ key: "limit", label: "Limit", type: "number" }]} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Limit" }), { target: { value: " " } });
    expect(screen.getByTestId("config-value")).toHaveTextContent("{}");
  });
  it("updates form input type after advanced YAML changes a native union value", () => {
    render(
      <Fixture
        initial={{ network: false }}
        fields={[
          {
            key: "network",
            label: "Network",
            type: "boolean",
            valueTypes: ["boolean", "string"],
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: "network: eno1\nunknown: [1, false]\n" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Options" }));
    expect(screen.getByRole("textbox", { name: "Network" })).toHaveValue("eno1");
    fireEvent.change(screen.getByRole("textbox", { name: "Network" }), {
      target: { value: "eno2" },
    });
    expect(JSON.parse(screen.getByTestId("config-value").textContent)).toEqual({
      network: "eno2",
      unknown: [1, false],
    });
  });
  it("keeps native defaults absent and creates an ordered selected-field list only after an explicit choice", () => {
    const changed = vi.fn();
    render(
      <Fixture
        initial={{}}
        onChange={changed}
        fields={[
          {
            key: "fields",
            label: "Visible fields",
            type: "array",
            choices: ["healthy", "total"],
          },
        ]}
      />,
    );
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByTestId("config-value")).toHaveTextContent("{}");
    // Nothing chosen means the widget's own default fields: one switch, on,
    // and no field switches until it is turned off.
    const useDefault = screen.getByRole("switch", { name: "Its usual set" });
    expect(useDefault).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("switch", { name: "Total" })).not.toBeInTheDocument();
    fireEvent.click(useDefault);
    expect(useDefault).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("config-value")).toHaveTextContent("{}");
    fireEvent.click(screen.getByRole("switch", { name: "Total" }));
    fireEvent.click(screen.getByRole("switch", { name: "Healthy" }));
    expect(JSON.parse(screen.getByTestId("config-value").textContent)).toEqual({
      fields: ["total", "healthy"],
    });
    expect(screen.getByText("2 shown")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Move Healthy up" }));
    expect(JSON.parse(screen.getByTestId("config-value").textContent)).toEqual({
      fields: ["healthy", "total"],
    });
    // Turning every field off goes back to the default and writes nothing.
    fireEvent.click(screen.getByRole("switch", { name: "Total" }));
    fireEvent.click(screen.getByRole("switch", { name: "Healthy" }));
    expect(screen.getByTestId("config-value")).toHaveTextContent("{}");
    // Turning the default back on clears any picked fields and hides the list.
    fireEvent.click(screen.getByRole("switch", { name: "Total" }));
    fireEvent.click(useDefault);
    expect(screen.getByTestId("config-value")).toHaveTextContent("{}");
    expect(useDefault).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("switch", { name: "Total" })).not.toBeInTheDocument();
  });
  it("keeps focus in the row when a move button turns off at the end of the list", () => {
    render(
      <StudioDialog title="Edit" onClose={vi.fn()}>
        <Fixture
          initial={{ fields: ["healthy", "total"] }}
          fields={[{ key: "fields", label: "Visible fields", type: "array", choices: ["healthy", "total"] }]}
        />
      </StudioDialog>,
    );
    const up = screen.getByRole("button", { name: "Move Total up" });
    const down = screen.getByRole("button", { name: "Move Total down" });
    up.focus();
    pressEnter();
    expect(up).toBeDisabled();
    // Held or pressed again, Enter does not undo the move.
    pressEnter();
    expect(up).toBeDisabled();
    expect(screen.getByRole("group", { name: "Total" })).toHaveFocus();
    down.focus();
    pressEnter();
    expect(down).toBeDisabled();
    pressEnter();
    expect(down).toBeDisabled();
    expect(screen.getByRole("group", { name: "Total" })).toHaveFocus();
  });
  it("opens picked fields with the default switch off", () => {
    render(
      <Fixture
        initial={{ fields: ["total"] }}
        fields={[{ key: "fields", label: "Visible fields", type: "array", choices: ["healthy", "total"] }]}
      />,
    );
    expect(screen.getByRole("switch", { name: "Its usual set" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("switch", { name: "Total" })).toHaveAttribute("aria-checked", "true");
  });
  it("shows a widget's versions as a choice, with the default chosen and nothing written until another is picked", () => {
    const versionField = {
      key: "version",
      label: "Authentik version",
      type: "number",
      valueTypes: ["number"],
      choices: [1, 2],
      defaultChoice: 1,
      choiceLabels: { 1: "Before 2025.8.0", 2: "2025.8.0 or later" },
    };
    const { unmount } = render(<Fixture initial={{}} fields={[versionField]} />);
    const group = screen.getByRole("radiogroup", { name: "Authentik version" });
    expect(screen.getByRole("radio", { name: "Before 2025.8.0" })).toHaveAttribute("aria-checked", "true");
    expect(group.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "2025.8.0 or later" }));
    expect(JSON.parse(screen.getByTestId("config-value").textContent)).toEqual({ version: 2 });
    // Going back to the default leaves the field out again.
    fireEvent.click(screen.getByRole("radio", { name: "Before 2025.8.0" }));
    expect(screen.getByTestId("config-value")).toHaveTextContent("{}");
    unmount();
    // A value the documentation doesn't list stays visible and chosen.
    render(<Fixture initial={{ version: 3 }} fields={[versionField]} />);
    expect(screen.getByRole("radio", { name: "Version 3" })).toHaveAttribute("aria-checked", "true");
  });

  it("offers Date & Time's text size as a list and its format as Time and Date choices", () => {
    const fields = [
      {
        key: "text_size",
        label: "Text size",
        type: "string",
        valueTypes: ["string"],
        choices: ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"],
        defaultChoice: "lg",
        choiceLabels: { xs: "Extra small", lg: "Large", xl: "Extra large" },
      },
      { key: "format", label: "Shows", type: "object", valueTypes: ["object"], editor: "dateTimeFormat" },
    ];
    const { unmount } = render(<Fixture initial={{ format: { timeStyle: "short", hour12: false } }} fields={fields} />);
    const pick = (name, option) => {
      fireEvent.click(screen.getByRole("combobox", { name }));
      fireEvent.click(screen.getByRole("option", { name: option }));
    };
    expect(screen.getByRole("combobox", { name: "Text size" }).textContent).toBe("Large");
    pick("Text size", "Extra large");
    expect(screen.queryByText("timeStyle")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Time" }).textContent).toMatch(/^Short/);
    // With a time shown, no date style means no date.
    expect(screen.getByRole("combobox", { name: "Date" }).textContent).toBe("Off");
    pick("Date", /^Full/);
    expect(JSON.parse(screen.getByTestId("config-value").textContent)).toEqual({
      text_size: "xl",
      format: { timeStyle: "short", hour12: false, dateStyle: "full" },
    });
    pick("Text size", "Large");
    pick("Time", "Off");
    // With no time shown, no date style means numbers.
    pick("Date", /^Numbers/);
    expect(JSON.parse(screen.getByTestId("config-value").textContent)).toEqual({ format: { hour12: false } });
    unmount();
    // Other Intl options keep the name/value editor, so nothing is lost.
    render(<Fixture initial={{ format: { hour: "2-digit", minute: "2-digit" } }} fields={fields} />);
    expect(screen.queryByLabelText("Time")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Shows" })).toBeInTheDocument();
  });

  it("offers an empty list of settings, such as Custom API's mappings, as JSON with an example, not as text", () => {
    const fields = [
      {
        key: "mappings",
        label: "Value mappings",
        type: "array",
        valueTypes: ["array", "object"],
        exampleValue: [{ field: "key", label: "Field 1", format: "text" }, { field: "other" }],
      },
      { key: "tags", label: "Tags", type: "array", valueTypes: ["array"], exampleValue: ["a", "b"] },
    ];
    const onChange = vi.fn();
    render(<Fixture fields={fields} initial={{}} onChange={onChange} />);
    const json = screen.getByRole("textbox", { name: "Value mappings" });
    // Laid out as a filled box shows it, and the empty box fits all of it.
    const example = JSON.stringify([{ field: "key", label: "Field 1", format: "text" }], null, 2);
    expect(json).toHaveAttribute("placeholder", example);
    expect(json).toHaveAttribute("rows", String(example.split("\n").length));
    fireEvent.change(json, { target: { value: '[{"field":"cpu","label":"CPU"}]' } });
    expect(screen.getByTestId("config-value")).toHaveTextContent('{"mappings":[{"field":"cpu","label":"CPU"}]}');
    // A list of plain values keeps the simple list editor.
    expect(screen.getByRole("group", { name: "Tags" })).toBeInTheDocument();
  });

  it("does not replace a valid draft with invalid advanced YAML", () => {
    render(<Fixture initial={{ keep: true }} fields={[]} />);
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: "keep: [" },
    });
    expect(screen.getByRole("radio", { name: "Options" })).toBeDisabled();
    expect(screen.getByTestId("config-value")).toHaveTextContent('{"keep":true}');
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    expect(screen.getByLabelText("Item configuration YAML")).toHaveValue("keep: [");
  });
  it("reports an advanced YAML error by line and column without echoing the source", () => {
    render(<Fixture initial={{ keep: true }} fields={[]} />);
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: "keep: true\nsecret: synthetic-private-marker\nlist: [a, b\n" },
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/^Invalid YAML at line 4, column 1: /);
    expect(alert).not.toHaveTextContent("synthetic-private-marker");
  });
  it("retains cyclic YAML as a local invalid draft without exposing it to adjacent controls", () => {
    const changed = vi.fn();
    render(<Fixture initial={{ keep: true }} fields={[]} onChange={changed} />);
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    const text = "x-extra: &loop\n  self: *loop\n";
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: text },
    });
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByText(/This item contains cyclic values/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Options" })).toBeDisabled();
    expect(screen.getByTestId("config-value")).toHaveTextContent('{"keep":true}');
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    expect(screen.getByLabelText("Item configuration YAML")).toHaveValue(text);
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: "keep: false\n" },
    });
    expect(changed).toHaveBeenCalledWith({ keep: false });
    expect(screen.getByRole("radio", { name: "Options" })).toBeEnabled();
  });
  it.each([".inf", "-.inf", ".nan"])(
    "retains non-finite YAML (%s) without coercing it to null, then recovers after correction",
    (number) => {
      const changed = vi.fn();
      render(<Fixture initial={{ keep: true }} fields={[]} onChange={changed} />);
      fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
      const yaml = screen.getByLabelText("Item configuration YAML");
      const text = `limits:\n  values: [1, ${number}]\n`;
      fireEvent.change(yaml, { target: { value: text } });
      expect(changed).not.toHaveBeenCalled();
      expect(screen.getByText(/This item contains a non-finite number/)).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Options" })).toBeDisabled();
      expect(screen.getByTestId("config-value")).toHaveTextContent('{"keep":true}');
      fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
      expect(yaml).toHaveValue(text);
      fireEvent.change(yaml, {
        target: { value: 'limits:\n  values: [1, 100]\nlabel: ".inf"\n' },
      });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledWith({
        limits: { values: [1, 100] },
        label: ".inf",
      });
      expect(screen.queryByText(/This item contains a non-finite number/)).not.toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Options" })).toBeEnabled();
    },
  );
  it("keeps parser-produced strings that resemble overflowing numbers intact", () => {
    const changed = vi.fn();
    render(<Fixture initial={{}} fields={[]} onChange={changed} />);
    fireEvent.click(screen.getByRole("radio", { name: "YAML" }));
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: 'large: 1e999\nlabel: ".inf"\n' },
    });
    expect(changed).toHaveBeenCalledWith({ large: "1e999", label: ".inf" });
    expect(screen.getByRole("radio", { name: "Options" })).toBeEnabled();
  });
  it("retains a nested JSON overflow in its field until it is corrected instead of propagating a null", () => {
    const changed = vi.fn();
    render(
      <Fixture
        initial={{ limits: { values: [1, 2] } }}
        fields={[{ key: "limits", label: "Limits", type: "object" }]}
        onChange={changed}
      />,
    );
    const limits = screen.getByRole("textbox", { name: "Limits" });
    const overflow = '{"values":[1,1e999]}';
    fireEvent.change(limits, { target: { value: overflow } });
    expect(changed).not.toHaveBeenCalled();
    expect(limits).toHaveValue(overflow);
    expect(limits).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/This item contains a non-finite number/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "YAML" })).toBeDisabled();
    expect(screen.getByTestId("config-value")).toHaveTextContent('{"limits":{"values":[1,2]}}');
    fireEvent.change(limits, { target: { value: '{"values":[1,100]}' } });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith({ limits: { values: [1, 100] } });
    expect(limits).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText(/This item contains a non-finite number/)).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "YAML" })).toBeEnabled();
  });
});

describe("Accessible configuration views and field errors", () => {
  it("exposes the selected view and explains a view disabled by the other view's error", () => {
    render(<Fixture initial={{ title: "Before" }} fields={[]} />);
    const options = screen.getByRole("radio", { name: "Options" });
    const yaml = screen.getByRole("radio", { name: "YAML" });
    expect(options).toHaveAttribute("aria-checked", "true");
    expect(yaml).toHaveAttribute("aria-checked", "false");
    fireEvent.click(yaml);
    expect(options).toHaveAttribute("aria-checked", "false");
    expect(yaml).toHaveAttribute("aria-checked", "true");
    expect(options).not.toHaveAttribute("aria-describedby");
    fireEvent.change(screen.getByLabelText("Item configuration YAML"), {
      target: { value: "title: [" },
    });
    expect(options).toBeDisabled();
    expect(options).toHaveAccessibleDescription(/Invalid YAML at line/);
  });
  it("links an option field's error message to its input", () => {
    render(
      <Fixture
        initial={{ extra: { nested: { a: 1 } } }}
        fields={[
          { key: "url", label: "Service URL", type: "string" },
          { key: "extra", label: "Extra", type: "object" },
        ]}
      />,
    );
    const extra = screen.getByLabelText(/Extra/);
    expect(extra).not.toHaveAttribute("aria-describedby");
    fireEvent.change(extra, { target: { value: "[1]" } });
    expect(extra).toHaveAttribute("aria-invalid", "true");
    expect(extra).toHaveAccessibleDescription("Use a JSON object.");
    const yaml = screen.getByRole("radio", { name: "YAML" });
    expect(yaml).toBeDisabled();
    expect(yaml).toHaveAccessibleDescription("Use a JSON object.");
    fireEvent.change(extra, { target: { value: '{"a":1}' } });
    expect(extra).not.toHaveAttribute("aria-describedby");
    expect(yaml).not.toHaveAttribute("aria-describedby");
  });
});

describe("Studio filler settings (U6)", () => {
  it("edits a note's text on several lines", () => {
    render(
      <Fixture
        initial={{}}
        fields={[{ key: "text", label: "Text", type: "string", valueTypes: ["string"], editor: "multiline" }]}
      />,
    );
    const box = screen.getByRole("textbox", { name: "Text" });
    expect(box.tagName).toBe("TEXTAREA");
    fireEvent.change(box, { target: { value: "Guest Wi-Fi: Garden\nhttps://wiki.example.org" } });
    expect(JSON.parse(screen.getByTestId("config-value").textContent)).toEqual({
      text: "Guest Wi-Fi: Garden\nhttps://wiki.example.org",
    });
  });
});

describe("the values a widget includes", () => {
  const field = { key: "fields", label: "Visible fields", type: "array", choices: ["healthy", "total"] };

  it("draws a focused row's ring inside the row, where the scrolling list can't clip it", () => {
    render(<Fixture initial={{ fields: ["total"] }} fields={[field]} />);
    for (const name of ["Healthy", "Total"])
      expect(screen.getByRole("group", { name }).style.outlineOffset).toBe("-2px");
  });

  it("calls the widget's own list “Values it includes”, whatever the catalog calls the field", () => {
    render(<Fixture initial={{}} fields={[field]} />);
    expect(screen.getByRole("heading", { name: "Values it includes" })).toBeInTheDocument();
    expect(screen.queryByText(/Visible fields/)).toBeNull();
  });
});

describe("testing the connection of a new widget", () => {
  it("sends the type it is being added as, which its settings don't hold yet", async () => {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, message: "It works" }) }));
    vi.stubGlobal("fetch", fetch);
    try {
      render(
        <ConfigForm
          value={{ url: "https://nas.example.org" }}
          onChange={vi.fn()}
          fields={[{ key: "url", label: "Address", type: "string" }]}
          testable="truenas"
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      expect(await screen.findByText("It works")).toBeInTheDocument();
      const [, options] = fetch.mock.calls.find(([path]) => String(path).endsWith("/connection-test"));
      expect(JSON.parse(options.body).widget).toEqual({ url: "https://nas.example.org", type: "truenas" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
