import { PDF_JPEG_QUALITY, PDF_RENDER_WIDTH } from "@/lib/studio/board-files";

/**
 * A picture from elsewhere in the room, made ready for a board page: the frame
 * a shared screen is showing, or a photo from the class chat.
 *
 * Drawn again as a JPEG at most 1600 px across, the size and quality a PDF
 * page is drawn at: sharp enough to write over, a few hundred KB to send, and
 * one of the three types the board stores, whatever the photo arrived as (a
 * GIF, or a phone's HEIC, included).
 */

/** What a "Put on the board" button hands the classroom: the picture on its way, and what it is, for the page's name. */
export type PutOnBoard = (picture: Promise<Blob>, what: string) => void;

export const NOT_FETCHED = "The photo could not be fetched, so nothing was added. Check the connection, then try again.";
export const NOT_READ = "That picture could not be read, so nothing was added.";

/**
 * `width` × `height` pixels of `source` as a board picture. It is drawn before
 * this first waits, so a video's frame is the one on screen at the press.
 */
export async function boardPicture(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  if (!width || !height) throw new Error(NOT_READ);
  // ponytail: only the width is capped, so a photo over ~10,000 px tall passes Safari's canvas
  // limit and reads as NOT_READ; cap the area as pdf-pages.ts does if that ever turns up.
  const scale = Math.min(1, PDF_RENDER_WIDTH / width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error(NOT_READ);
  // A JPEG cannot see through: white under it, or a transparent PNG comes out black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", PDF_JPEG_QUALITY));
  if (!blob) throw new Error(NOT_READ);
  return blob;
}

/**
 * How long the photo gets to arrive. The classroom takes one picture at a time,
 * so a fetch that stalled for good would refuse every later one in the lesson.
 */
export const FETCH_MS = 120_000;

/** A photo from the class chat, fetched from this site with this person's own cookies, as a board picture. */
export async function photoPicture(src: string): Promise<Blob> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // ponytail: this stops waiting, it does not cancel the request; hand fetch an
  // AbortController's signal if a stalled one's connection ever matters.
  const photo = await Promise.race([
    fetch(src, { credentials: "same-origin" }).then((response) => (response.ok ? response.blob() : null)),
    new Promise<null>((done) => (timer = setTimeout(done, FETCH_MS, null))),
  ])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
  if (!photo) throw new Error(NOT_FETCHED);
  const bitmap = await createImageBitmap(photo).catch(() => null);
  if (!bitmap) throw new Error(NOT_READ);
  try {
    return await boardPicture(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}
