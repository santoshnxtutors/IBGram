"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { EMAIL_KILL_SWITCH_KEY, eventDefinition, isTransactional } from "@/lib/notifications/types";

import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { rulePatchProblem } from "./notification-matrix";

/**
 * Who gets told about what, and the switch that stops all of it.
 *
 * Two things in here are not obvious.
 *
 * **A rule is refused if it could never be delivered.** The contract's
 * `EventDefinition.audiences` says which audiences an event has, and a rule for
 * one it does not have is not a harmless no-op: it sits in the table looking
 * configured, and the person who later asks "why didn't the parent get told
 * about the payout?" finds a rule that says they should have been.
 *
 * **The kill switch is not the automation kill switch.** That one halts rules;
 * this one halts non-transactional EMAIL — in-app notifications carry on, and
 * so do receipts, password resets and credentials, because those are marked
 * transactional in the contract and are exempt by design. A switch that also
 * stopped password resets is a switch nobody dares throw, which makes it
 * useless at the moment it is needed. The stored shape mirrors the automation
 * switch (`{ on, reason, at }`) so the sender can narrow it the same way.
 */

export type NotificationRuleResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/system/notifications";
const CAPABILITY = "settings.manage" as const;

const MIGRATION_PENDING =
  "Notification rules are not set up on this environment yet — the Phase 7 migration has not been run.";

function describe(caught: unknown): string {
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change notification rules.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (isMissingTableError(caught)) return MIGRATION_PENDING;
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/* -------------------------------------------------------------------------- */
/* One cell of the matrix                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Create or update the rule for one event and one audience.
 *
 * `audienceRef` is always the empty-string sentinel: a grid cell means "the
 * whole audience", and the unique key is `[eventType, audience, audienceRef]`.
 * The sentinel rather than null is the schema's own decision — Postgres treats
 * two NULLs as distinct, so a nullable ref would let the same cell be inserted
 * twice and each copy would send its own email.
 */
export async function saveNotificationRuleAction(input: {
  eventType?: unknown;
  audience?: unknown;
  channels?: unknown;
  templateKey?: unknown;
  throttleMinutes?: unknown;
  dryRun?: unknown;
  enabled?: unknown;
}): Promise<NotificationRuleResult> {
  try {
    const ctx = await requireCapability(CAPABILITY);

    const eventType = typeof input.eventType === "string" ? input.eventType.trim() : "";
    const audience = typeof input.audience === "string" ? input.audience.trim() : "";
    const channels = Array.isArray(input.channels)
      ? input.channels.filter((entry): entry is string => typeof entry === "string")
      : [];
    const templateKey = typeof input.templateKey === "string" ? input.templateKey.trim().toLowerCase() : "";
    const throttleMinutes = Number(input.throttleMinutes ?? 0);
    const dryRun = input.dryRun === true;
    const enabled = input.enabled !== false;

    const problem = rulePatchProblem({ eventType, audience, channels, throttleMinutes, templateKey });
    if (problem) return { ok: false, error: problem };

    const event = eventDefinition(eventType)!;

    const before = await prisma.notificationRule.findUnique({
      where: { eventType_audience_audienceRef: { eventType, audience, audienceRef: "" } },
      select: {
        id: true,
        channels: true,
        templateKey: true,
        throttleMinutes: true,
        dryRun: true,
        enabled: true,
      },
    });

    await mutateAs(ctx, {
      action: before ? "notification_rule.update" : "notification_rule.create",
      entityType: "NotificationRule",
      entityId: before?.id,
      before: before ?? undefined,
      metadata: { eventType, audience, channels, dryRun, enabled, transactional: event.transactional === true },
      run: (tx) =>
        tx.notificationRule.upsert({
          where: { eventType_audience_audienceRef: { eventType, audience, audienceRef: "" } },
          update: {
            channels,
            templateKey: templateKey || null,
            throttleMinutes: Math.round(throttleMinutes),
            dryRun,
            enabled,
          },
          create: {
            eventType,
            audience,
            audienceRef: "",
            channels,
            templateKey: templateKey || null,
            throttleMinutes: Math.round(throttleMinutes),
            dryRun,
            enabled,
          },
          select: { id: true },
        }),
    });

    revalidatePath(PATH);

    if (channels.length === 0) {
      return {
        ok: true,
        message: `Saved with no channels, so "${event.label}" tells ${audience}s nothing. The grid shows that as a blank rule rather than a dash.`,
      };
    }
    if (!enabled) {
      return { ok: true, message: `Saved and switched off. Nothing is sent for this cell.` };
    }
    if (dryRun) {
      return {
        ok: true,
        message: `Saved in dry run: it writes an outbound row with status "dry-run" and reaches nobody. Read a day of those on the email centre before taking it live.`,
      };
    }
    return {
      ok: true,
      message: `Live. ${audience}s are told about "${event.label}" from the next one onwards.${
        channels.includes("email") && !isTransactional(eventType)
          ? " Email on this rule is subject to the volume ceiling and the kill switch."
          : ""
      }`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Remove a cell's rule entirely, putting it back to "not set".
 *
 * Distinct from disabling it: a disabled rule is a decision somebody recorded
 * and can switch back on, and deleting is how a cell that should never have
 * been configured stops reading as a deliberate "off".
 */
export async function deleteNotificationRuleAction(
  eventType: string,
  audience: string,
): Promise<NotificationRuleResult> {
  try {
    const ctx = await requireCapability(CAPABILITY);
    if (!eventType || !audience) return { ok: false, error: "Which cell?" };

    const before = await prisma.notificationRule.findUnique({
      where: { eventType_audience_audienceRef: { eventType, audience, audienceRef: "" } },
      select: { id: true, channels: true, enabled: true, dryRun: true, templateKey: true },
    });
    if (!before) return { ok: true, message: "That cell has no rule." };

    await mutateAs(ctx, {
      action: "notification_rule.delete",
      entityType: "NotificationRule",
      entityId: before.id,
      before,
      metadata: { eventType, audience },
      run: (tx) => tx.notificationRule.delete({ where: { id: before.id }, select: { id: true } }),
    });

    revalidatePath(PATH);
    return { ok: true, message: "Rule removed. That cell is back to 'not set'." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* The kill switch                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Halt or resume non-transactional email.
 *
 * Both directions take a typed reason, the same bar as Phase 5's money
 * actions: halting is obviously a decision, and resuming is the same decision
 * in reverse, taken while whatever caused the halt may still be true. The audit
 * trail is meant to read as a pair.
 *
 * The write and its audit row share one transaction, so a failed log leaves the
 * switch where it was — never halted-while-reading-as-running, or the reverse.
 * `isPublic: false` is set on create only: this is operational state and must
 * never reach a public settings payload.
 */
export async function setEmailKillSwitchAction(
  on: boolean,
  reason: string,
): Promise<NotificationRuleResult> {
  try {
    const ctx = await requireConfirmed(CAPABILITY, reason ?? "");
    const trimmed = reason.trim();
    const value = { on, reason: trimmed, at: new Date().toISOString() };

    await mutateAs(ctx, {
      action: on ? "notifications.email_kill_switch.on" : "notifications.email_kill_switch.off",
      entityType: "SiteSetting",
      entityId: EMAIL_KILL_SWITCH_KEY,
      reason: trimmed,
      metadata: { on },
      run: (tx) =>
        tx.siteSetting.upsert({
          where: { key: EMAIL_KILL_SWITCH_KEY },
          update: { value },
          create: { key: EMAIL_KILL_SWITCH_KEY, value, isPublic: false },
          select: { id: true },
        }),
    });

    revalidatePath(PATH);
    revalidatePath("/admin/email-log");
    return {
      ok: true,
      message: on
        ? "Non-transactional email is halted. Those sends are recorded as suppressed so you can see what was held. Receipts, password resets and credentials still go out."
        : "Email resumed. Nothing held during the halt is retried — it was recorded, not queued.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
