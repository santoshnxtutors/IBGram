import type { NextRequest } from "next/server";
import { getServerUser } from "@/lib/auth/server";
import { startClass } from "@/lib/chat/service";

export const dynamic = "force-dynamic";

/**
 * The tutor schedules a class from the chat and posts it as a card.
 *
 * This replaced `/meet/`, which minted a Google Meet link through the calendar
 * API. The Studio is built, so a class is now a real `TeachingSession` with a
 * `StudioRoom` — which means it also appears on both timetables, feeds
 * attendance and earnings, and is something the product can reason about,
 * where a Meet URL in a chat bubble was not.
 *
 * teacherplan.md §7 Phase T6, "Done when": *"a tutor teaches a paid class in
 * it and does not ask for the Meet link."*
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getServerUser();
  if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const result = await startClass(user.id, (await params).id, {
    startsAt: typeof body?.startsAt === "string" ? body.startsAt : null,
    minutes: Number(body?.minutes) || 60,
    note: typeof body?.note === "string" ? body.note : "",
    subject: typeof body?.subject === "string" ? body.subject : "",
  });

  if ("error" in result) {
    const notFound = result.error === "NOT_FOUND";
    return Response.json({ error: notFound ? "Conversation not found." : result.error }, { status: notFound ? 404 : 400 });
  }
  return Response.json(result);
}
