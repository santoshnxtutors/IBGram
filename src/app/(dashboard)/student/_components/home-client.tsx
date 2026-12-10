"use client";

/**
 * Student Home, the interactive half (studentplan.md §4.3, §4.4, §4.5, S1).
 *
 * The structure is the plan's, in the plan's order:
 *
 *     next class card  →  metric rail  →  needs you  →  this week  →  progress
 *
 * ## Why this is still a client component
 *
 * Four of its sources are client fetches that predate the loader — bookings,
 * demo requests, the student profile and the chat unread count — and there is
 * no server reader for them yet. The S1 data that CAN come from the database
 * (notifications, the timetable, attendance, packages) is read on the server
 * by `loadStudentHome` and handed down as props, so nothing new here fetches.
 *
 * ## The clock, and the zone
 *
 * One interval, here, passed down. Every countdown, join window and day
 * boundary on the page reads the same `now`, so two cards cannot disagree
 * about the time, and `NextClassCard` stays a pure function of its props.
 *
 * `now` is seeded from the SERVER's clock rather than `Date.now()`, which is
 * what a `useState(() => Date.now())` would do: that runs once during SSR and
 * again during hydration, with a different answer, and any markup derived from
 * it mismatches. The zone is the mirror image — the browser's zone is the only
 * honest one and the server cannot know it (no column holds a student's
 * timezone), so anything zone-dependent waits one microtask for `viewerZone()`
 * and shows a skeleton until then. §8: "timezone correctness is a test, not an
 * intention."
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";

import {
  InlineError,
  MetricRail,
  NextClassCard,
  NoNextClass,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Skeleton,
  TrackMeter,
  TutorChip,
  WorkColumn,
  studentButton,
  type Metric,
  type NextClass,
  type WorkItem,
} from "@/components/student";
import { threadHref } from "@/components/threads/deep-link";
import {
  fetchMyBookings,
  fetchMyDemoRequests,
  type Booking,
  type DemoRequest,
} from "@/lib/bookings/api";
/** `import type` only — `home-loader.ts` imports `server-only` (see S0 note). */
import type { HomeAttainment, StudentHomeData } from "@/lib/student/home-loader";
import type { HomeInline } from "@/lib/student/home-inline";
import {
  WEEK_MS,
  needsYou,
  nextBooking,
  profileChecklist,
  profileCompleteness,
  studentCounts,
} from "@/lib/student/home";
import { fetchMyStudentProfile, type StudentProfileView } from "@/lib/student/profile";
import { NotShownNotice, useViewingAs } from "@/components/dashboard/ViewingAs";
import {
  attendanceRate,
  sessionsRemaining,
  viewerZone,
  weekStrip,
  type WeekClassInput,
} from "@/lib/student/week";

import { RenewButton } from "../payments/_components/package-actions";
import { INLINE_PROFILE_FIELDS, ProfileInline, RateInline } from "./needs-you-inline";
import { ProposalInbox } from "../tutors/_components/proposal-inbox";
import { WeekStrip } from "./week-strip";

/** One tick a minute. A countdown reading "in 19h" does not need a second hand. */
const TICK_MS = 60_000;

type Loaded = {
  bookings: Booking[];
  requests: DemoRequest[];
  profile: StudentProfileView | null;
  unread: number;
  /** The chat thread with each tutor, by the tutor's user id. */
  threads: Map<string, string>;
  /** The newest thread with something unread, so the reply row opens it. */
  unreadThreadId: string | null;
};

const NOTHING: Loaded = { bookings: [], requests: [], profile: null, unread: 0, threads: new Map(), unreadThreadId: null };

const ms = (value: string | number | Date): number => {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
};

/**
 * A `DemoBooking` status in `TeachingSession`'s vocabulary, which is what
 * `classTone()` reads.
 *
 * `confirmed` really is a scheduled class, so it earns the azure dot.
 * `requested` is deliberately NOT translated: there is no agreed time yet, it
 * falls through to the grey "Not confirmed" dot, and saying otherwise would
 * put a student in front of a screen for a class nobody has committed to.
 */
const BOOKING_STATUS: Record<string, string> = {
  confirmed: "scheduled",
  completed: "completed",
  cancelled: "cancelled",
};

/**
 * Everything the client half needs, in one await.
 *
 * `allSettled`, not `all`: four independent sources, and the chat count
 * failing must not blank the next class. Each rejection becomes its own empty
 * value and the page renders what it has.
 */
async function loadHome(): Promise<{ data: Loaded; failed: number }> {
  const [bookings, requests, profile, chat] = await Promise.allSettled([
    fetchMyBookings(),
    fetchMyDemoRequests(),
    fetchMyStudentProfile(),
    fetch("/api/chat/conversations/", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        const rows = (body?.conversations ?? []) as Array<{ id: string; unread?: number; other?: { id?: string } }>;
        // Each tutor's own thread, so Message beside a tutor opens theirs: the
        // bare inbox opens whichever thread is newest, often another tutor's.
        // The list is newest first, so a tutor with two threads gets the more
        // recent one.
        const threads = new Map<string, string>();
        for (const row of rows) if (row.other?.id && !threads.has(row.other.id)) threads.set(row.other.id, row.id);
        return {
          unread: rows.reduce((sum, row) => sum + (row.unread ?? 0), 0),
          threads,
          unreadThreadId: rows.find((row) => (row.unread ?? 0) > 0)?.id ?? null,
        };
      }),
  ]);

  const failed = [bookings, requests, profile, chat].filter((r) => r.status === "rejected").length;

  return {
    failed,
    data: {
      // `viewerRole` matters: the same endpoint serves both sides, and without
      // this filter a user who is both would see their tutoring work here.
      bookings:
        bookings.status === "fulfilled"
          ? bookings.value.bookings.filter((booking) => booking.viewerRole === "student")
          : [],
      requests: requests.status === "fulfilled" ? requests.value.requests : [],
      profile: profile.status === "fulfilled" ? profile.value : null,
      unread: chat.status === "fulfilled" ? chat.value.unread : 0,
      threads: chat.status === "fulfilled" ? chat.value.threads : NOTHING.threads,
      unreadThreadId: chat.status === "fulfilled" ? chat.value.unreadThreadId : null,
    },
  };
}

export function StudentHomeClient({
  firstName,
  home,
  inline,
}: {
  firstName: string | null;
  home: StudentHomeData;
  /** Phase 14: what "Needs you" can resolve right here. Absent = links only. */
  inline?: HomeInline;
}) {
  const [state, setState] = useState<{ data: Loaded; failed: number } | null>(null);
  const viewing = useViewingAs();
  // `home.now` is the SERVER's clock, so the first client render matches the
  // SSR output exactly; the interval below takes over from there.
  const [now, setNow] = useState(home.now);
  const [zone, setZone] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  /** The one row whose inline form is open, and the rows resolved here since load. */
  const [open, setOpen] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ReadonlySet<string>>(() => new Set());
  const resolve = (id: string) => {
    setResolved((done) => new Set(done).add(id));
    setOpen(null);
  };

  // The `.then()` callback shape is required, not stylistic: the lint rule
  // that forbids setting state in an effect is flow-insensitive and only
  // accepts a promise continuation.
  useEffect(() => {
    if (viewing) return;
    let live = true;
    loadHome().then(
      (result) => {
        if (live) setState(result);
      },
      () => {
        if (live) setState({ data: NOTHING, failed: 4 });
      },
    );
    return () => {
      live = false;
    };
  }, [retry, viewing]);

  // Same shape, same reason. `viewerZone()` is synchronous; the promise is
  // only how state may be set from an effect in this repo.
  useEffect(() => {
    let live = true;
    Promise.resolve(viewerZone()).then((resolved) => {
      if (live) setZone(resolved);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const loading = state === null && !viewing;
  const data = state?.data ?? NOTHING;

  const next = useMemo(() => nextBooking(data.bookings, now), [data.bookings, now]);
  const counts = useMemo(
    () => studentCounts(data.bookings, data.unread, now),
    [data.bookings, data.unread, now],
  );
  const checklist = useMemo(() => profileChecklist(data.profile), [data.profile]);
  const completeness = profileCompleteness(checklist);

  /**
   * `home.packages` is passed through, not re-derived: `needsYou` ranks a
   * payment row above everything else, and it can only produce one if the
   * caller hands it the packages. `null` here means `TuitionPackage` is not
   * migrated, which it forwards as "say nothing" rather than "you have none".
   *
   * `outstandingInvoices` is NOT passed, because nothing on this page reads
   * `Invoice` — `loadStudentHome` does not select it and the client half has
   * no endpoint for it. Omitting it is the honest answer; a `0` would claim
   * every student is paid up.
   */
  const work = useMemo(
    () =>
      needsYou({
        ...data,
        now,
        packages: home.packages,
        outstandingInvoices: home.outstandingInvoices,
        // The rate row is built from these, each carrying whether it has been
        // reviewed. Without them the row could never appear at all.
        classes: home.classes,
        invoiceId: inline?.invoiceId,
        invoicePayable: inline?.invoicePayable,
      }).filter((item) => !resolved.has(item.id) && !(viewing && item.kind === "profile")),
    [data, home.packages, home.outstandingInvoices, home.classes, inline?.invoiceId, inline?.invoicePayable, resolved, now, viewing],
  );

  /**
   * The week's classes, from both sources, de-duplicated.
   *
   * Decision 6 in the plan: the next-class card runs off `DemoBooking` now and
   * `TeachingSession` later, so today most students' classes are demos and a
   * strip fed only by `TeachingSession` would be empty beside a hero card
   * showing a class tomorrow. Both are merged — and a demo that has already
   * been converted into a session exists in BOTH sets, which is what
   * `bookingId` is selected for: without it the same lesson gets two dots on
   * the same day and the "this week" count is doubled.
   */
  const classes = useMemo<WeekClassInput[]>(() => {
    const sessions = home.classes ?? [];
    const converted = new Set(sessions.map((row) => row.bookingId).filter(Boolean));

    return [
      ...sessions.map((row) => ({
        id: row.id,
        subject: row.subject,
        scheduledAt: row.scheduledAt,
        status: row.status,
        tutorName: row.tutorName,
      })),
      ...data.bookings
        .filter((booking) => !converted.has(booking.id))
        .map((booking) => ({
          id: `demo-${booking.id}`,
          subject: booking.subject,
          scheduledAt: booking.scheduledAt,
          status: BOOKING_STATUS[booking.status] ?? booking.status,
          tutorName: booking.tutor.name,
        })),
    ];
  }, [home.classes, data.bookings]);

  const days = useMemo(() => (zone ? weekStrip(classes, now, zone) : null), [classes, now, zone]);

  /**
   * Classes in the next seven days, over the merged set.
   *
   * `studentCounts().thisWeek` applies the same rule to bookings alone, which
   * would disagree with the strip directly below the rail the moment a real
   * `TeachingSession` exists. One rule, one set, one number.
   */
  const thisWeek = useMemo(
    () =>
      classes.filter((row) => {
        if (row.status === "cancelled") return false;
        const at = ms(row.scheduledAt);
        return Number.isFinite(at) && at > now && at <= now + WEEK_MS;
      }).length,
    [classes, now],
  );

  /**
   * Both of these return null when there is nothing recorded, and null is
   * rendered as a sentence rather than as a number. 0% and "no data" look
   * identical on screen and mean opposite things, and the one a parent acts on
   * is the wrong one.
   */
  const attendance = home.attendance ? attendanceRate(home.attendance) : null;
  const sessions = home.packages ? sessionsRemaining(home.packages) : null;

  /**
   * The §4.3 hero.
   *
   * Whichever is sooner: the next demo booking (`confirmed` outranks
   * `requested` at the same time — a requested booking has no agreed time, so
   * the card shows the orange spine and a disabled Join rather than a
   * countdown to a class that may not happen) or the next scheduled
   * `TeachingSession`. A `rescheduled` session is excluded: that row is
   * history and the replacement carries the real time.
   */
  const heroClass = useMemo<NextClass | null>(() => {
    const fromBooking: NextClass | null = next
      ? {
          id: next.id,
          startsAt: next.scheduledAt,
          subject: next.subject,
          tutorName: next.tutor.name,
          tutorPhotoUrl: next.tutor.avatarUrl,
          confirmed: next.status === "confirmed",
          cancelled: next.status === "cancelled",
          joinUrl: next.meetLink,
        }
      : null;

    const session = (home.classes ?? [])
      .filter((row) => row.status === "scheduled" && ms(row.scheduledAt) > now)
      .sort((a, b) => ms(a.scheduledAt) - ms(b.scheduledAt))[0];

    const fromSession: NextClass | null = session
      ? {
          id: session.id,
          startsAt: session.scheduledAt,
          durationMins: session.durationMinutes,
          subject: session.subject,
          tutorName: session.tutorName ?? "Your tutor",
          tutorPhotoUrl: session.tutorPhotoUrl,
          // The column is "online" | "in-person"; the card's vocabulary is
          // "online" | "home" | "hybrid".
          mode: session.mode === "online" ? "online" : "home",
          // A scheduled session IS the agreed time — unlike a demo request,
          // nobody is waiting to accept it.
          confirmed: true,
          joinUrl: session.joinUrl,
        }
      : null;

    if (!fromBooking) return fromSession;
    if (!fromSession) return fromBooking;
    return ms(fromSession.startsAt) <= ms(fromBooking.startsAt) ? fromSession : fromBooking;
  }, [next, home.classes, now]);

  /**
   * §4.4's four cells: THIS WEEK · SESSIONS LEFT · ATTENDANCE · UNREAD.
   *
   * Sessions left and attendance are OMITTED when there is no real figure
   * behind them, never shown as 0 — and "Classes done" takes the empty slot so
   * that a new student still gets a rail rather than two lonely cells. The old
   * "Your tutors" cell is gone: the section at the foot of this page already
   * names them, and §4.4 does not include it.
   */
  const metrics: Metric[] = [
    {
      id: "week",
      label: "This week",
      value: thisWeek,
      hint: thisWeek === 1 ? "class" : "classes",
      href: "/student/schedule",
    },
    ...(sessions
      ? [
          {
            id: "sessions",
            label: "Sessions left",
            value: sessions.remaining,
            hint: `of ${sessions.total} bought`,
            href: "/student/payments",
            tone: sessions.remaining <= 2 ? ("attention" as const) : ("default" as const),
          },
        ]
      : []),
    ...(attendance === null
      ? []
      : [
          {
            id: "attendance",
            label: "Attendance",
            value: `${attendance}%`,
            hint: "of classes attended",
          },
        ]),
    ...(sessions || attendance !== null
      ? []
      : [
          {
            id: "completed",
            label: "Classes done",
            value: viewing ? "—" : counts.completed,
            hint: viewing ? "not shown" : counts.completed ? "so far" : "none yet",
            href: "/student/schedule",
          },
        ]),
    {
      id: "unread",
      label: "Unread",
      value: viewing ? "—" : counts.unread,
      href: "/student/messages",
      tone: counts.unread > 0 ? "attention" : "default",
    },
  ];

  const pitches = inline?.proposals ?? [];
  const renewal = inline?.renewal ?? null;

  /**
   * Rows that resolve on this page point at the control below the list rather
   * than at another page: a tutor's pitch is answered in place, and a thin
   * package is renewed in place.
   */
  const workItems: WorkItem[] = [
    ...(pitches.length > 0
      ? [
          {
            id: "proposals",
            title:
              pitches.length === 1
                ? `${pitches[0].tutorName} is waiting for your answer`
                : `${pitches.length} tutors are waiting for your answer`,
            detail: "Answer below — accept a time, reply, or say no",
            tone: "attention" as const,
            action: (
              <a href="#home-proposals" {...studentButton("primary")}>
                Answer
              </a>
            ),
          },
        ]
      : []),
    ...work.map((item) => {
      const base = {
        id: item.id,
        title: item.title,
        detail: item.detail,
        tone: item.tone === "danger" ? ("danger" as const) : ("attention" as const),
      };
      const expander = (panel: ReactNode) => ({
        ...base,
        action: (
          <button
            type="button"
            aria-expanded={open === item.id}
            onClick={() => setOpen((current) => (current === item.id ? null : item.id))}
            {...studentButton(open === item.id ? "ghost" : "primary")}
          >
            {open === item.id ? "Close" : item.action}
          </button>
        ),
        panel: open === item.id ? panel : undefined,
      });

      const slug = item.kind === "rate" && item.ref ? inline?.rateSlugs?.[item.ref] : undefined;
      if (slug) {
        const tutorName = (home.classes ?? []).find((row) => row.id === item.ref)?.tutorName ?? "your tutor";
        return expander(
          <RateInline slug={slug} tutorName={tutorName} authorName={firstName ?? ""} onDone={() => resolve(item.id)} />,
        );
      }

      const field = INLINE_PROFILE_FIELDS.find((name) => name === item.ref);
      const profile = data.profile?.profile;
      if (item.kind === "profile" && field && profile) {
        return expander(
          <ProfileInline
            profile={profile}
            field={field}
            onDone={() => {
              resolve(item.id);
              // Re-read the profile so the next blank field, if any, takes this row's place.
              setRetry((count) => count + 1);
            }}
          />,
        );
      }

      return {
        ...base,
        action:
          item.id === "pay-sessions" && renewal ? (
            <a href="#home-renew" {...studentButton("primary")}>
              Renew here
            </a>
          ) : (
            <Link href={item.href} {...studentButton(item.kind === "confirm-demo" ? "primary" : "ghost")}>
              {item.action}
            </Link>
          ),
      };
    }),
  ];

  /**
   * Memoised because `?? []` makes a NEW empty array on every render, and every
   * hook below lists `subjects` as a dependency — so without this they would
   * recompute on every render and the memos would be decoration.
   */
  const profileSubjects = data.profile?.profile?.subjects;
  const subjects = useMemo(() => profileSubjects ?? [], [profileSubjects]);

  /**
   * Subjects to list, and the band for each where there is one.
   *
   * The student's stated subjects lead, because that list is the one they
   * recognise. A subject they have been GRADED in but never listed is appended
   * rather than dropped — a band that exists and is not shown is the worst of
   * the three outcomes, and it happens whenever a tutor teaches something
   * adjacent to what the student typed when they signed up.
   */
  const bandBySubject = useMemo(() => {
    const map = new Map<string, HomeAttainment>();
    for (const band of home.attainment ?? []) map.set(normaliseSubject(band.subject), band);
    return map;
  }, [home.attainment]);

  const graded = useMemo(
    () => new Set((home.attainment ?? []).map((band) => normaliseSubject(band.subject))),
    [home.attainment],
  );

  const subjectRows = useMemo(() => {
    const listed = subjects.map((subject) => ({
      subject,
      band: bandBySubject.get(normaliseSubject(subject)) ?? null,
    }));
    const listedKeys = new Set(subjects.map((subject) => normaliseSubject(subject)));
    const extra = (home.attainment ?? [])
      .filter((band) => !listedKeys.has(normaliseSubject(band.subject)))
      .map((band) => ({ subject: band.subject, band }));
    // Graded subjects first: a band is information, "Not graded yet" is not.
    return [...listed, ...extra].sort((a, b) => Number(Boolean(b.band)) - Number(Boolean(a.band)));
  }, [subjects, bandBySubject, home.attainment]);

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title={firstName ? `Hello, ${firstName}` : "Your classes"}
        lede="What happens next, and anything that needs you."
      />

      {viewing && <NotShownNotice what="Demo requests and bookings, the profile and unread messages" />}

      {state && state.failed > 0 && (
        <InlineError onRetry={() => setRetry((count) => count + 1)}>
          {state.failed === 4
            ? "Nothing on this page could be loaded. You are still signed in — this is our side."
            : "Part of this page could not be loaded, so some figures may be missing."}
        </InlineError>
      )}

      {/* 1 — the hero. Same slot whether or not there is a class. */}
      {loading ? (
        <Skeleton lines={1} height={168} label="Loading your next class" />
      ) : heroClass ? (
        <NextClassCard
          klass={heroClass}
          now={now}
          rescheduleHref="/student/schedule"
          cancelHref="/student/schedule"
        />
      ) : (
        <NoNextClass />
      )}

      {/* 2 — the rail. One band, not four cards. */}
      <MetricRail metrics={metrics} loading={loading} />

      {/* 3 — the work column. */}
      <Section label="Needs you">
        {loading ? (
          <Skeleton lines={2} height={64} label="Loading what needs you" />
        ) : (
          <WorkColumn
            items={workItems}
            empty={
              heroClass
                ? "Nothing needs you. Your next class is in the card above."
                : "Nothing needs you right now."
            }
          />
        )}
        {!loading && renewal && work.some((item) => item.id === "pay-sessions") && (
          <div id="home-renew" className="mt-4 min-w-0 scroll-mt-20">
            <Panel className="p-4">
              <p className="mb-2 font-semibold" style={{ color: "var(--ac-ink)" }}>
                Renew {renewal.pkg.subject}
              </p>
              <RenewButton pkg={renewal.pkg} quote={renewal.quote} emphasis />
            </Panel>
          </div>
        )}
        {pitches.length > 0 && (
          <div id="home-proposals" className="mt-4 min-w-0 scroll-mt-20">
            <ProposalInbox proposals={pitches} now={inline?.now ?? home.now} />
          </div>
        )}
      </Section>

      {/* 4 — this week. */}
      <Section
        label="This week"
        action={
          <Link href="/student/schedule" {...studentButton("ghost")}>
            Open timetable
          </Link>
        }
      >
        {loading || days === null ? (
          <Skeleton lines={1} height={104} label="Loading your week" />
        ) : (
          <Panel>
            <WeekStrip days={days} />
          </Panel>
        )}
      </Section>

      {/* 5 — progress. */}
      <Section
        label="Your progress"
        action={
          <Link href="/student/account" {...studentButton("ghost")}>
            Edit profile
          </Link>
        }
      >
        <Panel className="p-4">
          {/**
           * Attendance.
           *
           * Three states, and the difference between them is the whole point
           * of this block: the table is not migrated, there is nothing to
           * measure yet, or there is a real percentage. None of them is "0%".
           */}
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
            <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
              Attendance
            </p>
            {attendance !== null && (
              <p className="ac-num tabular-nums text-[length:var(--ac-text-metric)] font-semibold leading-none">
                {attendance}%
              </p>
            )}
          </div>
          {home.attendance === null ? (
            <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
              Attendance is not switched on yet on this environment. Nothing is lost — it will fill in once
              the migration for it runs.
            </p>
          ) : attendance === null ? (
            <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
              Not recorded yet. Your tutor marks each class as it happens, and the figure appears here after
              your first one.
            </p>
          ) : (
            <TrackMeter
              className="mt-2.5"
              value={attendance}
              tone={attendance >= 90 ? "ok" : attendance >= 75 ? "info" : "warn"}
            />
          )}

          {/* Sessions remaining. */}
          <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
              <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                Sessions left
              </p>
              {sessions && (
                <p className="ac-num tabular-nums text-[length:var(--ac-text-metric)] font-semibold leading-none">
                  {sessions.remaining}
                  <span className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                    {" "}
                    of {sessions.total}
                  </span>
                </p>
              )}
            </div>
            {home.packages === null ? (
              <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
                Packages are not switched on yet on this environment.
              </p>
            ) : sessions === null ? (
              <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
                No active package. A package is a block of sessions bought up front — it is cheaper per class
                and you never arrange payment again mid-term.{" "}
                <Link
                  href="/student/payments"
                  className="font-semibold underline underline-offset-2"
                  style={{ color: "var(--ac-navy-500)" }}
                >
                  See the options
                </Link>
                .
              </p>
            ) : (
              <TrackMeter
                className="mt-2.5"
                value={sessions.total - sessions.remaining}
                max={sessions.total}
                tone={sessions.remaining <= 2 ? "warn" : "info"}
              />
            )}
          </div>

          {/* Profile strength. Read from the profile in the browser, so left out under view-as. */}
          <div hidden={viewing} className="mt-5 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
              <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                Profile strength
              </p>
              <p className="ac-num tabular-nums text-[length:var(--ac-text-metric)] font-semibold leading-none">
                {completeness}%
              </p>
            </div>
            <TrackMeter
              className="mt-2.5"
              value={completeness}
              tone={completeness === 100 ? "ok" : completeness >= 60 ? "info" : "warn"}
            />
            <ul className="mt-3 flex flex-col gap-1.5">
              {checklist.map((field) => (
                <li key={field.field} className="flex items-center gap-2 text-[length:var(--ac-text-sm)]">
                  <span
                    aria-hidden
                    className="grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-bold"
                    style={{
                      background: field.done ? "var(--ac-ok-50)" : "var(--ac-surface-2)",
                      color: field.done ? "var(--ac-ok)" : "var(--ac-ink-3)",
                    }}
                  >
                    {field.done ? "✓" : ""}
                  </span>
                  <span style={{ color: field.done ? "var(--ac-ink-3)" : "var(--ac-ink)" }}>
                    {field.label}
                    <span className="sr-only">{field.done ? " — done" : " — still needed"}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/**
           * §4.5's signature row.
           *
           * `attainmentBands()` is the only thing that decides whether a
           * subject gets a band. It omits any subject with fewer than three
           * rated notes, and any subject with no syllabus to measure coverage
           * against — because "band 5, 14 of 0 topics" is not a softer version
           * of the truth, it is a different claim.
           *
           * That judgement is NOT repeated here. This renders what came back
           * and says "Not graded yet" for everything else, so there is exactly
           * one place that can decide a student has been graded.
           *
           * `home.attainment === null` is a third state and a different
           * sentence: the lesson-note or syllabus table is absent on this
           * environment, so we cannot tell them rather than they have not been
           * graded. A parent reads those differently and only one is
           * actionable.
           */}
          <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
            <p className="ac-section">ATTAINMENT BY SUBJECT</p>
            {subjects.length > 0 ? (
              <>
                <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
                  {graded.size > 0
                    ? "Your band comes from your tutor\u2019s lesson notes, one topic at a time."
                    : "Your band fills in from your tutor\u2019s lesson notes, one topic at a time. It appears here after your first graded class."}
                </p>
                <ul className="mt-2 divide-y" style={{ borderColor: "var(--ac-line)" }}>
                  {subjectRows.slice(0, 6).map((row) => (
                    <li
                      key={row.subject}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5"
                    >
                      <span className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {row.subject}
                      </span>
                      {row.band ? (
                        <span className="flex shrink-0 items-center gap-2.5">
                          {/* The strip: seven cells, filled to the band. A
                              figure alone is a number; the strip is where it
                              sits on the scale, which is the question a parent
                              is actually asking. */}
                          <span className="flex gap-0.5" aria-hidden>
                            {[1, 2, 3, 4, 5, 6, 7].map((step) => (
                              <span
                                key={step}
                                className="h-2.5 w-2.5 rounded-[2px]"
                                style={{
                                  background:
                                    step <= row.band!.band ? "var(--ac-navy-500)" : "var(--ac-line)",
                                }}
                              />
                            ))}
                          </span>
                          <span className="font-semibold tabular-nums" style={{ color: "var(--ac-ink)" }}>
                            {row.band.band}
                            <span className="sr-only">
                              {" "}
                              out of 7, from {row.band.notes} graded{" "}
                              {row.band.notes === 1 ? "lesson" : "lessons"}
                            </span>
                          </span>
                          <span
                            className="shrink-0 text-[length:var(--ac-text-sm)] tabular-nums"
                            style={{ color: "var(--ac-ink-3)" }}
                          >
                            {row.band.topicsCovered}/{row.band.topicsTotal} topics
                          </span>
                        </span>
                      ) : (
                        /* NOT `band={0}` — that renders a strip and announces
                           "band 0 of 7". Zero is a grade. This is the truth. */
                        <span className="shrink-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                          {home.attainment === null ? "Not available yet" : "Not graded yet"}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
                Add the subjects you need help with and your progress in each will show here.
              </p>
            )}
          </div>
        </Panel>
      </Section>

      {/* Tutors is not a tab on a phone, so Home is one of its two doors. */}
      <Section label="Your tutors" action={<Link href="/student/tutors" {...studentButton("ghost")}>Find a tutor</Link>}>
        {loading ? (
          <Skeleton lines={2} height={52} label="Loading your tutors" />
        ) : counts.tutors > 0 ? (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {[...new Map(data.bookings.map((b) => [b.tutor.id, b])).values()].slice(0, 4).map((booking) => (
                <li key={booking.tutor.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                  <TutorChip
                    name={booking.tutor.name}
                    subject={booking.subject}
                    photoUrl={booking.tutor.avatarUrl}
                    className="min-w-0 flex-1"
                  />
                  <Link
                    href={threadHref("/student/messages", data.threads.get(booking.tutor.id))}
                    {...studentButton("ghost", "shrink-0")}
                  >
                    Message
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        ) : (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              You have not booked a class yet. Compare verified IB and IGCSE tutors and book a free demo — no
              card needed.
            </p>
          </Panel>
        )}
      </Section>

      {/**
       * The whole-page floor: none of the four tables exists on this
       * environment. Said once, at the foot, rather than four times inside the
       * blocks above — and only here, because the booking-driven half of this
       * page still works and still answers "what now".
       */}
      {!home.migrated && <NotMigrated what="Your classes, attendance and packages" />}
    </div>
  );
}

/**
 * Normalise a subject name for matching.
 *
 * MUST match `norm()` in `src/lib/student/week.ts`. A student types "Physics
 * HL" on their profile and a tutor types "physics hl" on a session; without
 * this they are two subjects and the band attaches to neither.
 */
function normaliseSubject(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
