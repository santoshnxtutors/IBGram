"use client";

/**
 * Student Home, the interactive half (studentplan.md §4.3, §4.4, §4.5, S1).
 *
 * The layout (docs/designstudent.md §6), in reading order — which is also the
 * order on a phone, where it is one column:
 *
 *     greeting + chips  →  next class | this week  →  needs you | your tutors  →  the shelf
 *
 * From 768px of content width the pairs sit side by side (7 + 5 columns).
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
  EmptyInvite,
  InlineError,
  NextClassCard,
  NoNextClass,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Shelf,
  Skeleton,
  StatChips,
  TutorChip,
  WorkColumn,
  studentButton,
  type NextClass,
  type ShelfSubject,
  type StatChip,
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

  /** The shelf: one spine per subject, filled to topics covered, with the band on top. */
  const shelf = useMemo<ShelfSubject[]>(
    () =>
      subjectRows.map((row) => ({
        subject: row.subject,
        band: row.band?.band ?? null,
        topicsCovered: row.band?.topicsCovered,
        topicsTotal: row.band?.topicsTotal,
      })),
    [subjectRows],
  );

  const tutors = useMemo(
    () => [...new Map(data.bookings.map((booking) => [booking.tutor.id, booking])).values()].slice(0, 4),
    [data.bookings],
  );

  /**
   * The header's chips. A chip is left out when there is no real figure behind
   * it, never shown as 0: "0% attendance" and "not recorded yet" mean opposite
   * things, and the one a parent acts on is the wrong one.
   */
  const chips: StatChip[] = [
    ...(sessions
      ? [{ id: "sessions", value: sessions.remaining, label: `of ${sessions.total} sessions left`, href: "/student/payments" }]
      : []),
    ...(attendance === null ? [] : [{ id: "attendance", value: `${attendance}%`, label: "attendance" }]),
    ...(loading || viewing
      ? []
      : [
          ...(counts.unread > 0
            ? [{ id: "unread", value: counts.unread, label: counts.unread === 1 ? "unread message" : "unread messages", href: "/student/messages" }]
            : []),
          ...(counts.completed > 0
            ? [{ id: "done", value: counts.completed, label: counts.completed === 1 ? "class done" : "classes done", href: "/student/schedule" }]
            : []),
          ...(data.profile && completeness < 100
            ? [{ id: "profile", value: `${completeness}%`, label: "profile complete", href: "/student/profile" }]
            : []),
        ]),
  ];

  /** Today, in the viewer's own zone — so it waits for the zone, like everything else that depends on it. */
  const today = zone
    ? new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long" }).format(now)
    : null;

  /** One plain sentence: the week ahead, and what is waiting. */
  const summary =
    loading || viewing
      ? "What happens next, and anything that needs you."
      : `${
          thisWeek === 0
            ? "Nothing booked in the next seven days"
            : `${thisWeek} ${thisWeek === 1 ? "class" : "classes"} in the next seven days`
        }, and ${
          workItems.length === 0
            ? "nothing needs you"
            : workItems.length === 1
              ? "one thing needs you"
              : `${workItems.length} things need you`
        }.`;

  return (
    <div className="@container flex flex-col gap-7 sm:gap-8">
      <PageTitle eyebrow={today} title={firstName ? `Hello, ${firstName}` : "Your classes"} lede={summary}>
        {chips.length > 0 && <StatChips items={chips} />}
      </PageTitle>

      {viewing && <NotShownNotice what="Demo requests and bookings, the profile and unread messages" />}

      {state && state.failed > 0 && (
        <InlineError onRetry={() => setRetry((count) => count + 1)}>
          {state.failed === 4
            ? "Nothing on this page could be loaded. You are still signed in — this is our side."
            : "Part of this page could not be loaded, so some figures may be missing."}
        </InlineError>
      )}

      {/* 1 — what happens next, and the week around it. */}
      <div className="grid gap-5 @3xl:grid-cols-12 @3xl:gap-6">
        <div className="min-w-0 @3xl:col-span-7">
          {loading ? (
            <Skeleton lines={1} height={248} label="Loading your next class" />
          ) : heroClass ? (
            <NextClassCard
              klass={heroClass}
              now={now}
              rescheduleHref="/student/schedule"
              cancelHref="/student/schedule"
              className="h-full"
            />
          ) : (
            <NoNextClass className="h-full" />
          )}
        </div>

        <section aria-labelledby="home-week" className="st-card flex min-w-0 flex-col p-5 @3xl:col-span-5">
          <div className="mb-3 flex min-h-11 flex-wrap items-center justify-between gap-x-4">
            <h2 id="home-week" className="st-h2">
              This week
            </h2>
            <Link href="/student/schedule" {...studentButton("quiet")}>
              Timetable
            </Link>
          </div>
          {loading || days === null ? (
            <Skeleton lines={1} height={96} label="Loading your week" />
          ) : (
            <WeekStrip days={days} />
          )}
        </section>
      </div>

      {/* 2 — what is waiting, and who is teaching. */}
      <div className="grid items-start gap-7 @3xl:grid-cols-12 @3xl:gap-6">
        <Section label="Needs you" count={loading ? undefined : workItems.length} className="@3xl:col-span-7">
          {loading ? (
            <Skeleton lines={2} height={64} label="Loading what needs you" />
          ) : (
            <WorkColumn
              items={workItems}
              empty={
                heroClass
                  ? "Your next class is in the card above."
                  : "When a tutor replies, a class needs confirming or a package runs low, it shows up here."
              }
            />
          )}
          {!loading && renewal && work.some((item) => item.id === "pay-sessions") && (
            <div id="home-renew" className="mt-4 min-w-0 scroll-mt-20">
              <Panel className="p-5">
                <p className="mb-3 font-bold" style={{ color: "var(--ac-ink)" }}>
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

        {/* Tutors is a tab now, but Home is where a student sees who teaches them at a glance. */}
        <Section
          label="Your tutors"
          className="@3xl:col-span-5"
          action={
            <Link href="/student/tutors" {...studentButton("quiet")}>
              Find a tutor
            </Link>
          }
        >
          {loading ? (
            <Skeleton lines={2} height={52} label="Loading your tutors" />
          ) : counts.tutors > 0 ? (
            <Panel className="px-4 sm:px-5">
              <ul className="divide-y divide-[var(--ac-line)]">
                {tutors.map((booking) => (
                  <li key={booking.tutor.id} className="flex items-center justify-between gap-3 py-3.5">
                    <TutorChip
                      name={booking.tutor.name}
                      subject={booking.subject}
                      photoUrl={booking.tutor.avatarUrl}
                      className="min-w-0 flex-1"
                    />
                    <Link
                      href={threadHref("/student/messages", data.threads.get(booking.tutor.id))}
                      {...studentButton("ghost", "shrink-0 px-3.5")}
                    >
                      Message
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : (
            <Panel className="p-5">
              <p style={{ color: "var(--ac-ink-2)" }}>
                Once you book a class, your tutors appear here with a one-tap way to message them.
              </p>
            </Panel>
          )}
        </Section>
      </div>

      {/**
       * 3 — the shelf.
       *
       * `attainmentBands()` alone decides whether a subject gets a band; the
       * shelf renders what came back and says "Not graded yet" for the rest.
       * `home.attainment === null` is a different sentence — the tables are not
       * switched on here, so we cannot tell, rather than they have not been
       * graded.
       */}
      {!(viewing && shelf.length === 0) && (
        <Section label="Your subjects" id="home-subjects">
          {loading ? (
            <Skeleton lines={1} height={200} label="Loading your subjects" />
          ) : shelf.length > 0 ? (
            <Panel className="p-5 sm:p-6">
              <Shelf subjects={shelf} href="/student/schedule/#where-you-are" unavailable={home.attainment === null} />
            </Panel>
          ) : (
            <EmptyInvite
              title="Add the subjects you're studying"
              action={
                <Link href="/student/profile" {...studentButton("primary")}>
                  Add subjects
                </Link>
              }
            >
              Each subject becomes a book on this shelf, and fills up as your tutors cover its topics.
            </EmptyInvite>
          )}
        </Section>
      )}

      {/**
       * The whole-page floor: none of the four tables exists on this
       * environment. Said once, at the foot, rather than inside every block
       * above — the booking-driven half of this page still answers "what now".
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
