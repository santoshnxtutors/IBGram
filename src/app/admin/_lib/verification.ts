import "server-only";

import { prisma } from "@/lib/db";
import { getAffectedPathsForTutor } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets } from "@/lib/cache/revalidation";

import { isMissingTableError, requireConfirmed } from "./access";
import { mutate } from "./audit";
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
 *   3. **`Tutor.verified` falls back down.** Rejecting the last approved
 *      document clears the flag, so a public "verified" badge cannot outlive
 *      the evidence for it.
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
};

function purgeTutorPages(tutor: { id: string; slug: string }): void {
  try {
    applyRevalidationTargets(getAffectedPathsForTutor(tutor));
  } catch {
    // Pages expire on their own; the row is already correct.
  }
}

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
        tutor: { select: { id: true, slug: true, displayName: true, verified: true, deletedAt: true, userId: true } },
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

  const outcome = await mutate({
    action: `tutor.verification.${decision}`,
    entityType: "TutorVerification",
    entityId: row.id,
    reason,
    before: {
      status: row.status,
      decisionNote: row.decisionNote,
      tutorVerified: row.tutor.verified,
    },
    metadata: {
      tutorId: row.tutorId,
      tutorName: row.tutor.displayName,
      kind: row.kind,
      filename: row.filename,
      strengthTags,
      degreeCheck,
    },
    run: async (tx) => {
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

      // Derived, never set by hand, and recomputed on every decision — so
      // rejecting the last approved document clears the badge instead of
      // leaving a public "verified" that nothing supports any more.
      const approved = await tx.tutorVerification.count({
        where: { tutorId: row.tutorId, status: "approved" },
      });
      const tutorVerified = approved > 0;
      if (tutorVerified !== row.tutor.verified) {
        await tx.tutor.update({ where: { id: row.tutorId }, data: { verified: tutorVerified } });
      }

      return {
        status: decision,
        decisionNote: reason,
        tutorVerified,
      };
    },
  });

  if (outcome.tutorVerified !== row.tutor.verified) {
    // The badge is rendered on cached public pages.
    purgeTutorPages({ id: row.tutor.id, slug: row.tutor.slug });
  }

  // After the commit and never allowed to fail it: the tutor hears the outcome,
  // with the reviewer's reason when there is something to fix.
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

  return {
    verificationId: row.id,
    tutorId: row.tutorId,
    tutorName: row.tutor.displayName,
    status: decision,
    tutorVerified: outcome.tutorVerified,
  };
}
