import type { NextRequest } from "next/server";

import { getServerUser } from "@/lib/auth/server";
import { ATTACHMENT_MAX_BYTES } from "@/lib/chat/service";
import { loadClassroomChat, postClassroomMessage, unsendClassroomMessage } from "@/lib/studio/classroom-chat";

/**
 * The classroom's chat, on the shared thread stack — see `classroom-chat.ts`.
 *
 * A route rather than server actions because of attachments. A server action's
 * body is capped at 1 MB, and a phone photo of a worked answer is three; the
 * dashboard's own chat uploads through a route for the same reason. Read,
 * send and unsend sit together so there is one place that reads the session.
 *
 * The user is always the session's, never a parameter: anybody can call this
 * with any session id, and the roster check in `classroom-chat.ts` is what
 * turns that into "only the people in this class".
 */

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ sessionId: string }> };

const SIGNED_OUT = { error: "Sign in again to use the class chat." };

/** What may travel with the file in one upload: the caption, the part headers and the boundaries. */
const ENVELOPE_BYTES = 64 * 1024;

export async function GET(request: NextRequest, { params }: Params) {
  const user = await getServerUser();
  if (!user?.id) return Response.json(SIGNED_OUT, { status: 401 });

  // The cursor an earlier read handed back; anything unreadable is a full read.
  const since = new Date(request.nextUrl.searchParams.get("since") ?? "");
  const result = await loadClassroomChat((await params).sessionId, user.id, {
    markRead: request.nextUrl.searchParams.get("read") === "1",
    since: Number.isNaN(since.getTime()) ? null : since,
  });
  return result.ok ? Response.json(result) : Response.json({ error: result.error }, { status: result.status });
}

/** A JSON body is a line of text; a multipart one is a file with an optional caption. */
export async function POST(request: NextRequest, { params }: Params) {
  const user = await getServerUser();
  if (!user?.id) return Response.json(SIGNED_OUT, { status: 401 });
  const { sessionId } = await params;

  let input: { body: string; file?: File; replyToId: string | null };
  if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    // `formData()` holds the whole upload in memory, so one that says it is too
    // big is refused unread. A header that is missing or lies gets past this
    // and is caught on the file's own size, with the same words, in
    // `postClassroomMessage`.
    if (Number(request.headers.get("content-length")) > ATTACHMENT_MAX_BYTES + ENVELOPE_BYTES) {
      return Response.json(
        { error: `Files must be under ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB.` },
        { status: 413 },
      );
    }
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return Response.json({ error: "Choose a file to send." }, { status: 400 });
    const caption = form?.get("caption");
    const replyToId = form?.get("replyToId");
    input = {
      body: typeof caption === "string" ? caption : "",
      file,
      replyToId: typeof replyToId === "string" && replyToId ? replyToId : null,
    };
  } else {
    const json = await request.json().catch(() => null);
    if (typeof json?.body !== "string") return Response.json({ error: "Write a message first." }, { status: 400 });
    input = { body: json.body, replyToId: typeof json.replyToId === "string" ? json.replyToId : null };
  }

  const result = await postClassroomMessage(sessionId, user.id, input);
  return result.ok ? Response.json(result) : Response.json({ error: result.error }, { status: result.status });
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const user = await getServerUser();
  if (!user?.id) return Response.json(SIGNED_OUT, { status: 401 });

  const result = await unsendClassroomMessage(
    (await params).sessionId,
    user.id,
    request.nextUrl.searchParams.get("message") ?? "",
  );
  return result.ok ? Response.json(result) : Response.json({ error: result.error }, { status: result.status });
}
