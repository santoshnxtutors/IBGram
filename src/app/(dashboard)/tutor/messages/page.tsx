import { NotMigrated, PageTitle } from "@/components/tutor";
import { getServerUser } from "@/lib/auth/server";
import { SLA_DUE_MINUTES } from "@/lib/threads/types";

import { ParentThreads } from "../../parent/_components/ParentThreads";
import { tutorDesk } from "../../parent/_lib/parent-threads";
import { loadNotifications, TUTOR_EVENTS } from "../_lib/t5-data";
import { supportWindowSentence } from "../_lib/t5-view";
import { MessagesTabs } from "./MessagesTabs";

export const dynamic = "force-dynamic";

const TABS = ["threads", "parents", "alerts"] as const;

export default async function TutorMessagesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const asked = (await searchParams).tab;
  const initialTab = TABS.find((tab) => tab === asked) ?? "threads";
  const user = await getServerUser();
  const [notifications, desk] = await Promise.all([loadNotifications(), user ? tutorDesk(user.id) : null]);

  /**
   * Prefix → human group, built from the event catalogue rather than typed out
   * here. `Notification.kind` is dotted and stable ("class.cancelled"), so its
   * first segment is already the grouping; taking the label from `EVENTS`
   * keeps one source for the words.
   */
  const groupLabels: Record<string, string> = {};
  for (const event of TUTOR_EVENTS) {
    const prefix = event.type.split(".")[0];
    if (prefix && !groupLabels[prefix]) groupLabels[prefix] = event.group;
  }

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Messages"
        lede="Your students and their parents, IB Gram operations, and everything the platform has told you."
      />

      {notifications?.missing && <NotMigrated what="the notifications tables" />}

      <MessagesTabs
        rows={notifications?.rows ?? []}
        unread={notifications?.unread ?? 0}
        preferences={notifications?.preferences ?? []}
        events={TUTOR_EVENTS.map((event) => ({ type: event.type, label: event.label, group: event.group, wired: event.wired === true }))}
        groupLabels={groupLabels}
        supportWindow={supportWindowSentence(SLA_DUE_MINUTES)}
        initialTab={initialTab}
        parentsWaiting={desk?.state === "ready" ? desk.lines.filter((line) => line.awaitingYou && !line.closedReason).length : 0}
        parents={
          desk?.state === "ready" ? (
            <ParentThreads
              side="tutor"
              lines={desk.lines}
              startable={desk.startable}
              now={desk.now}
              empty="No parent can be messaged yet. A parent appears here once their child has a class with you and has shared their messages with them."
            />
          ) : desk?.state === "not-migrated" ? (
            <NotMigrated what="messages with parents" />
          ) : null
        }
      />
    </div>
  );
}
