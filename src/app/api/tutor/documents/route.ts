import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { isMissingTableError } from "@/app/admin/_lib/access";
import { PRIVATE_ROOT } from "@/app/admin/_lib/documents";

export const dynamic = "force-dynamic";

/**
 * A tutor sends one verification document: ID front, ID back or degree.
 *
 * The checklist on /tutor/verification posts here (multipart `file` + `kind`)
 * and shows our `error` sentence to the tutor word for word, so every refusal
 * below says what to do next.
 *
 * The file goes to storage/private, not public/: these are passport and
 * Aadhaar scans, and anything under public/ is served to whoever has the URL.
 * The only way back out is /admin/api/documents/<storageKey>, which needs
 * `tutors.verify` and logs every view. The new row starts as "pending", which
 * is what puts it in the verification desk's queue.
 */

const KINDS: ReadonlySet<string> = new Set(["id-front", "id-back", "degree"]);

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Unreviewed files per document kind. More than one, because a tutor re-sends a
 * blurry scan before anyone has looked; with no cap, a loop of uploads fills the
 * disk and buries the verification desk's queue.
 */
const MAX_PENDING_PER_KIND = 3;

/**
 * The stored name takes its extension from this map, never from the tutor's
 * filename: the document route picks the Content-Type it serves from the key's
 * extension, so a file called "scan.html" must not be stored as one.
 */
const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};

export async function POST(request: Request) {
  const user = await getServerUser();
  if (!user) {
    return jsonNoStore({ error: "Your session has ended. Sign in again, then upload the file." }, { status: 401 });
  }
  if (user.accountType !== "tutor") {
    return jsonNoStore({ error: "Only tutor accounts can send verification documents." }, { status: 403 });
  }

  const tutor = await prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: { id: true },
  });
  if (!tutor) return jsonNoStore({ error: "Create your tutor profile first." }, { status: 404 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonNoStore({ error: "We could not read that upload. Please choose the file again." }, { status: 400 });
  }

  const kind = form.get("kind");
  if (typeof kind !== "string" || !KINDS.has(kind)) {
    return jsonNoStore(
      { error: "We could not tell which document this is. Reload the page and upload it again." },
      { status: 400 },
    );
  }

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return jsonNoStore({ error: "That file arrived empty. Please choose it again." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return jsonNoStore({ error: "That file is over 10MB. Please send a smaller scan." }, { status: 413 });
  }
  // Object.hasOwn: `file.type` is whatever the browser claimed, and a plain
  // lookup of "constructor" reads through to Object.prototype.
  if (!Object.hasOwn(EXTENSION_BY_TYPE, file.type)) {
    return jsonNoStore(
      { error: "We only take JPG, PNG, WebP or PDF. Please save the scan as one of those and try again." },
      { status: 415 },
    );
  }

  const pending = await prisma.tutorVerification
    .count({ where: { tutorId: tutor.id, kind, status: "pending" } })
    // An unmigrated table holds nothing; the create below answers that case.
    .catch((error: unknown) => (isMissingTableError(error) ? 0 : Promise.reject(error)));
  if (pending >= MAX_PENDING_PER_KIND) {
    return jsonNoStore(
      {
        error: `You have already sent this document ${MAX_PENDING_PER_KIND} times and those files are waiting for review. Please wait for the team to check them before sending another.`,
      },
      { status: 429 },
    );
  }

  const name = `${Date.now()}-${randomUUID()}${EXTENSION_BY_TYPE[file.type]}`;
  const dir = path.join(PRIVATE_ROOT, "tutor-verifications", tutor.id);
  const stored = path.join(dir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(stored, Buffer.from(await file.arrayBuffer()));

  try {
    await prisma.tutorVerification.create({
      data: {
        tutorId: tutor.id,
        kind,
        // A URL path under /admin/api/documents/, so forward slashes on every platform.
        storageKey: `tutor-verifications/${tutor.id}/${name}`,
        filename: file.name.slice(0, 200),
        mimeType: file.type,
        sizeBytes: file.size,
      },
    });
  } catch (error) {
    // No row, no way to the file: no reviewer could ever open it and nothing
    // would ever delete it. Take it back off the disk.
    await unlink(stored).catch(() => undefined);
    if (isMissingTableError(error)) {
      return jsonNoStore(
        { error: "Document uploads are not switched on here yet, so nothing was saved. Please try again later." },
        { status: 503 },
      );
    }
    throw error;
  }

  return jsonNoStore({ ok: true });
}
