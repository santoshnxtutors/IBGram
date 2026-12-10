import type { NextRequest } from "next/server";

import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { findVerificationByKey, readDocument, recordDocumentView } from "../../../_lib/documents";
import { inTerritory } from "../../../_lib/record-scope";

export const dynamic = "force-dynamic";

/**
 * The only way to read a private document.
 *
 * Resumes and tutor documents were served statically out of `public/uploads`,
 * so any URL was readable by anyone and no read left a trace. They now sit in
 * `storage/private` and come out through here, behind a session, a capability
 * and a log line.
 *
 * Everything refuses with 404, never 403 — the console's convention, and here
 * it also means a prober cannot tell "this key exists but you may not read it"
 * from "no such key", which would otherwise confirm a candidate applied.
 */
function notFound(): Response {
  return new Response(JSON.stringify({ error: "Not found." }), {
    status: 404,
    headers: { "content-type": "application/json", "cache-control": "private, no-store" },
  });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ key: string[] }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("people.view", { reading: true });
  if (isResponse(ctx)) return ctx;

  const { key: segments } = await params;
  // Next has already percent-decoded each segment, which is why
  // `resolveStorageKey` rejects a literal "%" rather than decoding again.
  const key = (Array.isArray(segments) ? segments : []).join("/");

  // A work item's proof follows the item's record reach, so someone who sees
  // only their own work cannot open the files on a colleague's.
  const proof = /^work-proof\/([^/]+)\//.exec(key);
  if (proof && !(await inTerritory(ctx, "workItem", proof[1]!))) return notFound();

  // Keyed on the TutorVerification row, not on a path prefix, because the
  // verification desk has not fixed a storage layout yet and guessing one here
  // would gate on a convention nothing enforces. The consequence is that a
  // document whose row was deleted falls back to `people.view` — acceptable
  // only because the key carries a UUID, so it cannot be guessed, and
  // `readDocument` 404s anything no longer on disk.
  const verification = await findVerificationByKey(key);
  if (verification) {
    // An ID scan or a degree certificate is a heavier read than a contact row,
    // so it takes the capability the verification desk itself runs on.
    const verifyCtx = await requireCapabilityForApi("tutors.verify", { reading: true });
    if (isResponse(verifyCtx)) return verifyCtx;
  }

  const document = await readDocument(key);
  if (!document) return notFound();

  // Logged before a single byte leaves. A document shown but not recorded is
  // the failure this route exists to prevent, so a logging failure answers 404
  // rather than serving the file anyway.
  try {
    await recordDocumentView({
      verificationId: verification?.id ?? null,
      key,
      reason: request.nextUrl.searchParams.get("reason"),
    });
  } catch {
    return notFound();
  }

  // A view over the same memory, not a copy. `BodyInit` wants a
  // `Uint8Array<ArrayBuffer>`, which a Node Buffer is not by type — and
  // `new Uint8Array(buffer)` would satisfy it only by duplicating every byte of
  // the file. The cast is safe because `fs.readFile` never hands back a
  // SharedArrayBuffer-backed Buffer, which is the only case it excludes.
  const body = new Uint8Array(
    document.body.buffer as ArrayBuffer,
    document.body.byteOffset,
    document.body.byteLength,
  );

  return new Response(body, {
    status: 200,
    headers: {
      // From the extension allow-list, never from the row the uploader's
      // browser filled in.
      "content-type": document.mimeType,
      "content-disposition": `inline; filename="${document.filename}"`,
      "content-length": String(document.sizeBytes),
      // A private document must not sit in a shared proxy or on disk.
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
