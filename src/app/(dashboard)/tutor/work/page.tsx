import type { Metadata } from "next";
import Link from "next/link";

import { EmptyInvite, Section, tutorButton } from "@/components/tutor";
import { formatRelative } from "@/components/tutor";

import { NoTutorYet, WorkFrame } from "../_lib/t2-chrome";
import { demoQueue, tutorContext, workCounts } from "../_lib/t2-data";
import { DemoAsks, DemoQueue, DutyStrip, type DemoAsk, type DemoCard } from "./WorkDesk";

export const metadata: Metadata = { title: "Waiting on you" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * Waiting on you (teacherplan.md §T2).
 *
 * Duty and demo requests. The other three work surfaces are lists of their
 * own; this one is the controls plus the only queue with a clock on it — a
 * demo request a tutor has not answered is a family waiting, and it is the
 * thing most directly costing money today.
 *
 * Relative times are formatted HERE, on the server, and passed down as
 * strings. Working them out in the client component would read the clock
 * during render and paint a different number on hydration than on the server
 * pass.
 */
export default async function TutorWorkPage() {
  const ctx = await tutorContext();
  if (!ctx) return <NoTutorYet current="work" />;

  const now = new Date();
  const [counts, demos] = await Promise.all([workCounts(ctx), demoQueue(ctx)]);

  const waiting: DemoCard[] = demos.waiting.map((demo) => ({
    id: demo.id,
    subject: demo.subject,
    scheduledAt: demo.scheduledAt.toISOString(),
    studentName: demo.studentName,
    notes: demo.notes,
    askedAgo: formatRelative(demo.askedAt, now),
    stale: demo.scheduledAt.getTime() <= now.getTime(),
  }));

  const asks: DemoAsk[] = demos.unbooked.map((ask) => ({
    id: ask.id,
    subject: ask.subject,
    preferredAt: ask.preferredAt.toISOString(),
    studentName: ask.studentName,
    notes: ask.notes,
    askedAgo: formatRelative(ask.askedAt, now),
    stale: ask.preferredAt.getTime() <= now.getTime(),
  }));

  return (
    <WorkFrame
      current="work"
      counts={counts}
      title="Waiting on you"
      lede="Answer a demo request and the classroom and chat open straight away. Decline with a reason and the family knows where they stand."
      actions={
        <Link href="/tutor/schedule" {...tutorButton("ghost")}>
          All classes
        </Link>
      }
    >
      <DutyStrip duty={ctx.duty} />

      {asks.length > 0 && <DemoAsks asks={asks} />}

      {waiting.length > 0 ? (
        <DemoQueue demos={waiting} />
      ) : asks.length > 0 ? (
        // Deliberately no empty state: "nothing waiting on you" directly under
        // a list of families waiting on this tutor would be a lie on the page.
        null
      ) : (
        <Section label="Demo requests · 0">
          <EmptyInvite
            title="Nothing waiting on you"
            action={
              <Link href="/tutor/requests" {...tutorButton("primary")}>
                See open requests
              </Link>
            }
          >
            {demos.upcoming.length > 0
              ? `You have answered everything. ${demos.upcoming.length} accepted ${
                  demos.upcoming.length === 1 ? "demo is" : "demos are"
                } on your classes page.`
              : "Demo requests from families land here. The faster you answer, the better your reply-speed measure and the more matching sends your way."}
          </EmptyInvite>
        </Section>
      )}
    </WorkFrame>
  );
}
