import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { expect, it } from "vitest";

it("lets test files import after their mocks, and keeps import order everywhere else", async () => {
  const eslint = new ESLint({ cwd: fileURLToPath(new URL("../..", import.meta.url)) });
  const severity = async (file) => {
    const [level] = [(await eslint.calculateConfigForFile(file)).rules["import/order"]].flat();
    return level;
  };

  expect(await severity("src/components/example.test.jsx")).toBe(0);
  expect(await severity("src/utils/example.spec.js")).toBe(0);
  expect(await severity("src/components/example.jsx")).toBe(2);
}, 30_000);
