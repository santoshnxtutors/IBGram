/**
 * Pictures and PDF pages on the board: the rules both ends share, pure.
 *
 * A picture never crosses the room's data channel. Frames there are capped at
 * 14,000 bytes (`MAX_MESSAGE_BYTES`) and carry the lesson's strokes, hands and
 * chat, so one photo would hold all of it up. The tutor's screen sends each
 * file once, over HTTP, to `board-file/route.ts`; the board element carries
 * only the address it was stored at (`customData.src`), and every other
 * screen fetches it from there through `/api/media`, which hands it only to
 * the people in that class.
 */

/** The largest file the board stores. `board-file/route.ts` refuses more. */
export const MAX_BOARD_FILE_BYTES = 10 * 1024 * 1024;

/**
 * What a board file may be. Never SVG: an SVG is a document that can carry
 * script and links, and it would be served from our own origin to every child
 * in the class.
 */
export const BOARD_FILE_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];

/** The most pages one PDF brings onto the board. The rest are left out, and the tutor is told how many. */
export const MAX_PDF_PAGES = 40;

/**
 * How wide a PDF page is drawn, in pixels, whatever the screen it is imported
 * on: sharp on a laptop zoomed to fill the page, and a few hundred KB to send.
 */
export const PDF_RENDER_WIDTH = 1600;

/** JPEG quality for drawn PDF pages: print stays crisp at a quarter of a PNG's size. */
export const PDF_JPEG_QUALITY = 0.85;

/** How wide an imported page sits on the board, in the board's own units. */
export const BOARD_PAGE_WIDTH = 1000;

/** The space between pages stacked down one long board page. */
export const PAGE_GAP = 40;

/** An Excalidraw file id the upload route takes. Excalidraw's own are 40 hex characters. */
export function isBoardFileId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(id);
}

/**
 * Our media route, under the board's root, then the class and the stored name.
 * Nothing else: no query, no fragment, no `%`, no backslash, no third segment.
 */
const BOARD_FILE_SRC = /^\/api\/media\/studio-board\/[\w-]{1,64}\/[\w-][\w.-]{0,199}$/;

/**
 * May a screen fetch this `customData.src`?
 *
 * Elements arrive from other browsers, and every screen in the class fetches
 * what this says with its own cookies. Another site, another of our roots, or
 * a path that climbs out with ".." (or hides it as `%2e%2e`) would make every
 * child's browser request it, so anything but a stored board file is refused.
 */
export function isBoardFileSrc(src: unknown): src is string {
  return typeof src === "string" && BOARD_FILE_SRC.test(src) && !src.includes("..");
}

/**
 * Is this picture stored for this class? A template or a paste can bring one
 * stored for another class, which this class's students may not fetch, so the
 * tutor's screen stores it again here and the board stamps the new address.
 */
export function isClassFileSrc(src: unknown, sessionId: string): src is string {
  return isBoardFileSrc(src) && src.startsWith(`/api/media/studio-board/${sessionId}/`);
}

/**
 * Excalidraw's `FileId`, spelled out so this file need not import Excalidraw.
 * The same brand, so the compiler takes one for the other.
 */
type FileId = string & { _brand: "FileId" };

/** A PDF page that is stored: its file, where it was stored, and its size in pixels. */
export type StoredPage = { fileId: string; src: string; width: number; height: number };

/**
 * An image element before Excalidraw fills in the rest. `convertToExcalidrawElements`
 * takes these, and gives every one a fresh id.
 */
export type PageSkeleton = {
  type: "image";
  fileId: FileId;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The page is paper to write on: a stroke that starts on it must not drag it away. */
  locked: true;
  status: "saved";
  customData: { src: string };
};

/**
 * Where imported pages go, in order.
 *
 * "pages": one per board page, each at the top left of its own page.
 * "scroll": all on one long page, top to bottom with a gap between.
 *
 * Every page is scaled to `BOARD_PAGE_WIDTH`, so a landscape slide and a
 * portrait worksheet line up down the left edge and read at the same zoom.
 */
export function layoutPages(pages: readonly StoredPage[], mode: "pages" | "scroll"): PageSkeleton[] {
  let top = 0;
  return pages.map(({ fileId, src, width, height }) => {
    const tall = Math.round((BOARD_PAGE_WIDTH * height) / width);
    const y = mode === "scroll" ? top : 0;
    top += tall + PAGE_GAP;
    return {
      type: "image",
      fileId: fileId as FileId,
      x: 0,
      y,
      width: BOARD_PAGE_WIDTH,
      height: tall,
      locked: true,
      status: "saved",
      customData: { src },
    };
  });
}
