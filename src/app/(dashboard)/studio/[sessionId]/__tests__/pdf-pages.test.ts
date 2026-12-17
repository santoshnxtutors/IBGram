import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOCKED, type PdfPage, TOO_OLD, UNREADABLE, renderPdfPages } from "../pdf-pages";

/**
 * A PDF into JPEG pages for the board.
 *
 * jsdom has no canvas and no workers, so pdf.js is stood in for: what is
 * tested is what this file asks of pdf.js and what it does with the answers.
 */

const pdf = vi.hoisted(() => {
  const state = {
    pages: 3,
    /** Every page's size at scale 1, in PDF points: US Letter. */
    size: { width: 612, height: 792 },
    /** What opening the file fails with, if it does. */
    failure: null as unknown,
    /** What `getDocument` itself throws, before it hands back a task. */
    thrown: null as unknown,
    params: null as Record<string, unknown> | null,
    fetched: [] as number[],
    cleaned: [] as number[],
    destroyed: 0,
  };
  const page = (number: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: state.size.width * scale, height: state.size.height * scale }),
    render: () => ({ promise: Promise.resolve() }),
    cleanup: () => {
      state.cleaned.push(number);
      return true;
    },
  });
  const pdfjs = {
    GlobalWorkerOptions: { workerSrc: "" },
    getDocument: (params: Record<string, unknown>) => {
      state.params = params;
      if (state.thrown) throw state.thrown;
      const doc = {
        numPages: state.pages,
        getPage: async (number: number) => {
          state.fetched.push(number);
          return page(number);
        },
      };
      return {
        promise: state.failure ? Promise.reject(state.failure) : Promise.resolve(doc),
        destroy: async () => {
          state.destroyed++;
        },
      };
    },
  };
  return { state, pdfjs };
});

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => pdf.pdfjs);

/** jsdom's Blob cannot read itself back; pdf.js is fake anyway, so the bytes do not matter. */
const file = { arrayBuffer: async () => new ArrayBuffer(8) } as Blob;

let toBlob: MockInstance<HTMLCanvasElement["toBlob"]>;

/** The browsers pdf.js runs in have it, and Node 20, which runs these tests, does not. pdf.js is a stand-in here, so it is never called. */
const withResolvers = Object.getOwnPropertyDescriptor(Promise, "withResolvers");

beforeEach(() => {
  Object.defineProperty(Promise, "withResolvers", { configurable: true, writable: true, value: withResolvers?.value ?? (() => undefined) });
  Object.assign(pdf.state, {
    pages: 3,
    size: { width: 612, height: 792 },
    failure: null,
    thrown: null,
    params: null,
    fetched: [],
    cleaned: [],
    destroyed: 0,
  });
  pdf.pdfjs.GlobalWorkerOptions.workerSrc = "";
  toBlob = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation(function (this: HTMLCanvasElement, done: BlobCallback, type?: string) {
      done(new Blob([`${this.width}x${this.height}`], { type }));
    });
});

afterEach(() => {
  if (withResolvers) Object.defineProperty(Promise, "withResolvers", withResolvers);
  else Reflect.deleteProperty(Promise, "withResolvers");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("renderPdfPages", () => {
  it("draws every page in order, 1600 pixels across whatever the screen, as JPEGs, then tears pdf.js down", async () => {
    vi.stubGlobal("devicePixelRatio", 3);
    const pages: PdfPage[] = [];

    const result = await renderPdfPages(file, { onPage: (page) => void pages.push(page) });

    expect(result).toEqual({ count: 3, skipped: 0 });
    expect(pages.map(({ index, count }) => [index, count])).toEqual([[0, 3], [1, 3], [2, 3]]);
    // 792 points tall at 1600 / 612 to the point.
    expect(pages.map(({ width, height }) => [width, height])).toEqual([[1600, 2071], [1600, 2071], [1600, 2071]]);
    expect(pages[0]!.blob.type).toBe("image/jpeg");
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.85);
    expect(pdf.state.cleaned).toEqual([1, 2, 3]);
    expect(pdf.state.destroyed).toBe(1);
  });

  it("asks for pdf.js's worker and files from this origin only", async () => {
    await renderPdfPages(file, { onPage: () => undefined });

    expect(pdf.pdfjs.GlobalWorkerOptions.workerSrc).toBe("/pdfjs/pdf.worker.min.js");
    expect(pdf.state.params).toMatchObject({
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/",
      wasmUrl: "/pdfjs/wasm/",
      iccUrl: "/pdfjs/iccs/",
    });
    expect(pdf.state.params?.data).toBeInstanceOf(Uint8Array);
  });

  it("waits for each page to be handled before drawing the next", async () => {
    let handled: () => void = () => undefined;
    const onPage = vi.fn(() => new Promise<void>((done) => (handled = done)));

    const going = renderPdfPages(file, { onPage });
    await vi.waitFor(() => expect(onPage).toHaveBeenCalledTimes(1));
    expect(pdf.state.fetched).toEqual([1]);
    handled();
    await vi.waitFor(() => expect(onPage).toHaveBeenCalledTimes(2));
    expect(pdf.state.fetched).toEqual([1, 2]);
    handled();
    await vi.waitFor(() => expect(onPage).toHaveBeenCalledTimes(3));
    handled();
    await expect(going).resolves.toEqual({ count: 3, skipped: 0 });
  });

  it("stops at forty pages and says how many it left out", async () => {
    pdf.state.pages = 45;
    const onPage = vi.fn();

    await expect(renderPdfPages(file, { onPage })).resolves.toEqual({ count: 40, skipped: 5 });

    expect(onPage).toHaveBeenCalledTimes(40);
    expect(onPage).toHaveBeenLastCalledWith(expect.objectContaining({ index: 39, count: 40 }));
    expect(pdf.state.fetched).toHaveLength(40);
  });

  it("takes a smaller limit", async () => {
    pdf.state.pages = 5;
    await expect(renderPdfPages(file, { maxPages: 2, onPage: () => undefined })).resolves.toEqual({ count: 2, skipped: 3 });
    expect(pdf.state.fetched).toEqual([1, 2]);
  });

  it("stops between pages once aborted, and still tears pdf.js down", async () => {
    const stop = new AbortController();
    const onPage = vi.fn(({ index }: PdfPage) => {
      if (index === 1) stop.abort();
    });

    await expect(renderPdfPages(file, { signal: stop.signal, onPage })).rejects.toMatchObject({ name: "AbortError" });

    expect(onPage).toHaveBeenCalledTimes(2);
    expect(pdf.state.fetched).toEqual([1, 2]);
    expect(pdf.state.destroyed).toBe(1);
  });

  it("opens nothing when aborted before it starts", async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(renderPdfPages(file, { signal: stop.signal, onPage: () => undefined })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(pdf.state.params).toBeNull();
  });

  it("says a PDF with a password is locked", async () => {
    pdf.state.failure = Object.assign(new Error("No password given"), { name: "PasswordException", code: 1 });
    const onPage = vi.fn();

    await expect(renderPdfPages(file, { onPage })).rejects.toThrow(LOCKED);

    expect(onPage).not.toHaveBeenCalled();
    expect(pdf.state.destroyed).toBe(1);
  });

  it("says a broken file could not be read, and keeps pdf.js's reason as the cause", async () => {
    const broken = Object.assign(new Error("Invalid PDF structure."), { name: "InvalidPDFException" });
    pdf.state.failure = broken;

    const error = await renderPdfPages(file, { onPage: () => undefined }).catch((caught: Error) => caught);

    expect(error).toMatchObject({ message: UNREADABLE, cause: broken });
    expect(pdf.state.destroyed).toBe(1);
  });

  it("says pdf.js failing before it hands back a task could not be read, not in pdf.js's words", async () => {
    const thrown = new TypeError("structuredClone is not a function");
    pdf.state.thrown = thrown;

    const error = await renderPdfPages(file, { onPage: () => undefined }).catch((caught: Error) => caught);

    expect(error).toMatchObject({ message: UNREADABLE, cause: thrown });
  });

  it("tells a browser too old for pdf.js so, and opens nothing", async () => {
    // As on Safari before 17.4.
    Reflect.deleteProperty(Promise, "withResolvers");

    await expect(renderPdfPages(file, { onPage: () => undefined })).rejects.toThrow(TOO_OLD);
    expect(pdf.state.params).toBeNull();
  });

  it("says a page that cannot be turned into a picture could not be read", async () => {
    toBlob.mockImplementation((done: BlobCallback) => done(null));

    await expect(renderPdfPages(file, { onPage: () => undefined })).rejects.toThrow(UNREADABLE);
    expect(pdf.state.cleaned).toEqual([1]);
    expect(pdf.state.destroyed).toBe(1);
  });

  it("passes on what onPage throws, untouched", async () => {
    const failed = new Error("A picture could not be uploaded.");

    await expect(
      renderPdfPages(file, {
        onPage: () => {
          throw failed;
        },
      }),
    ).rejects.toBe(failed);
    expect(pdf.state.destroyed).toBe(1);
  });

  it("draws a page too long for any canvas narrower, rather than not at all", async () => {
    // A till roll: 200 points across, 20,000 down.
    pdf.state.size = { width: 200, height: 20_000 };
    const pages: PdfPage[] = [];

    await renderPdfPages(file, { maxPages: 1, onPage: (page) => void pages.push(page) });

    const [{ width, height }] = pages as [PdfPage];
    expect(width).toBeLessThan(1600);
    expect(height).toBeLessThanOrEqual(16_384);
    expect(width * height).toBeLessThanOrEqual(16_777_216);
    expect(width / height).toBeCloseTo(200 / 20_000, 2);
  });
});
