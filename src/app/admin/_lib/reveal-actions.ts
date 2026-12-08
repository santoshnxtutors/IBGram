"use server";

import { prisma } from "@/lib/db";
import { requireConfirmed, AccessDeniedError, type StaffContext } from "./access";
import { AuditRequiredError, RevealCapError, recordReveal, revealsRemaining } from "./audit";
import type { PiiField } from "./masking";
import { inTerritory } from "./record-scope";
import { scopeWhere, withScope } from "./scope";

/**
 * Reveal one masked field, on one record, for a written reason.
 *
 * The console shows PII masked by default. Revealing is a capability
 * (`pii.reveal`), it needs a reason of at least 8 characters, it is capped per
 * person per day, and the reveal is logged BEFORE the value is read — so a
 * reveal that is logged but not shown is possible, and a value shown but not
 * logged is not. That ordering is the whole point.
 *
 * Only an allow-list of (subject, field) pairs can ever be read, so this
 * cannot be turned into a general "select any column" endpoint by a crafted
 * request.
 */

export type RevealResult = { ok: true; value: string; remaining: number } | { ok: false; error: string };

/**
 * What may be revealed, and from where.
 *
 * An explicit map rather than a dynamic table/column lookup: the parameters
 * arrive from the browser, and `prisma[table][column]` driven by user input is
 * how a reveal button becomes an arbitrary read of the database.
 */
const REVEALABLE = {
  tutor: {
    table: "tutor",
    fields: { phone: "phone", email: "email" },
  },
  student: {
    table: "studentProfile",
    fields: { phone: "phone" },
  },
  // User holds no phone column — only email.
  user: {
    table: "user",
    fields: { email: "email" },
  },
  lead: {
    table: "contactLead",
    fields: { phone: "phone", email: "email" },
  },
  // Applicants to a posted role. On the demand desk their row is worked like
  // any other enquiry, so the same reason-gated, logged reveal applies.
  jobApplication: {
    table: "jobApplication",
    fields: { phone: "phone", email: "email" },
  },
  // DemoRequest deliberately absent: it stores studentId/tutorId and carries no
  // contact columns of its own, so a demo's contact details are revealed
  // through the student or tutor record they belong to.
} as const;

type SubjectType = keyof typeof REVEALABLE;

/** `jobApplication` is absent: its list carries no territory. */
const TERRITORY: Partial<Record<SubjectType, { record: "tutor" | "student" | "account" | "lead"; sourceType?: string }>> = {
  tutor: { record: "tutor", sourceType: "Tutor" },
  student: { record: "student" },
  user: { record: "account" },
  lead: { record: "lead", sourceType: "ContactLead" },
};

/** The record's own list, or the demand desk row that points at it. */
async function mayReveal(ctx: StaffContext, subjectType: SubjectType, id: string): Promise<boolean> {
  const rule = TERRITORY[subjectType];
  if (!rule || (await inTerritory(ctx, rule.record, id))) return true;
  if (!rule.sourceType) return false;
  const where = withScope({ sourceType: rule.sourceType, sourceId: id }, scopeWhere(ctx, "demand"));
  return (await prisma.lead.count({ where })) > 0;
}

export async function revealFieldAction(form: FormData): Promise<RevealResult> {
  const subjectType = String(form.get("subjectType") ?? "");
  const subjectId = String(form.get("subjectId") ?? "");
  const field = String(form.get("field") ?? "");
  const reason = String(form.get("reason") ?? "").trim();

  // `Object.hasOwn`, not a plain lookup. `field` arrives from the browser, and
  // `REVEALABLE.tutor.fields["__proto__"]` returns Object.prototype — truthy —
  // so a plain `[field]` read let the crafted name "__proto__" past the
  // allow-list and into the Prisma `select`. Same for "constructor".
  if (!Object.hasOwn(REVEALABLE, subjectType)) {
    return { ok: false, error: "That kind of record cannot be revealed." };
  }
  const subject = REVEALABLE[subjectType as SubjectType];
  if (!Object.hasOwn(subject.fields, field)) {
    return { ok: false, error: `${field} is not a revealable field here.` };
  }
  const column = (subject.fields as Record<string, string>)[field];
  if (typeof column !== "string" || !column) {
    return { ok: false, error: `${field} is not a revealable field here.` };
  }
  if (!subjectId) return { ok: false, error: "Which record?" };

  try {
    const ctx = await requireConfirmed("pii.reveal", reason);
    // Before the log: a refusal must not spend one of the day's reveals.
    if (!(await mayReveal(ctx, subjectType as SubjectType, subjectId))) {
      return { ok: false, error: "That record no longer exists." };
    }

    // Logged first, deliberately: if the write fails, nothing is revealed.
    await recordReveal({ subjectType, subjectId, field, reason });

    const delegate = (prisma as unknown as Record<string, { findUnique: (args: unknown) => Promise<unknown> }>)[
      subject.table
    ];
    const row = (await delegate.findUnique({
      where: { id: subjectId },
      select: { [column]: true },
    })) as Record<string, unknown> | null;

    if (!row) return { ok: false, error: "That record no longer exists." };
    const value = row[column];
    return {
      ok: true,
      value: value == null || value === "" ? "— not on file —" : String(value),
      remaining: await revealsRemaining(),
    };
  } catch (caught) {
    if (caught instanceof RevealCapError) {
      return {
        ok: false,
        error: `${caught.message} The cap resets 24 hours after each reveal.`,
      };
    }
    if (caught instanceof AuditRequiredError) return { ok: false, error: caught.message };
    if (caught instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters."
            : "You do not have the capability to reveal contact details.",
      };
    }
    throw caught;
  }
}

/** The fields this surface knows how to reveal, for rendering the buttons. */
export async function revealableFields(subjectType: string): Promise<PiiField[]> {
  if (!Object.hasOwn(REVEALABLE, subjectType)) return [];
  return Object.keys(REVEALABLE[subjectType as SubjectType].fields) as PiiField[];
}
