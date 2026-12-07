import type { Metadata } from "next";
import Link from "next/link";

import { EmptyInvite, formatRelative, NotMigrated, tutorButton } from "@/components/tutor";

import { NoTutorYet, WorkFrame } from "../_lib/t2-chrome";
import { requestFeed, tutorContext, workCounts } from "../_lib/t2-data";
import { RequestList, type RequestCard } from "./RequestFeed";

export const metadata: Metadata = { title: "Requests in my subjects" };
export const dynamic = "force-dynamic";

/**
 * Requests in my subjects (teacherplan.md §T2) — the live feed.
 *
 * Everything on screen is a `MaskedRequest`. The student's name, email and
 * phone are read inside `requestFeed`, handed to `matchOpenRequests`, and
 * dropped by `maskRequest` before anything is returned: the shape that reaches
 * this file has no `student` property to render.
 *
 * `verdict.emptyReason` is rendered rather than an empty box. An unverified or
 * off-duty tutor is NOT shown "no requests match you" — that reads as "the
 * platform has no work", when the truth is that they have switched themselves
 * off, which is a thing they can undo in one tap.
 */
export default async function TutorRequestsPage() {
  const ctx = await tutorContext();
  if (!ctx) return <NoTutorYet current="requests" />;

  const now = new Date();
  const [counts, feed] = await Promise.all([workCounts(ctx), requestFeed(ctx)]);

  const frame = (children: React.ReactNode) => (
    <WorkFrame
      current="requests"
      counts={counts}
      title="Requests in my subjects"
      lede="Open asks from families that match your subjects, curricula, area and mode. Names stay hidden until one accepts you."
      actions={
        <Link href="/tutor/profile" {...tutorButton("ghost")}>
          Edit what I teach
        </Link>
      }
    >
      {children}
    </WorkFrame>
  );

  if (feed.state === "not-migrated") {
    return frame(<NotMigrated what="The student request feed" />);
  }

  if (feed.verdict.blockedBy) {
    return frame(
      <EmptyInvite
        title={
          feed.verdict.blockedBy === "unverified"
            ? "Verification comes first"
            : feed.verdict.blockedBy === "off-duty"
              ? "You are marked full"
              : "Tell us what you teach"
        }
        action={
          <Link
            href={feed.verdict.blockedBy === "off-duty" ? "/tutor/work" : "/tutor/profile"}
            {...tutorButton("primary")}
          >
            {feed.verdict.blockedBy === "off-duty" ? "Start taking students" : "Open my profile"}
          </Link>
        }
      >
        {feed.verdict.emptyReason}
      </EmptyInvite>,
    );
  }

  const requests: RequestCard[] = feed.entries.map(({ request, blockedReason }) => ({
    id: request.id,
    subjectName: request.subjectName,
    curriculum: request.curriculum,
    grade: request.grade,
    mode: request.mode,
    areaName: request.areaName,
    budgetBand: request.budgetBand,
    urgency: request.urgency,
    studentInitial: request.studentInitial,
    // Formatted on the server: a relative time worked out during a client
    // render is impure and differs between the server pass and hydration.
    askedAgo: formatRelative(request.createdAt, now),
    blockedReason,
  }));

  return frame(<RequestList requests={requests} />);
}
