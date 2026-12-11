import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { ClassRecordView } from "@/app/(dashboard)/studio/[sessionId]/ClassRecord";
import { NotMigrated } from "@/components/tutor";
import { getServerUser } from "@/lib/auth/server";
import { loadClassRecord } from "@/lib/student/class-record";

/**
 * One class, as it is kept: what the tutor wrote, the boards the room saved
 * and the questions the student pinned.
 *
 * The tutor sees their note whether or not it is shared, because it is
 * theirs — but never the private half here either, which the loader does not
 * select. That box stays on the note desk.
 */

export const metadata: Metadata = { title: "What we covered" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

export default async function TutorClassRecordPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const { sessionId } = await params;
  const record = await loadClassRecord(sessionId, user.id, "tutor");

  if (record.state === "not-found") notFound();
  if (record.state === "not-migrated") return <NotMigrated what="Class records" />;

  return <ClassRecordView record={record} back={{ href: "/tutor/notes/", label: "Back to lesson notes" }} />;
}
