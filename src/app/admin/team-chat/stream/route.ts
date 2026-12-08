import type { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { subscribe } from "@/lib/threads/hub";

import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { TEAM_DIRECT, isPlaceholderUserId } from "../../_lib/threads";

/**
 * Team chat, live: new lines, presence and typing over Server-Sent Events.
 *
 * The staff twin of `/api/threads/stream`, and under `/admin` for one reason:
 * the console's session cookie is scoped to `/admin`, so a stream at `/api`
 * would never see who is asking. Everything after the gate is shared — the one
 * poller per process in `@/lib/threads/hub`, its heartbeat, its jittered
 * `retry:` and its lifetime — and so are the headers that matter behind the
 * CloudPanel proxy (see that route for why each is there).
 *
 * `?c=<thread>` is one team thread the viewer is IN: its lines whole, and for
 * a direct thread the colleague's presence and typing. A group has no single
 * other person, so it reports none. No `c` is the viewer's own channel, which
 * the team chat list holds open to know when to refresh.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("convos.send", { reading: true });
  if (isResponse(ctx)) return ctx;
  // The cutover owner has no `User` row, so no seat in any thread to stream.
  if (isPlaceholderUserId(ctx.userId)) return Response.json({ error: "Not found." }, { status: 404 });

  const thread = request.nextUrl.searchParams.get("c")?.trim() || null;

  // Authorised before the stream opens, as on the dashboard route: a stream
  // that opens and then closes reads as a network fault, not a refusal.
  let otherId: string | null = null;
  if (thread) {
    let seat;
    try {
      seat = await prisma.threadParticipant.findFirst({
        where: { threadId: thread, userId: ctx.userId, leftAt: null, thread: { kind: "team" } },
        select: {
          thread: {
            select: {
              contextType: true,
              participants: { where: { leftAt: null, NOT: { userId: ctx.userId } }, select: { userId: true }, take: 1 },
            },
          },
        },
      });
    } catch {
      // The page polls, backing off, until it opens the stream again.
      return Response.json({ error: "Live updates are unavailable for a moment." }, { status: 503 });
    }
    if (!seat) return Response.json({ error: "Not found." }, { status: 404 });
    otherId = seat.thread.contextType === TEAM_DIRECT ? (seat.thread.participants[0]?.userId ?? null) : null;
  }

  const encoder = new TextEncoder();
  let unsubscribe = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      unsubscribe = subscribe({
        userId: ctx.userId,
        thread,
        otherId,
        write(chunk) {
          try {
            controller.enqueue(encoder.encode(chunk));
            return true;
          } catch {
            return false;
          }
        },
        close() {
          try {
            controller.close();
          } catch {
            /* already closed by the runtime */
          }
        },
      });
      request.signal.addEventListener("abort", () => unsubscribe());
    },
    cancel() {
      unsubscribe();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
