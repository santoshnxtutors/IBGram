"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink } from "lucide-react";

import {
  EmptyInvite,
  MetricRail,
  NotMigrated,
  PageTitle,
  Panel,
  PayStrip,
  Section,
  SplitColumns,
  StandingPanel,
  TodayColumn,
  tutorButton,
  type Metric,
  type StandingMeasure,
  type TodayClass,
} from "@/components/tutor";
import { useCurrentUser } from "@/lib/auth/useCurrentUser";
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
      id: "today",
      label: "Today",
      value: today.length,
      hint: today.length === 1 ? "class" : "classes",
    },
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
      label: "New requests",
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

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title={firstName ? `Good to see you, ${firstName}` : "Today"}
        lede="Your classes today, what you have earned, and what students see when they find you."
        actions={
          tutor && (
            <Link href={`/tutor-profile/${tutor.slug}/`} target="_blank" {...tutorButton("ghost")}>
              <ExternalLink className="size-4" /> My public page
            </Link>
          )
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

      <MetricRail metrics={metrics} />

      {/* A strip we could not build renders its dashes and its sentence, never
          a skeleton: on an environment whose money tables are not migrated a
          spinner is indistinguishable from a hang. */}
      <PayStrip
        earned={pay?.earned ?? "—"}
        pending={pay?.pending ?? "—"}
        next={pay?.next ?? "—"}
        nextDetail={
          pay?.nextDetail ??
          "We cannot work out your pay on this environment yet. Your classes and students are unaffected."
        }
      />

      <SplitColumns
        work={
          <div className="flex min-w-0 flex-col gap-7">
            <Section
              label={new Date(now).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}
              action={
                <Link href="/tutor/schedule" className="font-semibold underline underline-offset-2" style={{ color: "var(--ac-navy-500)" }}>
                  All classes
                </Link>
              }
            >
              {classes.pending ? (
                <NotMigrated what="Your classes" />
              ) : (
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
              )}
            </Section>
            <Section label="Needs you">
              <NeedsYou items={work?.needsYou ?? null} />
            </Section>
          </div>
        }
        status={
          viewing && !standingLive ? (
            <NotShownNotice what="Standing" />
          ) : (
            <StandingPanel measures={standingShown} loading={!standingLive && !overview} />
          )
        }
      />
    </div>
  );
}

/** An empty day as the work supply (§4.3): the first few requests this tutor may pitch for. */
function WorkSupply({ items }: { items: SupplyItem[] }) {
  return (
    <Panel>
      <p className="border-b px-4 py-3 font-semibold" style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink)" }}>
        No classes today. Families are asking in your subjects:
      </p>
      <ul>
        {items.map((item) => (
          <li key={item.id} className="border-b px-4 py-3" style={{ borderColor: "var(--ac-line)" }}>
            <span className="block min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
              {item.title}
            </span>
            <span className="block min-w-0 truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {[item.detail, `asked ${item.askedAgo}`].filter(Boolean).join(" · ")}
            </span>
          </li>
        ))}
      </ul>
      <div className="px-4 py-3">
        <Link href="/tutor/requests" {...tutorButton("primary")}>
          See open requests
        </Link>
      </div>
    </Panel>
  );
}

/** What is waiting on the tutor, each line a link to the page that clears it (§4.6). */
function NeedsYou({ items }: { items: NeedsYouItem[] | null }) {
  if (!items) {
    return (
      <p style={{ color: "var(--ac-ink-2)" }}>
        We could not check this just now. Registers, notes and homework are each on their own page.
      </p>
    );
  }
  if (items.length === 0) {
    return (
      <p style={{ color: "var(--ac-ink-2)" }}>
        Nothing is waiting on you: registers marked, notes written, and no family waiting for an answer.
      </p>
    );
  }
  return (
    <Panel>
      <ul>
        {items.map((item) => (
          <li key={item.key} className="border-b last:border-b-0" style={{ borderColor: "var(--ac-line)" }}>
            <Link href={item.href} className="flex min-h-11 items-center gap-3 px-4 py-2.5">
              <span className="ac-num w-8 shrink-0 text-right font-semibold tabular-nums" style={{ color: "var(--ac-ink)" }}>
                {item.count}
              </span>
              <span className="min-w-0 flex-1" style={{ color: "var(--ac-ink-2)" }}>
                {item.label}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
