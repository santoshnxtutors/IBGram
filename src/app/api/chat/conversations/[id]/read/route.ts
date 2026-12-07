import type { NextRequest } from "next/server";
import { getServerUser } from "@/lib/auth/server";
import { markRead } from "@/lib/chat/service";

export const dynamic = "force-dynamic";

/** The viewer has seen the other side's messages in this thread. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getServerUser();
  if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });
  if (!(await markRead(user.id, (await params).id))) {
    return Response.json({ error: "Conversation not found." }, { status: 404 });
  }
  return Response.json({ ok: true });
}
