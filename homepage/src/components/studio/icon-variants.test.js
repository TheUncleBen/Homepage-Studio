import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { builtInIconUrl } from "./icon-source.mjs";
import { LIGHT_VARIANTS } from "./icon-variants.mjs";

describe("built-in logo light versions", () => {
  it("names only light versions that are packaged with the app", () => {
    const names = Object.keys(LIGHT_VARIANTS);
    expect(names.length).toBeGreaterThan(400);
    const missing = names.filter(
      (name) => !existsSync(join(process.cwd(), "public", builtInIconUrl(name, { dark: true }))),
    );
    expect(missing).toEqual([]);
  });
});
