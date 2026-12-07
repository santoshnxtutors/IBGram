"use server";

/**
 * Recording a consent from the student's own account page.
 *
 * One action, for the one consent that gates something: `parent-for-minor`.
 * §S6 requires it "before a booking completes", and until now there was no
 * way for a family to give it at all — the account page listed it as "never
 * asked" and the only route to granting it was the office.
 *
 * Two rules this file exists to hold:
 *
 *   1. **The stored statement is `MINOR_CONSENT_STATEMENT`, verbatim.** The
 *      form renders the same constant. `ConsentRecord.statement` exists so the
 *      exact wording somebody agreed to can be produced later, and a write
 *      that stores a paraphrase of what was on screen destroys that.
 *   2. **Append only.** A grant is a new row, never an update of an older one.
 *      `consentState` takes the latest row per kind, so re-consenting after a
 *      withdrawal works by writing, and the withdrawal stays on the record
 *      where an auditor can see it.
 *
 * The caller's id comes from the session and never from the form. A consent
 * whose subject is chosen by the browser is a consent anybody can write onto
 * anybody's account.
 */

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { getServerUser } from "@/lib/auth/server";
import { fulfilPackage } from "@/lib/booking/checkout-loader";
import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { MINOR_CONSENT_STATEMENT } from "@/lib/student/privacy";

/** Trimmed to what the columns are for: enough to show the agreement came from
 *  a real request, and no more. Not the first `x-forwarded-for` hop: the
 *  client writes that one, and this is consent evidence. */
async function requestOrigin(): Promise<{ ipAddress: string | null; userAgent: string | null }> {
  const head = await headers();
  const ip = clientIp(head);
  return {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: head.get("user-agent")?.slice(0, 400) || null,
  };
}

/**
 * A parent or guardian agrees on an under-18 student's behalf.
 *
 * Throws rather than returning a failure. The form sits inside the consent
 * list, which only renders when `ConsentRecord` is there, so the realistic
 * failures here are a lost session or a database that has gone away — and
 * both have to be loud. A page that says "recorded" over a write that did not
 * happen is the worst outcome available on this screen.
 */
export async function recordParentConsent(form: FormData): Promise<void> {
  const user = await getServerUser();
  if (!user) throw new Error("Sign in again to record that agreement.");

  // Re-checked on the server. The `required` attribute on the box is a
  // courtesy to the person filling it in, not a control: a posted form can
  // simply leave it out.
  if (form.get("agreed") !== "yes") {
    throw new Error("Tick the box to confirm the agreement before saving it.");
  }

  const { ipAddress, userAgent } = await requestOrigin();

  await prisma.consentRecord.create({
    data: {
      userId: user.id,
      kind: "parent-for-minor",
      granted: true,
      statement: MINOR_CONSENT_STATEMENT,
      ipAddress,
      userAgent,
    },
  });

  /**
   * The lessons a consent hold kept back. The payer was told they are added
   * "as soon as that agreement is on record", and until now only a fresh visit
   * to /payment/?order_id= did that. Best effort: the agreement is recorded
   * whatever happens here, and the result page still retries.
   */
  try {
    const held = await prisma.payment.findMany({
      where: { studentId: user.id, status: "paid", packages: { none: {} } },
      orderBy: { paidAt: "desc" },
      take: 20,
      select: { orderId: true },
    });
    for (const { orderId } of held) await fulfilPackage(orderId).catch(() => undefined);
  } catch {
    // Nothing to add, or the table is not there: the consent itself is saved.
  }

  // The form's only confirmation is the consent list above it changing to "You
  // agreed". Without this the page is never re-rendered: the box unticks, the
  // list still says it was not given, and the parent presses again and writes
  // a second agreement.
  revalidatePath("/student/account");
}
