import type { Metadata } from "next";
import Link from "next/link";

import { EmptyInvite, NotMigrated, PageTitle, tutorButton } from "@/components/tutor";

import { AttendanceBoard } from "./AttendanceBoard";
import { TeachingNav } from "../_lib/teaching-nav";
import { loadAttendanceQueue, tutorScope } from "../_lib/t3-data";

export const metadata: Metadata = { title: "Attendance" };
export const dynamic = "force-dynamic";

export default async function TutorAttendancePage() {
  const scope = await tutorScope();

  const queue = scope ? await loadAttendanceQueue(scope, new Date()) : null;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title="Attendance"
        lede="One tap per student. Marking a class updates the family's remaining sessions, your pending earnings and their notification at the same moment — and marking the same thing twice changes nothing."
        actions={
          <Link href="/tutor/notes" {...tutorButton("ghost")}>
            Write up a class
          </Link>
        }
      >
        <TeachingNav />
      </PageTitle>

      {!scope ? (
        <EmptyInvite title="Your tutor profile is not set up yet">
          Attendance appears here once your profile exists and you have classes against it.
        </EmptyInvite>
      ) : queue === "migration-pending" ? (
        <NotMigrated what="Attendance" />
      ) : (
        <AttendanceBoard queue={queue!} />
      )}
    </div>
  );
}
