import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageTitle } from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import {
  STUDENT_EVENTS,
  loadStudentNotificationSettings,
  loadStudentSupport,
} from "@/lib/student/support-loader";

import { MessagesSurface } from "./_components/MessagesSurface";

/**
 * Messages (studentplan.md §5, Phase S4).
 *
 * A server component. The two loaders read with the viewer's own id on the
 * server and `visibleThreads()` is applied there, so no thread id from a
 * client ever decides what comes back — the security boundary is not a
 * component's job. The tutoring chat below is still `DashboardThreads` against
 * `/api/chat/*`, exactly as it was: §2.1 says the chat survives untouched.
 *
 * `now` is read once, here, and passed into the loader. The SLA figure on the
 * support thread is therefore the page's clock; no presentational component
 * calls `Date.now()` and starts disagreeing with it.
 */
export const metadata: Metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this tab within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the student changes runs
 * a server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

export default async function StudentMessagesPage() {
  const user = await getServerUser();
  if (!user) redirect("/login");

  /**
   * Both loaders, in parallel, and neither can take the other down: `Thread`
   * and `NotificationPreference` migrate separately, so each guards its own
   * tables and the page renders whichever half exists.
   */
  const [support, settings] = await Promise.all([
    loadStudentSupport({ userId: user.id, accountType: user.accountType }, new Date()),
    loadStudentNotificationSettings(user.id),
  ]);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageTitle
        title="Messages"
        lede="Your tutors, the IBGram team, and what we email you about."
      />
      <MessagesSurface support={support} settings={settings} events={STUDENT_EVENTS} />
    </div>
  );
}
