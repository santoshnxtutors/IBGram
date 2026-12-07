import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { ClassRecordView } from "@/app/(dashboard)/studio/[sessionId]/ClassRecord";
import { NotMigrated } from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { loadClassRecord } from "@/lib/student/class-record";

/**
 * One past class, as the student revises from it — the §S2 "What we
 * covered" slot that replaces a recording.
 *
 * Scoped by the loader to the signed-in student's own classes, so another
 * family's class id is a 404 here, not a refusal that confirms it exists.
 */

export const metadata: Metadata = { title: "What we covered" };
export const dynamic = "force-dynamic";

export default async function StudentClassRecordPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const { sessionId } = await params;
  const record = await loadClassRecord(sessionId, user.id, "student");

  if (record.state === "not-found") notFound();
  if (record.state === "not-migrated") return <NotMigrated what="Class records" />;

  return <ClassRecordView record={record} back={{ href: "/student/schedule/", label: "Back to Classes" }} />;
}
