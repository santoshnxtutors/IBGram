/**
 * The rules the media library is built on. Pure — no fs, no Prisma, no
 * request — so each one is a function with a test rather than a condition
 * buried in a page component.
 *
 * The one that matters most is `isListableAsset`. `UPLOAD_DIR` is
 * `public/uploads`, and `tutor-applications/` and `job-applications/` under it
 * hold real people's CVs and identity documents (see `uploads-privacy.ts` for
 * the measurement). An `Asset` row can point at one — nothing stops an upload
 * being recorded there — and a media library that renders every `Asset` row as
 * a thumbnail grid would put somebody's passport on a page any staff member
 * with `media.manage` can open, and in the preview `<img src>` of a page that
 * is screenshotted, printed and shared.
 *
 * So the privacy check is applied to the LIST, not to the renderer, and it is
 * applied to the key AND the url, because the two are stored independently and
 * an older row can disagree with itself.
 */
import { isPrivateUpload } from "../uploads-privacy";

export type MediaAssetLike = {
  key: string;
  url: string;
  mimeType: string;
  altText: string | null;
};

/**
 * May this asset appear in the media library at all?
 *
 * Fails closed in both directions: `isPrivateUpload` returns true for anything
 * it cannot parse, and either field being private is enough to hide the row.
 * A wrongly-hidden blog image is a missing thumbnail somebody notices in
 * minutes; a wrongly-listed identity document is unrecoverable the moment the
 * preview loads it.
 */
export function isListableAsset(asset: { key: string | null; url: string | null }): boolean {
  return !isPrivateUpload(asset.key) && !isPrivateUpload(asset.url);
}

/**
 * The folder an asset lives in, derived from its stored key.
 *
 * Folders are not a table. `AssetFolder` exists in the schema and no code has
 * ever written a row to it, while every upload has always gone to
 * `<folder>/<filename>` on disk and `ibgram/<folder>/<filename>` on Cloudinary.
 * Deriving the folder from the key shows what is actually there; a folder tree
 * read from an empty table would have shown nothing and called it the truth.
 *
 * `ibgram/` is Cloudinary's own account prefix (see `uploadToCloudinary`), not
 * a folder anybody chose, so it is stripped.
 */
export function folderOfKey(key: string | null | undefined): string {
  const value = (key ?? "").trim().split("\\").join("/").replace(/^\/+/, "");
  if (!value) return UNFILED;
  const segments = value.split("/").filter(Boolean);
  if (segments[0] === "ibgram") segments.shift();
  // One segment is a bare filename at the root of the upload dir.
  return segments.length > 1 ? segments[0]! : UNFILED;
}

/** The label for assets stored at the root with no folder of their own. */
export const UNFILED = "unfiled";

export type AltVerdict =
  /** An image carrying alt text. */
  | "ok"
  /** An image with none — an accessibility defect and a lost SEO signal. */
  | "missing"
  /** A PDF or similar. Alt text is meaningless on a download link. */
  | "not-an-image";

/**
 * Does this asset need alt text, and does it have it?
 *
 * Scoped to images on purpose. Counting a PDF as "missing alt text" inflates
 * the number on the dashboard with rows nobody can ever fix, and a defect
 * count that cannot reach zero stops being read.
 *
 * An SVG counts: it renders as an image and screen readers announce it as one.
 */
export function altVerdict(asset: { mimeType: string; altText: string | null }): AltVerdict {
  if (!asset.mimeType?.startsWith("image/")) return "not-an-image";
  return asset.altText?.trim() ? "ok" : "missing";
}

/**
 * Above this, an image is costing page weight for nothing.
 *
 * 300 KB is roughly four times what a well-made hero image needs at this
 * site's layout width, and about fifty times what a thumbnail needs.
 */
export const HEAVY_BYTES = 300 * 1024;

/**
 * Above this many pixels wide, the browser is downscaling on every view.
 *
 * The widest slot in the site's layout is under 1,600 CSS pixels, so 2,400
 * covers a 2x display with room to spare. A 6,000px phone photo pasted into a
 * blog post is the case this catches.
 */
export const HEAVY_WIDTH = 2400;

export type WeightVerdict = "ok" | "heavy" | "not-an-image";

/**
 * Is this image heavier than it needs to be?
 *
 * Reports; it does not re-encode. Rewriting somebody's upload in place is a
 * lossy, irreversible change to a file other pages already point at, and the
 * person who uploaded a PNG because they needed the alpha channel would have
 * no way to tell what happened. Surfacing the list is the part that is safe
 * to automate — and it is the part that was missing, because nothing in the
 * console could answer "which images are making pages slow?".
 *
 * SVGs are excluded: they are vector, so pixel width means nothing and a
 * large one is usually a legitimately detailed drawing.
 */
export function weightVerdict(asset: {
  mimeType: string;
  sizeBytes: number;
  width: number | null;
}): WeightVerdict {
  if (!asset.mimeType?.startsWith("image/") || asset.mimeType === "image/svg+xml") {
    return "not-an-image";
  }
  if (asset.sizeBytes > HEAVY_BYTES) return "heavy";
  if ((asset.width ?? 0) > HEAVY_WIDTH) return "heavy";
  return "ok";
}

/** Human file size. Binary units, because that is what the OS reports. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Which of an asset's reference counts are non-zero, as "Blog post, Homepage".
 *
 * The counts come from the database's own foreign keys, so this is exact for
 * every place that stores an asset ID. It is NOT exact for a URL pasted into
 * body HTML or sitting in a JSON content file on disk — see
 * `UNSCANNED_REFERENCE_SOURCES`, which the orphan screen prints verbatim so
 * nobody reads "0 references" as "safe to delete".
 */
export function usageLabel(counts: Record<string, number>): string {
  const used = Object.entries(counts).filter(([, count]) => count > 0);
  if (used.length === 0) return "Unreferenced";
  return used.map(([label, count]) => (count > 1 ? `${label} (${count})` : label)).join(", ");
}

export function usageTotal(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

/**
 * What a media server action returns.
 *
 * Lives here, not beside the actions: a `"use server"` file may export only
 * async functions, and the client component that renders the result needs the
 * shape. A third module with no `server-only` is the only place both can
 * reach.
 */
export type MediaActionResult = { ok: true; message: string } | { ok: false; error: string };
