import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ClassRecordView } from "@/app/(dashboard)/studio/[sessionId]/ClassRecord";
import { NotMigrated, PageTitle, studentButton } from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { loadClassRecord } from "@/lib/student/class-record";

/**
 * One past class, as the student revises from it — the §S2 "What we
 * covered" slot that replaces a recording.
 *
 * Scoped by the loader to the signed-in student's own classes, so another
 * family's class id is a 404 here, not a refusal that confirms it exists.
 *
 * Set in a reading column: this is a page a student reads top to bottom the
 * night before a test, and full-width lines on a laptop are hard to follow.
 * The record itself, and its footnote that classes are not recorded, is the
 * shared `ClassRecordView` the tutor's notes page mounts too.
 */

export const metadata: Metadata = { title: "What we covered" };
export const dynamic = "force-dynamic";

const BACK = { href: "/student/schedule/", label: "Back to Classes" };

/**
 * The reading layout (docs/designstudent.md §7), the same measure the IA / EE
 * draft is set in: 68 characters at 18px. Labels and small print keep their
 * own sizes; the record's own words take these.
 */
const READING = "max-w-[68ch] text-[1.125rem] leading-[1.75]";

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
  if (record.state === "not-migrated") {
    return (
      <div className={`flex flex-col gap-7 ${READING}`}>
        <PageTitle
          title="What we covered"
          actions={
            <Link href={BACK.href} {...studentButton("ghost")}>
              {BACK.label}
            </Link>
          }
        />
        <NotMigrated what="Class records" />
      </div>
    );
  }

  return (
    <div className={READING}>
      <ClassRecordView record={record} back={BACK} />
    </div>
  );
}
