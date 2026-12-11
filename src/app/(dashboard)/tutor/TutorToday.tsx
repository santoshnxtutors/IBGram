"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, ExternalLink } from "lucide-react";

import {
  EmptyInvite,
  MetricRail,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  SplitColumns,
  StandingPanel,
  TodayColumn,
  tutorButton,
  type Metric,
  type StandingMeasure,
  type TodayClass,
} from "@/components/tutor";
import { DayRibbon, ribbonSummary } from "@/components/tutor/day-ribbon";
import { HideAmounts } from "@/components/tutor/hide-amounts";
import { useCurrentUser } from "@/lib/auth/useCurrentUser";
import { isValidTimeZone } from "@/lib/sessions/timezone";
import { NotShownNotice, useViewingAs } from "@/components/dashboard/ViewingAs";
import { fetchMyBookings, type Booking } from "@/lib/bookings/api";
import { fetchTutorOverview, type TutorOverview } from "@/lib/tutor/overview";
import type { loadPayStrip } from "./_lib/t1-actions";
import type { loadStandingPanel } from "./_lib/t5-actions";
import type { loadTodayClasses } from "./_lib/t3-actions";
import type { SupplyItem, TodayWork } from "./_lib/t3-today";
import type { NeedsYouItem } from "./_lib/t3-rules";

/**
 * The client half of `/tutor`: the clock, and the two reads that still come
 * from the browser. The pay strip, the standing panel and today's classes are
 * loaded by `page.tsx` on the server, together, and arrive here as props.
 */

export type TodayLoad = Awaited<ReturnType<typeof loadTodayClasses>>;
export type PayLoad = Awaited<ReturnType<typeof loadPayStrip>>["strip"];
export type StandingLoad = Awaited<ReturnType<typeof loadStandingPanel>>;

export function TutorToday({
  pay,
  standingLive,
  classes,
  work,
}: {
  /** Open requests for an empty day, and what is waiting on the tutor. Null when it could not be read. */
  work: TodayWork | null;
  /** T1's strip, net of commission. Null is "we cannot tell you", never a zero. */
  pay: PayLoad;
  /**
   * The REAL standing measures, or null when they could not be built. Null is
   * "we cannot tell you", not "band 0": a zero band would be a verdict.
   */
  standingLive: StandingLoad;
  classes: TodayLoad;
}) {
  const router = useRouter();
  const { user } = useCurrentUser();
  // Under view-as the two browser loads below would be the staff member's own.
  const viewing = useViewingAs();

  const [overview, setOverview] = useState<TutorOverview | null>(null);
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  // One clock for the whole column, ticked once a minute — the row actions
  // turn over on their own without the tutor reloading the page.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // Students who land here are routed to their own dashboard.
  useEffect(() => {
    if (user?.accountType === "student") router.replace("/student");
  }, [user, router]);

  useEffect(() => {
    if (viewing) return;
    let live = true;
    fetchMyBookings()
      .then(({ bookings: rows }) => {
        if (live) setBookings(rows.filter((b) => b.viewerRole === "tutor"));
      })
      .catch(() => {
        if (live) setBookings([]);
      });
    fetchTutorOverview().then((result) => {
      if (live) setOverview(result);
    });
    return () => {
      live = false;
    };
  }, [viewing]);

  const tutor = overview?.tutor ?? null;
  const reviews = overview?.reviews;
  const firstName = user?.firstName || tutor?.displayName?.split(" ")[0] || "";

  const today: TodayClass[] = useMemo(
    () =>
      classes.classes.map((klass) => ({
        id: klass.id,
        startsAt: klass.startsAt,
        endsAt: klass.endsAt,
        studentName: klass.studentName,
        theirTime: klass.theirTime,
        subject: klass.subject,
        mode: klass.mode === "in-person" ? "home" : "online",
        cancelled: klass.cancelled,
        attendanceMarked: klass.attendanceMarked,
        noteWritten: klass.noteWritten,
        joinUrl: klass.joinUrl,
        href: klass.href,
        tutorJoinedAt: klass.tutorJoinedAt,
      })),
    [classes],
  );

  // Demo requests only. The classes themselves are counted server-side, where
  // "the next seven days" is seven days in the tutor's own zone rather than
  // seven times 86,400,000 milliseconds from whenever this tab was opened.
  const requests = useMemo(
    () => (bookings ?? []).filter((b) => b.status === "requested").length,
    [bookings],
  );

  const metrics: Metric[] = [
    {
      id: "week",
      label: "Next 7 days",
      value: classes.weekCount,
      hint: "still to teach",
      href: "/tutor/schedule",
    },
    {
      id: "students",
      label: "Students",
      value: classes.studentCount,
      // Said, because it is not the roster count. The roster is built from
      // packages as well as classes and reaches further back, so an unexplained
      // number here would be a second answer to the same question.
      hint: "with a class this week",
      href: "/tutor/students",
    },
    {
      id: "rating",
      label: "Rating",
      value: reviews?.rating ? reviews.rating.toFixed(1) : "—",
      hint: viewing
        ? "not shown"
        : reviews?.count
          ? `${reviews.count} review${reviews.count === 1 ? "" : "s"}`
          : "no reviews yet",
      href: "/tutor/reviews",
    },
    {
      id: "requests",
      label: "Demo requests",
      // "—" until the bookings arrive: a confident 0 reads as "nothing waiting".
      value: bookings ? requests : "—",
      hint: requests > 0 ? "waiting on you" : bookings ? "nothing waiting" : undefined,
      tone: requests > 0 ? "attention" : "default",
      href: "/tutor/work",
    },
  ];

  // Every figure in the strip arrives as a FORMATTED STRING from loadPayStrip.
  // Nothing here sums or re-parses it: Number() on a Decimal reintroduces
  // exactly the float error the money code exists to avoid.

  const standing: StandingMeasure[] = [
    {
      id: "quality",
      kind: "band",
      label: "Quality",
      // Five stars mapped onto the seven-segment IB band the console scores
      // tutors with. Phase T5 replaces this with the scored band itself.
      band: reviews?.rating ? Math.round((reviews.rating / 5) * 7) : null,
      note: reviews?.count
        ? `From ${reviews.count} published review${reviews.count === 1 ? "" : "s"}. Each new one moves it.`
        : "Ask a happy student for a review — the first one moves this the most.",
    },
    {
      id: "profile",
      kind: "track",
      label: "Profile",
      value: tutor ? (tutor.verified ? 100 : 70) : tutor === null && overview ? 0 : null,
      display: tutor ? (tutor.verified ? "Complete" : "Unverified") : "Not started",
      tone: tutor?.verified ? "ok" : "warn",
      note: tutor
        ? tutor.verified
          ? "Complete. Nothing to do here."
          : "Verification is the last step — it is the badge students filter on."
        : "Students cannot find you until your profile exists.",
    },
    {
      id: "visibility",
      kind: "track",
      label: "Visibility",
      value: tutor ? (tutor.publicState === "live" ? 100 : 40) : null,
      display: tutor ? (tutor.publicState === "live" ? "Live" : tutor.publicState) : "—",
      tone: tutor?.publicState === "live" ? "ok" : "warn",
      note:
        tutor?.publicState === "live"
          ? "Your profile is on the Find a Tutor page."
          : tutor?.publicState === "pending"
            ? "Our team is reviewing your profile. Nothing to do."
            : "Hidden profiles get no requests. Turn visibility back on in settings.",
    },
    {
      id: "reviews",
      kind: "track",
      label: "Reviews collected",
      value: reviews ? Math.min(100, (reviews.published / 10) * 100) : null,
      max: 100,
      display: reviews ? `${reviews.published}` : "—",
      note: reviews?.pending
        ? `${reviews.pending} waiting for our team to publish.`
        : "Ten published reviews is where students stop comparing and just book.",
    },
  ];

  /**
   * The real standing wins; the approximation above is the fallback.
   *
   * `standing` is built from what this page already has — the public review
   * average, the profile flags — and its Quality row is a PROXY:
   * `Math.round((rating / 5) * 7)`. `/tutor/standing` shows the scored band
   * from `loadQualityInputs`, which is the one the platform actually ranks on.
   *
   * Two surfaces answering the same question differently is bad anywhere. It
   * is worse here than it was for the pay strip, because a tutor who reads
   * "Band 5" at home and "Band 3" on their standing page does not conclude
   * that one of them is an approximation — they conclude the platform is
   * marking them down and will not say why.
   *
   * So when the real measures exist they replace the lot. Otherwise the
   * approximation renders, and each of its rows says in its own note what it
   * is derived from.
   */
  const standingShown = standingLive ?? standing;

  const dateLine = new Date(now).toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(classes.zone && isValidTimeZone(classes.zone) ? { timeZone: classes.zone } : {}),
  });

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title={firstName ? `Good to see you, ${firstName}` : "Today"}
        lede={
          <>
            <span className="font-semibold" style={{ color: "var(--ac-ink)" }} suppressHydrationWarning>
              {dateLine}
            </span>
            {!classes.pending && <span suppressHydrationWarning> · {ribbonSummary(today, now, classes.zone)}</span>}
          </>
        }
        actions={
          <>
            <HideAmounts />
            {tutor && (
              <Link href={`/tutor-profile/${tutor.slug}/`} target="_blank" {...tutorButton("ghost")}>
                <ExternalLink className="size-4" aria-hidden /> My public page
              </Link>
            )}
          </>
        }
      />

      {viewing && <NotShownNotice what="Demo requests, ratings and the public profile link" />}

      {!tutor && overview && (
        <EmptyInvite
          title="Create your tutor profile"
          action={
            <Link href="/tutor/profile" {...tutorButton("primary")}>
              Start my profile
            </Link>
          }
        >
          Add your subjects, experience and city. Once our team approves it, students can find you and book demo
          classes — nothing else on this page fills in until then.
        </EmptyInvite>
      )}

      <SplitColumns
        work={
          <>
            <Section
              label="Today's classes"
              action={
                <Link href="/tutor/schedule/" className="text-[14px] font-semibold underline-offset-4 hover:underline" style={{ color: "var(--ac-navy-700)" }}>
                  Full timetable
                </Link>
              }
            >
              {classes.pending ? (
                <NotMigrated what="Your classes" />
              ) : (
                <div className="flex flex-col gap-3">
                  {today.length > 0 && (
                    <div className="tu-panel hidden px-5 pb-3 pt-4 md:block">
                      <DayRibbon classes={today} now={now} zone={classes.zone} />
                    </div>
                  )}
                  <TodayColumn
                    classes={today}
                    now={now}
                    zone={classes.zone}
                    supply={
                      work?.blocked ? (
                        <EmptyInvite
                          title="No classes today"
                          action={
                            <Link href="/tutor/requests" {...tutorButton("primary")}>
                              See why
                            </Link>
                          }
                        >
                          {work.blocked}
                        </EmptyInvite>
                      ) : work && work.supply.length > 0 ? (
                        <WorkSupply items={work.supply} />
                      ) : undefined
                    }
                  />
                </div>
              )}
            </Section>

            <Section label="Needs you">
              <NeedsYou items={work?.needsYou ?? null} />
            </Section>

            <Section label="This week">
              <MetricRail metrics={metrics} />
            </Section>
          </>
        }
        status={
          <>
            <Section
              label="This month's pay"
              action={
                <Link href="/tutor/earnings/" className="text-[14px] font-semibold underline-offset-4 hover:underline" style={{ color: "var(--ac-navy-700)" }}>
                  Earnings
                </Link>
              }
            >
              {/* A strip we could not build renders its dashes and its sentence,
                  never a skeleton: on an environment whose money tables are not
                  migrated a spinner is indistinguishable from a hang. */}
              <PayLedger
                earned={pay?.earned ?? "—"}
                pending={pay?.pending ?? "—"}
                next={pay?.next ?? "—"}
                nextDetail={
                  pay?.nextDetail ??
                  "We cannot work out your pay on this environment yet. Your classes and students are unaffected."
                }
              />
            </Section>
            {viewing && !standingLive ? (
              <NotShownNotice what="Standing" />
            ) : (
              <StandingPanel
                measures={standingShown}
                loading={!standingLive && !overview}
                action={
                  <Link href="/tutor/standing/" className="text-[14px] font-semibold underline-offset-4 hover:underline" style={{ color: "var(--ac-navy-700)" }}>
                    What moves it
                  </Link>
                }
              />
            )}
          </>
        }
      />
    </div>
  );
}

/**
 * The month's money as a ledger: three lines, label left, amount right in
 * Plex Mono, each with what it means. Figures arrive formatted from the
 * server and are rendered, never re-parsed.
 */
function PayLedger({
  earned,
  pending,
  next,
  nextDetail,
}: {
  earned: ReactNode;
  pending: ReactNode;
  next: ReactNode;
  nextDetail: ReactNode;
}) {
  const rows: Array<{ label: string; value: ReactNode; meaning: ReactNode; strong?: boolean }> = [
    { label: "Earned", value: earned, meaning: "Classes taught and confirmed this month", strong: true },
    { label: "Pending", value: pending, meaning: "Taught, not yet paid out" },
    { label: "Next payout", value: next, meaning: nextDetail },
  ];
  return (
    <Link href="/tutor/earnings/" className="tu-panel tu-row-link block">
      <dl>
        {rows.map((row, index) => (
          <div
            key={row.label}
            className={index > 0 ? "border-t px-5 py-3.5" : "px-5 py-4"}
            style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
          >
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-[14px] font-medium" style={{ color: "var(--ac-ink-2)" }}>
                {row.label}
              </dt>
              <dd
                data-money=""
                className={row.strong ? "tu-fig-xl min-w-0 truncate" : "tu-fig min-w-0 truncate text-[17px]"}
                style={{ color: row.strong ? "var(--tu-money)" : "var(--ac-navy-900)" }}
              >
                {row.value}
              </dd>
            </div>
            <p className="mt-0.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              {row.meaning}
            </p>
          </div>
        ))}
      </dl>
    </Link>
  );
}

/** An empty day as the work supply: the first few requests this tutor may pitch for. */
function WorkSupply({ items }: { items: SupplyItem[] }) {
  return (
    <Panel>
      <div className="border-b px-5 py-4" style={{ borderColor: "var(--ac-line)" }}>
        <p className="tu-section">No classes today</p>
        <p className="mt-0.5" style={{ color: "var(--ac-ink-2)" }}>
          Families are asking for a tutor in your subjects.
        </p>
      </div>
      <ul>
        {items.map((item) => (
          <li key={item.id} className="border-b px-5 py-3" style={{ borderColor: "var(--ac-line)" }}>
            <span className="block min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
              {item.title}
            </span>
            <span className="block min-w-0 truncate text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              {[item.detail, `asked ${item.askedAgo}`].filter(Boolean).join(" · ")}
            </span>
          </li>
        ))}
      </ul>
      <div className="px-5 py-4">
        <Link href="/tutor/requests" {...tutorButton("primary")}>
          See open requests
        </Link>
      </div>
    </Panel>
  );
}

/** The verb on each "Needs you" line: what clearing it takes. */
const VERB: Record<NeedsYouItem["key"], string> = {
  demos: "Answer",
  registers: "Mark",
  notes: "Write",
  homework: "Mark",
  verification: "Finish",
};

/** What is waiting on the tutor, each line a link to the page that clears it. */
function NeedsYou({ items }: { items: NeedsYouItem[] | null }) {
  if (!items) {
    return (
      <p className="tu-panel px-5 py-4" style={{ color: "var(--ac-ink-2)" }}>
        We could not check this just now. Registers, notes and homework are each on their own page.
      </p>
    );
  }
  if (items.length === 0) {
    return (
      <div className="tu-panel flex items-center gap-3 px-5 py-4">
        <CheckCircle2 className="size-5 shrink-0" style={{ color: "var(--tu-money)" }} aria-hidden />
        <p className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
          <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Nothing waiting. Nice.
          </span>{" "}
          Registers marked, notes written, and no family waiting for an answer.
        </p>
      </div>
    );
  }
  return (
    <ul className="tu-panel">
      {items.map((item) => (
        <li key={item.key} className="border-b last:border-b-0" style={{ borderColor: "var(--ac-line)" }}>
          <Link href={`${item.href}/`} className="tu-row-link flex min-h-[52px] items-center gap-3 px-5 py-2.5">
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: "var(--tu-attention)" }} />
            <span className="min-w-0 flex-1" style={{ color: "var(--ac-ink)" }}>
              <span className="tu-fig font-semibold">{item.count}</span> {item.label}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-[14px] font-semibold" style={{ color: "var(--ac-navy-700)" }}>
              {VERB[item.key]}
              <ArrowRight className="size-4" aria-hidden />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
