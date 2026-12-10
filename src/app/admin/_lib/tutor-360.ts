import "server-only";

import { prisma } from "@/lib/db";
import { toMoney, toStored } from "@/lib/money/decimal";
import {
  parseTutorCountries,
  parseTutorModes,
  parseTutorQualifications,
} from "@/lib/tutor-data";
import {
  parseTutorVisibilityPlacements,
  type TutorVisibilityPlacement,
} from "@/lib/cms/tutor-visibility";

import { can, canSeeContactDetails, isMissingTableError } from "./access";
import { maskEmail, maskName, maskPhone } from "./masking";
import { redactMoney } from "./money-fields";

/**
 * One tutor, from every table that knows anything about them.
 *
 * Two rules decide the whole shape of this module:
 *
 *   1. **Every section loads on its own.** Fifteen independent queries fan out
 *      from one `Promise.all`, so the slowest one costs its own latency and not
 *      the sum of the others. The identity row is the only thing they wait on,
 *      because `userId` is on it and half of these tables key off the login
 *      account rather than the tutor profile.
 *   2. **A broken section is a broken panel, not a broken page.** Each loader
 *      is wrapped so it resolves to an error marker instead of rejecting. A
 *      360° record that 500s because the reach-page query is slow or the
 *      verification tables are not migrated yet shows nothing at all, which is
 *      strictly worse than showing fourteen panels and one apology.
 *
 * PII leaves here masked. The real email, phone and every student's name are
 * included only when `canSeeContactDetails()` says this viewer reads contact
 * details directly — so for everyone else the unmasked value is not in the page
 * source waiting for dev tools, exactly as on the leads ledger.
 */

/* -------------------------------------------------------------------------- */
/* Section envelope                                                           */
/* -------------------------------------------------------------------------- */

export type SectionFailure = {
  ok: false;
  error: string;
  /**
   * True when the table this section reads has not been created yet. The Phase
   * 3 tables (TutorVerification, TutorQuality) ship before their migration
   * runs, and "not migrated yet" is a different message from "the query broke"
   * — one is a deploy step, the other is an incident.
   */
  pending: boolean;
};

export type Section<T> = { ok: true; data: T } | SectionFailure;

export function isSectionError<T>(section: Section<T>): section is SectionFailure {
  return section.ok === false;
}

/** The data, or null — for a panel that would rather render its own empty state. */
export function sectionData<T>(section: Section<T>): T | null {
  return section.ok ? section.data : null;
}

/**
 * Run one section's queries and never reject.
 *
 * `label` is used in the message a human reads, so it is phrased as a noun
 * phrase ("The verification desk") rather than a key.
 */
async function section<T>(label: string, load: () => Promise<T>): Promise<Section<T>> {
  try {
    return { ok: true, data: await load() };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        pending: true,
        error: `${label} is not available until the Phase 3 migration has run.`,
      };
    }
    return {
      ok: false,
      pending: false,
      error: error instanceof Error ? error.message : `${label} could not be loaded.`,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Section payloads                                                           */
/* -------------------------------------------------------------------------- */

export type MaskedValue = {
  /** Always safe to render. */
  masked: string;
  /** The real value, present only when this viewer may read contact details. */
  value: string | null;
};

export type ProfileSection = {
  education: string | null;
  methodology: string | null;
  successRate: string | null;
  responseTime: string | null;
  availabilityText: string | null;
  languages: string[];
  tags: string[];
  teachingModes: string[];
  qualifications: Array<{ title: string; description: string }>;
  countriesCovered: string[];
  /** False when the tutor has no TutorProfile row at all. */
  present: boolean;
};

export type SubjectRow = {
  id: string;
  subjectName: string;
  curriculum: string;
  level: string | null;
  priority: number;
};

export type CurriculumRow = {
  id: string;
  curriculum: string;
  programme: string | null;
  isPrimary: boolean;
};

export type LocationRow = {
  id: string;
  cityName: string;
  areaName: string | null;
  sectorName: string | null;
  societyName: string | null;
  nearbySchoolName: string | null;
  modes: string[];
  serviceRadiusKm: number | null;
  priority: number;
  isActive: boolean;
  notes: string | null;
};

export type AvailabilityRow = {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  timezone: string;
  mode: string;
  isActive: boolean;
};

export type AssetRow = {
  id: string;
  role: string;
  sortOrder: number;
  url: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export type ReviewRow = {
  id: string;
  authorName: string;
  authorRole: string | null;
  location: string | null;
  rating: number;
  quote: string;
  curriculum: string | null;
  status: string;
  featured: boolean;
  createdAt: Date;
};

export type ReviewsSection = {
  rows: ReviewRow[];
  total: number;
  byStatus: Array<{ status: string; count: number }>;
  averageRating: number | null;
};

export type ReachPageRow = {
  id: string;
  slug: string;
  title: string;
  subject: string;
  board: string;
  status: string;
  wordCount: number;
  viewCount: number;
  publishedAt: Date | null;
};

export type VisibilitySection = {
  placements: TutorVisibilityPlacement[];
  reachPages: ReachPageRow[];
  reachTotal: number;
  reachPublished: number;
};

export type VerificationRow = {
  id: string;
  kind: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: string;
  decisionNote: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  viewCount: number;
  /**
   * The authenticated route that serves this file. Built from the storage key,
   * which is never a public URL — `/admin/api/documents/<key>` is the only way
   * in, and it logs the view before a byte leaves.
   */
  href: string;
};

export type VerificationSection = {
  rows: VerificationRow[];
  pending: number;
  approved: number;
  rejected: number;
  moreNeeded: number;
};

export type QualitySection = {
  band: number;
  score: number;
  inputs: Array<{ label: string; value: number }>;
  complaintPenalty: number;
  missingInputs: string[];
  computedAt: Date;
} | null;

export type StudentRow = {
  userId: string;
  name: MaskedValue;
  email: MaskedValue;
  demoCount: number;
  lastDemoAt: Date | null;
  statuses: string[];
};

export type StudentsSection = {
  rows: StudentRow[];
  demoTotal: number;
  demoByStatus: Array<{ status: string; count: number }>;
};

export type SessionRow = {
  id: string;
  subject: string;
  scheduledAt: Date;
  status: string;
  student: MaskedValue;
  hasMeetLink: boolean;
};

export type SessionsSection = {
  rows: SessionRow[];
  total: number;
  byStatus: Array<{ status: string; count: number }>;
  nextAt: Date | null;
};

export type PaymentRow = {
  id: string;
  orderId: string;
  status: string;
  amount: number;
  currency: string;
  customer: MaskedValue;
  paidAt: Date | null;
  createdAt: Date;
};

export type EarningsSection = {
  /**
   * False when the viewer does not hold `money.view`.
   *
   * `money.view` gated /admin/payments while this record rendered the same
   * amounts one route over, behind `people.view` — which every operator holds.
   * A capability enforced on one page and not on the page beside it is not a
   * capability. The rows are not merely hidden in the markup: the query does
   * not run, so the figures never reach the server component at all.
   */
  visible: boolean;
  currency: string;
  grossPaid: number;
  paidThisMonth: number;
  byStatus: Array<{ status: string; count: number; amount: number }>;
  rows: PaymentRow[];
  lastPaidAt: Date | null;
};

/** A class on the register (`TeachingSession`), with both marks from `Attendance`. */
export type ClassRow = {
  id: string;
  subject: string;
  scheduledAt: Date;
  minutes: number;
  status: string;
  student: MaskedValue;
  studentHref: string | null;
  /** present | absent | late | excused, or null when not marked. */
  tutorMark: string | null;
  studentMark: string | null;
};

export type ClassesSection = {
  rows: ClassRow[];
  total: number;
  byStatus: Array<{ status: string; count: number }>;
  nextAt: Date | null;
};

/** One payout statement. Amounts are fixed-scale strings from Decimal columns, never floats. */
export type PayoutRow = {
  id: string;
  periodStart: Date;
  periodEnd: Date;
  sessionCount: number;
  gross: string;
  commission: string;
  net: string;
  currency: string;
  status: string;
  method: string;
  paidAt: Date | null;
};

export type PayoutsSection = {
  /** False without `money.view`: the query does not run, the same rule as earnings. */
  visible: boolean;
  rows: PayoutRow[];
};

/** A console page view on this record, from `ActivityLog`. */
export type ActivityRow = {
  id: string;
  path: string;
  createdAt: Date;
  viewer: string;
};

export type ThreadRow = {
  id: string;
  status: string;
  permanent: boolean;
  student: MaskedValue;
  messageCount: number;
  unreadFromStudent: number;
  lastMessageAt: Date | null;
  createdAt: Date;
};

export type ThreadsSection = {
  rows: ThreadRow[];
  total: number;
  active: number;
};

export type AuditRow = {
  id: string;
  action: string;
  actor: string;
  reason: string | null;
  createdAt: Date;
  changedFields: string[];
};

export type AuditSection = {
  rows: AuditRow[];
  total: number;
};

export type Tutor360 = {
  id: string;
  slug: string;
  userId: string | null;
  name: string;
  headline: string | null;
  bio: string | null;
  about: string | null;
  status: string;
  verified: boolean;
  approved: boolean;
  rating: number | null;
  reviewCount: number;
  experienceYears: number | null;
  /**
   * Finance (`money.rates`). Both keys are absent — not null — for a viewer
   * without it: the columns are not even selected for them.
   */
  hourlyRate?: number | null;
  currency?: string;
  avatarUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  ownerUsername: string | null;
  /** Where the public sees this tutor. Empty slug means nowhere. */
  publicPath: string | null;
  publicState: "live" | "hidden" | "pending" | "offline" | "deleted";
  /** True when this viewer may read contact details without revealing them. */
  showContact: boolean;
  email: MaskedValue;
  phone: MaskedValue;
  sections: {
    profile: Section<ProfileSection>;
    subjects: Section<SubjectRow[]>;
    curriculums: Section<CurriculumRow[]>;
    locations: Section<LocationRow[]>;
    availability: Section<AvailabilityRow[]>;
    assets: Section<AssetRow[]>;
    reviews: Section<ReviewsSection>;
    visibility: Section<VisibilitySection>;
    verification: Section<VerificationSection>;
    quality: Section<QualitySection>;
    students: Section<StudentsSection>;
    sessions: Section<SessionsSection>;
    classes: Section<ClassesSection>;
    earnings: Section<EarningsSection>;
    payouts: Section<PayoutsSection>;
    threads: Section<ThreadsSection>;
    activity: Section<ActivityRow[]>;
    audit: Section<AuditSection>;
  };
};

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const ROW_LIMIT = 50;
const RECENT_LIMIT = 20;

/** Prisma Decimal, or null, as a plain number a client component can hold. */
function decimal(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function startOfMonth(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

/** Masked always; the real value only when the viewer may read it. */
function masked(
  kind: "email" | "phone" | "name",
  value: string | null | undefined,
  showContact: boolean,
): MaskedValue {
  const raw = value?.trim() || null;
  const mask = kind === "email" ? maskEmail(raw) : kind === "phone" ? maskPhone(raw) : maskName(raw);
  return { masked: mask, value: showContact ? raw : null };
}

function personLabel(user: {
  firstName: string | null;
  lastName: string | null;
  username: string;
}): string {
  return [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username;
}

/**
 * Where the public sees this profile.
 *
 * Mirrors the tutor's own dashboard (`/api/tutor/overview`) deliberately: a
 * tutor told "you are hidden" on their dashboard and an admin told "live" on
 * this page would be an argument nobody can settle.
 */
function publicStateOf(row: {
  status: string;
  approved: boolean;
  deletedAt: Date | null;
}): Tutor360["publicState"] {
  if (row.deletedAt) return "deleted";
  if (!row.approved) return "pending";
  if (row.status === "active") return "live";
  if (row.status === "paused") return "hidden";
  return "offline";
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => String(entry).trim()).filter(Boolean);
}

/** Which columns an audit row actually changed, for a one-line summary. */
function changedFields(before: unknown, after: unknown): string[] {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);
  if (!isRecord(after)) return [];
  if (!isRecord(before)) return Object.keys(after).slice(0, 12);
  // Object.hasOwn, not `before[key]`: an audit payload is JSON from the
  // database and a key called "__proto__" would otherwise read
  // Object.prototype and compare as unchanged.
  return Object.keys(after)
    .filter((key) => {
      const had = Object.hasOwn(before, key) ? before[key] : undefined;
      return JSON.stringify(had) !== JSON.stringify(after[key]);
    })
    .slice(0, 12);
}

/** A trimmed string field of an audit row's metadata blob, or null. */
function metaString(metadata: unknown, key: "reason" | "actorUsername"): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  // Object.hasOwn before reading: the blob is JSON from the database, and a
  // plain read of a key that only exists on Object.prototype returns a
  // function this would then stringify.
  if (!Object.hasOwn(metadata, key)) return null;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/* -------------------------------------------------------------------------- */
/* The loader                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The whole record for one tutor, by id or by slug.
 *
 * Returns null when there is no such tutor — including a soft-deleted one,
 * which is loaded rather than hidden, because the point of the 30-day window
 * is that somebody can still look at what they are about to lose.
 *
 * `now` is a parameter so nothing in here reads the clock during a render, and
 * so the "this month" window is testable.
 */
export async function loadTutor360(
  tutorId: string,
  now: Date = new Date(),
): Promise<Tutor360 | null> {
  const id = tutorId?.trim();
  if (!id) return null;

  // Before the identity query, because it decides that query's columns: the
  // rate is not read at all for a viewer without `money.rates`.
  const showRates = await can("money.rates");

  // The identity row on its own. Every relation is a separate query below, so
  // one failing include cannot take the other fourteen sections with it — which
  // is exactly what a single `findUnique({ include: ... })` would do.
  const row = await prisma.tutor.findFirst({
    where: { OR: [{ id }, { slug: id }] },
    select: {
      id: true,
      slug: true,
      userId: true,
      displayName: true,
      email: true,
      phone: true,
      status: true,
      headline: true,
      bio: true,
      about: true,
      experienceYears: true,
      rating: true,
      reviewCount: true,
      hourlyRate: showRates,
      currency: showRates,
      avatarUrl: true,
      verified: true,
      approved: true,
      createdAt: true,
      updatedAt: true,
      deletedAt: true,
      owner: { select: { username: true } },
    },
  });
  if (!row) return null;

  const showContact = await canSeeContactDetails();
  // Money is its own capability. Resolved here so the section can decline to
  // query at all rather than fetching amounts a panel then has to remember to
  // hide.
  const showMoney = await can("money.view");
  const userId = row.userId;

  const [
    profile,
    subjects,
    curriculums,
    locations,
    availability,
    assets,
    reviews,
    visibility,
    verification,
    quality,
    students,
    sessions,
    classes,
    earnings,
    payouts,
    threads,
    activity,
    audit,
  ] = await Promise.all([
    section("The profile detail", () => loadProfile(row.id)),
    section("Subjects", () => loadSubjects(row.id)),
    section("Curriculums", () => loadCurriculums(row.id)),
    section("Service areas", () => loadLocations(row.id)),
    section("Availability", () => loadAvailability(row.id)),
    section("Media", () => loadAssets(row.id)),
    section("Reviews", () => loadReviews(row.id)),
    section("Visibility", () => loadVisibility(row.id)),
    section("The verification desk", () => loadVerification(row.id)),
    section("The quality score", () => loadQuality(row.id)),
    section("Students", () => loadStudents(row.id, showContact)),
    section("Sessions", () => loadSessions(userId, showContact, now)),
    section("The class register", () => loadClasses(row.id, showContact, now)),
    // `money.view` implies `money.rates`, so whenever earnings are shown the
    // tutor's own currency was read; the fallback only labels a hidden section.
    section("Earnings", () => loadEarnings(row.id, row.currency ?? "INR", showContact, now, showMoney)),
    section("Payouts", () => loadPayouts(row.id, showMoney)),
    section("Threads", () => loadThreads(userId, showContact)),
    section("Activity", () => loadActivity([row.id, row.slug])),
    section("The audit trail", () => loadAudit(row.id, showMoney)),
  ]);

  return {
    id: row.id,
    slug: row.slug,
    userId,
    name: row.displayName,
    headline: row.headline,
    bio: row.bio,
    about: row.about,
    status: row.status,
    verified: row.verified,
    approved: row.approved,
    rating: row.rating,
    reviewCount: row.reviewCount,
    experienceYears: row.experienceYears,
    ...(showRates ? { hourlyRate: decimal(row.hourlyRate), currency: row.currency } : {}),
    avatarUrl: row.avatarUrl,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
    ownerUsername: row.owner?.username ?? null,
    publicPath: row.slug ? `/tutor/${row.slug}` : null,
    publicState: publicStateOf(row),
    showContact,
    email: masked("email", row.email, showContact),
    phone: masked("phone", row.phone, showContact),
    sections: {
      profile,
      subjects,
      curriculums,
      locations,
      availability,
      assets,
      reviews,
      visibility,
      verification,
      quality,
      students,
      sessions,
      classes,
      earnings,
      payouts,
      threads,
      activity,
      audit,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Section loaders                                                            */
/* -------------------------------------------------------------------------- */

async function loadProfile(tutorId: string): Promise<ProfileSection> {
  const row = await prisma.tutorProfile.findUnique({
    where: { tutorId },
    select: {
      education: true,
      methodology: true,
      successRate: true,
      responseTime: true,
      availabilityText: true,
      languages: true,
      tags: true,
      metadata: true,
    },
  });

  return {
    education: row?.education ?? null,
    methodology: row?.methodology ?? null,
    successRate: row?.successRate ?? null,
    responseTime: row?.responseTime ?? null,
    availabilityText: row?.availabilityText ?? null,
    languages: row?.languages ?? [],
    tags: row?.tags ?? [],
    // The same three parsers the public profile and the editor use, rather than
    // a second reading of the same metadata blob that could disagree with them.
    teachingModes: parseTutorModes(row?.metadata),
    qualifications: parseTutorQualifications(row?.metadata),
    countriesCovered: parseTutorCountries(row?.metadata),
    present: Boolean(row),
  };
}

async function loadSubjects(tutorId: string): Promise<SubjectRow[]> {
  const rows = await prisma.tutorSubject.findMany({
    where: { tutorId },
    orderBy: [{ priority: "desc" }, { subjectName: "asc" }],
    take: 200,
    select: { id: true, subjectName: true, curriculum: true, level: true, priority: true },
  });
  return rows.map((entry) => ({ ...entry, curriculum: String(entry.curriculum) }));
}

async function loadCurriculums(tutorId: string): Promise<CurriculumRow[]> {
  const rows = await prisma.tutorCurriculum.findMany({
    where: { tutorId },
    orderBy: [{ isPrimary: "desc" }, { curriculum: "asc" }],
    take: 50,
    select: { id: true, curriculum: true, programme: true, isPrimary: true },
  });
  return rows.map((entry) => ({ ...entry, curriculum: String(entry.curriculum) }));
}

async function loadLocations(tutorId: string): Promise<LocationRow[]> {
  const rows = await prisma.tutorLocation.findMany({
    where: { tutorId },
    orderBy: [{ priority: "asc" }, { cityName: "asc" }],
    take: ROW_LIMIT,
    select: {
      id: true,
      cityName: true,
      areaName: true,
      sectorName: true,
      societyName: true,
      nearbySchoolName: true,
      homeTutoringAvailable: true,
      onlineTutoringAvailable: true,
      hybridTutoringAvailable: true,
      serviceRadiusKm: true,
      priority: true,
      isActive: true,
      notes: true,
    },
  });

  return rows.map((entry) => ({
    id: entry.id,
    cityName: entry.cityName,
    areaName: entry.areaName,
    sectorName: entry.sectorName,
    societyName: entry.societyName,
    nearbySchoolName: entry.nearbySchoolName,
    modes: [
      entry.homeTutoringAvailable ? "home" : null,
      entry.onlineTutoringAvailable ? "online" : null,
      entry.hybridTutoringAvailable ? "hybrid" : null,
    ].filter((mode): mode is string => Boolean(mode)),
    serviceRadiusKm: entry.serviceRadiusKm,
    priority: entry.priority,
    isActive: entry.isActive,
    notes: entry.notes,
  }));
}

async function loadAvailability(tutorId: string): Promise<AvailabilityRow[]> {
  return prisma.tutorAvailability.findMany({
    where: { tutorId },
    orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
    take: 100,
    select: {
      id: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      timezone: true,
      mode: true,
      isActive: true,
    },
  });
}

async function loadAssets(tutorId: string): Promise<AssetRow[]> {
  const rows = await prisma.tutorAsset.findMany({
    where: { tutorId },
    orderBy: [{ role: "asc" }, { sortOrder: "asc" }],
    take: ROW_LIMIT,
    select: {
      id: true,
      role: true,
      sortOrder: true,
      asset: { select: { url: true, filename: true, mimeType: true, sizeBytes: true } },
    },
  });

  return rows.map((entry) => ({
    id: entry.id,
    role: entry.role,
    sortOrder: entry.sortOrder,
    url: entry.asset.url,
    filename: entry.asset.filename,
    mimeType: entry.asset.mimeType,
    sizeBytes: entry.asset.sizeBytes,
  }));
}

async function loadReviews(tutorId: string): Promise<ReviewsSection> {
  const [rows, grouped, aggregate] = await Promise.all([
    prisma.tutorReview.findMany({
      where: { tutorId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      take: ROW_LIMIT,
      select: {
        id: true,
        authorName: true,
        authorRole: true,
        location: true,
        rating: true,
        quote: true,
        curriculum: true,
        status: true,
        featured: true,
        createdAt: true,
      },
    }),
    prisma.tutorReview.groupBy({
      by: ["status"],
      where: { tutorId },
      _count: { _all: true },
    }),
    prisma.tutorReview.aggregate({
      where: { tutorId, status: "published" },
      _avg: { rating: true },
    }),
  ]);

  return {
    // Review author names are published on the public profile, so masking one
    // here would hide nothing and make the row unidentifiable.
    rows: rows.map((entry) => ({ ...entry, curriculum: entry.curriculum ? String(entry.curriculum) : null })),
    total: grouped.reduce((sum, entry) => sum + entry._count._all, 0),
    byStatus: grouped.map((entry) => ({ status: String(entry.status), count: entry._count._all })),
    averageRating: aggregate._avg.rating ?? null,
  };
}

async function loadVisibility(tutorId: string): Promise<VisibilitySection> {
  // The profile's metadata is read again here rather than handed over from the
  // profile section: sharing that query would make a visibility panel go blank
  // because the profile panel failed, which is the coupling this file avoids.
  const [profile, reachPages, reachTotal, reachPublished] = await Promise.all([
    prisma.tutorProfile.findUnique({ where: { tutorId }, select: { metadata: true } }),
    prisma.tutorReachPage.findMany({
      where: { tutorId },
      orderBy: [{ status: "asc" }, { publishedAt: "desc" }],
      take: RECENT_LIMIT,
      select: {
        id: true,
        slug: true,
        title: true,
        subject: true,
        board: true,
        status: true,
        wordCount: true,
        viewCount: true,
        publishedAt: true,
      },
    }),
    prisma.tutorReachPage.count({ where: { tutorId } }),
    prisma.tutorReachPage.count({ where: { tutorId, status: "published" } }),
  ]);

  return {
    placements: parseTutorVisibilityPlacements(profile?.metadata),
    reachPages: reachPages.map((entry) => ({ ...entry, status: String(entry.status) })),
    reachTotal,
    reachPublished,
  };
}

async function loadVerification(tutorId: string): Promise<VerificationSection> {
  const rows = await prisma.tutorVerification.findMany({
    where: { tutorId },
    orderBy: [{ createdAt: "desc" }],
    take: ROW_LIMIT,
    select: {
      id: true,
      kind: true,
      storageKey: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      status: true,
      decisionNote: true,
      decidedAt: true,
      createdAt: true,
      _count: { select: { views: true } },
    },
  });

  const counted = (status: "pending" | "approved" | "rejected" | "more-needed") =>
    rows.filter((entry) => entry.status === status).length;

  return {
    rows: rows.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      filename: entry.filename,
      mimeType: entry.mimeType,
      sizeBytes: entry.sizeBytes,
      status: entry.status,
      decisionNote: entry.decisionNote,
      decidedAt: entry.decidedAt,
      createdAt: entry.createdAt,
      viewCount: entry._count.views,
      // Each segment is encoded separately: the route rebuilds the key by
      // joining Next's already-decoded segments, so encoding the slashes would
      // produce a key with "%2F" in it that `resolveStorageKey` then rejects.
      href: `/admin/api/documents/${entry.storageKey
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/")}`,
    })),
    pending: counted("pending"),
    approved: counted("approved"),
    rejected: counted("rejected"),
    moreNeeded: counted("more-needed"),
  };
}

async function loadQuality(tutorId: string): Promise<QualitySection> {
  const row = await prisma.tutorQuality.findUnique({
    where: { tutorId },
    select: {
      band: true,
      score: true,
      verificationScore: true,
      completenessScore: true,
      responseScore: true,
      conversionScore: true,
      attendanceScore: true,
      reviewScore: true,
      complaintPenalty: true,
      missingInputs: true,
      computedAt: true,
    },
  });
  if (!row) return null;

  return {
    band: row.band,
    score: row.score,
    inputs: [
      { label: "Verification", value: row.verificationScore },
      { label: "Profile completeness", value: row.completenessScore },
      { label: "Response time", value: row.responseScore },
      { label: "Demo conversion", value: row.conversionScore },
      { label: "Attendance", value: row.attendanceScore },
      { label: "Reviews", value: row.reviewScore },
    ],
    complaintPenalty: row.complaintPenalty,
    missingInputs: stringList(row.missingInputs),
    computedAt: row.computedAt,
  };
}

async function loadStudents(tutorId: string, showContact: boolean): Promise<StudentsSection> {
  // DemoRequest is the authoritative student↔tutor link: it is the only table
  // that points at a Tutor profile rather than at the tutor's login account,
  // so it is the one list that still works for a tutor with no login yet.
  const [requests, grouped] = await Promise.all([
    prisma.demoRequest.findMany({
      where: { tutorId },
      orderBy: { createdAt: "desc" },
      // Ceiling: the distinct-student list is folded from the most recent 400
      // requests, so a tutor past that many would be missing their oldest
      // students. The totals beside the list come from the groupBy and stay
      // exact. If a tutor ever gets there, this wants a `distinct` query or a
      // students ledger of its own rather than a bigger number here.
      take: 400,
      select: {
        studentId: true,
        status: true,
        createdAt: true,
        student: {
          select: { id: true, firstName: true, lastName: true, username: true, email: true },
        },
      },
    }),
    prisma.demoRequest.groupBy({
      by: ["status"],
      where: { tutorId },
      _count: { _all: true },
    }),
  ]);

  const byStudent = new Map<string, StudentRow>();
  for (const request of requests) {
    const existing = byStudent.get(request.studentId);
    if (existing) {
      existing.demoCount += 1;
      if (!existing.statuses.includes(request.status)) existing.statuses.push(request.status);
      // The list arrives newest first, so the first row seen is the latest.
      continue;
    }
    byStudent.set(request.studentId, {
      userId: request.studentId,
      name: masked("name", personLabel(request.student), showContact),
      email: masked("email", request.student.email, showContact),
      demoCount: 1,
      lastDemoAt: request.createdAt,
      statuses: [request.status],
    });
  }

  return {
    rows: [...byStudent.values()].slice(0, ROW_LIMIT),
    demoTotal: grouped.reduce((sum, entry) => sum + entry._count._all, 0),
    demoByStatus: grouped.map((entry) => ({ status: entry.status, count: entry._count._all })),
  };
}

async function loadSessions(
  userId: string | null,
  showContact: boolean,
  now: Date,
): Promise<SessionsSection> {
  // A DemoBooking joins two Users, so a tutor with no login account has none —
  // and querying with a null id would list every booking on the platform.
  if (!userId) return { rows: [], total: 0, byStatus: [], nextAt: null };

  const [rows, grouped, next] = await Promise.all([
    prisma.demoBooking.findMany({
      where: { tutorId: userId },
      orderBy: { scheduledAt: "desc" },
      take: ROW_LIMIT,
      select: {
        id: true,
        subject: true,
        scheduledAt: true,
        status: true,
        meetLink: true,
        student: { select: { firstName: true, lastName: true, username: true } },
      },
    }),
    prisma.demoBooking.groupBy({
      by: ["status"],
      where: { tutorId: userId },
      _count: { _all: true },
    }),
    prisma.demoBooking.findFirst({
      where: { tutorId: userId, scheduledAt: { gte: now }, status: { in: ["requested", "confirmed"] } },
      orderBy: { scheduledAt: "asc" },
      select: { scheduledAt: true },
    }),
  ]);

  return {
    rows: rows.map((entry) => ({
      id: entry.id,
      subject: entry.subject,
      scheduledAt: entry.scheduledAt,
      status: String(entry.status),
      student: masked("name", personLabel(entry.student), showContact),
      hasMeetLink: Boolean(entry.meetLink),
    })),
    total: grouped.reduce((sum, entry) => sum + entry._count._all, 0),
    byStatus: grouped.map((entry) => ({ status: String(entry.status), count: entry._count._all })),
    nextAt: next?.scheduledAt ?? null,
  };
}

async function loadEarnings(
  tutorId: string,
  fallbackCurrency: string,
  showContact: boolean,
  now: Date,
  showMoney: boolean,
): Promise<EarningsSection> {
  // Refused before the query, not after: an amount that is never fetched
  // cannot be leaked by a panel someone adds later.
  if (!showMoney) {
    return {
      visible: false,
      currency: fallbackCurrency,
      grossPaid: 0,
      paidThisMonth: 0,
      byStatus: [],
      rows: [],
      lastPaidAt: null,
    };
  }

  const [paid, month, grouped, rows] = await Promise.all([
    prisma.payment.aggregate({
      where: { tutorId, status: "paid" },
      _sum: { amount: true },
      _max: { paidAt: true },
    }),
    prisma.payment.aggregate({
      where: { tutorId, status: "paid", paidAt: { gte: startOfMonth(now) } },
      _sum: { amount: true },
    }),
    prisma.payment.groupBy({
      by: ["status"],
      where: { tutorId },
      _count: { _all: true },
      _sum: { amount: true },
    }),
    prisma.payment.findMany({
      where: { tutorId },
      orderBy: { createdAt: "desc" },
      take: RECENT_LIMIT,
      select: {
        id: true,
        orderId: true,
        status: true,
        amount: true,
        currency: true,
        customerName: true,
        paidAt: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    visible: true,
    // A tutor's own currency is the right label for a total of zero; the rows
    // each carry the currency they were actually charged in.
    currency: rows[0]?.currency ?? fallbackCurrency,
    grossPaid: decimal(paid._sum.amount) ?? 0,
    paidThisMonth: decimal(month._sum.amount) ?? 0,
    byStatus: grouped.map((entry) => ({
      status: String(entry.status),
      count: entry._count._all,
      amount: decimal(entry._sum.amount) ?? 0,
    })),
    rows: rows.map((entry) => ({
      id: entry.id,
      orderId: entry.orderId,
      status: String(entry.status),
      amount: decimal(entry.amount) ?? 0,
      currency: entry.currency,
      customer: masked("name", entry.customerName, showContact),
      paidAt: entry.paidAt,
      createdAt: entry.createdAt,
    })),
    lastPaidAt: paid._max.paidAt ?? null,
  };
}

/**
 * Classes from the register, by Tutor id — so a tutor with no login still has
 * them, unlike demo bookings, which join two Users.
 */
async function loadClasses(tutorId: string, showContact: boolean, now: Date): Promise<ClassesSection> {
  const [rows, grouped, next] = await Promise.all([
    prisma.teachingSession.findMany({
      where: { tutorId },
      orderBy: { scheduledAt: "desc" },
      take: ROW_LIMIT,
      select: {
        id: true,
        subject: true,
        scheduledAt: true,
        durationMinutes: true,
        status: true,
        studentId: true,
        student: { select: { firstName: true, lastName: true, username: true } },
        attendance: { select: { role: true, status: true } },
      },
    }),
    prisma.teachingSession.groupBy({ by: ["status"], where: { tutorId }, _count: { _all: true } }),
    prisma.teachingSession.findFirst({
      where: { tutorId, status: "scheduled", scheduledAt: { gte: now } },
      orderBy: { scheduledAt: "asc" },
      select: { scheduledAt: true },
    }),
  ]);

  return {
    rows: rows.map((entry) => ({
      id: entry.id,
      subject: entry.subject,
      scheduledAt: entry.scheduledAt,
      minutes: entry.durationMinutes,
      status: entry.status,
      student: entry.student ? masked("name", personLabel(entry.student), showContact) : { masked: "—", value: null },
      studentHref: entry.studentId ? `/admin/students/${entry.studentId}` : null,
      tutorMark: entry.attendance.find((mark) => mark.role === "tutor")?.status ?? null,
      studentMark: entry.attendance.find((mark) => mark.role === "student")?.status ?? null,
    })),
    total: grouped.reduce((sum, entry) => sum + entry._count._all, 0),
    byStatus: grouped.map((entry) => ({ status: entry.status, count: entry._count._all })),
    nextAt: next?.scheduledAt ?? null,
  };
}

/** Payout statements, newest period first. Behind `money.view`, like earnings. */
async function loadPayouts(tutorId: string, showMoney: boolean): Promise<PayoutsSection> {
  if (!showMoney) return { visible: false, rows: [] };
  const rows = await prisma.payout.findMany({
    where: { tutorId },
    orderBy: { periodEnd: "desc" },
    take: RECENT_LIMIT,
    select: {
      id: true,
      periodStart: true,
      periodEnd: true,
      sessionCount: true,
      grossAmount: true,
      commission: true,
      netAmount: true,
      currency: true,
      status: true,
      method: true,
      paidAt: true,
    },
  });
  return {
    visible: true,
    rows: rows.map((entry) => ({
      id: entry.id,
      periodStart: entry.periodStart,
      periodEnd: entry.periodEnd,
      sessionCount: entry.sessionCount,
      gross: toStored(toMoney(entry.grossAmount)),
      commission: toStored(toMoney(entry.commission)),
      net: toStored(toMoney(entry.netAmount)),
      currency: entry.currency,
      status: entry.status,
      method: entry.method,
      paidAt: entry.paidAt,
    })),
  };
}

/** Console page views on this record. The page logs the id it was opened by, which may be the slug. */
async function loadActivity(ids: string[]): Promise<ActivityRow[]> {
  const rows = await prisma.activityLog.findMany({
    where: { entityType: "Tutor", entityId: { in: ids } },
    orderBy: { createdAt: "desc" },
    take: 30,
    select: { id: true, path: true, createdAt: true, userId: true },
  });
  return withViewers(rows);
}

/** Who each page view was by. ActivityLog has no relation to User, so the names are a second read. */
export async function withViewers(
  rows: ReadonlyArray<{ id: string; path: string; createdAt: Date; userId?: string | null }>,
): Promise<ActivityRow[]> {
  const ids = [...new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])))];
  const users = ids.length
    ? await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, username: true, firstName: true, lastName: true },
      })
    : [];
  const names = new Map(
    users.map((user) => [user.id, [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username]),
  );
  // The cutover owner's views carry no user id, and a deleted account has no row.
  return rows.map(({ userId, ...row }) => ({ ...row, viewer: (userId && names.get(userId)) || "Not recorded" }));
}

async function loadThreads(userId: string | null, showContact: boolean): Promise<ThreadsSection> {
  // Same reason as sessions: Conversation.tutorId is a User id.
  if (!userId) return { rows: [], total: 0, active: 0 };

  const [rows, total, active] = await Promise.all([
    prisma.conversation.findMany({
      where: { tutorId: userId },
      orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
      take: ROW_LIMIT,
      select: {
        id: true,
        status: true,
        permanent: true,
        lastMessageAt: true,
        createdAt: true,
        student: { select: { id: true, firstName: true, lastName: true, username: true } },
        _count: { select: { messages: true } },
      },
    }),
    // Counted, not `rows.length`: the list is capped at 50, so a tutor with
    // more threads than that would be shown a total that is simply the cap.
    prisma.conversation.count({ where: { tutorId: userId } }),
    prisma.conversation.count({ where: { tutorId: userId, status: "active" } }),
  ]);

  // Unread means unread BY THE TUTOR, so it counts messages the tutor did not
  // send — a plain `readAt: null` count would include the tutor's own outbound
  // messages that the student has not opened yet.
  const unreadCounts =
    rows.length === 0
      ? []
      : await prisma.message.groupBy({
          by: ["conversationId"],
          where: {
            conversationId: { in: rows.map((entry) => entry.id) },
            readAt: null,
            deletedAt: null,
            senderId: { not: userId },
          },
          _count: { _all: true },
        });
  const unreadByThread = new Map(
    unreadCounts.map((entry) => [entry.conversationId, entry._count._all]),
  );

  return {
    rows: rows.map((entry) => ({
      id: entry.id,
      status: entry.status,
      permanent: entry.permanent,
      student: masked("name", personLabel(entry.student), showContact),
      messageCount: entry._count.messages,
      unreadFromStudent: unreadByThread.get(entry.id) ?? 0,
      lastMessageAt: entry.lastMessageAt,
      createdAt: entry.createdAt,
    })),
    total,
    active,
  };
}

async function loadAudit(tutorId: string, showMoney: boolean): Promise<AuditSection> {
  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where: { entityType: "Tutor", entityId: tutorId },
      orderBy: { createdAt: "desc" },
      take: ROW_LIMIT,
      select: {
        id: true,
        action: true,
        metadata: true,
        beforeJson: true,
        afterJson: true,
        createdAt: true,
        actor: { select: { username: true } },
      },
    }),
    prisma.auditLog.count({ where: { entityType: "Tutor", entityId: tutorId } }),
  ]);

  return {
    rows: rows.map((entry) => ({
      id: entry.id,
      action: entry.action,
      // Three fallbacks, in order of reliability. `mutateAs` writes actorId as
      // null for the cutover owner (an `env:` id has no User row) and for
      // anyone since offboarded, but it also writes `actorUsername` into the
      // metadata verbatim — so without that second read the one account that
      // holds every capability during the cutover appears as "system" on every
      // change it makes.
      actor: entry.actor?.username ?? metaString(entry.metadata, "actorUsername") ?? "system",
      reason: metaString(entry.metadata, "reason"),
      createdAt: entry.createdAt,
      // Without money.view a rate or payout-UPI change is not even named: the
      // summary lists only the fields money-fields.ts does not hold.
      changedFields: showMoney
        ? changedFields(entry.beforeJson, entry.afterJson)
        : changedFields(redactMoney(entry.beforeJson, "Tutor"), redactMoney(entry.afterJson, "Tutor")),
    })),
    total,
  };
}
