import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { tableReady } from "@/lib/admin/schema-ready";
import { getAffectedPathsForTutor } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets } from "@/lib/cache/revalidation";
import { emailLayout } from "@/lib/mail";
import { dispatchEvent } from "@/lib/notifications/event";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { storedProfileVerdict } from "@/lib/tutor/publish-gate";
import {
  DOCUMENT_REQUIREMENTS,
  REQUIREMENT_LABELS,
  documentsApproved,
  resolveVerification,
  verificationInputFrom,
  type VerificationFacts,
} from "@/lib/tutor/verification-state";

import { REACH_ALL, isMissingTableError, requireConfirmed, type StaffContext } from "./access";
import { mutate, mutateAs } from "./audit";
import { recomputeQuality } from "./quality";
import { notifyUsers } from "@/lib/notify/user";

/**
 * The verification desk.
 *
 * Tutor documents — ID scans, degree certificates, proof of address — used to
 * sit in `public/uploads`, readable by anybody holding a URL, and a tutor's
 * `verified` flag was a checkbox on an edit form. This module is the other half
 * of the fix: every document is reachable only through
 * `/admin/api/documents/<key>` (which logs the read), and `Tutor.verified` is
 * no longer a field somebody ticks but a value **derived** from approved
 * documents, recomputed inside the same transaction as every decision.
 *
 * Three properties here are not visible from the UI and are the ones a careless
 * refactor would lose:
 *
 *   1. **A status is an allow-list, never a pass-through.** The decision
 *      arrives from a browser form. `status: decision` with an unvalidated
 *      string would write "verified!!" into the column the public site reads.
 *   2. **A decided row is never re-decided silently.** Two reviewers on the
 *      same queue would otherwise overwrite each other's decision with no trace
 *      that the first one happened.
 *   3. **`Tutor.verified` rises exactly once, and falls back down.** It is
 *      raised only when all nine requirements in `verification-state.ts` are
 *      complete — the same verdict the tutor's own checklist shows — never
 *      because one document was approved. Rejecting the last approved
 *      document clears it, so a public "verified" badge cannot outlive the
 *      evidence for it.
 *   4. **An approval that completes the documents publishes the profile.**
 *      Newest ID front, ID back and degree all approved, at least one subject
 *      listed, and the profile past the completeness threshold every other
 *      publish path enforces: a draft goes live. Paused and archived tutors
 *      are never put back on the site by a document decision.
 */

/* -------------------------------------------------------------------------- */
/* Allow-lists                                                                */
/* -------------------------------------------------------------------------- */

export const VERIFICATION_STATUSES = ["pending", "approved", "rejected", "more-needed"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** What a reviewer may move a row to. "pending" is where a row starts, not a decision. */
export const DECISIONS = ["approved", "rejected", "more-needed"] as const;
export type Decision = (typeof DECISIONS)[number];

export const VERIFICATION_KINDS = ["id-front", "id-back", "degree", "address", "other"] as const;
export type VerificationKind = (typeof VERIFICATION_KINDS)[number];

/**
 * What a document evidences, as a closed vocabulary.
 *
 * Tags, not free text, because the point of recording them is that a second
 * reviewer — or whoever reads the audit row in six months — can tell what the
 * first reviewer actually checked. "looked fine" does not answer that.
 */
export const STRENGTH_TAGS = [
  { value: "name-matches", label: "Name matches the profile" },
  { value: "photo-legible", label: "Photo is legible" },
  { value: "dob-visible", label: "Date of birth visible" },
  { value: "document-number-visible", label: "Document number visible" },
  { value: "unexpired", label: "Still in date" },
  { value: "issuer-visible", label: "Issuing authority visible" },
  { value: "address-matches", label: "Address matches the profile" },
  { value: "institution-named", label: "Awarding institution named" },
  { value: "award-date-visible", label: "Award date visible" },
  { value: "no-sign-of-edit", label: "No sign of editing" },
] as const;

export type StrengthTag = (typeof STRENGTH_TAGS)[number]["value"];

/** How far the degree itself was checked, rather than merely read. */
export const DEGREE_CHECKS = [
  { value: "not-applicable", label: "Not a degree document" },
  { value: "not-checked", label: "Read but not checked against the issuer" },
  { value: "register-verified", label: "Verified on the issuer's public register" },
  { value: "institution-contacted", label: "Confirmed with the institution directly" },
  { value: "unverifiable", label: "Issuer offers no way to check" },
] as const;

export type DegreeCheck = (typeof DEGREE_CHECKS)[number]["value"];

const STATUS_SET: ReadonlySet<string> = new Set(VERIFICATION_STATUSES);
const DECISION_SET: ReadonlySet<string> = new Set(DECISIONS);
const TAG_SET: ReadonlySet<string> = new Set(STRENGTH_TAGS.map((tag) => tag.value));
const DEGREE_CHECK_SET: ReadonlySet<string> = new Set(DEGREE_CHECKS.map((check) => check.value));

export function isVerificationStatus(value: unknown): value is VerificationStatus {
  return typeof value === "string" && STATUS_SET.has(value);
}

export function isDecision(value: unknown): value is Decision {
  return typeof value === "string" && DECISION_SET.has(value);
}

export function isStrengthTag(value: unknown): value is StrengthTag {
  return typeof value === "string" && TAG_SET.has(value);
}

export function isDegreeCheck(value: unknown): value is DegreeCheck {
  return typeof value === "string" && DEGREE_CHECK_SET.has(value);
}

/** Matches `requireConfirmed` in access.ts and MIN_REASON_LENGTH in ReasonDialog. */
export const MIN_DECISION_REASON = 8;

/** Human labels, used by both the queue and the viewer. */
export const STATUS_LABELS: Readonly<Record<VerificationStatus, string>> = {
  pending: "Waiting",
  approved: "Approved",
  rejected: "Rejected",
  "more-needed": "More needed",
};

export const KIND_LABELS: Readonly<Record<VerificationKind, string>> = {
  "id-front": "ID — front",
  "id-back": "ID — back",
  degree: "Degree certificate",
  address: "Proof of address",
  other: "Other document",
};

/** Lookups keyed by a database string, which may be anything a migration left behind. */
export function statusLabel(status: string): string {
  return Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status as VerificationStatus] : status;
}

export function kindLabel(kind: string): string {
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind as VerificationKind] : kind;
}

export function strengthTagLabel(tag: string): string {
  return STRENGTH_TAGS.find((entry) => entry.value === tag)?.label ?? tag;
}

export function degreeCheckLabel(check: string): string {
  return DEGREE_CHECKS.find((entry) => entry.value === check)?.label ?? check;
}

export class VerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerificationError";
  }
}

/* -------------------------------------------------------------------------- */
/* Input parsing                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Keep only the tags we know, deduplicated and in the order the vocabulary
 * declares them.
 *
 * Unknown values are dropped rather than refused: they end up on an audit row,
 * and a form posted by an older build of the desk must not be able to fail a
 * decision the reviewer has already made.
 */
export function parseStrengthTags(values: readonly unknown[]): StrengthTag[] {
  const chosen = new Set(values.filter(isStrengthTag));
  return STRENGTH_TAGS.map((tag) => tag.value).filter((tag) => chosen.has(tag));
}

/** An unrecognised degree check reads as "not recorded", never as a checked one. */
export function parseDegreeCheck(value: unknown): DegreeCheck | null {
  return isDegreeCheck(value) ? value : null;
}

/** `?status=` from the URL. Anything else means "the whole queue". */
export function parseStatusFilter(value: unknown): VerificationStatus | null {
  return isVerificationStatus(value) ? value : null;
}

/* -------------------------------------------------------------------------- */
/* The queue                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Pending first, then the decisions that may still need a follow-up, then the
 * settled rows. Prisma cannot express this — `orderBy: { status: … }` sorts
 * alphabetically, which would put "approved" above "pending" — so the queue is
 * capped and ordered here.
 */
const STATUS_PRIORITY: Readonly<Record<VerificationStatus, number>> = {
  pending: 0,
  "more-needed": 1,
  rejected: 2,
  approved: 3,
};

function statusPriority(status: string): number {
  // Object.hasOwn, not a plain read: `status` comes from a database column, and
  // `STATUS_PRIORITY["__proto__"]` hands back Object.prototype.
  return Object.hasOwn(STATUS_PRIORITY, status)
    ? STATUS_PRIORITY[status as VerificationStatus]
    : STATUS_PRIORITY.approved + 1;
}

/** How many rows the desk will hold. Beyond this, filter by status. */
export const QUEUE_LIMIT = 200;

export type QueueRow = {
  id: string;
  tutorId: string;
  tutorName: string;
  tutorSlug: string;
  tutorVerified: boolean;
  kind: string;
  status: string;
  filename: string;
  sizeBytes: number;
  storageKey: string;
  decisionNote: string | null;
  /** ISO strings: these cross into a client component, which cannot take a Date. */
  decidedAt: string | null;
  createdAt: string;
  viewCount: number;
};

/** Newest first within a status band, pending band first. */
export function compareQueueRows(
  a: { status: string; createdAt: string },
  b: { status: string; createdAt: string },
): number {
  const byStatus = statusPriority(a.status) - statusPriority(b.status);
  if (byStatus !== 0) return byStatus;
  return b.createdAt.localeCompare(a.createdAt);
}

export type Queue = {
  /** False while the Phase 3 migration has not been applied here. */
  migrated: boolean;
  rows: QueueRow[];
  /** Row count per status across the whole table, for the filter rail. */
  counts: Record<VerificationStatus, number>;
  total: number;
  /** True when the table holds more rows than QUEUE_LIMIT returned. */
  truncated: boolean;
};

const EMPTY_COUNTS = (): Record<VerificationStatus, number> => ({
  pending: 0,
  approved: 0,
  rejected: 0,
  "more-needed": 0,
});

export async function loadQueue(
  input: { status?: VerificationStatus | null } = {},
): Promise<Queue> {
  const status = input.status ?? null;

  try {
    const [rows, grouped] = await Promise.all([
      prisma.tutorVerification.findMany({
        // A soft-deleted tutor's documents are not work: there is nothing to
        // verify and approving one would set `verified` on a hidden profile.
        where: { ...(status ? { status } : {}), tutor: { deletedAt: null } },
        orderBy: { createdAt: "desc" },
        take: QUEUE_LIMIT,
        select: {
          id: true,
          tutorId: true,
          kind: true,
          status: true,
          filename: true,
          sizeBytes: true,
          storageKey: true,
          decisionNote: true,
          decidedAt: true,
          createdAt: true,
          tutor: { select: { displayName: true, slug: true, verified: true } },
          _count: { select: { views: true } },
        },
      }),
      prisma.tutorVerification.groupBy({
        by: ["status"],
        where: { tutor: { deletedAt: null } },
        _count: { _all: true },
      }),
    ]);

    const counts = EMPTY_COUNTS();
    let total = 0;
    for (const entry of grouped) {
      total += entry._count._all;
      if (isVerificationStatus(entry.status)) counts[entry.status] += entry._count._all;
    }

    const mapped: QueueRow[] = rows.map((row) => ({
      id: row.id,
      tutorId: row.tutorId,
      tutorName: row.tutor.displayName,
      tutorSlug: row.tutor.slug,
      tutorVerified: row.tutor.verified,
      kind: row.kind,
      status: row.status,
      filename: row.filename,
      sizeBytes: row.sizeBytes,
      storageKey: row.storageKey,
      decisionNote: row.decisionNote,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      viewCount: row._count.views,
    }));

    mapped.sort(compareQueueRows);

    const matching = status ? counts[status] : total;
    return { migrated: true, rows: mapped, counts, total, truncated: matching > mapped.length };
  } catch (error) {
    // Narrowed to P2021/42P01 by code. Any other database failure propagates:
    // rendering "nothing to verify" because the connection dropped would tell a
    // reviewer their queue is clear when it is not.
    if (!isMissingTableError(error)) throw error;
    return { migrated: false, rows: [], counts: EMPTY_COUNTS(), total: 0, truncated: false };
  }
}

/* -------------------------------------------------------------------------- */
/* The side-by-side viewer                                                    */
/* -------------------------------------------------------------------------- */

/** ID front, ID back, degree — then the supporting documents. */
const KIND_ORDER: Readonly<Record<VerificationKind, number>> = {
  "id-front": 0,
  "id-back": 1,
  degree: 2,
  address: 3,
  other: 4,
};

function kindOrder(kind: string): number {
  return Object.hasOwn(KIND_ORDER, kind) ? KIND_ORDER[kind as VerificationKind] : KIND_ORDER.other + 1;
}

export type DecisionDetail = {
  strengthTags: string[];
  degreeCheck: string | null;
  decidedBy: string | null;
};

export type DocumentCard = QueueRow & { detail: DecisionDetail | null };

export type Dossier = {
  tutorId: string;
  tutorName: string;
  tutorSlug: string;
  tutorVerified: boolean;
  documents: DocumentCard[];
};

/**
 * What the last reviewer recorded about each document.
 *
 * TutorVerification has one free-text column, `decisionNote`, and it is shown
 * to the tutor — so the structured part of a decision (the strength tags, the
 * degree check, who decided) lives on the audit row that `mutate()` wrote in
 * the same transaction. Read back here rather than duplicated into a column:
 * the audit row is the record of the decision, and a second copy would be the
 * one that goes stale.
 */
async function loadDecisionDetails(ids: readonly string[]): Promise<Map<string, DecisionDetail>> {
  const details = new Map<string, DecisionDetail>();
  if (ids.length === 0) return details;

  let rows: Array<{ entityId: string | null; metadata: unknown }> = [];
  try {
    rows = await prisma.auditLog.findMany({
      where: { entityType: "TutorVerification", entityId: { in: [...ids] } },
      orderBy: { createdAt: "desc" },
      select: { entityId: true, metadata: true },
    });
  } catch {
    // Display-only enrichment. The documents and their decisions still render.
    return details;
  }

  for (const row of rows) {
    if (!row.entityId || details.has(row.entityId)) continue; // ordered desc, so the first is the latest
    const meta = row.metadata;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) continue;
    const bag = meta as Record<string, unknown>;
    const tags = Object.hasOwn(bag, "strengthTags") ? bag.strengthTags : null;
    details.set(row.entityId, {
      strengthTags: Array.isArray(tags) ? tags.filter(isStrengthTag) : [],
      degreeCheck: parseDegreeCheck(Object.hasOwn(bag, "degreeCheck") ? bag.degreeCheck : null),
      decidedBy:
        Object.hasOwn(bag, "actorUsername") && typeof bag.actorUsername === "string"
          ? bag.actorUsername
          : null,
    });
  }

  return details;
}

/** Every document one tutor has filed, in the order a reviewer reads them. */
export async function loadDossier(tutorId: string): Promise<Dossier | null> {
  if (!tutorId) return null;

  let rows;
  try {
    rows = await prisma.tutorVerification.findMany({
      where: { tutorId, tutor: { deletedAt: null } },
      select: {
        id: true,
        tutorId: true,
        kind: true,
        status: true,
        filename: true,
        sizeBytes: true,
        storageKey: true,
        decisionNote: true,
        decidedAt: true,
        createdAt: true,
        tutor: { select: { displayName: true, slug: true, verified: true } },
        _count: { select: { views: true } },
      },
    });
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    return null;
  }

  if (rows.length === 0) return null;

  const details = await loadDecisionDetails(rows.map((row) => row.id));

  const documents: DocumentCard[] = rows
    .map((row) => ({
      id: row.id,
      tutorId: row.tutorId,
      tutorName: row.tutor.displayName,
      tutorSlug: row.tutor.slug,
      tutorVerified: row.tutor.verified,
      kind: row.kind,
      status: row.status,
      filename: row.filename,
      sizeBytes: row.sizeBytes,
      storageKey: row.storageKey,
      decisionNote: row.decisionNote,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      viewCount: row._count.views,
      detail: details.get(row.id) ?? null,
    }))
    .sort((a, b) => {
      const byKind = kindOrder(a.kind) - kindOrder(b.kind);
      if (byKind !== 0) return byKind;
      // Two scans of the same kind: the re-upload is the one to look at.
      return b.createdAt.localeCompare(a.createdAt);
    });

  const first = documents[0]!;
  return {
    tutorId: first.tutorId,
    tutorName: first.tutorName,
    tutorSlug: first.tutorSlug,
    tutorVerified: first.tutorVerified,
    documents,
  };
}

/* -------------------------------------------------------------------------- */
/* Document URLs                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The only URL a document may be rendered from.
 *
 * Never `/uploads/<name>`: that path is served statically with no session, so
 * a link pasted into a chat reads somebody's passport scan, and no read leaves
 * a trace. `/admin/api/documents/<key>` holds `tutors.verify`, refuses to serve
 * a byte it could not log, and writes a DocumentView row.
 *
 * Each segment is encoded separately because the route is a catch-all: a key
 * with an encoded "/" in it would arrive as one segment and match no file.
 */
export function documentHref(storageKey: string, reason?: string): string {
  const segments = storageKey
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent);
  const path = `/admin/api/documents/${segments.join("/")}`;
  return reason ? `${path}?reason=${encodeURIComponent(reason)}` : path;
}

/** Written onto every DocumentView opened from this screen. */
export const DESK_VIEW_REASON = "Opened in the verification desk";

export type Preview = "image" | "pdf" | "download";

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];

/**
 * How to show a document, decided **from the extension alone**.
 *
 * `TutorVerification.mimeType` is not consulted, and that is the point: the
 * value was filled in by the uploader's own browser. The document route sets
 * `Content-Type` from its own extension allow-list for exactly that reason, so
 * a preview chosen from the stored mimeType would promise an inline view the
 * route then refuses to serve — and for a claimed `application/pdf` on a
 * `.html` file it would put attacker-named bytes inside an iframe.
 *
 * The extension is read from the last path segment, so a key like
 * `scans.v2/aadhaar` is not mistaken for a `.v2` file.
 */
export function previewKind(storageKey: string): Preview {
  const name = storageKey.slice(storageKey.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "download"; // no extension, or a dotfile with no type
  const extension = name.slice(dot).toLowerCase();
  if (IMAGE_EXTENSIONS.includes(extension)) return "image";
  if (extension === ".pdf") return "pdf";
  return "download";
}

/* -------------------------------------------------------------------------- */
/* The decision                                                               */
/* -------------------------------------------------------------------------- */

export type DecisionInput = {
  verificationId: string;
  decision: string;
  reason: string;
  strengthTags?: readonly unknown[];
  degreeCheck?: unknown;
};

export type DecisionOutcome = {
  verificationId: string;
  tutorId: string;
  tutorName: string;
  status: Decision;
  /** Where `Tutor.verified` ended up after the decision. */
  tutorVerified: boolean;
  /** True when this decision put the profile on the public site. */
  published: boolean;
  /** Why completed documents did not put the profile live: the completeness threshold's own sentence. */
  notPublished: string | null;
  /** True when an approval left a draft alone because someone took it down on purpose. */
  heldInDraft: boolean;
  /** Requirements still short of verified, as labels in display order. Empty once complete. */
  outstanding: string[];
};

function purgeTutorPages(tutor: { id: string; slug: string }): void {
  try {
    applyRevalidationTargets(getAffectedPathsForTutor(tutor));
  } catch {
    // Pages expire on their own; the row is already correct.
  }
}

/* -------------------------------------------------------------------------- */
/* What the nine requirements are read from                                   */
/* -------------------------------------------------------------------------- */

type Db = Prisma.TransactionClient;

const FACTS_SELECT = {
  id: true,
  slug: true,
  displayName: true,
  userId: true,
  email: true,
  status: true,
  approved: true,
  verified: true,
  deletedAt: true,
  avatarUrl: true,
  bio: true,
  about: true,
  owner: { select: { email: true } },
  profile: { select: { metadata: true } },
  _count: { select: { subjects: true, availability: true } },
  verifications: {
    where: { kind: { in: [...DOCUMENT_REQUIREMENTS] } },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { kind: true, status: true, decisionNote: true, createdAt: true },
  },
} satisfies Prisma.TutorSelect;

type FactsRow = Prisma.TutorGetPayload<{ select: typeof FACTS_SELECT }>;
type Loaded = { tutor: FactsRow; facts: VerificationFacts };

/**
 * Everything `verificationInputFrom` needs, for a batch of tutors.
 *
 * Takes the transaction client inside a decision, so the row just decided is
 * read back as decided. `bankReady` is probed by the caller BEFORE any
 * transaction opens: a statement against a missing table aborts the whole
 * Postgres transaction, so it could not be caught here.
 */
async function loadVerificationFacts(db: Db, tutorIds: readonly string[], bankReady: boolean): Promise<Map<string, Loaded>> {
  const ids = [...tutorIds];
  const tutors = await db.tutor.findMany({ where: { id: { in: ids } }, select: FACTS_SELECT });
  const banked = new Set(
    bankReady
      ? (await db.tutorBankAccount.findMany({ where: { tutorId: { in: ids } }, select: { tutorId: true } })).map((row) => row.tutorId)
      : [],
  );
  return new Map(
    tutors.map((tutor): [string, Loaded] => [
      tutor.id,
      {
        tutor,
        facts: {
          tutor,
          documents: tutor.verifications,
          subjectCount: tutor._count.subjects,
          availabilityCount: tutor._count.availability,
          hasBankAccount: banked.has(tutor.id),
        },
      },
    ]),
  );
}

/**
 * Decisions on one tutor's documents queue behind each other.
 *
 * Without this, two reviewers approving the ID front and the degree at the
 * same moment each see the other's row still pending, neither sees the set
 * complete, and the tutor is never published or verified. NO KEY UPDATE, so a
 * tutor uploading a file meanwhile (a foreign-key insert) is not held up.
 */
async function lockTutor(db: Db, tutorId: string): Promise<void> {
  await db.$queryRaw`SELECT 1 FROM "Tutor" WHERE "id" = ${tutorId} FOR NO KEY UPDATE`;
}

/* -------------------------------------------------------------------------- */
/* Telling the tutor                                                          */
/* -------------------------------------------------------------------------- */

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";
const CHECKLIST_URL = `${SITE_URL}/tutor/verification/`;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type TutorMail = {
  eventType: "document.verified" | "document.rejected";
  templateKey: string;
  subject: string;
  paragraphs: string[];
};

/** The login's address first: that is the inbox the tutor signs in with. */
function tutorAddress(tutor: { email: string | null; owner: { email: string } | null }): string | null {
  return tutor.owner?.email?.trim() || tutor.email?.trim() || null;
}

/**
 * One email, through the guarded sender (kill switch, suppression list,
 * volume ceilings). `sendGuardedEmail` never throws, so a mail failure lands
 * on the outbound log and never on a decision that has already committed.
 */
async function emailTutor(to: string | null, mail: TutorMail): Promise<void> {
  if (!to) return;
  const paragraph = (text: string) =>
    `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">${escapeHtml(text)}</p>`;
  await sendGuardedEmail({
    eventType: mail.eventType,
    to,
    subject: mail.subject,
    templateKey: mail.templateKey,
    html: emailLayout(
      escapeHtml(mail.subject),
      mail.paragraphs.map(paragraph).join("") +
        `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;"><a href="${CHECKLIST_URL}" style="color:#0f766e;font-weight:600;">Open your verification checklist</a></p>`,
    ),
    text: [...mail.paragraphs, `Your checklist: ${CHECKLIST_URL}`].join("\n\n"),
  });
}

const greeting = (name: string) => `Hello ${name.trim().split(/\s+/)[0] || "there"},`;

/** The requirement's own name where the kind is one, so the email and the checklist agree. */
function documentName(kind: string): string {
  return Object.hasOwn(REQUIREMENT_LABELS, kind) ? REQUIREMENT_LABELS[kind as keyof typeof REQUIREMENT_LABELS] : kindLabel(kind);
}

export function decisionEmail(args: {
  tutorName: string;
  kind: string;
  decision: Decision;
  reason: string;
  published: boolean;
  becameVerified: boolean;
  outstanding: readonly string[];
}): TutorMail {
  const name = documentName(args.kind);
  if (args.decision === "approved") {
    // The reviewer's reason on an approval is a staff note, not tutor copy.
    return {
      eventType: "document.verified",
      templateKey: "tutor.verification.approved",
      subject: `${name} approved`,
      paragraphs: [
        greeting(args.tutorName),
        `We have checked and approved this document: ${name}.`,
        ...(args.published ? ["Your profile is now live on IB Gram, so families can find you."] : []),
        args.becameVerified
          ? "That completes your verification. You now show as verified, and matching student requests appear in your dashboard."
          : args.outstanding.length > 0
            ? `Still to do before you are verified: ${args.outstanding.join(", ")}.`
            : "",
      ].filter(Boolean),
    };
  }
  return {
    eventType: "document.rejected",
    templateKey: `tutor.verification.${args.decision}`,
    subject: args.decision === "rejected" ? `${name} was not accepted` : `${name}: more information needed`,
    paragraphs: [
      greeting(args.tutorName),
      args.decision === "rejected"
        ? `Our reviewer could not accept this document: ${name}.`
        : `Our reviewer needs a little more before they can accept this document: ${name}.`,
      `Their note: ${args.reason}`,
      "Upload a replacement from your verification checklist and it goes straight back to the reviewer.",
    ],
  };
}

/** The in-app half of "you are verified". De-duplicated per tutor by `notifyUsers`. */
async function notifyVerified(tutor: { id: string; userId: string | null }): Promise<void> {
  await notifyUsers(
    {
      kind: "tutor.verified",
      title: "You are verified",
      body: "Every item on your checklist is complete. Matching student requests now appear in your dashboard.",
      href: "/tutor/verification",
      priority: "normal",
      subjectType: "Tutor",
      subjectId: tutor.id,
    },
    [tutor.userId],
  );
}

/* -------------------------------------------------------------------------- */
/* The decision                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Approve, reject, or ask for more — one row at a time.
 *
 * `requireConfirmed` runs first and enforces the 8-character reason for **every**
 * decision, not only the two that show it to the tutor. Approving is what sets
 * a public "verified" badge on a profile, which is the single most
 * consequential thing this console does to a tutor's listing; the house rule
 * for a privileged action is a written reason on the audit row, and an approval
 * is squarely one.
 */
export async function decide(input: DecisionInput, now: Date = new Date()): Promise<DecisionOutcome> {
  const reason = input.reason?.trim() ?? "";
  const ctx = await requireConfirmed("tutors.verify", reason);

  if (!isDecision(input.decision)) {
    throw new VerificationError(
      `"${String(input.decision)}" is not a decision. Use approve, reject, or request more information.`,
    );
  }
  const decision: Decision = input.decision;

  const strengthTags = parseStrengthTags(input.strengthTags ?? []);
  const degreeCheck = parseDegreeCheck(input.degreeCheck);

  let row;
  try {
    row = await prisma.tutorVerification.findUnique({
      where: { id: input.verificationId },
      select: {
        id: true,
        tutorId: true,
        kind: true,
        status: true,
        filename: true,
        decisionNote: true,
        decidedAt: true,
        tutor: {
          select: {
            id: true,
            slug: true,
            displayName: true,
            verified: true,
            approved: true,
            status: true,
            deletedAt: true,
            userId: true,
            email: true,
            owner: { select: { email: true } },
          },
        },
      },
    });
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    throw new VerificationError(
      "The verification tables have not been migrated here yet, so no decision can be recorded.",
    );
  }

  if (!row) throw new VerificationError("That document is no longer on file.");

  if (row.tutor.deletedAt) {
    throw new VerificationError(
      `${row.tutor.displayName} is deleted. Restore the record before deciding on their documents.`,
    );
  }

  // Checked before the write, not relied on by the update: two reviewers
  // working the same queue would otherwise overwrite each other, and the second
  // decision would look like the only one that ever happened.
  if (row.status !== "pending") {
    const when = row.decidedAt ? ` on ${row.decidedAt.toISOString().slice(0, 10)}` : "";
    throw new VerificationError(
      `${kindLabel(row.kind)} was already marked "${statusLabel(row.status)}"${when}. ` +
        "Ask the tutor to upload a replacement — a decided document is not re-decided.",
    );
  }

  const tutorId = row.tutorId;
  const bankReady = await tableReady("TutorBankAccount");
  // Set inside the transaction, read after the commit.
  let published = false;
  let notPublished: string | null = null;
  let heldInDraft = false;
  let becameVerified = false;
  let outstanding: readonly string[] = [];

  const outcome = await mutate({
    action: `tutor.verification.${decision}`,
    entityType: "TutorVerification",
    entityId: row.id,
    reason,
    before: {
      status: row.status,
      decisionNote: row.decisionNote,
      tutorVerified: row.tutor.verified,
      tutorApproved: row.tutor.approved,
      tutorStatus: row.tutor.status,
    },
    metadata: {
      tutorId,
      tutorName: row.tutor.displayName,
      kind: row.kind,
      filename: row.filename,
      strengthTags,
      degreeCheck,
    },
    run: async (tx) => {
      await lockTutor(tx, tutorId);
      await tx.tutorVerification.update({
        where: { id: row.id },
        data: {
          status: decision,
          // The reason is the note. It is what the tutor is shown, so a reject
          // that says only "rejected" is a support ticket waiting to happen.
          decisionNote: reason,
          // A staff id, matching DocumentView.staffId and the export approval
          // flow. The column carries no foreign key, so the cutover owner's
          // `env:` id is stored as-is rather than dropped to null — the
          // alternative is an unattributed decision.
          decidedById: ctx.staffId,
          decidedAt: now,
        },
      });

      const loaded = (await loadVerificationFacts(tx, [tutorId], bankReady)).get(tutorId);
      if (!loaded || loaded.tutor.deletedAt) {
        throw new VerificationError(`${row.tutor.displayName} was deleted while you were deciding. Nothing was changed.`);
      }
      const { tutor } = loaded;
      let facts = loaded.facts;
      let tutorApproved = tutor.approved;
      let tutorStatus = tutor.status;

      // A draft the team took down stays down: no approval of a document may put
      // it back. Still approved means someone moved a live profile to draft.
      // Tutor Signups' Unpublish clears `approved` too, which reads like a
      // never-published signup; the editor's `tutor.status` audit row is what
      // tells them apart (a new signup has none).
      heldInDraft =
        decision === "approved" &&
        tutor.status === "draft" &&
        (tutor.approved ||
          (await tx.auditLog.findFirst({
            where: { entityType: "Tutor", entityId: tutorId, action: "tutor.status" },
            select: { id: true },
          })) !== null);

      // Publish: only on an approval, only once the newest ID front, ID back
      // and degree are all approved, and only with a subject to list — a live
      // profile with none matches no search. The status the row was read with
      // is part of the WHERE, so a pause landing meanwhile is not overwritten.
      if (
        decision === "approved" &&
        tutor.status !== "archived" &&
        !tutor.approved &&
        !heldInDraft &&
        facts.subjectCount > 0 &&
        documentsApproved(verificationInputFrom(facts))
      ) {
        const nextStatus = tutor.status === "draft" ? "active" : tutor.status;
        // Going public passes the same completeness threshold as every other
        // publish path (the console's Publish, the tutor's "Go live again"); a
        // paused tutor is not going public, exactly as in the tutor PATCH route.
        const gate = nextStatus === "active" ? await storedProfileVerdict(tx, tutorId) : null;
        if (nextStatus === "active" && !gate?.canPublish) {
          notPublished = gate?.summary ?? "the profile could not be read.";
        } else {
          const wrote = await tx.tutor.updateMany({
            where: { id: tutorId, status: tutor.status, deletedAt: null },
            data: { approved: true, status: nextStatus },
          });
          if (wrote.count === 1) {
            published = nextStatus === "active";
            tutorApproved = true;
            tutorStatus = nextStatus;
            // Qualification details are reviewed AS the profile review, so they
            // count from this moment — which is what can complete the nine.
            facts = { ...facts, tutor: { ...facts.tutor, approved: true } };
          }
        }
      }

      // Verified: all nine, exactly once. The WHERE makes the write itself the
      // guard, so two decisions completing the set together flip it once.
      const verdict = resolveVerification(verificationInputFrom(facts));
      outstanding = verdict.outstanding.map((key) => REQUIREMENT_LABELS[key]);
      let tutorVerified = tutor.verified;
      if (verdict.shouldMarkVerified) {
        const flipped = await tx.tutor.updateMany({ where: { id: tutorId, verified: false }, data: { verified: true } });
        becameVerified = flipped.count === 1;
        tutorVerified = true;
      } else if (decision !== "approved" && tutor.verified) {
        // Falls back down: a badge no approved document supports any more is
        // cleared rather than left on the public profile.
        const approved = await tx.tutorVerification.count({ where: { tutorId, status: "approved" } });
        if (approved === 0) {
          await tx.tutor.update({ where: { id: tutorId }, data: { verified: false } });
          tutorVerified = false;
        }
      }

      return { status: decision, decisionNote: reason, tutorVerified, tutorApproved, tutorStatus };
    },
  });

  if (outcome.tutorVerified !== row.tutor.verified || published) {
    // The badge and the listing are both rendered on cached public pages.
    purgeTutorPages({ id: row.tutor.id, slug: row.tutor.slug });
  }

  // After the commit and never allowed to fail it: the tutor hears the outcome,
  // in the app and by email, with the reviewer's reason when there is
  // something to fix.
  await notifyUsers(
    {
      kind: decision === "approved" ? "document.verified" : "document.rejected",
      title:
        decision === "approved"
          ? `${kindLabel(row.kind)} approved`
          : decision === "rejected"
            ? `${kindLabel(row.kind)} was not accepted`
            : `${kindLabel(row.kind)}: more information needed`,
      body: decision === "approved" ? null : reason,
      href: "/tutor/verification",
      priority: "normal",
      subjectType: "TutorVerification",
      subjectId: row.id,
    },
    [row.tutor.userId],
  );
  if (decision === "approved") {
    await dispatchEvent({
      type: "document.verified",
      subjectType: "TutorVerification",
      subjectId: row.id,
      payload: { userIds: [row.tutor.userId].filter(Boolean) as string[], tutorId },
    }).catch(() => {});
  } else {
    await dispatchEvent({
      type: "document.rejected",
      subjectType: "TutorVerification",
      subjectId: row.id,
      payload: { userIds: [row.tutor.userId].filter(Boolean) as string[], tutorId },
    }).catch(() => {});
  }
  if (becameVerified) await notifyVerified({ id: tutorId, userId: row.tutor.userId });
  await emailTutor(
    tutorAddress(row.tutor),
    decisionEmail({
      tutorName: row.tutor.displayName,
      kind: row.kind,
      decision,
      reason,
      published,
      becameVerified,
      outstanding,
    }),
  );

  // The quality band reads verification, so it is refreshed here — after the
  // commit, and a failure is logged rather than undoing a real decision.
  try {
    await recomputeQuality(tutorId);
  } catch (error) {
    console.error("[verification] quality recompute after a decision failed", error);
  }

  return {
    verificationId: row.id,
    tutorId,
    tutorName: row.tutor.displayName,
    status: decision,
    tutorVerified: outcome.tutorVerified,
    published,
    notPublished,
    heldInDraft,
    outstanding: [...outstanding],
  };
}

/* -------------------------------------------------------------------------- */
/* The sweep: completions that happen outside a decision                      */
/* -------------------------------------------------------------------------- */

/**
 * The system actor the sweep writes its audit rows as. `env:` ids store a
 * null actor, which is what a cron is.
 */
export const VERIFICATION_SWEEPER: StaffContext = {
  staffId: "env:verification-sweep",
  userId: "env:verification-sweep",
  username: "verification-sweep",
  email: null,
  level: "viewer",
  capabilities: new Set(),
  scopes: [],
  roleId: null,
  roleName: null,
  reach: REACH_ALL,
  impersonating: null,
  ip: null,
  userAgent: null,
};

/** Tutors looked at per tick. Three queries for the batch, then one transaction per flip. */
export const VERIFICATION_SWEEP_BATCH = 50;

/**
 * Where the last batch stopped, so a tick does not re-read the same 50
 * incomplete tutors forever.
 *
 * ponytail: per process and lost on restart, which only means a restart
 * starts again from the first id. Move it to SiteSetting if ticks ever run on
 * more than one process at once.
 */
let sweepCursor: string | null = null;

class NothingToFlip extends Error {}

export type VerificationSweepResult = {
  checked: number;
  verified: string[];
  failed: Array<{ tutorId: string; error: string }>;
};

/**
 * Flip `Tutor.verified` for tutors who finished their checklist OUTSIDE a
 * decision — the usual case: documents approved first, bank details or
 * availability added afterwards. Nothing else would ever notice.
 *
 * Bounded (one batch per call), idempotent (the flip is a conditional write
 * re-checked under the row lock), never publishes (an admin who unpublished a
 * tutor must not see a cron put them back), and one bad row is reported in
 * `failed` without stopping the rest. Safe every 5 minutes.
 */
export async function sweepVerificationFlips(now: Date = new Date()): Promise<VerificationSweepResult> {
  const result: VerificationSweepResult = { checked: 0, verified: [], failed: [] };

  let candidates: Array<{ id: string }>;
  try {
    candidates = await prisma.tutor.findMany({
      where: {
        verified: false,
        deletedAt: null,
        status: { not: "archived" },
        ...(sweepCursor ? { id: { gt: sweepCursor } } : {}),
        // A cheap pre-filter: every document kind approved at least once. The
        // verdict itself (newest row wins, all nine) is decided below.
        AND: DOCUMENT_REQUIREMENTS.map((kind) => ({ verifications: { some: { kind, status: "approved" } } })),
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take: VERIFICATION_SWEEP_BATCH,
    });
  } catch (error) {
    if (isMissingTableError(error)) return result;
    throw error;
  }
  sweepCursor = candidates.length === VERIFICATION_SWEEP_BATCH ? candidates[candidates.length - 1]!.id : null;
  if (candidates.length === 0) return result;

  const bankReady = await tableReady("TutorBankAccount");
  const loaded = await loadVerificationFacts(
    prisma,
    candidates.map((candidate) => candidate.id),
    bankReady,
  );

  for (const [tutorId, entry] of loaded) {
    result.checked += 1;
    if (!resolveVerification(verificationInputFrom(entry.facts)).shouldMarkVerified) continue;
    try {
      await mutateAs(VERIFICATION_SWEEPER, {
        // Not "tutor.verified": /api/tutor/visibility reads that name on a Tutor
        // row as a staff status change, and this flip never touches status — a
        // self-hidden tutor would be locked out of unhiding their own profile.
        action: "tutor.verification.completed",
        entityType: "Tutor",
        entityId: tutorId,
        reason: "Every verification requirement is complete.",
        before: { verified: false },
        metadata: { source: "verification-sweep", tutorName: entry.tutor.displayName, at: now.toISOString() },
        run: async (tx) => {
          await lockTutor(tx, tutorId);
          // Re-read under the lock: what was complete a moment ago may not be.
          const fresh = (await loadVerificationFacts(tx, [tutorId], bankReady)).get(tutorId);
          if (!fresh || fresh.tutor.deletedAt || !resolveVerification(verificationInputFrom(fresh.facts)).shouldMarkVerified) {
            throw new NothingToFlip();
          }
          const flipped = await tx.tutor.updateMany({ where: { id: tutorId, verified: false, deletedAt: null }, data: { verified: true } });
          // Thrown, not returned: the transaction then writes no audit row for a change that did not happen.
          if (flipped.count !== 1) throw new NothingToFlip();
          return { verified: true };
        },
      });
    } catch (error) {
      if (error instanceof NothingToFlip) continue;
      result.failed.push({ tutorId, error: error instanceof Error ? error.message : String(error) });
      continue;
    }

    result.verified.push(tutorId);
    purgeTutorPages({ id: tutorId, slug: entry.tutor.slug });
    await notifyVerified({ id: tutorId, userId: entry.tutor.userId });
    await emailTutor(tutorAddress(entry.tutor), {
      eventType: "document.verified",
      templateKey: "tutor.verified",
      subject: "You are verified on IB Gram",
      paragraphs: [
        greeting(entry.tutor.displayName),
        "Every item on your verification checklist is now complete, so your profile shows as verified.",
        "Matching student requests now appear in your dashboard.",
      ],
    });
  }
  return result;
}
