import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { changedElsewhere } from "./changed-elsewhere.mjs";

const sentence = (file) =>
  /`\$\{rest \? `Saved, except[^`]*` : `Not saved\.[^`]*`\} while this page was open\.[^`]*`/.exec(
    readFileSync(new URL(file, import.meta.url), "utf8"),
  )?.[0];

describe("the editor's changed-elsewhere notice", () => {
  it("is the sign-in pages' two sentences word for word", () => {
    expect(sentence("./changed-elsewhere.mjs")).toBeTruthy();
    expect(sentence("./changed-elsewhere.mjs")).toBe(sentence("../../../../server/auth/ui/app.js"));
    expect(changedElsewhere("Logo", false)).toBe(
      "Not saved. Someone else changed “Logo” while this page was open. It now shows their value. Change it again if you still want yours.",
    );
    expect(changedElsewhere("Name", true)).toBe(
      "Saved, except “Name”. Someone else changed it while this page was open. It now shows their value. Change it again if you still want yours.",
    );
  });
});
