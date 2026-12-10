import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { readDocument, sanitiseFilenameForHeader } from "@/lib/documents/private-documents";
import { PRIVATE_ROOT } from "@/lib/documents/private-root";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";

export const dynamic = "force-dynamic";

/**
 * A tutor's library files: `POST` uploads one, `GET ?id=<assetId>` serves it.
 *
 * Stored under storage/private, never public/: a worksheet with a student's
 * name on it is not for whoever guesses a URL. The `Asset` row records the
 * uploader (`createdById`), which is what `saveResourceAction` checks before a
 * resource may point at a file — an asset id typed into the form is not proof
 * of anything.
 */

const MAX_BYTES = 20 * 1024 * 1024;

/**
 * ponytail: a flat per-tutor ceiling so an upload loop cannot fill the disk;
 * swap for a byte quota on the tutor's plan if anyone reaches it.
 */
const MAX_FILES_PER_TUTOR = 300;

/**
 * Extension from the browser's type, never from the filename: GET serves the
 * Content-Type that `mimeTypeForKey` reads off the stored key's extension, so a
 * file called "sheet.html" must not be stored as one. Every type here is in
 * that module's list.
 */
const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  "application/pdf": ".pdf",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
};

const PREFIX = "tutor-resources";

const notFound = () => jsonNoStore({ error: "Not found." }, { status: 404 });

export async function POST(request: Request) {
  const user = await getServerUser();
  if (!user) return jsonNoStore({ error: "Your session has ended. Sign in again, then upload the file." }, { status: 401 });
  if (user.accountType !== "tutor") return jsonNoStore({ error: "Only tutors can add files to a library." }, { status: 403 });

  const tutor = await prisma.tutor.findFirst({ where: { userId: user.id, deletedAt: null }, select: { id: true } });
  if (!tutor) return jsonNoStore({ error: "Create your tutor profile first." }, { status: 404 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonNoStore({ error: "We could not read that upload. Please choose the file again." }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return jsonNoStore({ error: "That file arrived empty. Please choose it again." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return jsonNoStore({ error: "That file is over 20MB. Send a smaller one, or share it as a link." }, { status: 413 });
  }
  if (!Object.hasOwn(EXTENSION_BY_TYPE, file.type)) {
    return jsonNoStore(
      { error: "Library files can be PDF, Word, JPG, PNG or WebP. Save it as one of those, or add it as a link." },
      { status: 415 },
    );
  }

  const folder = `${PREFIX}/${tutor.id}/`;
  const count = await prisma.asset.count({ where: { createdById: user.id, key: { startsWith: folder } } });
  if (count >= MAX_FILES_PER_TUTOR) {
    return jsonNoStore(
      { error: `Your library holds ${MAX_FILES_PER_TUTOR} files, the most it can. Message the IBGram team to make room.` },
      { status: 429 },
    );
  }

  const id = randomUUID();
  const name = `${Date.now()}-${id}${EXTENSION_BY_TYPE[file.type]}`;
  const dir = path.join(PRIVATE_ROOT, PREFIX, tutor.id);
  const stored = path.join(dir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(stored, Buffer.from(await file.arrayBuffer()));

  const filename = file.name.slice(0, 200) || `file${EXTENSION_BY_TYPE[file.type]}`;
  try {
    await prisma.asset.create({
      data: {
        id,
        provider: "local",
        // Forward slashes on every platform: it is read back as a storage key.
        key: `${folder}${name}`,
        url: `/api/tutor/resources/?id=${id}`,
        filename,
        mimeType: file.type,
        sizeBytes: file.size,
        createdById: user.id,
      },
    });
  } catch (error) {
    // No row, no way to the file and nothing to clean it up later.
    await unlink(stored).catch(() => undefined);
    throw error;
  }

  return jsonNoStore({ ok: true, assetId: id, filename }, { status: 201 });
}

const viewQuery = z.object({ id: z.string().trim().min(1).max(64) });

/**
 * Open a library file: the tutor who uploaded it, a student it is attached to
 * (directly or through one of their classes) while the resource is active, or
 * a parent or guardian of that student. Anyone else gets the same 404 as a
 * file that does not exist.
 */
export async function GET(request: Request) {
  const user = await getServerUser();
  if (!user) return jsonNoStore({ error: "Your session has ended. Sign in again, then open the file." }, { status: 401 });

  const parsed = viewQuery.safeParse({ id: new URL(request.url).searchParams.get("id") ?? "" });
  if (!parsed.success) return notFound();

  const asset = await prisma.asset.findFirst({
    where: { id: parsed.data.id, key: { startsWith: `${PREFIX}/` } },
    select: { key: true, filename: true, createdById: true },
  });
  if (!asset) return notFound();

  if (asset.createdById !== user.id) {
    // `role` is free text and an import writes "Parent" or "Student", so both
    // sides are read as family.ts reads them rather than matched in the query.
    const mine = await prisma.familyMember.findMany({
      where: { userId: user.id, leftAt: null },
      select: { familyId: true, role: true },
    });
    const familyIds = mine.filter((m) => PARENT_ROLES.includes(normaliseRole(m.role))).map((m) => m.familyId);
    const guarded = familyIds.length
      ? (
          await prisma.familyMember.findMany({
            where: { familyId: { in: familyIds }, leftAt: null },
            select: { userId: true, role: true },
          })
        ).filter((m) => normaliseRole(m.role) === "student")
      : [];
    const students = [user.id, ...guarded.map((row) => row.userId)];
    const link = await prisma.resourceLink.findFirst({
      where: {
        resource: { assetId: parsed.data.id, isActive: true },
        OR: [{ studentId: { in: students } }, { session: { studentId: { in: students } } }],
      },
      select: { id: true },
    });
    if (!link) return notFound();
  }

  const document = await readDocument(asset.key);
  if (!document) return notFound();

  return new Response(new Uint8Array(document.body.buffer as ArrayBuffer, document.body.byteOffset, document.body.byteLength), {
    status: 200,
    headers: {
      "content-type": document.mimeType,
      "content-disposition": `inline; filename="${sanitiseFilenameForHeader(asset.filename, document.filename)}"`,
      "content-length": String(document.sizeBytes),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
