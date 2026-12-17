"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { restoreLicense, suspendLicense } from "@/lib/resources/licenses";
import { absoluteUrl } from "@/lib/seo/slug-utils";

import { mutateAs } from "../../_lib/audit";
import { MIN_REASON_LENGTH } from "../../_lib/capabilities";
import { failed, staff, type Result } from "../shared";

/**
 * Team licences in admin: approve or reject a school's proof, and pause or
 * restore a licence that is being abused. students.edit, like granting
 * access by hand, and every change is audited with its reason.
 */

const ID = /^[a-z0-9]{20,40}$/;

export async function reviewOrgAction(input: { id: string; decision: "approve" | "reject" | "suspend"; note: string }): Promise<Result> {
  const ctx = await staff("students.edit");
  if (!ctx) return { ok: false, error: "Reviewing schools needs the students.edit permission." };
  if (!ID.test(String(input.id))) return { ok: false, error: "That application was not found." };
  if (!["approve", "reject", "suspend"].includes(input.decision)) return { ok: false, error: "Choose approve, reject or suspend." };
  const note = String(input.note ?? "").trim();
  if (input.decision !== "approve" && note.length < MIN_REASON_LENGTH) {
    return { ok: false, error: `Say why in at least ${MIN_REASON_LENGTH} characters; for a rejection the applicant sees it.` };
  }
  try {
    const before = await prisma.resOrg.findUnique({
      where: { id: input.id },
      select: { id: true, name: true, status: true, emailVerifiedAt: true, proofKey: true, user: { select: { email: true } } },
    });
    if (!before) return { ok: false, error: "That application was not found." };
    if (input.decision === "approve" && (!before.emailVerifiedAt || !before.proofKey)) {
      return { ok: false, error: "Approve only after the official email is confirmed and a document is attached." };
    }
    const status = input.decision === "approve" ? "approved" : input.decision === "reject" ? "rejected" : "suspended";
    await mutateAs(ctx, {
      action: `resources.org.${input.decision}`,
      entityType: "ResOrg",
      entityId: before.id,
      reason: note || "Proof checked and approved",
      before: { status: before.status },
      after: { status },
      run: (tx) =>
        tx.resOrg.update({
          where: { id: before.id },
          data: { status, reviewNote: note || null, reviewedById: ctx.userId, reviewedAt: new Date() },
          select: { id: true },
        }),
    });
    if (input.decision !== "suspend") {
      // The editable "resources.org.approved" / "resources.org.rejected" templates (email centre).
      const approved = input.decision === "approve";
      await sendTemplatedEmail({
        eventType: "resources.org.review",
        templateKey: approved ? "resources.org.approved" : "resources.org.rejected",
        to: before.user.email,
        variables: approved
          ? { org: before.name, ctaHref: absoluteUrl("/resources/") }
          : { org: before.name, note, ctaHref: absoluteUrl("/licences/apply/") },
      }).catch(() => null);
    }
    revalidatePath("/admin/resources/licences");
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function setLicenceStatusAction(input: { id: string; suspend: boolean; reason: string }): Promise<Result> {
  const ctx = await staff("students.edit");
  if (!ctx) return { ok: false, error: "Pausing a licence needs the students.edit permission." };
  if (!ID.test(String(input.id))) return { ok: false, error: "That licence was not found." };
  const reason = String(input.reason ?? "").trim();
  if (reason.length < MIN_REASON_LENGTH) return { ok: false, error: `Give a reason of at least ${MIN_REASON_LENGTH} characters.` };
  try {
    const before = await prisma.resLicense.findUnique({ where: { id: input.id }, select: { id: true, status: true } });
    if (!before) return { ok: false, error: "That licence was not found." };
    if ((before.status === "suspended") === input.suspend) return { ok: false, error: input.suspend ? "It is already paused." : "It is not paused." };
    await mutateAs(ctx, {
      action: input.suspend ? "resources.licence.suspend" : "resources.licence.restore",
      entityType: "ResLicense",
      entityId: before.id,
      reason,
      before: { status: before.status },
      run: async (tx): Promise<{ changed: number }> => ({
        changed: input.suspend ? (await suspendLicense(tx, before.id, reason)).revoked : (await restoreLicense(tx, before.id)).restored,
      }),
    });
    revalidatePath("/admin/resources/licences");
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}
