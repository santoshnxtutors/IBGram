"use server";

/**
 * T1's server side: verification, bank details, the pay strip.
 *
 * Only async functions are exported — this is a `"use server"` module, so a
 * constant or a type exported here is a build failure. The types the surfaces
 * need are declared on the components that render them.
 *
 * Two rules hold everywhere in this file:
 *
 * 1. **The tutor is resolved from the session, never from an argument.**
 *    `mine()` is the only way to a tutor row. Nothing here takes an id, so
 *    "scope it by the signed-in tutor" is not something a caller can forget.
 * 2. **A missing table is a sentence, not a 500.** Phases land their
 *    migrations separately and production runs the code first. Every read that
 *    touches a table a migration adds is wrapped in `absent()`, which matches
 *    on the ERROR CODE (P2021 / P2022 / 42P01 / 42703) and never on message
 *    text, because message text is localised and reworded between releases.
 */

import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { resolveVerification, type RequirementKey, type ReviewRow } from "@/lib/tutor/verification-state";

import {
  bankDetailsProblem,
  encryptAccountNumber,
  maskAccount,
  readKey,
  BankKeyError,
} from "./bank-details";
import { buildPayStrip, monthWindow, settledThrough, type StatementRow } from "./pay-strip";
import { earningsFor, ledgerWindow } from "./t4-data";
import { loadRules } from "@/app/admin/_lib/commission-admin";

/** The three requirements that are satisfied by a document somebody reviews. */
const DOCUMENT_KINDS: readonly RequirementKey[] = ["id-front", "id-back", "degree"];

/**
 * Is this error "that table or column is not there yet"?
 *
 * BY CODE. Prisma's P2021/P2022 and Postgres' own 42P01/42703, including when
 * Prisma has wrapped the driver error and the SQLSTATE is on the cause.
 */
function absent(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "P2022" || code === "42P01" || code === "42703") return true;
  const meta = (error as { meta?: { code?: unknown } }).meta;
  if (meta && (meta.code === "42P01" || meta.code === "42703")) return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && absent(cause));
}

/** The signed-in tutor's own row, or null. The only door to a tutor id here. */
async function mine() {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return null;
  return prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: {
      id: true,
      slug: true,
      displayName: true,
      avatarUrl: true,
      bio: true,
      about: true,
      status: true,
      approved: true,
      verified: true,
      currency: true,
      profile: { select: { metadata: true } },
    },
  });
}

/** The one bank row, read without ever decrypting it. */
async function bankRow(tutorId: string) {
  const rows = await prisma.$queryRaw<
    Array<{ accountName: string; accountMask: string; ifsc: string; bankName: string | null; createdAt: Date }>
  >`SELECT "accountName", "accountMask", "ifsc", "bankName", "createdAt"
      FROM "TutorBankAccount" WHERE "tutorId" = ${tutorId} LIMIT 1`;
  return rows[0] ?? null;
}

/**
 * The verification checklist, as the tutor sees it.
 *
 * `shouldMarkVerified` is computed but NOT acted on here: flipping
 * `Tutor.verified` from a page load would make a read request a write, and the
 * flag is derived from approved documents inside the admin's own decision
 * transaction (`src/app/admin/_lib/verification.ts`). It is returned so the
 * surface can say "everything is in" without claiming the badge early.
 */
export async function loadVerification() {
  const tutor = await mine();
  if (!tutor) return { tutor: null, migrated: true, verdict: null, documents: [] };

  let migrated = true;
  let documents: Array<{
    id: string;
    kind: string;
    filename: string;
    status: string;
    decisionNote: string | null;
    createdAt: Date;
  }> = [];

  try {
    documents = await prisma.tutorVerification.findMany({
      where: { tutorId: tutor.id },
      orderBy: [{ createdAt: "desc" }],
      take: 50,
      select: { id: true, kind: true, filename: true, status: true, decisionNote: true, createdAt: true },
    });
  } catch (error) {
    if (!absent(error)) throw error;
    migrated = false;
  }

  const [subjectCount, availabilityCount] = await Promise.all([
    prisma.tutorSubject.count({ where: { tutorId: tutor.id } }).catch(absentAsZero),
    prisma.tutorAvailability.count({ where: { tutorId: tutor.id } }).catch(absentAsZero),
  ]);

  const bank = await bankRow(tutor.id).catch((error) => {
    if (!absent(error)) throw error;
    return null;
  });

  const metadata = (tutor.profile?.metadata ?? {}) as { qualifications?: unknown };
  const hasQualifications = Array.isArray(metadata.qualifications) && metadata.qualifications.length > 0;
  const intro = (tutor.bio ?? tutor.about ?? "").trim();

  const reviews: ReviewRow[] = documents
    .filter((row) => DOCUMENT_KINDS.includes(row.kind as RequirementKey))
    .map((row) => ({
      key: row.kind as RequirementKey,
      status: row.status,
      decisionNote: row.decisionNote,
      submittedAt: row.createdAt,
    }));

  /**
   * Qualification DETAILS are typed, not uploaded, so there is no document row
   * to carry a decision — but the rules list them as reviewer-checked, because
   * they are. The human check on them IS the profile review, so that is what
   * is reported: approved once the profile is live, waiting until then.
   */
  if (hasQualifications) {
    reviews.push({
      key: "qualifications",
      status: tutor.approved ? "approved" : "pending",
      decisionNote: null,
      submittedAt: new Date(0),
    });
  }

  const verdict = resolveVerification({
    reviews,
    provided: {
      "id-front": documents.some((row) => row.kind === "id-front"),
      "id-back": documents.some((row) => row.kind === "id-back"),
      degree: documents.some((row) => row.kind === "degree"),
      qualifications: hasQualifications,
      subjects: subjectCount > 0,
      photo: Boolean(tutor.avatarUrl),
      intro: intro.length >= 120,
      availability: availabilityCount > 0,
      "bank-details": bank !== null,
    },
    alreadyVerified: tutor.verified,
  });

  return {
    tutor: { slug: tutor.slug, verified: tutor.verified, approved: tutor.approved },
    migrated,
    verdict,
    /** Newest first, so a re-upload is the row the tutor reads. */
    documents: documents.map((row) => ({
      id: row.id,
      kind: row.kind,
      filename: row.filename,
      status: row.status,
      decisionNote: row.decisionNote,
      createdAt: row.createdAt,
    })),
  };
}

async function absentAsZero(error: unknown): Promise<number> {
  if (!absent(error)) throw error;
  return 0;
}

/** What is safe to render about the account on file: a mask, never a number. */
export async function loadBankDetails() {
  const tutor = await mine();
  if (!tutor) return { tutor: false as const, migrated: true, account: null };

  try {
    const row = await bankRow(tutor.id);
    return {
      tutor: true as const,
      migrated: true,
      account: row
        ? {
            accountName: row.accountName,
            accountMask: row.accountMask,
            ifsc: row.ifsc,
            bankName: row.bankName,
            addedAt: row.createdAt,
          }
        : null,
    };
  } catch (error) {
    if (!absent(error)) throw error;
    return { tutor: true as const, migrated: false, account: null };
  }
}

/**
 * Save, or replace, the tutor's bank details.
 *
 * Replaces rather than appends: "encrypted, never displayed again" and a table
 * of every account a tutor ever typed are contradictory goals, and the second
 * is a pile of plaintext-equivalents waiting on one key compromise.
 *
 * Returns the mask it stored, so the caller can render the confirmation
 * without a second read — and so that nothing anywhere has to decrypt in order
 * to show the tutor what they just saved.
 */
export async function saveBankDetails(input: {
  accountName: string;
  accountNumber: string;
  ifsc: string;
  bankName: string;
}) {
  const tutor = await mine();
  if (!tutor) return { ok: false as const, error: "Create your tutor profile first." };

  const problem = bankDetailsProblem(input);
  if (problem) return { ok: false as const, error: problem };

  let secret: string;
  let mask: string;
  try {
    const key = readKey(process.env.BANK_DETAILS_KEY);
    secret = encryptAccountNumber(input.accountNumber, key);
    mask = maskAccount(input.accountNumber);
  } catch (error) {
    // The only alternatives to refusing are storing the number in the clear or
    // dropping it on the floor. Both are worse than asking them to come back.
    if (error instanceof BankKeyError) return { ok: false as const, error: error.message };
    throw error;
  }

  const accountName = input.accountName.trim();
  const ifsc = input.ifsc.trim().toUpperCase();
  const bankName = input.bankName.trim() || null;

  try {
    await prisma.$executeRaw`
      INSERT INTO "TutorBankAccount"
        ("id", "tutorId", "accountName", "accountMask", "ifsc", "bankName", "secret", "createdAt", "updatedAt")
      VALUES
        (${randomUUID()}, ${tutor.id}, ${accountName}, ${mask}, ${ifsc}, ${bankName}, ${secret}, NOW(), NOW())
      ON CONFLICT ("tutorId") DO UPDATE SET
        "accountName" = EXCLUDED."accountName",
        "accountMask" = EXCLUDED."accountMask",
        "ifsc"        = EXCLUDED."ifsc",
        "bankName"    = EXCLUDED."bankName",
        "secret"      = EXCLUDED."secret",
        "updatedAt"   = NOW()`;
  } catch (error) {
    if (absent(error)) {
      return {
        ok: false as const,
        error: "Bank details are not switched on yet — the database migration for this section has not run.",
      };
    }
    throw error;
  }

  // Best effort. This column is the cheap "is it on file" flag other surfaces
  // read (the checklist asks "has this been done", and answering it from the
  // table above would mean pulling a ciphertext into memory to look at whether
  // it is null). A tutor whose details DID save must not be told they did not
  // because this second write found no column, so a missing column is
  // swallowed and anything else still throws.
  await prisma.$executeRaw`UPDATE "Tutor" SET "bankDetailsAddedAt" = NOW() WHERE "id" = ${tutor.id}`.catch(
    (error: unknown) => {
      if (!absent(error)) throw error;
    },
  );

  return { ok: true as const, accountMask: mask, accountName, ifsc, bankName };
}

/**
 * The live pay strip: earned this month, pending, next payout.
 *
 * The gross is `earningsFor()` — the SAME two sources `/tutor/earnings` and the
 * admin payout run read: `Payment` rows marked paid, and the one
 * `deferred_revenue` debit per package session delivered. `CommissionRule`
 * turns that into what the tutor keeps, through the same `buildPayout` the
 * admin payout desk runs.
 *
 * It read `Payment` alone until this phase, and that was a real wrong number
 * rather than a thin one: a tutor teaching an operator-assigned package has no
 * `Payment` of their own, so the strip said they had earned nothing while the
 * ledger one click away listed every delivered class. Two answers to "what did
 * I earn this month" is worse than one slow one.
 *
 * The window starts at the last PAID statement's close, or at the ledger's own
 * twelve months when nothing has ever been paid — whichever is earlier, and
 * never later than the first of this month, because the strip's first figure is
 * this calendar month. Deliberately bounded: it is the same window the earnings
 * page states on itself, so the two cannot disagree by looking at different
 * spans of time.
 *
 * Amounts leave as formatted strings. A Decimal crossing the server/client
 * boundary as a number is exactly the float error the money code exists to
 * avoid, and nothing on the client needs to do arithmetic on these.
 */
export async function loadPayStrip() {
  const tutor = await mine();
  if (!tutor) return { tutor: false as const, strip: null };

  const now = new Date();

  const statements = await prisma.payout
    .findMany({
      where: { tutorId: tutor.id, status: { in: ["approved", "paid"] } },
      orderBy: [{ periodEnd: "desc" }],
      take: 24,
      select: {
        periodStart: true,
        periodEnd: true,
        netAmount: true,
        currency: true,
        status: true,
        sessionCount: true,
        paidAt: true,
      },
    })
    .catch((error: unknown) => {
      if (!absent(error)) throw error;
      return [];
    });

  const rows: StatementRow[] = statements.map((row) => ({
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    netAmount: row.netAmount.toString(),
    currency: row.currency,
    status: row.status,
    sessionCount: row.sessionCount,
    paidAt: row.paidAt,
  }));

  // Read AFTER the statements, because how far back to look depends on how far
  // the tutor has actually been paid.
  const since = settledThrough(rows);
  const from = new Date(
    Math.min((since ?? ledgerWindow(now).from).getTime(), monthWindow(now).start.getTime()),
  );

  try {
    const [sources, rules] = await Promise.all([
      earningsFor(tutor.id, from, now, tutor.currency || "INR"),
      // No rule table yet means the global default applies — which is exactly
      // what an empty list produces. Not an error, and not a blank strip.
      loadRules().catch((error: unknown) => {
        if (!absent(error)) throw error;
        return [];
      }),
    ]);

    const strip = buildPayStrip({
      tutorId: tutor.id,
      earnings: sources.earnings,
      rules,
      statements: rows,
      now,
      currency: sources.currency,
    });

    return {
      tutor: true as const,
      strip: {
        earned: strip.earned,
        earnedDetail: strip.earnedDetail,
        pending: strip.pending,
        pendingDetail: strip.pendingDetail,
        next: strip.next,
        nextDetail: strip.nextDetail,
      },
    };
  } catch (caught) {
    // A money table this environment has not migrated yet leaves the strip
    // absent, which the page renders as "—" with its own sentence. Never a
    // confident zero: a tutor reads ₹0 as "I was not paid", not as "we cannot
    // tell you yet".
    if (absent(caught)) return { tutor: true as const, strip: null };
    throw caught;
  }
}
