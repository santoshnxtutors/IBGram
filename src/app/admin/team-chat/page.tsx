import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import { loadTeamChat } from "../_lib/threads";
import { MetricRail, Section } from "../_ui/page-shell";
import {
  StaffAnnouncements,
  StaffBroadcastComposer,
  TeamChatLive,
  TeamThreadList,
  TeamThreadStarters,
} from "./TeamChatPanels";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team chat | IB Gram Admin" };

/**
 * Staff-only threads: direct, groups, and announcements with "Got it".
 *
 * Scoped to the signed-in person's own threads by `loadTeamChat`, which takes
 * no staff id — reading somebody else's conversation is `/admin/conversations`,
 * where the read is logged. Team chat is not a back door around that log.
 *
 * Gated on `convos.send` because this surface is for talking, and reading it
 * without being able to answer is not a thing anybody wants. The announcement
 * composer is gated separately on `broadcast.send`, so a manager can use team
 * chat and cannot announce to the whole company.
 *
 * Each thread opens at `/admin/team-chat/<id>/`, with a composer, presence and
 * typing; this list refreshes itself from `/admin/team-chat/stream/`.
 */

export default async function AdminTeamChatPage() {
  await requireCapability("convos.send");

  const [data, mayAnnounce] = await Promise.all([loadTeamChat(), can("broadcast.send")]);

  const unread = data.threads.filter((thread) => thread.unread).length;
  const awaiting = data.announcements.filter((row) => !row.acknowledgedByMe).length;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title="Team chat"
        description="Direct threads, groups, and announcements the whole team has to acknowledge."
      />

      <MetricRail
        metrics={[
          { label: "Your threads", value: data.threads.length },
          { label: "Unread", value: unread },
          { label: "Announcements", value: data.announcements.length },
          { label: "Awaiting your “Got it”", value: awaiting },
        ]}
      />

      {data.error ? (
        <AdminEmptyState title="Team chat is not available" detail={data.error} />
      ) : (
        <>
          <TeamChatLive />
          <TeamThreadStarters staff={data.staff} />

          <Section label="Your threads">
            <TeamThreadList threads={data.threads} />
          </Section>

          <Section label="Announcements">
            <StaffAnnouncements rows={data.announcements} />
          </Section>

          {mayAnnounce && <StaffBroadcastComposer recipients={Math.max(0, data.staff.length - 1)} />}
        </>
      )}
    </AdminShell>
  );
}
