import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, within } from "@testing-library/react";

import { BOARD_TOPIC, type BoardElement } from "@/lib/studio/board";

import { LOCKED } from "../pdf-pages";
import { FakeRecord, Wire, advance, canvases, person, sit } from "./fake-class";

/**
 * A PDF onto the board, to write on: each page a board page of its own, after
 * the one the tutor is on, or every page down one long page. Drawing a PDF is
 * pdf.js's (`pdf-pages.test.ts`); here it hands over pages of a set size.
 */

vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw);
const actions = vi.hoisted(() => ({ add: vi.fn(async (_page: Record<string, unknown>) => undefined) }));
vi.mock("../pages-actions", () => ({
  addPageAction: actions.add,
  listTemplatesAction: vi.fn(async () => []),
  syllabusSuggestionsAction: vi.fn(async () => []),
}));

type Drawn = { index: number; count: number; blob: Blob; width: number; height: number };
const pdf = vi.hoisted(() => ({
  pages: 3,
  /** Before each page is drawn: a test holds one back here. */
  before: async (_index: number) => undefined as void,
  count: null as null | (() => Promise<number>),
}));
vi.mock("../pdf-pages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pdf-pages")>()),
  countPdfPages: async () => (pdf.count ? pdf.count() : pdf.pages),
  renderPdfPages: async (
    _file: Blob,
    { maxPages = 40, signal, onPage }: { maxPages?: number; signal?: AbortSignal; onPage: (page: Drawn) => Promise<void> },
  ) => {
    const count = Math.min(pdf.pages, maxPages);
    for (let index = 0; index < count; index += 1) {
      signal?.throwIfAborted();
      await pdf.before(index);
      await onPage({ index, count, blob: new Blob([new Uint8Array([255, 216, 255])], { type: "image/jpeg" }), width: 1600, height: 2263 });
    }
    return { count, skipped: pdf.pages - count };
  },
}));

const { Board } = await import("../Board");

let wire: Wire;
let record: FakeRecord;
/** When each page of the board went to the server, by page. */
let posted: { page: string; at: number }[];

const tutor = () => sit(wire, person("tutor"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw canPublish />);
const student = () =>
  sit(wire, person("student"), (room) => <Board room={room} roomId="room-1" sessionId="class-1" canDraw={false} canPublish />);

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
  record = new FakeRecord();
  posted = [];
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const page = new URL(url, "http://localhost").searchParams.get("page");
    if (init?.method === "POST" && page) posted.push({ page, at: Date.now() });
    return answer(url, init);
  });
  actions.add.mockClear();
  Object.assign(pdf, { pages: 3, before: async () => undefined, count: null });
});

afterEach(() => {
  cleanup();
  expect(wire.refused).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  canvases.length = 0;
});

type Screen = Awaited<ReturnType<typeof tutor>>;

/** Pick the file, and wait for the question. */
async function pick(t: Screen, name = "Paper 2.pdf") {
  fireEvent.change(t.getByLabelText("Choose a PDF"), { target: { files: [new File(["%PDF-1.7"], name, { type: "application/pdf" })] } });
  await advance(0);
  return within(t.getByRole("dialog", { name: "Put a PDF on the board" }));
}

const tabs = (screen: Screen) => screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"));
const images = (canvas: { elements: readonly BoardElement[] }) => canvas.elements.filter((element) => element.type === "image");

describe("Import a PDF, a board page for each of its pages", () => {
  it("goes in after the open page, in order, named, each page a locked picture, and the class turns to the first", async () => {
    const t = await tutor();
    const s = await student();
    fireEvent.click(t.getByTitle("Add a blank page"));
    await advance(100);
    fireEvent.click(t.getByRole("tab", { name: "Page 1, untagged" }));
    await advance(100);
    actions.add.mockClear();

    const dialog = await pick(t);
    expect(dialog.getByText("Paper 2.pdf")).toBeInTheDocument();
    expect(dialog.getByText("3 pages")).toBeInTheDocument();
    expect(dialog.getByRole("radio", { name: "Each page on its own board page" })).toBeChecked();
    fireEvent.click(dialog.getByRole("button", { name: "Import" }));
    await advance(5_000);

    expect(t.getByRole("dialog")).toHaveTextContent("Added 3 pages from Paper 2.pdf.");
    const names = ["Page 1, untagged", "Page 2, Paper 2 · 1, untagged", "Page 3, Paper 2 · 2, untagged", "Page 4, Paper 2 · 3, untagged", "Page 5, untagged"];
    expect(tabs(t)).toEqual(names);
    expect(tabs(s)).toEqual(names);
    for (const screen of [t, s]) expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName(names[1]);

    // Uploaded one after another, each its own page's picture, locked at the page's top left.
    expect(record.uploads.map(({ type }) => type)).toEqual(["image/jpeg", "image/jpeg", "image/jpeg"]);
    const [first] = images(s.canvas);
    expect(images(t.canvas)).toEqual([first]);
    expect(first).toMatchObject({ locked: true, x: 0, y: 0, width: 1000, height: 1414, customData: { src: record.uploads[0]!.src } });
    expect(t.canvas.state.zoom.value).toBeCloseTo(0.968);

    // Each page reached the class with its picture before the rail named it, so none opened empty.
    const sent = wire.sent.filter(({ from }) => from === "tutor-1");
    const pageIds = actions.add.mock.calls.map(([call]) => call.pageId as string);
    for (const [index, id] of pageIds.entries()) {
      const strokes = sent.findIndex(({ topic, body }) => topic === BOARD_TOPIC && body.page === id && body.elements?.length === 1);
      const named = sent.findIndex(({ topic, body }) => topic === "pages" && body.pages?.some((page: { id: string }) => page.id === id));
      expect(strokes).toBeGreaterThan(-1);
      expect(strokes).toBeLessThan(named);
      expect(sent[strokes]!.body.elements[0]).toMatchObject({ customData: { src: record.uploads[index]!.src }, locked: true });
    }
    expect(actions.add.mock.calls.map(([call]) => [call.seq, call.name])).toEqual([
      [1.25, "Paper 2 · 1"],
      [1.5, "Paper 2 · 2"],
      [1.75, "Paper 2 · 3"],
    ]);

    // Turning on, the next page is the PDF's next page.
    fireEvent.click(t.getByTitle("Next page ( ] )"));
    await advance(100);
    expect(images(s.canvas)[0]).toMatchObject({ customData: { src: record.uploads[1]!.src } });

    // Each kept in a row of its own, a second apart: the server takes one new row a second.
    const kept = posted.filter(({ page }) => pageIds.includes(page)).slice(0, 3);
    expect(kept.map(({ page }) => page)).toEqual(pageIds);
    expect(kept[1]!.at - kept[0]!.at).toBeGreaterThanOrEqual(1_000);
    expect(kept[2]!.at - kept[1]!.at).toBeGreaterThanOrEqual(1_000);
  });

  it("says how far it has got, and Cancel stops it with nothing added", async () => {
    const t = await tutor();
    let release = () => {};
    pdf.before = async (index) => {
      if (index === 1) await new Promise<void>((resolve) => (release = resolve));
    };
    const dialog = await pick(t);
    fireEvent.click(dialog.getByRole("button", { name: "Import" }));
    await advance(1_000);
    expect(t.getByRole("dialog")).toHaveTextContent("Adding page 1 of 3…");

    fireEvent.click(within(t.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await advance(0);
    expect(t.getByRole("dialog")).toHaveTextContent("Stopping…");
    release();
    await advance(1_000);
    expect(t.getByRole("dialog")).toHaveTextContent("Import stopped. Nothing was added.");
    expect(tabs(t)).toEqual(["Page 1, untagged"]);
    expect(actions.add).not.toHaveBeenCalled();
  });

  it("adds nothing when a page does not upload, and says so", async () => {
    const t = await tutor();
    record.refuseUpload = [0, 500];
    const dialog = await pick(t);
    fireEvent.click(dialog.getByRole("button", { name: "Import" }));
    await advance(5_000);
    expect(t.getByRole("alert")).toHaveTextContent(
      "The PDF was not added: a page did not upload. Check the connection, then try again.",
    );
    expect(tabs(t)).toEqual(["Page 1, untagged"]);
  });

  it("says a PDF with a password is locked, before anything is drawn", async () => {
    const t = await tutor();
    pdf.count = async () => {
      throw new Error(LOCKED);
    };
    await pick(t, "Locked.pdf");
    expect(t.getByRole("alert")).toHaveTextContent("This PDF is locked with a password.");
    fireEvent.click(t.getByRole("button", { name: "Close" }));
    expect(t.queryByRole("dialog")).toBeNull();
  });

  it("is the tutor's alone", async () => {
    await tutor();
    const s = await student();
    expect(s.queryByRole("button", { name: "PDF" })).toBeNull();
    expect(s.queryByLabelText("Choose a PDF")).toBeNull();
  });
});

describe("Import a PDF, all pages on one long page", () => {
  it("puts every page down one board page, top to bottom", async () => {
    const t = await tutor();
    const dialog = await pick(t);
    fireEvent.click(dialog.getByRole("radio", { name: "All pages on one long page" }));
    fireEvent.click(dialog.getByRole("button", { name: "Import" }));
    await advance(5_000);

    expect(t.getByRole("dialog")).toHaveTextContent("Added all 3 pages of Paper 2.pdf to one long page.");
    expect(tabs(t)).toEqual(["Page 1, untagged", "Page 2, Paper 2, untagged"]);
    expect(images(t.canvas).map(({ y, locked }) => [y, locked])).toEqual([
      [0, true],
      [1454, true],
      [2908, true],
    ]);
  });

  it("brings forty pages at most, and says how many were left out", async () => {
    const t = await tutor();
    pdf.pages = 43;
    const dialog = await pick(t, "Big.pdf");
    expect(dialog.getByText("43 pages")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("radio", { name: "All pages on one long page" }));
    fireEvent.click(dialog.getByRole("button", { name: "Import" }));
    await advance(20_000);

    expect(t.getByRole("dialog")).toHaveTextContent(
      "Added all 40 pages of Big.pdf to one long page. The last 3 pages were left out: one PDF brings at most 40 pages.",
    );
    expect(images(t.canvas)).toHaveLength(40);
  });
});

describe("a reload", () => {
  it("has an imported page back with its name", async () => {
    record.pages = [
      { pageId: "page-1", tag: { subject: "", reference: "" } },
      { pageId: "pdf-1", tag: { subject: "", reference: "" }, name: "Paper 2 · 1" },
    ];
    const t = await tutor();
    await advance(3_000);
    expect(tabs(t)).toEqual(["Page 1, untagged", "Page 2, Paper 2 · 1, untagged"]);
  });

  it("puts pages back at their places, so a page added after one lands in the same place on the rail and in the record", async () => {
    const untagged = { subject: "", reference: "" };
    record.pages = [
      { pageId: "page-1", tag: untagged, seq: 1 },
      { pageId: "pdf-1", tag: untagged, name: "Paper 2 · 1", seq: 1 + 1 / 3 },
      { pageId: "pdf-2", tag: untagged, name: "Paper 2 · 2", seq: 1 + 2 / 3 },
      { pageId: "page-2", tag: untagged, seq: 2 },
    ];
    sessionStorage.setItem("ibgram.studio.page.room-1", "pdf-1");
    const t = await tutor();
    await advance(3_000);
    pdf.pages = 1;
    const dialog = await pick(t, "Sheet.pdf");
    fireEvent.click(dialog.getByRole("button", { name: "Import" }));
    await advance(5_000);

    expect(tabs(t)).toEqual([
      "Page 1, untagged",
      "Page 2, Paper 2 · 1, untagged",
      "Page 3, Sheet · 1, untagged",
      "Page 4, Paper 2 · 2, untagged",
      "Page 5, untagged",
    ]);
    // Numbered afresh, the record had it after the last page: 2.5 against Paper 2 · 2's 1.67.
    const { seq } = actions.add.mock.calls.at(-1)![0];
    expect(seq).toBeGreaterThan(1 + 1 / 3);
    expect(seq).toBeLessThan(1 + 2 / 3);
  });
});
