import { NotMigrated, PageTitle } from "@/components/tutor";
import { SLA_DUE_MINUTES } from "@/lib/threads/types";

import { loadNotifications, TUTOR_EVENTS } from "../_lib/t5-data";
import { supportWindowSentence } from "../_lib/t5-view";
import { MessagesTabs } from "./MessagesTabs";

export const dynamic = "force-dynamic";

export default async function TutorMessagesPage() {
  const notifications = await loadNotifications();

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
    <div className="flex flex-col gap-6">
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
      />
    </div>
  );
}
