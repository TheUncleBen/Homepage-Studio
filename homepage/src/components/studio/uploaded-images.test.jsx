// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import StudioDialog from "./dialog";
import { EditorDraftContext } from "./draft-guard";
import { ImagesEditor, UploadedImages } from "./uploaded-images";

const ours = { id: "a".repeat(24), kind: "logo", name: "ours.svg", type: "image/svg+xml", size: 10 };
const mine = { id: "b".repeat(24), kind: "logo", name: "mine.svg", type: "image/svg+xml", size: 10 };

function mount({ authEnabled = true } = {}) {
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, options) => {
      const body = options?.body ? JSON.parse(options.body) : undefined;
      calls.push({ path: String(path), body });
      let value;
      if (String(path).endsWith("/studio/api/access"))
        value = authEnabled
          ? { authEnabled: true, level: "arrange", user: { username: "sam" } }
          : { authEnabled: false };
      else if (String(path).endsWith("/studio/api/my-images/use")) value = { image: { ...mine } };
      else if (String(path).endsWith("/studio/api/my-images") && body)
        value = { image: { ...mine, id: "c".repeat(24) } };
      else if (String(path).endsWith("/studio/api/my-images")) value = { images: [mine] };
      else if (String(path).endsWith("/studio/api/images") && body) value = { image: { ...ours, id: "d".repeat(24) } };
      else value = { images: [ours] };
      return { ok: true, status: 200, json: async () => value };
    }),
  );
  const onPick = vi.fn();
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <UploadedImages kind="logo" value={null} onPick={onPick} />
    </SWRConfig>,
  );
  return { calls, onPick };
}
afterEach(() => vi.unstubAllGlobals());

const dropFocus = () => {
  const other = document.body.appendChild(document.createElement("input"));
  other.focus();
  other.remove();
  expect(document.activeElement).toBe(document.body);
};
const svgFile = () => new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], "new.svg", { type: "image/svg+xml" });

describe("uploads in two places", () => {
  it("shows this dashboard's and your own, and copies yours in when used", async () => {
    const { calls, onPick } = mount();
    const yours = await screen.findByRole("radiogroup", { name: "Your logos" });
    expect(screen.getByRole("radiogroup", { name: "Uploaded logos" })).toBeTruthy();
    fireEvent.click(within(yours).getByRole("radio", { name: "mine.svg" }));
    await waitFor(() => expect(onPick).toHaveBeenCalledWith(mine.id));
    expect(calls.find((call) => call.path.endsWith("/my-images/use")).body).toEqual({ id: mine.id });
  });

  it("asks who can reuse a new upload and saves it to your account", async () => {
    const { calls, onPick } = mount();
    await screen.findByRole("radiogroup", { name: "Your logos" });
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [svgFile()] } });
    const place = await screen.findByRole("group", { name: "Who can reuse it?" });
    fireEvent.click(within(place).getByRole("radio", { name: "Just me" }));
    expect(screen.getByText(/Only you see it in the library/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save and use" }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    const saved = calls.find((call) => call.path.endsWith("/studio/api/my-images") && call.body);
    expect(saved.body).toMatchObject({ kind: "logo", name: "new.svg" });
    expect(calls.some((call) => call.path.endsWith("/my-images/use"))).toBe(true);
  });

  it("without sign-in there is one place, so an upload is saved straight away", async () => {
    const { calls, onPick } = mount({ authEnabled: false });
    await screen.findByRole("radiogroup", { name: "Uploaded logos" });
    expect(screen.queryByRole("region", { name: "Just me" })).toBeNull();
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [svgFile()] } });
    await waitFor(() => expect(onPick).toHaveBeenCalledWith("d".repeat(24)));
    expect(screen.queryByRole("group", { name: "Who can reuse it?" })).toBeNull();
    expect(calls.some((call) => call.path.includes("my-images"))).toBe(false);
  });

  it("gives focus back once a slow upload or save is done", async () => {
    const { onPick } = mount();
    await screen.findByRole("radiogroup", { name: "Your logos" });
    const upload = screen.getByRole("button", { name: "Upload" });
    upload.focus();
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [svgFile()] } });
    dropFocus();
    const place = await screen.findByRole("group", { name: "Who can reuse it?" });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(place).getByRole("radio", { name: "This dashboard" })),
    );
    const save = screen.getByRole("button", { name: "Save and use" });
    save.focus();
    fireEvent.click(save);
    dropFocus();
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(upload));
  });

  it("without sign-in, a slow upload gives focus back to Upload", async () => {
    const { onPick } = mount({ authEnabled: false });
    await screen.findByRole("radiogroup", { name: "Uploaded logos" });
    const upload = screen.getByRole("button", { name: "Upload" });
    upload.focus();
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [svgFile()] } });
    dropFocus();
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(upload));
  });

  it("keeps focus in the dialog after Cancel and Keep it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path) => {
        const where = String(path);
        if (where.endsWith("/images/delete"))
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: "In use.", code: "IMAGE_IN_USE", details: { usedIn: [{ name: "Router" }] } }),
          };
        const value = where.endsWith("/access")
          ? { authEnabled: true, level: "arrange", user: { username: "sam" } }
          : { images: where.endsWith("/my-images") ? [mine] : [ours] };
        return { ok: true, status: 200, json: async () => value };
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <StudioDialog title="Images" onClose={vi.fn()}>
          <UploadedImages kind="logo" value={null} onPick={vi.fn()} />
        </StudioDialog>
      </SWRConfig>,
    );
    await screen.findByRole("radiogroup", { name: "Your logos" });
    const press = (name) => {
      const button = screen.getByRole("button", { name });
      button.focus();
      fireEvent.click(button);
    };
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [svgFile()] } });
    await screen.findByRole("group", { name: "Who can reuse it?" });
    press("Cancel");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Upload" })));
    press("Remove ours.svg");
    await screen.findByRole("button", { name: "Keep it" });
    press("Keep it");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Upload" })));
  });

  it("asks before it removes one of your own", async () => {
    const { calls } = mount();
    await screen.findByRole("radiogroup", { name: "Your logos" });
    const removed = () => calls.filter((call) => call.path.endsWith("/my-images/delete"));
    fireEvent.click(screen.getByRole("button", { name: `Remove ${mine.name}` }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      `Remove ${mine.name}?It is removed from your account. Dashboards that use it keep their own copy.`,
    );
    expect(removed()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Remove ${mine.name}` }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removed().map((call) => call.body)).toEqual([{ id: mine.id }]));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("clears a failed list's error once the list loads", async () => {
    let fail = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, options) => {
        const where = String(path);
        if (where.endsWith("/studio/api/access")) return { ok: true, status: 200, json: async () => ({}) };
        if (options?.body) {
          fail = false;
          return { ok: true, status: 200, json: async () => ({ image: ours }) };
        }
        return fail
          ? { ok: false, status: 503, json: async () => ({ error: "The dashboard is busy." }) }
          : { ok: true, status: 200, json: async () => ({ images: [ours] }) };
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <UploadedImages kind="logo" value={null} onPick={vi.fn()} />
      </SWRConfig>,
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [svgFile()] } });
    await screen.findByRole("radiogroup", { name: "Uploaded logos" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("manages both libraries from dashboard settings without choosing anything", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path) => {
        const where = String(path);
        const value = where.endsWith("/studio/api/access")
          ? { authEnabled: false }
          : { images: [ours, { ...ours, id: "e".repeat(24), kind: "background", name: "sky.webp" }] };
        return { ok: true, status: 200, json: async () => value };
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ImagesEditor onClose={() => {}} />
      </SWRConfig>,
    );
    const logos = await screen.findByRole("list", { name: "Uploaded logos" });
    expect(within(logos).getByText("ours.svg")).toBeTruthy();
    expect(within(await screen.findByRole("list", { name: "Uploaded" })).getByText("sky.webp")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove ours.svg" })).toBeTruthy();
  });
});

describe("closing Images", () => {
  it("reports a picture that waits to be saved, so the dialog asks before it closes", async () => {
    mount();
    cleanup();
    const report = vi.fn();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <EditorDraftContext.Provider value={report}>
          <ImagesEditor onClose={vi.fn()} />
        </EditorDraftContext.Provider>
      </SWRConfig>,
    );
    await screen.findByRole("list", { name: "Your logos" });
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [svgFile()] } });
    const place = await screen.findByRole("group", { name: "Who can reuse it?" });
    expect(report).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.click(within(place).getByRole("button", { name: "Cancel" }));
    expect(report).toHaveBeenLastCalledWith({ dirty: false, pending: false });
  });
});
