import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import "katex/dist/katex.min.css";
import "@/components/student/theme.css";
import "@/components/resources/resources.css";

import { ExamRoom } from "@/components/resources/suite/ExamRoom";
import { TrialNoPrint } from "@/components/resources/TrialBar";
import { Watermark } from "@/components/resources/Watermark";
import { getServerUser } from "@/lib/auth/server";
import { watermarkOrg } from "@/lib/resources/licenses";
import { dpCourseOf } from "@/lib/resources/programme";
import { toView } from "@/lib/resources/questions";
import { remarksOf } from "@/lib/resources/remarks-db";
import { isLive, mockOf, openSitting, serverNow, sittingQuestions } from "@/lib/resources/sitting";
import { openSuite } from "@/lib/resources/suite";
import { trialOf } from "@/lib/resources/trial-gate";
import { isDp } from "@/lib/resources/types";
import { studentCode } from "@/lib/resources/watermark";
import { loginPath } from "@/lib/return-to";

/**
 * The full-screen mock exam room, outside the dashboard frame on purpose: no
 * sidebar, no notifications, nothing but the paper. Questions are sent only
 * once a sitting is running (Begin starts it on the server), so nobody reads
 * the paper before the clock starts. Every request re-checks access.
 */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Exam room", robots: { index: false, follow: false } };

type Props = { params: Promise<{ slug: string; mock: string }> };

export default async function ExamPage({ params }: Props) {
  const { slug, mock: mockKey } = await params;
  const user = await getServerUser();
  if (!user) redirect(loginPath(`/exam/${slug}/${mockKey}/`));

  const open = await openSuite(user.id, slug);
  if (!open || open.years.length === 0) redirect(`/student/resources/${slug}/`);
  const mock = mockOf(open, mockKey);
  if (!mock) notFound();

  const sitting = await openSitting(user.id, open.pool.id, mock.key);
  const live = sitting && isLive(sitting) ? sitting : null;
  const resume = live
    ? {
        id: live.id,
        endsAt: live.endsAt.toISOString(),
        questions: (await sittingQuestions(open, live)).map(toView),
        answers: live.answers,
        flags: live.flags,
        now: serverNow(),
      }
    : null;

  // A trial prints nothing (the counter and the limits live on the course page and in the actions).
  const trial = await trialOf(user, open).catch(() => null);
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || "IBGram student";
  const remarks = (await remarksOf(user.id, open.pool.id)).map(({ questionId, updatedAt, ...r }) => ({ ref: questionId, topic: null, title: "Question", detail: "Mock exam", ...r, at: updatedAt.toISOString() }));
  return (
    <div className="student-ui">
      <ExamRoom
        slug={slug}
        mockKey={mock.key}
        title={mock.title}
        minutes={mock.minutes}
        candidate={name}
        code={studentCode(user.id)}
        backHref={`/student/resources/${slug}/?tab=mocks`}
        resume={resume}
        remarks={remarks}
        subject={open.pool.subject}
        programme={open.pool.programme}
        course={isDp(open.pool.programme) ? (dpCourseOf(open.pool) ?? dpCourseOf(open.product)) : null}
      />
      <Watermark userId={user.id} name={name} org={await watermarkOrg(user.id, slug)} />
      {trial && <TrialNoPrint />}
    </div>
  );
}
