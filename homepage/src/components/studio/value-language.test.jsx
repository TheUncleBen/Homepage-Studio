// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ValueSlotContext } from "./card-look";

import Block from "components/services/widget/block";
import { SettingsContext } from "utils/contexts/settings";

vi.mock("next-i18next/pages", () => ({ useTranslation: () => ({ i18n: { language: "de" }, t: (key) => key }) }));

it("shortens a card's value in the dashboard's language", () => {
  render(
    <SettingsContext.Provider value={{ settings: {} }}>
      <ValueSlotContext.Provider value={{ slot: "row", format: "short" }}>
        <Block label="Total" value="12.345" />
      </ValueSlotContext.Provider>
    </SettingsContext.Provider>,
  );
  expect(screen.getByText("12,3k")).toBeInTheDocument();
});
