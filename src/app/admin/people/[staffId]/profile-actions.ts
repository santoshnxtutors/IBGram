"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { emailLayout, sendMailRaw } from "@/lib/mail";
import { ALERT_EMAIL_OPTIONS, ALERT_EMAIL_PREFIX } from "@/lib/notify/staff-alerts";
import { AccessDeniedError, getStaffContext, requireConfirmed, type StaffContext } from "../../_lib/access";
import { managerRefusal } from "../../_lib/access-rules";
import { mutateAs } from "../../_lib/audit";
import { StaffError, assertMayManage, loadHierarchy } from "../../_lib/staff";
import type { ActionResult } from "../../_lib/staff-actions";
import { SIGN_IN_LINK_HOURS, signInTokenHash } from "../set-password/token";

/**
 * The rest of a person's People & access profile: job title, manager and
 * photo (`people.edit`), pausing, and an emailed sign-in link
 * (`access.manage`). Same rules as `_lib/staff-actions.ts`: gate first, a
 * typed reason, nobody acts on a peer or a senior (so nobody on themselves),
 * and every change lands on an audit row.
 */

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://www.ibgram.com").replace(/\/$/, "");
const LINK_COOLDOWN_MINUTES = 5;

async function run(work: () => Promise<string>): Promise<ActionResult> {
  try {
    return { ok: true, message: await work() };
  } catch (caught) {
    if (caught instanceof StaffError) return { ok: false, error: caught.message };
    if (caught instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters before confirming."
            : "You do not have access to do that.",
      };
    }
    throw caught;
  }
}

function field(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

async function personFor(staffId: string, ctx: StaffContext) {
  if (!staffId) throw new StaffError("That person no longer exists.");
  // The hierarchy (access-rules.ts): not yourself, not a peer or senior, and
  // for an L2 only their own team.
  await assertMayManage(
    { staffId: ctx.staffId, level: ctx.level, capabilities: ctx.capabilities, reach: ctx.reach },
    staffId,
  );
  const person = await prisma.staffMember.findUnique({
    where: { id: staffId },
    select: {
      id: true,
      userId: true,
      level: true,
      status: true,
      jobTitle: true,
      reportsToId: true,
      photoUrl: true,
      user: { select: { email: true } },
    },
  });
  if (!person) throw new StaffError("That person no longer exists.");
  return person;
}

const profileSchema = z.object({
  jobTitle: z
    .string({ message: "The job title must be text." })
    .trim()
    .max(120, "Keep the job title to 120 characters."),
  reportsToId: z
    .string({ message: "Pick a manager from the list." })
    .trim()
    .max(64, "Pick a manager from the list."),
  photoUrl: z
    .string({ message: "Pick a photo from Media." })
    .trim()
    .max(500, "That photo address is too long.")
    .refine((value) => value === "" || /^\/(?!\/)\S*$/.test(value) || /^https:\/\/\S+$/.test(value), {
      message: "Use a photo from Media, or an https:// address.",
    }),
});

/** The new manager must be more senior, not themselves, and not below them (a loop). */
async function requireManager(staffId: string, managerId: string): Promise<void> {
  const refusal = managerRefusal(await loadHierarchy(), staffId, managerId);
  if (refusal) throw new StaffError(refusal);
}

export async function updateProfileAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = field(form, "reason");
    const ctx = await requireConfirmed("people.edit", reason);
    const parsed = profileSchema.safeParse({
      jobTitle: form.get("jobTitle"),
      reportsToId: form.get("reportsToId"),
      photoUrl: form.get("photoUrl"),
    });
    if (!parsed.success) throw new StaffError(parsed.error.issues[0]?.message ?? "Check the form and try again.");

    const person = await personFor(field(form, "staffId"), ctx);
    const before = { jobTitle: person.jobTitle, reportsToId: person.reportsToId, photoUrl: person.photoUrl };
    const after = {
      jobTitle: parsed.data.jobTitle || null,
      reportsToId: parsed.data.reportsToId || null,
      photoUrl: parsed.data.photoUrl || null,
    };
    if (after.reportsToId && after.reportsToId !== before.reportsToId) await requireManager(person.id, after.reportsToId);
    if (JSON.stringify(before) === JSON.stringify(after)) return "Nothing changed.";

    await mutateAs(ctx, {
      action: "staff.profile",
      entityType: "StaffMember",
      entityId: person.id,
      reason,
      before,
      after,
      run: (tx) => tx.staffMember.update({ where: { id: person.id }, data: after, select: { id: true } }),
    });

    revalidatePath(`/admin/people/${person.id}`);
    revalidatePath("/admin/people");
    return "Profile saved.";
  });
}

const pauseSchema = z.object({
  paused: z.enum(["true", "false"], { message: "Choose pause or resume." }),
});

/**
 * Pause stops sign-in (verifyStaffCredentials and getStaffContext both refuse
 * anyone not active) and routing (every pool filters on status "active"), and
 * ends their sessions so nothing stays open. Grants and scopes are kept, so a
 * resume puts them back exactly as they were. Offboarding is not undone here.
 */
export async function setPausedAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = field(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const parsed = pauseSchema.safeParse({ paused: form.get("paused") });
    if (!parsed.success) throw new StaffError(parsed.error.issues[0]?.message ?? "Choose pause or resume.");
    const pause = parsed.data.paused === "true";

    // personFor refuses yourself, so nobody pauses themselves out with nobody left to resume them.
    const person = await personFor(field(form, "staffId"), ctx);
    if (person.status === "offboarded") throw new StaffError("This person was offboarded. Resuming does not undo that.");
    const status = pause ? "paused" : "active";
    if (person.status === status) return pause ? "Already paused." : "Already active.";

    await mutateAs(ctx, {
      action: pause ? "staff.pause" : "staff.resume",
      entityType: "StaffMember",
      entityId: person.id,
      reason,
      before: { status: person.status },
      after: { status },
      run: async (tx) => {
        if (pause) {
          await tx.session.updateMany({
            where: { userId: person.userId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }
        return tx.staffMember.update({ where: { id: person.id }, data: { status }, select: { id: true } });
      },
    });

    revalidatePath(`/admin/people/${person.id}`);
    revalidatePath("/admin/people");
    return pause
      ? "Paused: signed out everywhere. They cannot sign in or be routed work until resumed."
      : "Resumed: they can sign in again.";
  });
}

/**
 * Email a single-use link to /admin/people/set-password, where they choose a
 * new console password. Nothing changes until they use it.
 *
 * Mailed with sendMailRaw on purpose, the same call admin-otp makes for the
 * sign-in code: the guarded sender stores the body in OutboundMessage, which
 * would leave a live link in the email log for anyone who can read it.
 */
export async function sendSignInLinkAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const reason = field(form, "reason");
    const ctx = await requireConfirmed("access.manage", reason);
    const person = await personFor(field(form, "staffId"), ctx);
    if (person.status !== "active") throw new StaffError("Resume this person first: a paused account cannot sign in.");

    const now = Date.now();
    const recent = await prisma.passwordResetToken.count({
      where: {
        userId: person.userId,
        usedAt: null,
        createdAt: { gt: new Date(now - LINK_COOLDOWN_MINUTES * 60_000) },
      },
    });
    if (recent > 0) {
      throw new StaffError(`A link went out less than ${LINK_COOLDOWN_MINUTES} minutes ago. Ask them to check their inbox.`);
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = signInTokenHash(token);
    const expiresAt = new Date(now + SIGN_IN_LINK_HOURS * 3_600_000);

    await mutateAs(ctx, {
      action: "staff.signin_link",
      entityType: "StaffMember",
      entityId: person.id,
      reason,
      after: { expiresAt: expiresAt.toISOString() },
      run: async (tx) => {
        // One live link per person: sending a new one kills the last.
        await tx.passwordResetToken.updateMany({
          where: { userId: person.userId, usedAt: null },
          data: { usedAt: new Date(now) },
        });
        await tx.passwordResetToken.create({ data: { userId: person.userId, tokenHash, expiresAt }, select: { id: true } });
      },
    });

    // In the fragment, which a browser never sends: a live token stays out of access logs.
    const link = `${SITE}/admin/people/set-password/#token=${token}`;
    const sent = await sendMailRaw({
      to: person.user.email,
      subject: "Set your IB Gram console password",
      html: emailLayout(
        "Set your console password",
        `<p>An IB Gram admin sent you this link to set the password you use to sign in to the IB Gram console.</p>
         <p><a href="${link}">Set your password</a></p>
         <p>It works once, for ${SIGN_IN_LINK_HOURS} hours. If you were not expecting it, ignore this email: your current password keeps working.</p>`,
      ),
      text: `An IB Gram admin sent you this link to set the password you use to sign in to the IB Gram console:\n\n${link}\n\nIt works once, for ${SIGN_IN_LINK_HOURS} hours. If you were not expecting it, ignore this email: your current password keeps working.`,
    });
    if (!sent) {
      // Nobody holds this token now, so it is voided rather than left to block a retry.
      await prisma.passwordResetToken.updateMany({ where: { tokenHash }, data: { usedAt: new Date() } });
      throw new StaffError("The email did not send, so no link is live. Check the mail settings and try again.");
    }
    return `Sign-in link emailed to ${person.user.email}. It works once, for ${SIGN_IN_LINK_HOURS} hours.`;
  });
}

/**
 * Which bell alerts also reach this person by email (new enquiry, student
 * signup, demo booking, ...). Anyone may set their own; setting someone
 * else's takes `people.edit` and the hierarchy, like the rest of a profile.
 * No reason asked: it changes only what lands in their own inbox. The sweep
 * still emails only alerts their access already shows them in the bell.
 */
export async function saveAlertEmailsAction(form: FormData): Promise<ActionResult> {
  return run(async () => {
    const ctx = await getStaffContext();
    if (!ctx) throw new StaffError("Sign in again.");
    const staffId = field(form, "staffId");
    if (staffId !== ctx.staffId) {
      if (!ctx.capabilities.has("people.edit")) {
        throw new StaffError("Changing someone else's email alerts needs the Edit people permission.");
      }
      await assertMayManage(
        { staffId: ctx.staffId, level: ctx.level, capabilities: ctx.capabilities, reach: ctx.reach },
        staffId,
      );
    }
    const person = await prisma.staffMember.findUnique({ where: { id: staffId }, select: { id: true, userId: true } });
    if (!person) throw new StaffError("That person no longer exists.");

    const label = new Map<string, string>(ALERT_EMAIL_OPTIONS.map((option) => [option.key, option.label]));
    const after = [...new Set(form.getAll("alerts"))]
      .filter((value): value is string => typeof value === "string" && label.has(value))
      .sort();
    const mine = { userId: person.userId, eventType: { startsWith: ALERT_EMAIL_PREFIX } };
    const before = (await prisma.notificationPreference.findMany({ where: mine, select: { eventType: true } }))
      .map((row) => row.eventType.slice(ALERT_EMAIL_PREFIX.length))
      .sort();
    if (before.join() === after.join()) return "Nothing changed.";

    await mutateAs(ctx, {
      action: "staff.alert_emails",
      entityType: "StaffMember",
      entityId: person.id,
      before: { alerts: before },
      after: { alerts: after },
      run: async (tx) => {
        await tx.notificationPreference.deleteMany({ where: mine });
        if (after.length > 0) {
          await tx.notificationPreference.createMany({
            data: after.map((key) => ({ userId: person.userId, eventType: `${ALERT_EMAIL_PREFIX}${key}`, channels: ["email"] })),
          });
        }
      },
    });

    revalidatePath(`/admin/people/${person.id}`);
    return after.length > 0
      ? `Saved. Email is on for: ${after.map((key) => label.get(key)).join(", ")}.`
      : "Saved. All alert emails are off.";
  });
}
