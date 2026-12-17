import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";

import { BOARD_TOPIC, VIEW_TOPIC } from "@/lib/studio/board";

import type { BoardPictures } from "../Board";
import { UPLOAD_FAILED } from "../useBoardFiles";
import { FakeRecord, Wire, advance, canvases, person, picture, pictureFile, sit, stroke } from "./fake-class";

/**
 * Pictures on the board: put down on the tutor's screen, stored once, and
 * fetched by every screen that shows them, from the class's own store and
 * from nowhere else. Then locked to write on, or unlocked to move.
 */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
const actions = vi.hoisted(() => ({ add: vi.fn(async (_page: Record<string, unknown>) => undefined) }));
vi.mock("../pages-actions", () => ({
  addPageAction: actions.add,
  listTemplatesAction: vi.fn(async () => []),
  syllabusSuggestionsAction: vi.fn(async () => []),
}));

const { Board } = await import("../Board");

let wire: Wire;
let record: FakeRecord;
const tutor = (props: Partial<Parameters<typeof Board>[0]> = {}) =>
  sit(wire, person("tutor"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish {...props} />);
const student = () =>
  sit(wire, person("student"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish />);

const FILE = "file-one-1234";
const SRC = `/api/media/studio-board/class-1/${FILE}.png`;

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  record = new FakeRecord();
  actions.add.mockClear();
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

const on = (canvas: { elements: readonly { id: string }[] }, id: string) => canvas.elements.find((element) => element.id === id);

/**
 * Long enough for a picture to go up, be stamped, cross the room and be read
 * on the far side. React paints between those steps on a clock of its own, so
 * a step that starts at the end of one wait finishes in the next.
 */
const travel = async () => {
  await advance(1_000);
  await advance(1_000);
};

describe("putting a picture on the board", () => {
  it("is the tutor's tool alone, and takes nothing but JPEG, PNG or WebP", async () => {
    const t = await tutor();
    const s = await student();
    expect(t.canvas.props.UIOptions?.tools?.image).toBe(true);
    expect(s.canvas.props.UIOptions?.tools?.image).toBe(false);
    expect(s.canvas.props.generateIdForFile).toBeUndefined();

    // Excalidraw takes the picture off the board when this throws, and shows the sentence.
    const idFor = t.canvas.props.generateIdForFile!;
    for (const type of ["image/svg+xml", "image/gif", "image/bmp", "application/pdf", ""]) {
      expect(() => idFor(new File(["x"], "x", { type }))).toThrow("Only JPEG, PNG or WebP pictures can go on the board.");
    }
    for (const type of ["image/jpeg", "image/png", "image/webp"]) expect(idFor(new File(["x"], "x", { type }))).toBeUndefined();
  });

  it("stores it once and stamps where on it, so the class fetches it and the record keeps it", async () => {
    const t = await tutor();
    const s = await student();
    await t.canvas.paste(picture("pic", FILE), pictureFile(FILE));
    await travel();

    expect(record.uploads).toEqual([{ id: FILE, type: "image/png", src: SRC }]);
    expect(on(t.canvas, "pic")).toMatchObject({ status: "saved", customData: { src: SRC }, version: 2 });
    expect(on(s.canvas, "pic")).toMatchObject({ customData: { src: SRC }, version: 2 });
    expect(record.media).toEqual([SRC]);
    expect(Object.keys(s.canvas.files)).toEqual([FILE]);
    // What crossed the room was the address, never the picture.
    const sent = JSON.stringify(wire.from("tutor-1", BOARD_TOPIC).map(({ body }) => body));
    expect(sent).not.toContain("base64");

    await t.canvas.draw(stroke("s1"));
    await advance(1_000);
    expect(record.uploads).toHaveLength(1);
    expect(on(t.canvas, "pic")!).toMatchObject({ version: 2 });
    expect(record.media).toHaveLength(1);

    await advance(31_000);
    expect(record.saves.at(-1)!.elements.find((element) => element.id === "pic")).toMatchObject({ customData: { src: SRC } });
  });

  it("stores one brought from another class again for this one, so this class's students can fetch it", async () => {
    const t = await tutor();
    const s = await student();
    const OLD = `/api/media/studio-board/class-0/${FILE}.png`;
    await t.canvas.paste(picture("pic", FILE, { status: "saved", customData: { src: OLD } }), pictureFile(FILE));
    await travel();

    expect(record.uploads).toEqual([{ id: FILE, type: "image/png", src: SRC }]);
    expect(on(t.canvas, "pic")).toMatchObject({ customData: { src: SRC } });
    expect(on(s.canvas, "pic")).toMatchObject({ customData: { src: SRC } });
    // The fake store answers any address; the refusal of the old one is use-board-files.test's.
    expect(Object.keys(s.canvas.files)).toEqual([FILE]);
  });

  it("says when it did not upload, and Try again sends it at once", async () => {
    const t = await tutor();
    record.refuseUpload = [500];
    await t.canvas.paste(picture("pic", FILE), pictureFile(FILE));
    await advance(1_000);
    expect(t.getByText(UPLOAD_FAILED)).toBeInTheDocument();
    expect(on(t.canvas, "pic")).not.toHaveProperty("customData");

    fireEvent.click(t.getByRole("button", { name: "Try again" }));
    await advance(1_000);
    expect(record.uploads).toHaveLength(1);
    expect(on(t.canvas, "pic")).toMatchObject({ customData: { src: SRC } });
    expect(t.queryByText(UPLOAD_FAILED)).toBeNull();
  });
});

describe("a picture on somebody else's screen", () => {
  it("is fetched once, for the page they have open, and never from anywhere but the class's store", async () => {
    await tutor();
    const s = await student();
    const A = "/api/media/studio-board/class-1/file-a-123456.png";
    const C = "/api/media/studio-board/class-1/file-c-123456.png";
    const frame = (version: number) => ({
      page: "page-1",
      elements: [
        picture("a", "file-a-123456", { version, status: "saved", customData: { src: A } }),
        picture("b", "file-b-123456", { version, status: "saved", customData: { src: "https://evil.example/b.png" } }),
      ],
    });
    await wire.deliver("student-1", BOARD_TOPIC, frame(2), "tutor-1");
    await advance(1_000);
    expect(record.media).toEqual([A]);
    expect(on(s.canvas, "b")).toMatchObject({ customData: {} });

    // Moved: still the one fetch.
    await wire.deliver("student-1", BOARD_TOPIC, frame(3), "tutor-1");
    await advance(1_000);
    expect(record.media).toEqual([A]);

    // On a page they have not opened: not yet.
    await wire.deliver("student-1", BOARD_TOPIC, { page: "page-9", elements: [picture("c", "file-c-123456", { customData: { src: C } })] }, "tutor-1");
    await advance(1_000);
    expect(record.media).toEqual([A]);
  });
});

describe("Lock pictures and Unlock pictures", () => {
  it("change every picture on the page at once, as one Undo, on the class's screens too", async () => {
    const t = await tutor();
    const s = await student();
    expect(t.queryByRole("button", { name: /pictures/ })).toBeNull();
    await t.canvas.paste(picture("pic", FILE), pictureFile(FILE));
    await advance(1_000);

    const scenes = vi.spyOn(t.canvas.api, "updateScene");
    fireEvent.click(t.getByRole("button", { name: "Lock pictures" }));
    await advance(100);
    expect(scenes).toHaveBeenCalledWith(expect.objectContaining({ captureUpdate: "IMMEDIATELY" }));
    expect(on(t.canvas, "pic")).toMatchObject({ locked: true, version: 3 });
    expect(on(s.canvas, "pic")).toMatchObject({ locked: true, version: 3 });

    fireEvent.click(t.getByRole("button", { name: "Unlock pictures" }));
    await advance(100);
    expect(on(s.canvas, "pic")).toMatchObject({ locked: false, version: 4 });
    expect(s.queryByRole("button", { name: /pictures/ })).toBeNull();
  });
});

describe("Space below", () => {
  it("takes the tutor's screen under everything on the page, and the class with it", async () => {
    const t = await tutor();
    const s = await student();
    expect(t.queryByRole("button", { name: "Space below" })).toBeNull();
    await t.canvas.draw(stroke("question", 1, { y: 400, height: 100 }));
    await advance(100);

    fireEvent.click(t.getByRole("button", { name: "Space below" }));
    await advance(1_000);
    // The question's last line a quarter of the way down a 600-pixel screen.
    expect(t.canvas.state.scrollY).toBe(150 - 500);
    expect(wire.from("tutor-1", VIEW_TOPIC).at(-1)!.body.view).toMatchObject({ page: "page-1", y: 350 });
    expect(s.queryByRole("button", { name: "Space below" })).toBeNull();
  });
});

describe("Excalidraw's Library", () => {
  /** What the box's `[…]:hidden!` classes hide, read as Tailwind writes them: `&` is the box, `_` a space. */
  const hidden = (box: HTMLElement) =>
    new Set(
      [...box.classList].flatMap((name) => {
        const rule = /^\[(.+)\]:hidden!$/.exec(name)?.[1];
        return rule ? [...box.querySelectorAll(rule.replaceAll("_", " ").replace("&", ":scope"))] : [];
      }),
    );

  /**
   * Excalidraw 0.18.1's own markup: its sidebar trigger, the default sidebar
   * with every tab's panel in it (Radix hides the ones not showing) and the
   * "Add to library" action.
   */
  const sidebar = (showing: "search" | "library") => `
    <label><button class="default-sidebar-trigger">Library</button></label>
    <div class="default-sidebar">
      <button role="tab" id="radix-1-trigger-search">Search</button>
      <button role="tab" id="radix-1-trigger-library">Library</button>
      <div role="tabpanel" data-testid="library" data-state="${showing === "library" ? "active" : "inactive"}"></div>
      <div role="tabpanel" data-testid="search" data-state="${showing === "search" ? "active" : "inactive"}"></div>
    </div>
    <button data-testid="addToLibrary">Add to library</button>`;

  it("is kept out of the lesson on every screen: its button, its sidebar and tab, and Add to library", async () => {
    const t = await tutor();
    const s = await student();
    for (const screen of [t, s]) {
      const box = screen.container.querySelector<HTMLElement>(".excalidraw")!.parentElement!;
      const shown = document.createElement("div");
      box.append(shown);
      shown.innerHTML = sidebar("library");
      const gone = hidden(box);
      for (const selector of ["label", ".default-sidebar", "#radix-1-trigger-library", "[data-testid=addToLibrary]"]) {
        expect(gone.has(shown.querySelector(selector)!), selector).toBe(true);
      }
      shown.remove();
    }
  });

  it("leaves Find on canvas, which opens the same sidebar on its search tab", async () => {
    const t = await tutor();
    const s = await student();
    for (const screen of [t, s]) {
      const box = screen.container.querySelector<HTMLElement>(".excalidraw")!.parentElement!;
      const shown = document.createElement("div");
      box.append(shown);
      shown.innerHTML = sidebar("search");
      const gone = hidden(box);
      expect(gone.has(shown.querySelector(".default-sidebar")!)).toBe(false);
      expect(gone.has(shown.querySelector("#radix-1-trigger-search")!)).toBe(false);
      expect(gone.has(shown.querySelector("#radix-1-trigger-library")!)).toBe(true);
      shown.remove();
    }
  });
});

describe("a picture from outside the board (Snapshot to board)", () => {
  const snapshot = () => new Blob([new Uint8Array([255, 216, 255])], { type: "image/jpeg" });

  beforeEach(() => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1600, height: 900, close: () => undefined }));
  });

  it("goes on a new locked page after the open one, across the screen, and the class turns to it", async () => {
    const pictures = { current: null as BoardPictures | null };
    const t = await tutor({ picturesRef: pictures });
    const s = await student();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(100);

    const done = pictures.current!.addPicturePage(snapshot(), "Screen 10:42");
    await advance(3_000);
    await done;

    for (const screen of [t, s]) {
      expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual([
        "Page 1, untagged",
        "Page 2, Screen 10:42, untagged",
        "Page 3, untagged",
      ]);
      expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName("Page 2, Screen 10:42, untagged");
      expect(screen.canvas.elements).toEqual([
        expect.objectContaining({
          type: "image",
          locked: true,
          x: 0,
          y: 0,
          width: 1000,
          height: 563,
          customData: { src: record.uploads[0]!.src },
        }),
      ]);
    }
    // Read across the screen, less a margin.
    expect(t.canvas.state.zoom.value).toBeCloseTo(0.968);
    // The tutor's screen holds the picture it sent; the student's fetched it.
    expect(record.media).toEqual([record.uploads[0]!.src]);
    expect(actions.add).toHaveBeenLastCalledWith(expect.objectContaining({ seq: 1.5, name: "Screen 10:42" }));
    // Kept, so a reload has it.
    const added = s.canvas.elements[0]!;
    expect(record.saves.find((save) => save.elements.some((element) => element.id === added.id))).toBeDefined();
  });

  it("is refused with a sentence, and nothing added, when the class's board has no room for pictures", async () => {
    const pictures = { current: null as BoardPictures | null };
    const t = await tutor({ picturesRef: pictures });
    record.refuseUpload = [429];
    const done = pictures.current!.addPicturePage(snapshot(), "Screen 10:42").catch((error: Error) => error.message);
    await advance(1_000);
    expect(await done).toBe("The picture was not added: the class's board holds as many pictures as it can.");
    expect(t.getAllByRole("tab")).toHaveLength(1);
    expect(actions.add).not.toHaveBeenCalled();
  });

  it("is not offered by a student's board", async () => {
    const pictures = { current: null as BoardPictures | null };
    await sit(wire, person("student"), (room) => (
      <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish picturesRef={pictures} />
    ));
    expect(pictures.current).toBeNull();
  });
});
