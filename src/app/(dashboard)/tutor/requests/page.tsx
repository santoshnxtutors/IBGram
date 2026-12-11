import type { Metadata } from "next";
import Link from "next/link";

import { EmptyInvite, formatRelative, NotMigrated, tutorButton } from "@/components/tutor";
import type { MatchBlock } from "@/lib/tutor/request-matching";

import { NoTutorYet, WorkFrame } from "../_lib/t2-chrome";
import { requestFeed, tutorContext, workCounts } from "../_lib/t2-data";
import { RequestList, type RequestCard } from "./RequestFeed";

export const metadata: Metadata = { title: "Requests in my subjects" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/** What each wholesale block is called, and the one place that lifts it. */
const BLOCKED: Record<NonNullable<MatchBlock>, { title: string; href: string; cta: string }> = {
  unverified: { title: "Verification comes first", href: "/tutor/profile", cta: "Open my profile" },
  paused: { title: "Your profile is not live", href: "/tutor/settings", cta: "Check my visibility" },
  "off-duty": { title: "You are marked full", href: "/tutor/work", cta: "Start taking students" },
  "no-subjects": { title: "Tell us what you teach", href: "/tutor/profile", cta: "Open my profile" },
};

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
    const block = BLOCKED[feed.verdict.blockedBy];
    return frame(
      <EmptyInvite
        title={block.title}
        action={
          <Link href={block.href} {...tutorButton("primary")}>
            {block.cta}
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
