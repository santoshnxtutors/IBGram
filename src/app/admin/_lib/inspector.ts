import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db-errors";
import { formatMoney as formatAmount } from "@/lib/money/decimal";
import { can, getStaffContext, isMissingTableError } from "./access";
import {
  CAPABILITY_LABELS,
  REACH_LABELS,
  isDataReach,
  isFinanceCapability,
  isGrantActive,
  levelLabel,
  type Capability,
  type StaffLevelName,
} from "./capabilities";
import { maskEmail, maskName, maskPhone, maskRecord, maskRef, type PiiField } from "./masking";
import { redactMoney } from "./money-fields";
import { scopeWhere, withScope, type ScopedSurface } from "./scope";
import { getSurface } from "./surfaces";
import { formatMoney } from "../_ui/marks";
import { roleText } from "../people/hierarchy/tree";

/**
 * One record, loaded for the `?inspect=<id>` panel.
 *
 * Three rules this file exists to enforce:
 *
 *   1. **No dynamic delegate lookup.** `prisma[entityType]` driven by a query
 *      string is how an inspector becomes a read of any table, so each surface
 *      has a hand-written loader naming its columns. Adding a surface here is
 *      a deliberate act, the same way `surfaces.ts` is.
 *   2. **PII comes back masked.** The panel is a read surface; unmasking is
 *      `revealFieldAction`'s job, which logs it and counts it against the daily
 *      cap. Fields that have a reveal path carry the descriptor for it, and
 *      nothing here ever returns a raw address or number.
 *   3. **Every value is already a string.** The panel is a client component;
 *      formatting dates there would mean the server's HTML and the client's
 *      first render could disagree, which is a hydration error. So timestamps
 *      are formatted here, in IST, once.
 */

export type InspectorField = {
  label: string;
  /** Display-ready, already masked when `pii` is set. */
  value: string;
  /** The kind of PII this is. Truthy means "the value above is masked". */
  pii?: PiiField;
  /** Where the existing reveal flow should look, when this field can be unmasked. */
  reveal?: { subjectType: string; subjectId: string; field: "phone" | "email" };
  /** Render monospaced — ids, slugs, paths. */
  mono?: boolean;
};

export type InspectorAuditEntry = {
  id: string;
  /** Dotted verb as written by `mutate()`, e.g. "lead.status". */
  action: string;
  actor: string;
  /** ISO, for <time dateTime>. */
  at: string;
  /** Absolute IST, formatted server-side. */
  atLabel: string;
  reason: string | null;
  diff: Array<{ field: string; before: string; after: string }>;
};

export type InspectorRelatedGroup = {
  label: string;
  items: Array<{ id: string; title: string; detail?: string; href?: string }>;
};

export type InspectorRecord = {
  surface: string;
  /** The surface's human name, for the panel's eyebrow. */
  label: string;
  /** Prisma model name — what audit rows are filed under. */
  entityType: string;
  id: string;
  title: string;
  subtitle: string | null;
  fields: InspectorField[];
  audit: InspectorAuditEntry[];
  /** True when there are older entries than the ones returned. */
  auditTruncated: boolean;
  /** True when the viewer may not read change history at all. */
  auditRestricted: boolean;
  related: InspectorRelatedGroup[];
};

/** The body a per-surface loader returns; the rest is assembled centrally. */
type InspectorBody = Pick<InspectorRecord, "title" | "subtitle" | "fields" | "related">;

/** Newest changes only. A record with 4,000 audit rows must not stall the panel. */
const AUDIT_LIMIT = 25;

/** Longest id this will look up. A cuid is 25 characters. */
const MAX_ID_LENGTH = 64;

const IST = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});

function stamp(value: Date | null | undefined): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return `${IST.format(date)} IST`;
}

function text(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "—";
}

function yesNo(value: boolean | null | undefined): string {
  return value ? "Yes" : "No";
}

function clip(value: string | null | undefined, max: number): string {
  const raw = value?.trim();
  if (!raw) return "—";
  return raw.length <= max ? raw : `${raw.slice(0, max).trimEnd()}…`;
}

/**
 * Mask anything inside free text that LOOKS like contact detail.
 *
 * Needed because the fields matched by name in `maskRecord` are not the only
 * place contact details live: a lead's message body and an operator's internal
 * note routinely read "call me on 98765 43210", and an audit diff of either
 * would otherwise carry the number out of the masked world in plain text.
 * Over-masking is the safe direction here.
 */
function maskLoose(value: string): string {
  return value
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, (match) => maskEmail(match))
    .replace(/\+?\d[\d\s-]{6,}\d/g, (match) => {
      // Counted in DIGITS, not characters. An ISO date ("2026-11-09") is ten
      // characters of digits and dashes and matched the character-length
      // version of this rule, so every date in an audit diff came out as
      // "•••••109T10:00:00.000Z". Ten digits is a phone; eight is a date.
      const digits = match.replace(/\D/g, "");
      return digits.length >= 10 ? maskPhone(match) : match;
    });
}

/* -------------------------------------------------------------------------- */
/* Audit trail                                                                */
/* -------------------------------------------------------------------------- */

function asObject(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  // A scalar or array before/after state is kept rather than dropped — some
  // mutations record a whole array (a reordered list) and losing it would make
  // the trail say "something changed" with nothing to show.
  return { value };
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return clip(maskLoose(value), 160);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return clip(JSON.stringify(value), 160);
  } catch {
    return "[unserialisable]";
  }
}

/** How many changed fields one audit entry shows before it stops. */
const DIFF_FIELD_LIMIT = 12;

function diffRows(before: unknown, after: unknown): InspectorAuditEntry["diff"] {
  // maskRecord first: a lead edit is logged as { email: "…" }, and the diff is
  // the one place in the console where that would otherwise render raw.
  const from = maskRecord(asObject(before));
  const to = maskRecord(asObject(after));

  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
  const rows: InspectorAuditEntry["diff"] = [];
  for (const key of keys) {
    const row = { field: key, before: display(from[key]), after: display(to[key]) };
    if (row.before === row.after) continue;
    rows.push(row);
    if (rows.length >= DIFF_FIELD_LIMIT) break;
  }
  return rows;
}

async function loadAuditTrail(
  entityType: string,
  entityId: string,
  showMoney: boolean,
): Promise<{ audit: InspectorAuditEntry[]; auditTruncated: boolean }> {
  // take + 1 so "there is more history" is distinguishable from "exactly 25".
  const rows = await prisma.auditLog.findMany({
    where: { entityType, entityId },
    orderBy: { createdAt: "desc" },
    take: AUDIT_LIMIT + 1,
    select: {
      id: true,
      action: true,
      createdAt: true,
      metadata: true,
      beforeJson: true,
      afterJson: true,
      actor: { select: { username: true } },
    },
  });

  const audit = rows.slice(0, AUDIT_LIMIT).map((row) => {
    const metadata = asObject(row.metadata);
    return {
      id: row.id,
      action: row.action,
      // actorId is null for the cutover owner, who has no User row; mutateAs
      // writes the username into metadata precisely so the trail still names
      // somebody rather than reading "system".
      actor: row.actor?.username ?? asString(metadata.actorUsername) ?? "system",
      at: row.createdAt.toISOString(),
      atLabel: stamp(row.createdAt),
      reason: asString(metadata.reason),
      // A tutor's rate change is logged as { hourlyRate }: the trail is not a
      // way round the money capability, so those keys go before the diff.
      diff: showMoney
        ? diffRows(row.beforeJson, row.afterJson)
        : diffRows(redactMoney(row.beforeJson, entityType), redactMoney(row.afterJson, entityType)),
    };
  });

  return { audit, auditTruncated: rows.length > AUDIT_LIMIT };
}

/* -------------------------------------------------------------------------- */
/* Per-surface loaders                                                        */
/* -------------------------------------------------------------------------- */

/** Where a sibling record of the same surface is inspected. */
const SURFACE_PATH: Record<string, string> = {
  leads: "/admin/leads",
  tutors: "/admin/tutors",
  students: "/admin/students",
  people: "/admin/people",
};

/**
 * What the viewer may see beyond the record: each its own capability. `rates`
 * is a tutor's own price (`money.rates`); `money` is payments and packages.
 */
type Access = { threads: boolean; money: boolean; rates: boolean };

/** Threads, payments or packages per group: a peek, not a ledger. */
const RELATED_LIMIT = 5;

/**
 * A related read that may not exist on this environment yet.
 *
 * Threads, packages and payments arrived in later migrations than the records
 * that point at them, so a missing table or column drops that group, never the
 * panel. Matched by code only; anything else still throws.
 */
async function optional<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (error) {
    if (isMissingTableError(error) || isMissingColumnError(error)) return [];
    throw error;
  }
}

/** A stored amount for display. A bad currency code reads as the code rather than throwing. */
function amount(value: Prisma.Decimal, currency: string): string {
  try {
    return formatAmount(value, currency || "INR");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return `${currency} ${value.toFixed(2)}`;
  }
}

async function threadGroups(where: Prisma.ThreadWhereInput): Promise<InspectorRelatedGroup[]> {
  const rows = await optional(() =>
    prisma.thread.findMany({
      where,
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      take: RELATED_LIMIT,
      select: { id: true, kind: true, subject: true, status: true, lastMessageAt: true, createdAt: true },
    }),
  );
  if (rows.length === 0) return [];
  return [
    {
      label: `Recent conversations (${rows.length})`,
      items: rows.map((thread) => ({
        id: thread.id,
        // A subject is typed by a person, so it is treated like a message body.
        title: thread.subject?.trim() ? maskLoose(clip(thread.subject, 80)) : `${thread.kind} thread`,
        detail: `${thread.status} · last message ${stamp(thread.lastMessageAt ?? thread.createdAt)}`,
        href: `/admin/conversations/${encodeURIComponent(thread.id)}`,
      })),
    },
  ];
}

async function moneyGroups(
  payments: Prisma.PaymentWhereInput,
  packages: Prisma.TuitionPackageWhereInput | null,
  rates: boolean,
): Promise<InspectorRelatedGroup[]> {
  const [paid, held] = await Promise.all([
    optional(() =>
      prisma.payment.findMany({
        where: payments,
        orderBy: { createdAt: "desc" },
        take: RELATED_LIMIT,
        select: { id: true, orderId: true, status: true, amount: true, currency: true, paidAt: true, createdAt: true },
      }),
    ),
    packages
      ? optional(() =>
          prisma.tuitionPackage.findMany({
            where: packages,
            orderBy: { createdAt: "desc" },
            take: RELATED_LIMIT,
            select: {
              id: true,
              subject: true,
              sessionsTotal: true,
              sessionsUsed: true,
              status: true,
              // A package's price is a rate: not read at all without money.rates.
              ratePerSession: rates,
              currency: rates,
            },
          }),
        )
      : [],
  ]);

  const groups: InspectorRelatedGroup[] = [];
  if (paid.length > 0) {
    groups.push({
      label: `Recent payments (${paid.length})`,
      items: paid.map((payment) => ({
        id: payment.id,
        title: `${amount(payment.amount, payment.currency)} · ${payment.status}`,
        detail: `${payment.orderId} · ${stamp(payment.paidAt ?? payment.createdAt)}`,
        href: `/admin/payments/${encodeURIComponent(payment.orderId)}`,
      })),
    });
  }
  if (held.length > 0) {
    groups.push({
      label: `Packages (${held.length})`,
      items: held.map((pack) => ({
        id: pack.id,
        title: `${text(pack.subject) === "—" ? "Package" : pack.subject} · ${pack.sessionsUsed} of ${pack.sessionsTotal} sessions used`,
        detail: rates ? `${pack.status} · ${amount(pack.ratePerSession, pack.currency)} a session` : pack.status,
      })),
    });
  }
  return groups;
}

/** The threads and money groups a loader adds, each only with its capability. */
async function threadsAndMoney(
  may: Access,
  threads: Prisma.ThreadWhereInput,
  payments: Prisma.PaymentWhereInput,
  packages: Prisma.TuitionPackageWhereInput | null,
): Promise<InspectorRelatedGroup[]> {
  const [talk, money] = await Promise.all([
    may.threads ? threadGroups(threads) : [],
    may.money ? moneyGroups(payments, packages, may.rates) : [],
  ]);
  return [...talk, ...money];
}

function inspectHref(surface: string, id: string): string | undefined {
  const base = Object.hasOwn(SURFACE_PATH, surface) ? SURFACE_PATH[surface] : undefined;
  return base ? `${base}?inspect=${encodeURIComponent(id)}` : undefined;
}

/** A territory filter from `scopeWhere`, or null for an unscoped viewer. */
type Territory = Record<string, unknown> | null;

async function loadLead(id: string, territory: Territory, may: Access): Promise<InspectorBody | null> {
  // findFirst, not findUnique: the territory is a relation/OR filter, which a
  // unique lookup cannot carry. Outside the viewer's patch reads as "not found".
  const row = await prisma.contactLead.findFirst({
    where: withScope({ id }, territory),
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      inquiryType: true,
      message: true,
      status: true,
      sourcePage: true,
      ipAddress: true,
      adminNotes: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (!row) return null;

  const sameAddress = { equals: row.email, mode: "insensitive" as const };
  const [siblings, extra] = await Promise.all([
    prisma.contactLead.findMany({
      where: withScope({ email: row.email, id: { not: row.id } }, territory),
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, name: true, status: true, createdAt: true },
    }),
    // A lead is not an account, so its threads and payments are the ones made
    // under the same address — by the account that signed up with it, if any.
    threadsAndMoney(
      may,
      { participants: { some: { user: { email: sameAddress } } } },
      { customerEmail: sameAddress },
      null,
    ),
  ]);

  return {
    title: maskName(row.name),
    subtitle: row.inquiryType ? `${row.inquiryType} enquiry` : "Enquiry",
    fields: [
      { label: "Name", value: maskName(row.name), pii: "name" },
      {
        label: "Email",
        value: maskEmail(row.email),
        pii: "email",
        reveal: { subjectType: "lead", subjectId: row.id, field: "email" },
      },
      {
        label: "Phone",
        value: maskPhone(row.phone),
        pii: "phone",
        // No descriptor when there is nothing on file: a reveal button that can
        // only ever return "— not on file —" still burns a slot off the cap.
        ...(row.phone ? { reveal: { subjectType: "lead", subjectId: row.id, field: "phone" as const } } : {}),
      },
      { label: "Status", value: row.status },
      { label: "Enquiry type", value: text(row.inquiryType) },
      { label: "Source page", value: text(row.sourcePage), mono: true },
      { label: "Message", value: maskLoose(clip(row.message, 600)) },
      { label: "Internal notes", value: row.adminNotes ? maskLoose(clip(row.adminNotes, 400)) : "—" },
      { label: "IP address", value: maskRef(row.ipAddress), pii: "ref" },
      { label: "Received", value: stamp(row.createdAt) },
      { label: "Last updated", value: stamp(row.updatedAt) },
    ],
    related: [
      ...(siblings.length === 0
        ? []
        : [
            {
              label: `Other enquiries from this address (${siblings.length})`,
              items: siblings.map((sibling) => ({
                id: sibling.id,
                title: maskName(sibling.name),
                detail: `${sibling.status} · ${stamp(sibling.createdAt)}`,
                href: inspectHref("leads", sibling.id),
              })),
            },
          ]),
      ...extra,
    ],
  };
}

async function loadTutor(id: string, territory: Territory, may: Access): Promise<InspectorBody | null> {
  const row = await prisma.tutor.findFirst({
    where: withScope({ id }, territory),
    select: {
      id: true,
      slug: true,
      userId: true,
      displayName: true,
      headline: true,
      email: true,
      phone: true,
      status: true,
      verified: true,
      approved: true,
      rating: true,
      reviewCount: true,
      experienceYears: true,
      // Not read at all without money.rates, so the panel has no rate row.
      hourlyRate: may.rates,
      currency: may.rates,
      createdAt: true,
      updatedAt: true,
      deletedAt: true,
      subjects: {
        orderBy: { priority: "desc" },
        take: 8,
        select: { id: true, subjectName: true, curriculum: true, level: true },
      },
      locations: {
        orderBy: { priority: "desc" },
        take: 8,
        select: {
          id: true,
          cityName: true,
          areaName: true,
          homeTutoringAvailable: true,
          onlineTutoringAvailable: true,
        },
      },
      reviews: {
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, authorName: true, rating: true, status: true, createdAt: true },
      },
    },
  });
  if (!row) return null;

  const rate = row.hourlyRate == null ? null : Number(row.hourlyRate);

  const related: InspectorRelatedGroup[] = [];
  if (row.subjects.length > 0) {
    related.push({
      label: `Subjects (${row.subjects.length})`,
      items: row.subjects.map((subject) => ({
        id: subject.id,
        title: subject.subjectName,
        detail: [subject.curriculum, subject.level].filter(Boolean).join(" · ") || undefined,
      })),
    });
  }
  if (row.locations.length > 0) {
    related.push({
      label: `Service areas (${row.locations.length})`,
      items: row.locations.map((location) => ({
        id: location.id,
        title: [location.areaName, location.cityName].filter(Boolean).join(", "),
        detail: [
          location.homeTutoringAvailable ? "home" : null,
          location.onlineTutoringAvailable ? "online" : null,
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
      })),
    });
  }
  if (row.reviews.length > 0) {
    related.push({
      label: `Recent reviews (${row.reviews.length})`,
      items: row.reviews.map((review) => ({
        id: review.id,
        // Review author names are published on the public profile, so masking
        // one here would hide nothing and make the row unidentifiable.
        title: review.authorName,
        detail: `${review.rating}/5 · ${review.status} · ${stamp(review.createdAt)}`,
      })),
    });
  }
  related.push(
    ...(await threadsAndMoney(
      may,
      {
        OR: [
          { contextType: "Tutor", contextId: row.id },
          ...(row.userId ? [{ participants: { some: { userId: row.userId } } }] : []),
        ],
      },
      { tutorId: row.id },
      { tutorId: row.id },
    )),
  );

  return {
    title: row.displayName,
    subtitle: text(row.headline) === "—" ? row.slug : row.headline,
    fields: [
      { label: "Status", value: row.status },
      { label: "Verified", value: yesNo(row.verified) },
      { label: "Approved", value: yesNo(row.approved) },
      {
        label: "Email",
        value: maskEmail(row.email),
        pii: "email",
        ...(row.email ? { reveal: { subjectType: "tutor", subjectId: row.id, field: "email" as const } } : {}),
      },
      {
        label: "Phone",
        value: maskPhone(row.phone),
        pii: "phone",
        ...(row.phone ? { reveal: { subjectType: "tutor", subjectId: row.id, field: "phone" as const } } : {}),
      },
      { label: "Rating", value: row.rating == null ? "—" : row.rating.toFixed(1) },
      { label: "Reviews", value: String(row.reviewCount) },
      { label: "Years of experience", value: row.experienceYears == null ? "—" : String(row.experienceYears) },
      ...(may.rates ? [{ label: "Hourly rate", value: rate == null ? "—" : formatMoney(rate, row.currency) }] : []),
      { label: "Slug", value: row.slug, mono: true },
      { label: "Joined", value: stamp(row.createdAt) },
      { label: "Last updated", value: stamp(row.updatedAt) },
      ...(row.deletedAt ? [{ label: "Deleted", value: stamp(row.deletedAt) }] : []),
    ],
    related,
  };
}

async function loadStudent(id: string, territory: Territory, may: Access): Promise<InspectorBody | null> {
  const row = await prisma.studentProfile.findFirst({
    where: withScope({ id }, territory),
    select: {
      id: true,
      userId: true,
      phone: true,
      parentName: true,
      curriculum: true,
      grade: true,
      school: true,
      subjects: true,
      city: true,
      learningModes: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      // Never the whole User: it carries a passwordHash.
      user: {
        select: {
          id: true,
          email: true,
          username: true,
          firstName: true,
          lastName: true,
          lastLoginAt: true,
          deletedAt: true,
        },
      },
    },
  });
  if (!row) return null;

  const name = [row.user.firstName, row.user.lastName].filter(Boolean).join(" ").trim() || row.user.username;
  // Payments name the student as the beneficiary or as the payer (a parent
  // paying is a payment too); packages only ever as the beneficiary.
  const related = await threadsAndMoney(
    may,
    { participants: { some: { userId: row.userId } } },
    { OR: [{ studentId: row.userId }, { payerUserId: row.userId }] },
    { studentId: row.userId },
  );

  return {
    title: maskName(name),
    subtitle: [row.curriculum, row.grade].filter(Boolean).join(" · ") || "Student",
    fields: [
      { label: "Name", value: maskName(name), pii: "name" },
      {
        label: "Email",
        value: maskEmail(row.user.email),
        pii: "email",
        // The address lives on User, so the reveal is against the user record.
        ...(row.user.email ? { reveal: { subjectType: "user", subjectId: row.user.id, field: "email" as const } } : {}),
      },
      {
        label: "Phone",
        value: maskPhone(row.phone),
        pii: "phone",
        ...(row.phone ? { reveal: { subjectType: "student", subjectId: row.id, field: "phone" as const } } : {}),
      },
      { label: "Parent", value: row.parentName ? maskName(row.parentName) : "—", pii: "name" },
      { label: "Status", value: row.status },
      { label: "Curriculum", value: text(row.curriculum) },
      { label: "Grade", value: text(row.grade) },
      { label: "School", value: text(row.school) },
      { label: "City", value: text(row.city) },
      { label: "Subjects", value: row.subjects.length > 0 ? row.subjects.join(", ") : "—" },
      { label: "Learning modes", value: row.learningModes.length > 0 ? row.learningModes.join(", ") : "—" },
      { label: "Signed up", value: stamp(row.createdAt) },
      { label: "Last sign-in", value: stamp(row.user.lastLoginAt) },
      { label: "Last updated", value: stamp(row.updatedAt) },
      ...(row.user.deletedAt ? [{ label: "Account deleted", value: stamp(row.user.deletedAt) }] : []),
    ],
    related,
  };
}

async function loadStaff(id: string, _territory: Territory, may: Access): Promise<InspectorBody | null> {
  // Role, reach and allow/deny are phase17 columns. Migrate-first rollout: before
  // it this read fails and the people page shows "could not be loaded".
  const row = await prisma.staffMember.findUnique({
    where: { id },
    select: {
      id: true,
      level: true,
      jobTitle: true,
      status: true,
      dataReach: true,
      role: { select: { name: true } },
      onDutyUntil: true,
      queuePaused: true,
      lastSeenAt: true,
      createdAt: true,
      offboardedAt: true,
      user: { select: { id: true, username: true, email: true } },
      reportsTo: { select: { user: { select: { username: true } } } },
      grants: {
        orderBy: { createdAt: "desc" },
        take: 25,
        select: { id: true, capability: true, effect: true, reason: true, expiresAt: true },
      },
      scopes: {
        where: { endedAt: null },
        take: 25,
        select: { id: true, kind: true, refId: true },
      },
      memberships: {
        where: { leftAt: null },
        take: 10,
        select: { id: true, role: true, team: { select: { name: true } } },
      },
    },
  });
  if (!row) return null;

  const level = row.level as StaffLevelName;
  const related: InspectorRelatedGroup[] = [];
  // A block takes access away, so it is never listed as an extra. Finance
  // grants stay hidden from anyone who may not see money, as on the full record.
  const grants = row.grants.filter((grant) => may.money || !isFinanceCapability(grant.capability));
  const now = new Date();
  for (const [label, effect] of [
    ["Extra permissions", "allow"],
    ["Blocks", "deny"],
  ] as const) {
    const group = grants.filter((grant) => (grant.effect === "deny" ? "deny" : "allow") === effect);
    if (group.length === 0) continue;
    related.push({
      label: `${label} (${group.length})`,
      items: group.map((grant) => ({
        id: grant.id,
        title: CAPABILITY_LABELS[grant.capability as Capability] ?? grant.capability,
        detail: [
          !grant.expiresAt ? "no end date" : isGrantActive(grant, now) ? `until ${stamp(grant.expiresAt)}` : `ended ${stamp(grant.expiresAt)}`,
          clip(grant.reason, 90),
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    });
  }
  if (row.scopes.length > 0) {
    related.push({
      label: `Where they may act (${row.scopes.length})`,
      items: row.scopes.map((scope) => ({ id: scope.id, title: `${scope.kind}: ${scope.refId}` })),
    });
  }
  if (row.memberships.length > 0) {
    related.push({
      label: `Teams (${row.memberships.length})`,
      items: row.memberships.map((membership) => ({
        id: membership.id,
        title: membership.team.name,
        detail: membership.role,
      })),
    });
  }

  return {
    title: row.user.username,
    subtitle: [levelLabel(level), text(row.jobTitle) === "—" ? null : row.jobTitle].filter(Boolean).join(" · "),
    fields: [
      { label: "Username", value: row.user.username, mono: true },
      {
        label: "Email",
        value: maskEmail(row.user.email),
        pii: "email",
        // The address lives on User, so the reveal is against the user record.
        ...(row.user.email
          ? { reveal: { subjectType: "user", subjectId: row.user.id, field: "email" as const } }
          : {}),
      },
      { label: "Level", value: levelLabel(level) },
      { label: "Role", value: roleText({ level, roleName: row.role?.name ?? null }) },
      {
        label: "Record reach",
        value: REACH_LABELS[level !== "owner" && isDataReach(row.dataReach) ? row.dataReach : "all"],
      },
      { label: "Status", value: row.status },
      { label: "Job title", value: text(row.jobTitle) },
      { label: "Reports to", value: text(row.reportsTo?.user.username) },
      { label: "On duty until", value: stamp(row.onDutyUntil) },
      { label: "Queue paused", value: yesNo(row.queuePaused) },
      { label: "Last seen", value: stamp(row.lastSeenAt) },
      { label: "Added", value: stamp(row.createdAt) },
      ...(row.offboardedAt ? [{ label: "Offboarded", value: stamp(row.offboardedAt) }] : []),
    ],
    related,
  };
}

/**
 * The allow-list: a surface id maps to a loader, never to a table name.
 *
 * Read with `Object.hasOwn`. `LOADERS["__proto__"]` returns Object.prototype,
 * which is truthy, so a plain `[key]` read on a browser-supplied string hands
 * the caller the prototype object as though it were a loader — the same trap
 * `surfaces.ts` and the reveal allow-list already document.
 */
const LOADERS: Record<string, (id: string, territory: Territory, may: Access) => Promise<InspectorBody | null>> = {
  leads: loadLead,
  tutors: loadTutor,
  students: loadStudent,
  people: loadStaff,
};

/** Surfaces whose rows sit in a territory. Staff records (people) do not. */
const TERRITORY_OF: Record<string, ScopedSurface> = { leads: "leads", tutors: "tutors", students: "students" };

export function isInspectableSurface(surface: string): boolean {
  return Object.hasOwn(LOADERS, surface) && getSurface(surface) !== null;
}

/**
 * Load one record for the inspector panel, or null.
 *
 * Null is the answer for every refusal — unknown surface, unknown id, deleted
 * row, missing capability — because the panel renders the same "could not be
 * loaded" either way. Distinguishing them in the UI would tell someone without
 * `people.view` that a particular staff id exists, which is the disclosure the
 * 404 convention exists to prevent.
 */
export async function loadInspectorRecord({
  surface,
  id,
}: {
  surface: string;
  id: string;
}): Promise<InspectorRecord | null> {
  const definition = getSurface(surface);
  if (!definition || !Object.hasOwn(LOADERS, surface)) return null;

  const recordId = typeof id === "string" ? id.trim() : "";
  if (!recordId || recordId.length > MAX_ID_LENGTH) return null;

  // The surface's own view gate, re-checked here rather than trusted from the
  // page: this loader reads the row, so it is the place that must refuse.
  // The cast is safe — viewCapability comes from the hand-written SURFACES
  // table, never from the request.
  if (!(await can(definition.viewCapability as Capability))) return null;

  // A Gurgaon operator inspecting a Mumbai lead id gets the same null as a
  // missing row: the territory is part of the read, not a check after it.
  const ctx = await getStaffContext();
  if (!ctx) return null;
  const territory = Object.hasOwn(TERRITORY_OF, surface) ? scopeWhere(ctx, TERRITORY_OF[surface]!) : null;

  const load = LOADERS[surface]!;
  // Conversations and money are their own capabilities: seeing a tutor does
  // not imply reading their chats or their payments.
  const [threads, money, rates] = await Promise.all([can("convos.view"), can("money.view"), can("money.rates")]);

  let body: InspectorBody | null;
  try {
    body = await load(recordId, territory, { threads, money, rates });
  } catch (error) {
    // Pre-migration: the staff tables may not exist yet, and an inspector that
    // 500s would take the whole page down with it.
    if (isMissingTableError(error)) return null;
    throw error;
  }
  if (!body) return null;

  // Change history is its own capability: a reason field routinely contains
  // more context than the record itself ("refunded after the safeguarding
  // call"), so viewing a record does not imply viewing why it changed.
  const mayReadAudit = await can("logs.view");
  const trail = mayReadAudit
    ? await loadAuditTrail(definition.entityType, recordId, money)
    : { audit: [] as InspectorAuditEntry[], auditTruncated: false };

  return {
    surface: definition.key,
    label: definition.label,
    entityType: definition.entityType,
    id: recordId,
    auditRestricted: !mayReadAudit,
    ...trail,
    ...body,
  };
}
