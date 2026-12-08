"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { EMAIL_HOURLY_CAP_KEY, GLOBAL_HOURLY_RANGE, hourlyCapFromSetting } from "@/lib/notifications/types";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "../../_lib/access";
import { AuditRequiredError, mutateAs } from "../../_lib/audit";
import type { NotificationRuleResult } from "../../_lib/notification-rule-actions";

const PATH = "/admin/system/notifications";

const RANGE = `${GLOBAL_HOURLY_RANGE.min.toLocaleString("en-IN")} to ${GLOBAL_HOURLY_RANGE.max.toLocaleString("en-IN")}`;

const CapInput = z.object({
  perHour: z
    .number({ message: "The cap must be a number of emails an hour." })
    .int({ message: "The cap must be a whole number of emails." })
    .min(GLOBAL_HOURLY_RANGE.min, { message: `The cap must be between ${RANGE} emails an hour.` })
    .max(GLOBAL_HOURLY_RANGE.max, { message: `The cap must be between ${RANGE} emails an hour.` }),
  reason: z.string({ message: "Write a reason." }).trim().min(8, { message: "Write a reason of at least 8 characters." }),
});

/**
 * Move the platform's hourly email cap, inside the fixed range.
 *
 * The cap protects the sending reputation every email depends on, so moving it
 * is a step-up write: `settings.manage`, a typed reason, and the before and
 * after on the audit row, in one transaction with the setting. The range is
 * enforced here and again where the cap is read (`hourlyCapFromSetting`), so a
 * hand-edited row cannot open the tap either. Mail the cap already holds is sent
 * by the queue drain as the new room allows.
 */
export async function setEmailHourlyCapAction(perHour: number, reason: string): Promise<NotificationRuleResult> {
  const parsed = CapInput.safeParse({ perHour, reason });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the cap and the reason." };

  try {
    const ctx = await requireConfirmed("settings.manage", parsed.data.reason);
    const before = await prisma.siteSetting.findUnique({ where: { key: EMAIL_HOURLY_CAP_KEY }, select: { value: true } });
    const was = hourlyCapFromSetting(before?.value);
    const value = { perHour: parsed.data.perHour, reason: parsed.data.reason, at: new Date().toISOString() };

    await mutateAs(ctx, {
      action: "notifications.email_hourly_cap.set",
      entityType: "SiteSetting",
      entityId: EMAIL_HOURLY_CAP_KEY,
      reason: parsed.data.reason,
      before: { perHour: was },
      after: { perHour: parsed.data.perHour },
      run: (tx) =>
        tx.siteSetting.upsert({
          where: { key: EMAIL_HOURLY_CAP_KEY },
          update: { value },
          create: { key: EMAIL_HOURLY_CAP_KEY, value, isPublic: false },
          select: { id: true },
        }),
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `The hourly cap is now ${parsed.data.perHour.toLocaleString("en-IN")} emails (was ${was.toLocaleString("en-IN")}).`,
    };
  } catch (caught) {
    // A missing capability is the 404 `requireConfirmed` throws; it must stay one.
    unstable_rethrow(caught);
    if (caught instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters before confirming."
            : "You do not have access to change the email cap.",
      };
    }
    if (caught instanceof AuditRequiredError) return { ok: false, error: caught.message };
    if (isMissingTableError(caught)) return { ok: false, error: "Site settings are not set up on this environment yet." };
    console.error("[notifications] could not set the hourly email cap:", caught);
    return { ok: false, error: "The cap was not changed: the database could not be written. Try again." };
  }
}
