import "server-only";

import { prisma } from "@/lib/db";

import { isMissingSchema } from "./payments";
import {
  proposalStateFromDemoRequest,
  requestStateFromDemoRequest,
  type StudentProposal,
} from "./proposals";
import type { FilterableTutor, TeachingMode } from "./tutor-filters";

/**
 * The Tutors page's reads (studentplan.md §5, Phase S3).
 *
 * Same shape as [payments.ts](./payments.ts): `server-only`, one `Promise.all`,
 * missing schema caught BY CODE, `Decimal` converted once with `.toString()`,
 * and a degraded result rather than a 500. Three things are specific to this
 * page and worth stating.
 *
 * ## Why four flags and not one
 *
 * Payments reads three tables that arrived in one migration, so one `migrated`
 * answers for all of them. This page reads tables from four different phases:
 * `Tutor` has always existed, `TeachingSession` came with the teaching phase,
 * `Conversation` with chat, `DemoRequest` with the demo desk. An environment
 * part-way through is normal, and collapsing that into one flag would blank
 * the tutor directory — which works — because the class table does not exist
 * yet. So each read carries its own answer and each section degrades alone.
 *
 * ## Why the filter is not in the query
 *
 * `filterTutors()` intersects eight facets, three of which (budget as a
 * `Decimal`, availability across the slot's own timezone, mode from three
 * booleans) are not expressible as one `where` without either losing precision
 * or duplicating the rules in SQL. The directory is bounded by `DIRECTORY_CAP`
 * and filtered in one pure pass by the module that is already tested for it.
 * Two implementations of "does this tutor match" is how a student books
 * somebody the filter said was free.
 *
 * ## The tutor's two identities
 *
 * `TeachingSession.tutorId` and `DemoRequest.tutorId` are `Tutor.id`.
 * `Conversation.tutorId` is a `User.id` — the tutor's login. They are joined by
 * `Tutor.userId`, and nothing else in this file assumes they are the same
 * string, because for a tutor with no login account one of them is null.
 */

/**
 * How many published tutors the directory holds.
 *
 * A ceiling, not a page: the facets intersect in memory, so a second page
 * would have to re-filter from the start to know what is on it.
 *
 * ponytail: a flat cap. If the roster passes this, the fix is a facet-aware
 * query for the cheap facets (curriculum, subject, city) with the three
 * expensive ones still in memory — not a bigger number here.
 */
export const DIRECTORY_CAP = 300;

/** A tutor this student already works with. §S3's "My tutors" row. */
export type MyTutor = {
  tutorId: string;
  slug: string;
  displayName: string;
  photoUrl: string | null;
  /** The subject of the class that put them here. Null when only a thread exists. */
  subject: string | null;
  /** The next scheduled class with them, or null. */
  nextClassAt: Date | null;
  /** The last class that happened, so a dormant tutor is visibly dormant. */
  lastClassAt: Date | null;
  /** Classes delivered with this tutor — a fact, not a rating. */
  classesDone: number;
  /** The chat thread, when there is one. Null means "no thread yet", not "no messages". */
  conversationId: string | null;
  lastMessageAt: Date | null;
  /** One line of the last message, truncated. Null when the thread is empty. */
  lastMessage: string | null;
};

export type StudentTutors = {
  /**
   * The instant this read happened.
   *
   * The clock comes back WITH the data, rather than the page calling
   * `Date.now()` — `react-hooks/purity` forbids that during render, and it is
   * right to: the data and the clock it is judged against should be from one
   * moment. Every "is this slot still ahead", every countdown and every
   * eyebrow on the page reads this one number.
   */
  now: number;
  /** The `Tutor` tables. False here means the page has nothing to show at all. */
  migrated: boolean;
  /** `TeachingSession` — "my tutors" and every next-class time. */
  classesMigrated: boolean;
  /** `Conversation`/`Message` — the last-message column. */
  messagesMigrated: boolean;
  /** `DemoRequest` — the proposals section. */
  proposalsMigrated: boolean;
  directory: FilterableTutor[];
  mine: MyTutor[];
  proposals: StudentProposal[];
  /**
   * Slug to the name a human typed, for the filter labels.
   *
   * `FilterableTutor` carries slugs because that is what matches, and a filter
   * offering "maths-aa-hl" as a tick box is a filter nobody uses. The names
   * come off the same rows in the same query, so this costs nothing.
   */
  labels: { subjects: Record<string, string>; cities: Record<string, string>; areas: Record<string, string> };
  /** True when the directory hit `DIRECTORY_CAP`, so the count is a floor. */
  capped: boolean;
};

const EMPTY: Omit<StudentTutors, "now"> = {
  migrated: false,
  classesMigrated: false,
  messagesMigrated: false,
  proposalsMigrated: false,
  directory: [],
  mine: [],
  proposals: [],
  labels: { subjects: {}, cities: {}, areas: {} },
  capped: false,
};

/**
 * One read, with its own "does this table exist" answer.
 *
 * The guard is per query rather than around the `Promise.all` because the four
 * reads are independent: see the header. Every error that is NOT a missing
 * table or column keeps throwing — a database that is merely down must not
 * render as "you have no tutors".
 */
async function read<T>(query: Promise<T>, fallback: T): Promise<[T, boolean]> {
  try {
    return [await query, true];
  } catch (error) {
    if (isMissingSchema(error)) return [fallback, false];
    throw error;
  }
}

/** The published set — the same predicate the public /tutors page uses. */
const PUBLISHED = { deletedAt: null, status: "active" as const, approved: true };

/** One line of a message, for the "last message" column. */
const SNIPPET_CHARS = 90;

/** What a message with no words is. See `snippet`. */
const WORDLESS: Record<string, string> = {
  meet: "Sent a meeting link",
  audio: "Sent a voice note",
  image: "Sent a photo",
  file: "Sent an attachment",
};

function snippet(body: string, kind: string): string | null {
  const text = body.trim();
  if (text) return text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS)}…` : text;
  // An attachment-only message is not an empty one. Saying "no messages yet"
  // about a thread where the tutor sent a worksheet is the kind of small lie
  // that makes a parent stop trusting the page.
  return WORDLESS[kind] ?? null;
}

export async function loadStudentTutors(studentId: string): Promise<StudentTutors> {
  // Read once, before the queries, and carried out with them. See `now` above.
  const now = Date.now();
  if (!studentId) return { ...EMPTY, now };

  const [
    [tutors, migrated],
    [sessions, classesMigrated],
    [conversations, messagesMigrated],
    [requests, proposalsMigrated],
  ] = await Promise.all([
    read(
      prisma.tutor.findMany({
        where: PUBLISHED,
        // The directory's own ranking. `filterTutors` preserves input order, so
        // ticking a checkbox narrows the list without reshuffling it.
        orderBy: [{ rating: { sort: "desc", nulls: "last" } }, { displayName: "asc" }],
        take: DIRECTORY_CAP,
        select: {
          id: true,
          slug: true,
          displayName: true,
          userId: true,
          avatarUrl: true,
          headline: true,
          hourlyRate: true,
          currency: true,
          rating: true,
          reviewCount: true,
          experienceYears: true,
          verified: true,
          profile: {
            select: {
              education: true,
              successRate: true,
              responseTime: true,
              availabilityText: true,
              languages: true,
            },
          },
          subjects: {
            select: { subjectSlug: true, subjectName: true, level: true },
            orderBy: { priority: "asc" },
          },
          curriculums: { select: { curriculum: true } },
          locations: {
            where: { isActive: true },
            orderBy: { priority: "asc" },
            select: {
              citySlug: true,
              cityName: true,
              areaSlug: true,
              areaName: true,
              onlineTutoringAvailable: true,
              homeTutoringAvailable: true,
              hybridTutoringAvailable: true,
            },
          },
          availability: {
            where: { isActive: true },
            select: {
              dayOfWeek: true,
              startTime: true,
              endTime: true,
              timezone: true,
              mode: true,
              isActive: true,
              effectiveFrom: true,
              effectiveTo: true,
            },
          },
        },
      }),
      [],
    ),
    read(
      prisma.teachingSession.findMany({
        where: { studentId },
        orderBy: { scheduledAt: "asc" },
        take: 400,
        select: {
          tutorId: true,
          subject: true,
          scheduledAt: true,
          status: true,
          tutor: {
            select: { id: true, slug: true, displayName: true, avatarUrl: true, userId: true },
          },
        },
      }),
      [],
    ),
    read(
      prisma.conversation.findMany({
        where: { studentId, status: "active" },
        orderBy: { lastMessageAt: "desc" },
        take: 50,
        select: {
          id: true,
          tutorId: true,
          lastMessageAt: true,
          messages: {
            // The newest one only. The thread itself lives on Messages (§S4).
            where: { deletedAt: null },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { body: true, kind: true, createdAt: true },
          },
        },
      }),
      [],
    ),
    read(
      prisma.demoRequest.findMany({
        where: { studentId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          tutorId: true,
          subject: true,
          preferredAt: true,
          status: true,
          tutor: { select: { displayName: true } },
        },
      }),
      [],
    ),
  ]);

  const labels: StudentTutors["labels"] = { subjects: {}, cities: {}, areas: {} };

  const directory: FilterableTutor[] = tutors.map((row) => {
    for (const entry of row.subjects) labels.subjects[entry.subjectSlug] ??= entry.subjectName;
    for (const loc of row.locations) {
      labels.cities[loc.citySlug] ??= loc.cityName;
      if (loc.areaSlug && loc.areaName) labels.areas[loc.areaSlug] ??= loc.areaName;
    }

    const modes: TeachingMode[] = [];
    if (row.locations.some((loc) => loc.onlineTutoringAvailable)) modes.push("online");
    if (row.locations.some((loc) => loc.homeTutoringAvailable)) modes.push("home");
    if (row.locations.some((loc) => loc.hybridTutoringAvailable)) modes.push("hybrid");

    return {
      tutorId: row.id,
      slug: row.slug,
      displayName: row.displayName,
      photoUrl: row.avatarUrl ?? null,
      curricula: row.curriculums.map((entry) => entry.curriculum),
      subjectSlugs: [...new Set(row.subjects.map((entry) => entry.subjectSlug))],
      // `level` is nullable and often empty. The nulls are dropped rather than
      // mapped to a placeholder: `filterTutors` treats an unknown grade as "no
      // match", and a fabricated "any" would put every tutor in every grade.
      grades: [...new Set(row.subjects.map((entry) => entry.level).filter((level): level is string => Boolean(level)))],
      modes,
      citySlugs: [...new Set(row.locations.map((loc) => loc.citySlug))],
      areaSlugs: [
        ...new Set(row.locations.map((loc) => loc.areaSlug).filter((slug): slug is string => Boolean(slug))),
      ],
      languages: row.profile?.languages ?? [],
      // Decimal -> string once, here. Nothing downstream parses it; the budget
      // comparison runs on `Prisma.Decimal` inside `filterTutors`.
      hourlyRate: row.hourlyRate?.toString() ?? null,
      currency: row.currency,
      availability: row.availability,
      rating: row.rating,
      reviewCount: row.reviewCount,
      experienceYears: row.experienceYears,
      verified: row.verified,
      headline: row.headline,
      education: row.profile?.education ?? null,
      successRate: row.profile?.successRate ?? null,
      responseTime: row.profile?.responseTime ?? null,
      availabilityText: row.profile?.availabilityText ?? null,
    };
  });

  /**
   * The tutor's login id to their `Tutor` id.
   *
   * Seeded from both reads, because a tutor the student talks to may have been
   * unpublished since — in which case they are absent from the directory but
   * their sessions are still real and the thread is still theirs. Threads whose
   * tutor neither read answers for are resolved by the keyed query below.
   */
  const tutorIdByUserId = new Map<string, string>();
  for (const row of tutors) {
    if (row.userId) tutorIdByUserId.set(row.userId, row.id);
  }
  for (const row of sessions) {
    if (row.tutor.userId) tutorIdByUserId.set(row.tutor.userId, row.tutor.id);
  }

  /**
   * What a "my tutors" row needs about a tutor no session named: slug, name,
   * photo.
   *
   * A map rather than a scan of `tutors`, because the directory is capped and
   * a scan of it answers "is this tutor in the top 300 by rating", which is not
   * the question being asked.
   */
  type TutorRow = { slug: string; displayName: string; avatarUrl: string | null };
  const tutorRowById = new Map<string, TutorRow>(
    tutors.map((row) => [row.id, { slug: row.slug, displayName: row.displayName, avatarUrl: row.avatarUrl }] as const),
  );

  /**
   * The tutors a thread names and nothing else does, read by their own key.
   *
   * An admin assignment writes a `TuitionPackage` and opens a thread; it never
   * schedules a class. So the only trace of that tutor in this student's data
   * is `Conversation.tutorId`, and resolving it through the directory map meant
   * the row survived only while the tutor stayed inside `DIRECTORY_CAP` by
   * rating — the 301st published tutor quietly stopped being one of the
   * student's own, and the student was told they had no tutor at all. One keyed
   * read, bounded by the thread count rather than by the roster, settles it.
   *
   * `PUBLISHED` stays on because for a thread-ONLY tutor it is the same
   * editorial gate this block always applied. A tutor with real classes is
   * resolved from the session rows above and appears either way.
   */
  const unresolved = [
    ...new Set(conversations.map((thread) => thread.tutorId).filter((userId) => !tutorIdByUserId.has(userId))),
  ];
  if (unresolved.length > 0) {
    const [threadTutors] = await read(
      prisma.tutor.findMany({
        where: { ...PUBLISHED, userId: { in: unresolved } },
        select: { id: true, slug: true, displayName: true, avatarUrl: true, userId: true },
      }),
      [],
    );
    for (const row of threadTutors) {
      if (row.userId) tutorIdByUserId.set(row.userId, row.id);
      tutorRowById.set(row.id, { slug: row.slug, displayName: row.displayName, avatarUrl: row.avatarUrl });
    }
  }

  /**
   * My tutors, folded from the session rows.
   *
   * Sessions arrive oldest-first, so `nextClassAt` takes the first FUTURE
   * scheduled one and `lastClassAt` the last past one. `subject` follows the
   * next class when there is one and the most recent otherwise, because a
   * student with Maths on Tuesday and a finished Physics block wants the row
   * to say Maths.
   */
  const mine = new Map<string, MyTutor>();

  for (const row of sessions) {
    const entry =
      mine.get(row.tutorId) ??
      ({
        tutorId: row.tutorId,
        slug: row.tutor.slug,
        displayName: row.tutor.displayName,
        photoUrl: row.tutor.avatarUrl ?? tutorRowById.get(row.tutorId)?.avatarUrl ?? null,
        subject: null,
        nextClassAt: null,
        lastClassAt: null,
        classesDone: 0,
        conversationId: null,
        lastMessageAt: null,
        lastMessage: null,
      } satisfies MyTutor);

    const at = row.scheduledAt.getTime();
    if (row.status === "completed") entry.classesDone += 1;

    if (row.status === "scheduled" && at > now) {
      if (entry.nextClassAt === null) {
        entry.nextClassAt = row.scheduledAt;
        entry.subject = row.subject;
      }
    } else if (at <= now) {
      entry.lastClassAt = row.scheduledAt;
      // Only while no future class has claimed the line.
      if (entry.nextClassAt === null) entry.subject = row.subject;
    }

    mine.set(row.tutorId, entry);
  }

  for (const thread of conversations) {
    const tutorId = tutorIdByUserId.get(thread.tutorId);
    // A thread whose tutor cannot be resolved to a published `Tutor` row is
    // skipped rather than shown as a nameless row: the only name we would have
    // for it is the one we do not have. After the keyed read above, this means
    // the tutor is genuinely gone or unpublished — never that the roster grew.
    if (!tutorId) continue;

    const last = thread.messages[0];
    const existing = mine.get(tutorId);
    if (existing) {
      existing.conversationId = thread.id;
      existing.lastMessageAt = thread.lastMessageAt ?? last?.createdAt ?? null;
      existing.lastMessage = last ? snippet(last.body, last.kind) : null;
      continue;
    }

    // A tutor with a thread and no classes yet is still one of the student's
    // tutors — that is exactly the demo-stage relationship this page is for,
    // and the state an admin assignment leaves behind.
    const published = tutorRowById.get(tutorId);
    if (!published) continue;
    mine.set(tutorId, {
      tutorId,
      slug: published.slug,
      displayName: published.displayName,
      photoUrl: published.avatarUrl,
      subject: null,
      nextClassAt: null,
      lastClassAt: null,
      classesDone: 0,
      conversationId: thread.id,
      lastMessageAt: thread.lastMessageAt ?? last?.createdAt ?? null,
      lastMessage: last ? snippet(last.body, last.kind) : null,
    });
  }

  /**
   * `DemoRequest` as a proposal.
   *
   * There is no `Proposal` table and no student-request table — proposals.ts
   * says so in its header and maps the two state vocabularies for exactly this
   * call site. Two consequences the surface has to live with:
   *
   *   - **The request and the proposal are the same row.** `requestId` is the
   *     `DemoRequest` id, so a request-scoped verb and a proposal-scoped one
   *     act on one row. That is honest today: a student cannot hold two
   *     proposals against one request because nothing can create the second.
   *   - **`slots` is the time the STUDENT asked for**, not times a tutor
   *     offered, because no column holds the tutor's counter-offer. It is the
   *     only real time on the row, and when it has passed `proposalActions`
   *     disables Book with "none of the times are still ahead" — which is
   *     true. Inventing three slots around it would be the fabrication.
   */
  const proposals: StudentProposal[] = requests.map((row) => ({
    id: row.id,
    requestId: row.id,
    tutorId: row.tutorId,
    tutorName: row.tutor.displayName,
    state: proposalStateFromDemoRequest(row.status),
    // No expiry column. Null means "no deadline", which is what the row says.
    expiresAt: null,
    slots: [row.preferredAt],
    request: {
      id: row.id,
      state: requestStateFromDemoRequest(row.status),
      // No column, and false is the honest default: "open to others" is a
      // permission the student granted, and nothing has recorded one.
      openToOthers: false,
      subject: row.subject,
      // `DemoRequest` has no curriculum, city, language or budget. Deriving
      // them from the tutor would put the ANSWER's facets on the QUESTION, and
      // the demand board would route a re-match to the city of the tutor the
      // family just turned down.
      curriculum: null,
      city: null,
      language: null,
      budget: null,
    },
  }));

  return {
    now,
    migrated,
    classesMigrated,
    messagesMigrated,
    proposalsMigrated,
    directory,
    mine: [...mine.values()].sort((a, b) => {
      // A class ahead sorts first, soonest first; then whoever spoke last.
      if (a.nextClassAt && b.nextClassAt) return a.nextClassAt.getTime() - b.nextClassAt.getTime();
      if (a.nextClassAt) return -1;
      if (b.nextClassAt) return 1;
      return (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0);
    }),
    proposals,
    labels,
    capped: directory.length >= DIRECTORY_CAP,
  };
}
