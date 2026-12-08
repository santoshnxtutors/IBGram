import type { NextRequest } from "next/server";
import { z } from "zod";
import { getAffectedPathsForAsset } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { optimiseImage, safeFolder, saveToDisk, uploadToCloudinary } from "@/lib/uploads";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

/**
 * No SVG. An SVG can carry script, and a local upload is served back from our
 * own origin, so one uploaded here ran with the session of whoever opened it.
 *
 * The extension is checked as well as the type: the type is the browser's
 * claim, and `saveToDisk` keeps the client's file name, so a file declared
 * image/png but named x.svg was still stored, and served, as an SVG.
 */
const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
]);
const ALLOWED_EXT = /\.(jpe?g|png|gif|webp|avif|pdf)$/i;

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * The text that travels with the file. An image needs alt text before it is
 * stored: "add it afterwards" is how the library filled with images published
 * with none — unreadable to a screen reader, invisible to image search.
 */
const fieldsSchema = z
  .object({
    mimeType: z.string({ message: "The file has no type." }),
    altText: z
      .string({ message: "Alt text must be text." })
      .trim()
      .max(500, "Alt text must be 500 characters or fewer."),
    title: z.string({ message: "The title must be text." }).trim().max(200, "The title must be 200 characters or fewer."),
  })
  .refine((fields) => !fields.mimeType.startsWith("image/") || fields.altText.length > 0, {
    message: "Describe the image: alt text is required for every image upload.",
    path: ["altText"],
  });

function getMaxBytes(): number {
  const env = process.env.UPLOAD_MAX_BYTES?.trim();
  if (!env) return DEFAULT_MAX_BYTES;
  const parsed = Number(env);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_BYTES;
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("media.manage");
  if (isResponse(ctx)) return ctx;

  const formData = await request.formData().catch(() => null);
  if (!formData) {
    return jsonNoStore({ error: "Multipart form required" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return jsonNoStore({ error: "Missing 'file' part" }, { status: 400 });
  }

  if (!ALLOWED_MIME.has(file.type) || !ALLOWED_EXT.test(file.name)) {
    return jsonNoStore({ error: "Upload a JPEG, PNG, GIF, WebP, AVIF or PDF file." }, { status: 415 });
  }

  const maxBytes = getMaxBytes();
  if (file.size <= 0 || file.size > maxBytes) {
    return jsonNoStore({ error: `File exceeds ${Math.round(maxBytes / 1024)} KB limit` }, { status: 413 });
  }

  const fields = fieldsSchema.safeParse({
    mimeType: file.type,
    altText: formData.get("altText") ?? "",
    title: formData.get("title") ?? "",
  });
  if (!fields.success) {
    return jsonNoStore({ error: fields.error.issues[0]?.message ?? "Check the upload form." }, { status: 400 });
  }
  const altText = fields.data.altText || null;
  const title = fields.data.title || null;
  const folder = safeFolder(formData.get("folder") as string | null);
  const userId = (session as { userId?: string })?.userId;

  // An over-budget image is stored as a smaller WebP; anything else as it came.
  const result = await optimiseImage(file);
  const optimised = result === "no-sharp" ? null : result;
  // Said to the uploader: the library would otherwise take a heavy image without a word.
  const note =
    result === "no-sharp"
      ? `${file.name} is over the size budget and was stored as it is: this server cannot resize images. Compress it and upload it again.`
      : undefined;
  const upload = optimised?.file ?? file;
  const optimisedFrom = optimised ? { bytes: file.size, type: file.type, filename: file.name } : null;

  const cloudinary = await uploadToCloudinary(upload, folder).catch((error) => ({
    error: error instanceof Error ? error.message : String(error),
  }));

  if ("url" in cloudinary) {
    const asset = await mutateAs(ctx, {
      action: "asset.upload",
      entityType: "Asset",
      metadata: { provider: "cloudinary", filename: upload.name, sizeBytes: upload.size, optimisedFrom },
      run: (tx) =>
        tx.asset.create({
          data: {
            provider: "cloudinary",
            key: cloudinary.publicId,
            url: cloudinary.url,
            filename: upload.name,
            mimeType: upload.type,
            sizeBytes: upload.size,
            width: cloudinary.width ?? optimised?.width,
            height: cloudinary.height ?? optimised?.height,
            altText,
            metadata: title ? { title } : undefined,
            createdById: userId ?? null,
          },
        }),
    });
    const revalidated = applyRevalidationTargets(getAffectedPathsForAsset());
    return jsonNoStore({ asset, revalidated, optimisedFrom, note });
  }

  let stored;
  try {
    stored = await saveToDisk(upload, folder);
  } catch (error) {
    return jsonNoStore(
      {
        error:
          error instanceof Error
            ? `Local upload failed: ${error.message}`
            : "Local upload failed. Check UPLOAD_DIR permissions.",
      },
      { status: 500 },
    );
  }

  const { key: storedKey, url: storedUrl } = stored;

  const asset = await mutateAs(ctx, {
    action: "asset.upload",
    entityType: "Asset",
    metadata: { provider: "local", filename: upload.name, sizeBytes: upload.size, optimisedFrom },
    run: (tx) =>
      tx.asset.create({
        data: {
          provider: "local",
          key: storedKey,
          url: storedUrl,
          filename: upload.name,
          mimeType: upload.type,
          sizeBytes: upload.size,
          width: optimised?.width,
          height: optimised?.height,
          altText,
          metadata: title ? { title } : undefined,
          createdById: userId ?? null,
        },
      }),
  });

  const revalidated = applyRevalidationTargets(getAffectedPathsForAsset());
  return jsonNoStore({ asset, revalidated, optimisedFrom, note });
}
