import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

import { MAX_PDF_PAGES, PDF_JPEG_QUALITY, PDF_RENDER_WIDTH } from "@/lib/studio/board-files";

/**
 * A PDF, drawn page by page into JPEGs the board can hold.
 *
 * pdf.js is imported here, when a tutor imports a PDF, and never with the
 * board: it is over a megabyte, and most lessons never open one. The LEGACY
 * build, because the modern one calls JavaScript only the newest browsers
 * have (`Map.prototype.getOrInsertComputed`), and a tutor on a two-year-old
 * iPad would get nothing at all.
 */

/**
 * pdf.js's own files, served from this origin: the CSP allows scripts from
 * nowhere else, and no `blob:` workers. The worker is a module worker.
 */
const PDFJS = "/pdfjs/";

export const LOCKED = "This PDF is locked with a password.";
export const UNREADABLE = "This file could not be read as a PDF.";
/**
 * pdf.js's legacy build still calls `Promise.withResolvers`, in the page and in
 * its worker, without bringing it: Safari before 17.4, Chrome and Edge before
 * 119 and Firefox before 121 lack it, though Next supports them. A polyfill on
 * the page would not reach the worker, so those browsers are told plainly.
 */
export const TOO_OLD = "This browser is too old to open PDFs. Update it, or use a current Chrome, Edge, Firefox or Safari.";

/** Safari on iOS draws nothing on a canvas past 16.7 million pixels. */
const MAX_CANVAS_PIXELS = 16_777_216;

/** The longest side every browser will draw. */
const MAX_CANVAS_SIDE = 16_384;

export type PdfPage = {
  /** From 0, in the PDF's own order. */
  index: number;
  /** How many pages are coming: the PDF's, or `maxPages` when it has more. */
  count: number;
  blob: Blob;
  /** The JPEG's size in pixels. */
  width: number;
  height: number;
};

type Options = {
  maxPages?: number;
  /** Pixels across each page is drawn at. */
  width?: number;
  quality?: number;
  /** Checked between pages. */
  signal?: AbortSignal;
  /** Each page as it is ready. A promise it returns is awaited before the next page is drawn. */
  onPage: (page: PdfPage) => void | Promise<void>;
};

/** What the tutor is told when pdf.js cannot open or draw the file. The cause is kept for the console. */
function unreadable(error: unknown): never {
  const locked = (error as { name?: unknown } | null)?.name === "PasswordException";
  throw new Error(locked ? LOCKED : UNREADABLE, { cause: error });
}

/**
 * Draw every page, up to `maxPages`, in order, handing each over as it is ready.
 *
 * Resolves with how many were drawn and how many were left out. Rejects with
 * `TOO_OLD` before anything when this browser cannot run pdf.js, with `LOCKED`
 * or `UNREADABLE` as the message when pdf.js cannot open or draw the file, with
 * the signal's reason once it is aborted, and with whatever `onPage` throws,
 * untouched. pdf.js and its worker are torn down either way.
 */
export async function renderPdfPages(
  file: Blob,
  { maxPages = MAX_PDF_PAGES, width = PDF_RENDER_WIDTH, quality = PDF_JPEG_QUALITY, signal, onPage }: Options,
): Promise<{ count: number; skipped: number }> {
  if (!("withResolvers" in Promise)) throw new Error(TOO_OLD);
  signal?.throwIfAborted();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs").catch(unreadable);
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.js`;
  const data = new Uint8Array(await file.arrayBuffer().catch(unreadable));
  let task: PDFDocumentLoadingTask;
  try {
    // There is no `isEvalSupported` to turn off: pdf.js 6 dropped it along with
    // the font code that compiled glyphs with `new Function`.
    task = pdfjs.getDocument({
      data,
      cMapUrl: `${PDFJS}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${PDFJS}standard_fonts/`,
      wasmUrl: `${PDFJS}wasm/`,
      iccUrl: `${PDFJS}iccs/`,
    });
  } catch (error) {
    // pdf.js can throw before it hands back a task: the tutor reads a sentence, not its words.
    unreadable(error);
  }
  try {
    const doc = await task.promise.catch(unreadable);
    const count = Math.min(doc.numPages, maxPages);
    for (let index = 0; index < count; index++) {
      signal?.throwIfAborted();
      const page = await draw(doc, index + 1, width, quality).catch(unreadable);
      await onPage({ index, count, ...page });
    }
    return { count, skipped: doc.numPages - count };
  } finally {
    // A teardown that fails must not turn pages already on the board into an error.
    await task.destroy().catch(() => undefined);
  }
}

/** How many pages the PDF has, drawing none: what the tutor is asked about before any is drawn. Rejects as `renderPdfPages` does. */
export async function countPdfPages(file: Blob, signal?: AbortSignal): Promise<number> {
  return (await renderPdfPages(file, { maxPages: 0, signal, onPage: () => undefined })).skipped;
}

/**
 * One page into a JPEG `width` pixels across, whatever this screen's pixel
 * ratio: the file goes to every screen in the class, so it is drawn once, for
 * all of them. A page so tall or so small that `width` would make a canvas no
 * browser draws is drawn narrower instead.
 */
async function draw(doc: PDFDocumentProxy, number: number, width: number, quality: number) {
  const page = await doc.getPage(number);
  const canvas = document.createElement("canvas");
  try {
    const natural = page.getViewport({ scale: 1 });
    const scale = Math.min(
      width / natural.width,
      Math.sqrt(MAX_CANVAS_PIXELS / (natural.width * natural.height)),
      MAX_CANVAS_SIDE / Math.max(natural.width, natural.height),
    );
    const viewport = page.getViewport({ scale });
    // Rounded, not floored: the scaled width can come out a hair under 1600. pdf.js paints the whole canvas white first.
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await page.render({ canvas, viewport }).promise;
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (!blob) throw new Error("The page could not be turned into a picture.");
    return { blob, width: canvas.width, height: canvas.height };
  } finally {
    page.cleanup();
    // Safari keeps a canvas's pixels until it is shrunk to nothing, and forty pages of them is half a gigabyte.
    canvas.width = 0;
    canvas.height = 0;
  }
}
