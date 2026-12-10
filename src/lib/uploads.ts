// No "server-only" guard here: the chat service imports this module, and that
// service is pulled into tests that run outside a server bundle. The node:fs
// import below is what actually keeps it off the client.
import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { cloudinaryAccount } from "@/lib/integrations/runtime";
import { HEAVY_BYTES, HEAVY_WIDTH } from "@/lib/media/assets";
import { PARTICIPANT_UPLOAD_ROOTS } from "@/lib/uploads-privacy";

/**
 * One place that puts an uploaded File somewhere it can be served from.
 *
 * Cloudinary when it is configured, the local upload dir otherwise — the local
 * copy is served back through /api/media/<key> (see that route for why it does
 * not go through /public directly). Used by the admin media library, chat
 * attachments and homework.
 *
 * Chat files and homework are the exception: they go to the PRIVATE directory
 * and never to Cloudinary, which serves whatever it holds to anybody with the
 * URL. /api/media hands them only to the people in that chat or class.
 */
export type StoredUpload = {
  provider: "cloudinary" | "local";
  key: string;
  url: string;
  width?: number;
  height?: number;
};

/** A File, or the same facts about a request body that is still arriving. */
export type Upload = { name: string; type: string; size: number; stream(): ReadableStream<Uint8Array> };

export function getUploadDir(): string {
  const envDir = process.env.UPLOAD_DIR?.trim();
  if (envDir) {
    // turbopackIgnore: dynamic env-derived path
    return path.resolve(/* turbopackIgnore: true */ envDir);
  }
  return path.join(/* turbopackIgnore: true */ process.cwd(), "public", "uploads");
}

/**
 * Where private uploads live: outside the web root, kept across deploys (the
 * deploy's rsync and cleanup both exclude `private-uploads/`).
 */
export function getPrivateUploadDir(): string {
  const envDir = process.env.UPLOAD_PRIVATE_DIR?.trim();
  if (envDir) {
    return path.resolve(/* turbopackIgnore: true */ envDir);
  }
  return path.join(/* turbopackIgnore: true */ process.cwd(), "private-uploads");
}

/** Chat files and homework: readable only by their people, so private and off the CDN. */
function forParticipants(folder: string): boolean {
  return PARTICIPANT_UPLOAD_ROOTS.includes(folder.split("/")[0] ?? "");
}

export function safeFilename(input: string): string {
  const base = path.basename(input).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.length > 80 ? base.slice(0, 80) : base;
}

export function safeFolder(input: string | null | undefined, fallback = "general"): string {
  return (input?.toString().trim() || fallback).replace(/[^a-z0-9-]/gi, "-").toLowerCase();
}

export async function uploadToCloudinary(
  file: File,
  folder: string,
): Promise<{ url: string; publicId: string; width?: number; height?: number }> {
  // The integrations hub's `cloudinary` row when it names both, else .env.
  const { cloudName, uploadPreset } = await cloudinaryAccount();
  if (!cloudName || !uploadPreset) throw new Error("Cloudinary is not configured.");

  const form = new FormData();
  form.set("file", file);
  form.set("upload_preset", uploadPreset);
  form.set("folder", `ibgram/${folder}`);

  const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/auto/upload`, {
    method: "POST",
    body: form,
    cache: "no-store",
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.secure_url || !payload?.public_id) {
    throw new Error(payload?.error?.message ?? `Cloudinary upload failed (${response.status})`);
  }
  return {
    url: String(payload.secure_url),
    publicId: String(payload.public_id),
    width: typeof payload.width === "number" ? payload.width : undefined,
    height: typeof payload.height === "number" ? payload.height : undefined,
  };
}

/** The bytes went past the limit the caller set. Nothing was kept. */
export class UploadTooLargeError extends Error {
  constructor(limit: number) {
    super(`The upload is larger than ${limit} bytes.`);
    this.name = "UploadTooLargeError";
  }
}

/**
 * Streams `body` to `<dir>/<folder>/<stamp>-<rand>-<name>` and returns its
 * /api/media URL and the size actually written.
 *
 * Chunk by chunk: a 25 MB file used to be held twice over in the one Next
 * process (the parsed form, then `arrayBuffer()`), and a few dozen at once
 * pushed it past PM2's memory restart. The limit is counted on the bytes
 * that arrive, not on what the client declared; past it, the write stops and
 * the partial file is removed, as on any other failure.
 */
export async function writeUpload(
  body: ReadableStream<Uint8Array>,
  folder: string,
  name: string,
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<StoredUpload & { size: number }> {
  const targetDir = path.join(forParticipants(folder) ? getPrivateUploadDir() : getUploadDir(), folder);
  const filename = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}-${safeFilename(name || "upload")}`;
  const target = path.join(targetDir, filename);

  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      done(size > maxBytes ? new UploadTooLargeError(maxBytes) : null, chunk);
    },
  });

  await fs.mkdir(targetDir, { recursive: true });
  try {
    await pipeline(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), limit, createWriteStream(target));
  } catch (error) {
    await fs.rm(target, { force: true });
    throw error;
  }

  const key = `${folder}/${filename}`;
  return { provider: "local", key, url: `/api/media/${key}`, size };
}

/** Writes the file to disk under <dir>/<folder>/ and returns its /api/media URL. */
export async function saveToDisk(file: File, folder: string): Promise<StoredUpload> {
  return writeUpload(file.stream(), folder, file.name);
}

/** Cloudinary first, local disk as the fallback. Throws only if both fail. */
export async function storeUpload(file: File, folder: string): Promise<StoredUpload> {
  if (forParticipants(folder)) return saveToDisk(file, folder);
  try {
    const cloud = await uploadToCloudinary(file, folder);
    return { provider: "cloudinary", key: cloud.publicId, url: cloud.url, width: cloud.width, height: cloud.height };
  } catch {
    return saveToDisk(file, folder);
  }
}

/** Raster formats sharp re-encodes. Not GIF: it is nearly always animated, and one frame would survive. */
const OPTIMISABLE = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

/** Encoder settings when the format is kept. PNG stays lossless: a palette would band a photo. */
const SAME_FORMAT = {
  jpeg: { quality: 80 },
  png: { compressionLevel: 9 },
  webp: { quality: 80 },
  avif: { quality: 50 },
} as const;

export function isOptimisableImage(mimeType: string): boolean {
  return OPTIMISABLE.has(mimeType);
}

/**
 * An over-budget image (`weightVerdict`'s HEAVY_BYTES / HEAVY_WIDTH), re-encoded
 * before it is stored: WebP, at most HEAVY_WIDTH wide, turned upright from its
 * EXIF orientation, and with the EXIF itself — GPS included — dropped. WebP
 * keeps an alpha channel, so a transparent PNG stays transparent.
 *
 * Null means "store the upload as it came": under budget, not a raster format,
 * animated, unreadable, or no smaller after re-encoding.
 *
 * "no-sharp" also stores it as it came, but says an over-weight image went
 * through unoptimised: sharp arrives as Next's optional dependency, not this
 * app's, so a server can be without it.
 *
 * `keepFormat` re-encodes in the file's own format and keeps its name, for a
 * file that is replaced in place: the media library's Re-optimise rewrites an
 * existing address, and WebP bytes behind a .jpg address would be served with
 * the wrong content type.
 */
export async function optimiseImage(
  file: File,
  { keepFormat = false }: { keepFormat?: boolean } = {},
): Promise<{ file: File; width: number; height: number } | "no-sharp" | null> {
  if (!OPTIMISABLE.has(file.type)) return null;
  const sharp = await import("sharp").then((module) => module.default).catch(() => null);
  if (!sharp) {
    console.warn(`[uploads] sharp is not installed on this server: ${file.name} (${file.size} bytes) was not optimised.`);
    // Width cannot be measured without it, so only the byte budget can be judged.
    return file.size > HEAVY_BYTES ? "no-sharp" : null;
  }

  try {
    const input = Buffer.from(await file.arrayBuffer());
    const meta = await sharp(input).metadata();
    if ((meta.pages ?? 1) > 1) return null;
    if (file.size <= HEAVY_BYTES && (meta.width ?? 0) <= HEAVY_WIDTH) return null;

    const resized = sharp(input).autoOrient().resize({ width: HEAVY_WIDTH, withoutEnlargement: true });
    const format = file.type.slice("image/".length) as keyof typeof SAME_FORMAT;
    const { data, info } = await (keepFormat ? resized.toFormat(format, SAME_FORMAT[format]) : resized.webp({ quality: 80 })).toBuffer({
      resolveWithObject: true,
    });
    if (data.length >= file.size) return null;

    if (keepFormat) {
      return { file: new File([new Uint8Array(data)], file.name, { type: file.type }), width: info.width, height: info.height };
    }
    const name = `${file.name.replace(/\.[^.]+$/, "") || "image"}.webp`;
    return { file: new File([new Uint8Array(data)], name, { type: "image/webp" }), width: info.width, height: info.height };
  } catch {
    // A file sharp cannot decode is stored untouched, exactly as before.
    return null;
  }
}
