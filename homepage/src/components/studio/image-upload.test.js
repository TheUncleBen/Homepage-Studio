// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { prepareImage } from "./image-upload.mjs";

const file = (type, size, letter = "o") => new File([letter.repeat(size)], "picture", { type });
const bytes = (dataUrl) => atob(dataUrl.split(",")[1]);

function browser({ width, height, encodedSize }) {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width, height })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) =>
    done(new Blob(["w".repeat(encodedSize)], { type })),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("preparing an uploaded image", () => {
  it.each([
    ["background", 2560, 1280],
    ["logo", 512, 256],
  ])("shrinks a %s to its longest side and saves it as WebP", async (kind, width, height) => {
    browser({ width: 5120, height: 2560, encodedSize: 20 });
    const result = await prepareImage(file("image/png", 100), kind);
    expect(result).toMatchObject({ width, height, before: 100, after: 20 });
    expect(result.image).toMatch(/^data:image\/webp;base64,/);
  });

  it("sends an SVG exactly as it is", async () => {
    browser({ width: 5120, height: 2560, encodedSize: 1 });
    const result = await prepareImage(file("image/svg+xml", 100), "logo");
    expect(result.image).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(bytes(result.image)).toBe("o".repeat(100));
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it("keeps the original when WebP is no smaller, unless the picture was shrunk", async () => {
    browser({ width: 400, height: 200, encodedSize: 100 });
    const kept = await prepareImage(file("image/png", 100), "logo");
    expect(kept.image).toMatch(/^data:image\/png;base64,/);
    expect(bytes(kept.image)).toBe("o".repeat(100));
    browser({ width: 1024, height: 200, encodedSize: 150 });
    expect((await prepareImage(file("image/png", 100), "logo")).image).toMatch(/^data:image\/webp;base64,/);
  });
});
