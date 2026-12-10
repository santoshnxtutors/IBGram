"use server";

/**
 * The parent-or-guardian agreement for an under-18 student (§S6).
 *
 * Only a LINKED PARENT can give it, from their own login, about a child they
 * are an active parent or guardian of (`loadChildren`, the same family rules
 * every `?child=` page asks). The row is written against the CHILD's user id
 * with the parent as `grantedByUserId`, which is what `consentState` requires
 * before a grant clears the paid-package gate. Before this a student could
 * tick the box on their own account page, and a parent viewing a child wrote
 * the agreement onto their OWN account — neither was a parent agreeing.
 *
 * The student's side is `askParentForConsent`: it tells the linked parents,
 * and grants nothing.
 *
 * Kept from before: the stored statement is `MINOR_CONSENT_STATEMENT` verbatim,
 * rows are appended and never edited, and ids come from the session — the
 * child id from the form is only ever checked against the viewer's own family.
 */

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { fulfilPackage } from "@/lib/booking/checkout-loader";
import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { notifyUsers } from "@/lib/notify/user";
import { loadChildren } from "@/lib/student/payments";
import { MINOR_CONSENT_STATEMENT } from "@/lib/student/privacy";
import { getStudentUser } from "@/lib/student/viewer";

const PARENT_ROLES = new Set(["parent", "guardian"]);

/** Trimmed to what the columns are for. Not the first `x-forwarded-for` hop:
 *  the client writes that one, and this is consent evidence. */
async function requestOrigin(): Promise<{ ipAddress: string | null; userAgent: string | null }> {
  const head = await headers();
  const ip = clientIp(head);
  return {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: head.get("user-agent")?.slice(0, 400) || null,
  };
}

/**
 * A linked parent agrees on a child's behalf.
 *
 * Throws rather than returning a failure: the form only renders for a parent
 * viewing a child they hold, so the realistic failures are a lost session, a
 * removed membership or a database that has gone away — all of which must be
 * loud. A page that says "recorded" over a write that did not happen is the
 * worst outcome available on this screen.
 */
export async function recordParentConsent(form: FormData): Promise<void> {
  const user = await getStudentUser();
  if (!user) throw new Error("Sign in again to record that agreement.");

  // Re-checked here: `required` on the box is a courtesy, not a control.
  if (form.get("agreed") !== "yes") {
    throw new Error("Tick the box to confirm the agreement before saving it.");
  }

  const childId = String(form.get("child") ?? "").trim();
  if (!childId || childId === user.id) {
    throw new Error("Only a parent linked to the student can give this, from their own login.");
  }
  // Read now, from the database: a parent the student removed a moment ago is
  // refused here, not on their next page load.
  const child = (await loadChildren(user.id)).find((row) => row.studentId === childId);
  if (!child) throw new Error("Only a parent linked to the student can give this, from their own login.");

  const { ipAddress, userAgent } = await requestOrigin();

  await prisma.$transaction(async (tx) => {
    const row = await tx.consentRecord.create({
      data: {
        userId: child.studentId,
        kind: "parent-for-minor",
        granted: true,
        statement: MINOR_CONSENT_STATEMENT,
        grantedByUserId: user.id,
        ipAddress,
        userAgent,
      },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: "consent.parent_granted",
        entityType: "ConsentRecord",
        entityId: row.id,
        afterJson: { studentId: child.studentId, kind: "parent-for-minor", granted: true },
        ipAddress,
        userAgent,
      },
    });
  });

  /**
   * The lessons a consent hold kept back on the CHILD's account. Best effort:
   * the agreement is recorded whatever happens here, and the result page and
   * the webhook both retry.
   */
  try {
    const held = await prisma.payment.findMany({
      where: { studentId: child.studentId, status: "paid", packages: { none: {} } },
      orderBy: { paidAt: "desc" },
      take: 20,
      select: { orderId: true },
    });
    for (const { orderId } of held) await fulfilPackage(orderId).catch(() => undefined);
  } catch {
    // Nothing to add, or the table is not there: the consent itself is saved.
  }

  revalidatePath("/student/account");
}

export type AskParentResult = { ok: boolean; message: string };

/**
 * The student's side: ask the linked parents to agree. Grants nothing.
 *
 * An in-app notification to every active parent or guardian in the student's
 * own household, linking to the child view where the form is. `notifyUsers`
 * de-duplicates on (kind, subject), so pressing twice does not nag twice.
 * No linked parent is answered with the next step: invite one.
 */
export async function askParentForConsent(_previous: unknown, _form: FormData): Promise<AskParentResult> {
  const user = await getStudentUser();
  if (!user) return { ok: false, message: "Please sign in again." };

  const mine = await prisma.familyMember.findMany({
    where: { userId: user.id, leftAt: null },
    select: { role: true, family: { select: { members: { where: { leftAt: null }, select: { userId: true, role: true } } } } },
    take: 10,
  });
  const parentIds = mine
    .filter((member) => member.role.trim().toLowerCase() === "student")
    .flatMap((member) => member.family.members)
    .filter((member) => member.userId !== user.id && PARENT_ROLES.has(member.role.trim().toLowerCase()))
    .map((member) => member.userId);

  if (parentIds.length === 0) {
    return {
      ok: false,
      message: "No parent is linked to your account yet. Invite one under Parent and family, then ask again.",
    };
  }

  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || "Your child";
  const raised = await notifyUsers(
    {
      kind: "consent.requested",
      title: `${name} needs your agreement as their parent`,
      body: "Under-18 accounts need a parent or guardian to agree before a paid booking completes. It takes one tick.",
      href: `/student/account/?child=${encodeURIComponent(user.id)}`,
      priority: "urgent",
      subjectType: "User",
      subjectId: user.id,
    },
    parentIds,
  );
  if (raised.error) return { ok: false, message: "We could not reach your parent just now. Please try again." };

  return {
    ok: true,
    message:
      parentIds.length === 1
        ? "We have asked your parent. They agree from their own login, and this page updates when they do."
        : "We have asked your parents. Either of them can agree from their own login.",
  };
}
