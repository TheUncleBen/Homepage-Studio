import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const file = fileURLToPath(new URL("./globals.css", import.meta.url));

describe("globals.css", () => {
  it("has every blur a dashboard can name in its settings, without a source file that spells it out", async () => {
    const { build } = await compile(readFileSync(file, "utf8"), {
      base: dirname(file),
      loadStylesheet: async () => {
        const path = require.resolve("tailwindcss/index.css");
        return { path, base: dirname(path), content: readFileSync(path, "utf8") };
      },
      loadModule: async (id, base) => {
        const path = resolve(base, id);
        return { path, base: dirname(path), module: require(path) };
      },
    });
    const css = build([]);
    for (const size of ["", "-xs", "-sm", "-md", "-lg", "-xl", "-2xl", "-3xl"])
      expect(css).toContain(`.backdrop-blur${size} {`);
  });
});
