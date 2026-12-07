import type { NextRequest } from "next/server";
import { getServerUser } from "@/lib/auth/server";
import { postAttachment } from "@/lib/chat/service";
import type { Upload } from "@/lib/uploads";

export const dynamic = "force-dynamic";

/**
 * Upload a photo, file or voice note straight into the thread.
 *
 * The file IS the request body — its name in `X-File-Name`, its type in
 * `Content-Type`, a caption and a quoted message in the query — and it is
 * written to disk as it arrives. A multipart form cannot be: `formData()`
 * holds the whole body in memory before handing over the first byte. That path
 * stays only for a tab opened before this shipped.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getServerUser();
  if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });

  const query = request.nextUrl.searchParams;
  let caption = query.get("caption") ?? "";
  let replyToId = query.get("replyToId") || null;
  let file: Upload | null = null;

  if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    const field = form?.get("file");
    if (field instanceof File) file = field;
    caption = form?.get("caption")?.toString() ?? "";
    replyToId = form?.get("replyToId")?.toString() || null;
  } else if (request.body) {
    const body = request.body;
    let name = "";
    try {
      name = decodeURIComponent(request.headers.get("x-file-name") ?? "");
    } catch {
      // A malformed name is no name; the type allow-list then refuses it.
    }
    file = {
      name,
      type: request.headers.get("content-type") ?? "",
      // What the client declared, for an early refusal. The limit itself is counted on the bytes.
      size: Number(request.headers.get("content-length")),
      stream: () => body,
    };
  }
  if (!file) return Response.json({ error: "A file is required." }, { status: 400 });

  const result = await postAttachment(user.id, (await params).id, file, caption, replyToId);
  if ("error" in result) {
    const notFound = result.error === "NOT_FOUND";
    return Response.json({ error: notFound ? "Conversation not found." : result.error }, { status: notFound ? 404 : 400 });
  }
  return Response.json(result);
}
