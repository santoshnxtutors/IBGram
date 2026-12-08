import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

/**
 * The media library's uploader (gap 77): chosen images wait until each has
 * alt text — the upload route refuses one without — while a PDF-only drop
 * still goes straight up.
 */

const h = vi.hoisted(() => ({ refresh: vi.fn(), fetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("../actions", () => ({ deleteOrphanAssetAction: vi.fn(), saveAltTextAction: vi.fn() }));

const { MediaUploader } = await import("../MediaControls");

beforeEach(() => {
  vi.clearAllMocks();
  h.fetch.mockImplementation(async () => Response.json({ asset: { sizeBytes: 10 }, optimisedFrom: null }));
  vi.stubGlobal("fetch", h.fetch);
});
afterEach(() => vi.unstubAllGlobals());

function choose(...files: File[]) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files } });
}

const photo = new File(["png"], "classroom.png", { type: "image/png" });
const pdf = new File(["%PDF"], "syllabus.pdf", { type: "application/pdf" });

describe("MediaUploader", () => {
  it("holds images until each has alt text, then sends it with the file", async () => {
    render(<MediaUploader folder="blog" />);
    choose(photo, pdf);

    const submit = screen.getByRole("button", { name: "Upload 2 files" });
    expect(submit).toHaveProperty("disabled", true);
    expect(h.fetch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Alt text for classroom.png"), {
      target: { value: "  Students at a whiteboard  " },
    });
    expect(submit).toHaveProperty("disabled", false);
    await act(async () => {
      fireEvent.click(submit);
    });

    const sent = h.fetch.mock.calls.map(([, init]) => (init as RequestInit).body as FormData);
    expect(sent.map((body) => [(body.get("file") as File).name, body.get("altText"), body.get("folder")])).toEqual([
      ["classroom.png", "Students at a whiteboard", "blog"],
      ["syllabus.pdf", "", "blog"],
    ]);
    expect(h.refresh).toHaveBeenCalled();
  });

  it("uploads a PDF-only choice straight away", async () => {
    render(<MediaUploader folder="general" />);
    await act(async () => {
      choose(pdf);
    });

    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /^Upload \d/ })).toBeNull();
  });

  it("says by name which file was re-encoded", async () => {
    h.fetch.mockImplementation(async () =>
      Response.json({ asset: { sizeBytes: 200 * 1024 }, optimisedFrom: { bytes: 3 * 1024 * 1024 } }),
    );
    render(<MediaUploader folder="general" />);
    choose(photo);
    fireEvent.change(screen.getByLabelText("Alt text for classroom.png"), { target: { value: "A classroom" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Upload 1 file" }));
    });

    expect(screen.getByText("classroom.png was over budget, so it was stored as WebP: 3.00 MB → 200.0 KB.")).toBeTruthy();
  });
});
