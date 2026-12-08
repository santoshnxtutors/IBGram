import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { isPlaceholderUserId } from "../../_lib/threads";
import { TeamThread } from "../TeamThread";
import { loadTeamThread } from "../team-thread";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team thread | IB Gram Admin" };

/**
 * One team thread, for the people in it: read it, write in it, and see the
 * colleague on the other side of a direct thread arrive and type.
 *
 * Gated like the team chat list, on `convos.send`, and then on the seat:
 * `loadTeamThread` answers null for a thread the viewer is not in, which is a
 * 404 here exactly as for one that does not exist.
 */
export default async function AdminTeamThreadPage({ params }: { params: Promise<{ threadId: string }> }) {
  const ctx = await requireCapability("convos.send");
  const { threadId } = await params;

  // The cutover owner has no `User` row, so no seat in any team thread.
  if (isPlaceholderUserId(ctx.userId)) notFound();

  const { thread, error } = await loadTeamThread(threadId, ctx.userId);

  if (error) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Team chat" title="Team thread" />
        <AdminEmptyState title="Could not open this thread" detail={error} />
      </AdminShell>
    );
  }
  if (!thread) notFound();

  const others = Object.entries(thread.names)
    .filter(([userId]) => userId !== ctx.userId)
    .map(([, name]) => name);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Team chat"
        title={thread.title}
        description={`${thread.direct ? "Direct" : "Group"} · with ${others.join(", ") || "nobody else yet"}${
          thread.status === "active" ? "" : " · closed"
        }`}
      />

      <p style={{ marginBottom: "12px" }}>
        <Link href="/admin/team-chat/" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          ← Back to team chat
        </Link>
      </p>

      <TeamThread thread={thread} viewerId={ctx.userId} />
    </AdminShell>
  );
}
