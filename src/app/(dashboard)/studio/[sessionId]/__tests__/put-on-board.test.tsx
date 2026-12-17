import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import type { Room } from "livekit-client";

import { Annotate } from "../Annotate";
import { NOT_FETCHED, NOT_READ, type PutOnBoard, photoPicture } from "../board-picture";
import { Wire, person } from "./fake-class";

/**
 * A picture from elsewhere in the room, made ready for a board page: the frame
 * a shared screen is showing, and a photo from the chat. jsdom has no pixels,
 * so each canvas keeps what it was asked to draw and the JPEG made of it.
 */

type Made = { width: number; height: number; type?: string; quality?: unknown; drew: unknown[][] };
/** Every picture made, in order. */
let made: Made[];

beforeEach(() => {
  made = [];
  const drawings = new Map<HTMLCanvasElement, unknown[][]>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const drew: unknown[][] = [];
    drawings.set(this, drew);
    const context = {
      fillStyle: "",
      fillRect: (...args: number[]) => drew.push(["fill", context.fillStyle, ...args]),
      drawImage: (...args: unknown[]) => drew.push(["draw", ...args]),
    };
    return context as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    done: BlobCallback,
    type?: string,
    quality?: unknown,
  ) {
    made.push({ width: this.width, height: this.height, type, quality, drew: drawings.get(this) ?? [] });
    done(new Blob(["jpeg"], { type }));
  });
  // jsdom has none; nothing here is measured.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A share on the stage, laid out as `Classroom.tsx` lays it out, with the tutor's button or none. */
function stage(onPutOnBoard?: PutOnBoard) {
  const room = new Wire().join(person("tutor")) as unknown as Room;
  const view = render(
    <div className="relative">
      <video style={{ objectFit: "contain" }} />
      <Annotate room={room} canAnnotate onPutOnBoard={onPutOnBoard} />
    </div>,
  );
  const video = view.container.querySelector("video")!;
  /** The share's first frame arriving, as the browser announces it. */
  const frame = (width: number, height: number) =>
    act(async () => {
      Object.defineProperties(video, {
        videoWidth: { configurable: true, value: width },
        videoHeight: { configurable: true, value: height },
        readyState: { configurable: true, value: HTMLMediaElement.HAVE_ENOUGH_DATA },
      });
      fireEvent(video, new Event("loadeddata"));
    });
  return { video, frame, ...within(view.container) };
}

describe("a shared screen onto the board", () => {
  it("waits for the first frame, then hands over that frame, at most 1600 px across, as a JPEG", async () => {
    const put = vi.fn<PutOnBoard>();
    const tutor = stage(put);
    const button = tutor.getByRole("button", { name: "Put on the board" });

    // Nothing to put there yet, and the button says so.
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "The shared screen has not shown a picture yet");

    await tutor.frame(3_200, 1_800);
    expect(button).toBeEnabled();
    fireEvent.click(button);

    expect(put).toHaveBeenCalledTimes(1);
    const [picture, what] = put.mock.calls[0]!;
    expect(what).toBe("Shared screen");
    // Drawn at the press, before anything waited: the frame on screen then, not a later one.
    expect(made).toHaveLength(1);
    const blob = await picture;
    expect(blob.type).toBe("image/jpeg");
    expect(made[0]).toMatchObject({ width: 1_600, height: 900, type: "image/jpeg", quality: 0.85 });
    expect(made[0]!.drew).toEqual([
      ["fill", "#fff", 0, 0, 1_600, 900],
      ["draw", tutor.video, 0, 0, 1_600, 900],
    ]);
  });

  it("is not offered without the tutor's hand on it: a student draws on the share, and puts nothing on the board", async () => {
    const student = stage();
    await student.frame(1_280, 720);
    expect(student.getByRole("button", { name: "Draw on this" })).toBeInTheDocument();
    expect(student.queryByRole("button", { name: "Put on the board" })).toBeNull();
  });

  it("goes back to waiting when the share's picture goes", async () => {
    const tutor = stage(vi.fn());
    await tutor.frame(1_280, 720);
    expect(tutor.getByRole("button", { name: "Put on the board" })).toBeEnabled();

    await act(async () => {
      Object.defineProperty(tutor.video, "readyState", { configurable: true, value: HTMLMediaElement.HAVE_NOTHING });
      fireEvent(tutor.video, new Event("emptied"));
    });
    expect(tutor.getByRole("button", { name: "Put on the board" })).toBeDisabled();
  });
});

describe("a photo from the chat onto the board", () => {
  /** The class's photo store, and the photos as the browser decodes them. */
  function photos(answer: { ok: boolean; type?: string } | Error, size = { width: 4_000, height: 3_000 }) {
    const closed = vi.fn();
    const fetched = vi.fn<(src: string, init?: RequestInit) => Promise<Response>>(async () => {
      if (answer instanceof Error) throw answer;
      return { ok: answer.ok, blob: async () => new Blob(["photo"], { type: answer.type ?? "image/heic" }) } as Response;
    });
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async (photo: Blob) => {
        if (photo.type === "image/x-broken") throw new Error("decode");
        return { ...size, close: closed };
      }),
    );
    return { fetched, closed };
  }

  it("fetches it from this site with this person's cookies and draws it 1600 px across as a JPEG", async () => {
    const { fetched, closed } = photos({ ok: true });

    const blob = await photoPicture("/api/media/chat/thread-1/photo.heic");

    expect(fetched).toHaveBeenCalledWith("/api/media/chat/thread-1/photo.heic", { credentials: "same-origin" });
    expect(blob.type).toBe("image/jpeg");
    expect(made).toEqual([expect.objectContaining({ width: 1_600, height: 1_200, type: "image/jpeg", quality: 0.85 })]);
    // The decoded photo is let go of once it is drawn.
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("keeps a photo narrower than that at its own size", async () => {
    photos({ ok: true, type: "image/png" }, { width: 800, height: 600 });
    await photoPicture("/api/media/chat/thread-1/small.png");
    expect(made).toEqual([expect.objectContaining({ width: 800, height: 600 })]);
  });

  it("says why when it cannot be fetched or read, and makes nothing", async () => {
    photos({ ok: false });
    await expect(photoPicture("/api/media/chat/thread-1/gone.jpg")).rejects.toThrow(NOT_FETCHED);
    photos(new TypeError("Failed to fetch"));
    await expect(photoPicture("/api/media/chat/thread-1/offline.jpg")).rejects.toThrow(NOT_FETCHED);
    photos({ ok: true, type: "image/x-broken" });
    await expect(photoPicture("/api/media/chat/thread-1/broken.jpg")).rejects.toThrow(NOT_READ);
    expect(made).toEqual([]);
  });
});
