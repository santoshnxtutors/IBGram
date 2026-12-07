"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { SETTINGS_KEYS, groupProblem, parseStrict, type SettingsGroup } from "@/lib/settings/types";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";

/**
 * Changing a setting.
 *
 * `"use server"` means this file may export async functions and types, and
 * nothing else — no schema, no constant. The zod schemas live in
 * `@/lib/settings/types`, the reads in `@/lib/settings/store`, and both are
 * importable from a page without this module coming with them.
 *
 * ## One action, six forms
 *
 * Every group saves through the same path, because every group needs the same
 * three things and there is no second behaviour to justify a second function:
 *
 *   1. **A written reason, always.** Not only for the money groups. "Who moved
 *      the no-show fee to 100%, and why" and "who closed us on Saturdays" are
 *      the same question, and `requireConfirmed` is the only gate that puts the
 *      sentence on the audit row. It also means the money rule cannot be got
 *      wrong by someone adding a group later and forgetting which kind it was.
 *   2. **Validation server-side.** The client form shows the message this
 *      returns; it does not decide what is valid. A settings value that reaches
 *      the database unvalidated is a cancellation fee of 5000%.
 *   3. **A compare-and-swap.** Two operators with the settings page open is the
 *      ordinary case, not the exotic one, and a lost update here silently
 *      restores a fee somebody deliberately changed. The guard is in the Prisma
 *      `where` — `updatedAt` must still be the value the form was rendered
 *      from — never an `if` around the write, which races.
 *
 * ## What enabling maintenance mode cannot do
 *
 * It cannot lock an admin out. `maintenanceState()` is read by the dashboard
 * layout, which is a different route tree from `/admin` — the console is not
 * gated by a path check that could be written wrong, it is simply not inside
 * the thing being gated. The confirmation message below says so, and says how
 * to clear the flag from psql if somebody ever manages it anyway.
 */

export type SettingsResult = { ok: true; message: string } | { ok: false; error: string };

/** Raised inside the transaction so the audit row rolls back with the write. */
class SettingsConflict extends Error {}

/**
 * `notFound()` and `redirect()` throw to steer the framework. Swallowing one
 * into a "Something went wrong" toast turns a 404 into a lie, so they go back
 * out before anything else is considered.
 */
function isFrameworkControlFlow(caught: unknown): boolean {
  const digest = (caught as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

function describe(caught: unknown): string {
  if (caught instanceof SettingsConflict) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before saving. It goes on the audit row."
      : "You do not have access to change settings.";
  }
  if (isMissingTableError(caught)) {
    return "Settings cannot be saved on this environment yet — the SiteSetting table is not there. Until it is, every surface uses its built-in default, which is what the code did before settings were editable.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

const CONFLICT =
  "Somebody else saved this group while your form was open, so nothing was written. Reload the page to see their change before making yours — otherwise you would quietly undo it.";

function isGroup(value: unknown): value is SettingsGroup {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SETTINGS_KEYS, value);
}

/**
 * Save one group.
 *
 * `expectedVersion` is the `updatedAt` the form was rendered from, as an ISO
 * string, or null when there was no row. It is the compare-and-swap: a stale
 * form writes nothing and is told why, rather than overwriting.
 */
export async function saveSettingsAction(input: {
  group: unknown;
  value: unknown;
  reason: unknown;
  expectedVersion?: unknown;
}): Promise<SettingsResult> {
  try {
    if (!isGroup(input.group)) return { ok: false, error: "That is not a settings group." };
    const group = input.group;
    const key = SETTINGS_KEYS[group];

    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    const ctx = await requireConfirmed("settings.manage", reason);

    const problem = groupProblem(group, input.value);
    if (problem) return { ok: false, error: problem };

    const value = parseStrict(group, input.value);
    if (value === null) return { ok: false, error: "That value is not valid." };

    const expected =
      typeof input.expectedVersion === "string" && input.expectedVersion.trim()
        ? new Date(input.expectedVersion)
        : null;
    if (expected && Number.isNaN(expected.getTime())) {
      return { ok: false, error: CONFLICT };
    }

    const before = await readStored(key);

    await mutateAs(ctx, {
      action: `settings.${group}.save`,
      entityType: "SiteSetting",
      entityId: key,
      reason,
      before,
      after: value,
      metadata: { group },
      run: async (tx) => {
        if (expected === null) {
          // No row yet. The guard is the unique index on `key`, not a
          // "does it exist?" read before the insert — that read is the racy
          // shape, and the database already answers the question atomically.
          // P2002 means somebody created the row while this form was open.
          try {
            return await tx.siteSetting.create({
              data: { key, value: value as never, isPublic: false },
              select: { id: true },
            });
          } catch (error) {
            if ((error as { code?: string })?.code === "P2002") {
              throw new SettingsConflict(CONFLICT);
            }
            throw error;
          }
        }

        // The guard lives in the `where`, so the check and the write are one
        // statement and cannot interleave with another save.
        const { count } = await tx.siteSetting.updateMany({
          where: { key, updatedAt: expected },
          data: { value: value as never },
        });
        if (count === 0) throw new SettingsConflict(CONFLICT);
        return { id: key };
      },
    });

    revalidatePath("/admin/settings");
    // The only other surface that renders one of these values directly.
    if (group === "businessHours") revalidatePath("/admin/system/routing");

    return { ok: true, message: savedMessage(group, value) };
  } catch (caught) {
    if (isFrameworkControlFlow(caught)) throw caught;
    return { ok: false, error: describe(caught) };
  }
}

/** The stored value before the change, for the audit diff. Null when absent. */
async function readStored(key: string): Promise<unknown> {
  try {
    const row = await prisma.siteSetting.findUnique({ where: { key }, select: { value: true } });
    return row?.value ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

/**
 * What the operator is told afterwards.
 *
 * Specific per group rather than one "Saved": the useful half of the sentence
 * is what the change now affects, and for maintenance mode it is the way back
 * in. A confirmation that says only "Saved" leaves somebody to find out.
 */
function savedMessage(group: SettingsGroup, value: unknown): string {
  if (group === "cancellation") {
    const policy = value as { freeHours: number; lateFeePercent: number; noShowFeePercent: number };
    return `Saved. Cancellations quoted from now on use a ${policy.freeHours}-hour free window, ${policy.lateFeePercent}% inside it and ${policy.noShowFeePercent}% for a no-show. Fees already charged are unchanged — this prices future cancellations, it does not re-price past ones.`;
  }
  if (group === "businessHours") {
    return "Saved. New leads get their SLA deadline counted against these hours. Deadlines already stamped on existing leads are not recomputed — a breach that already fired cannot be unfired.";
  }
  if (group === "maintenance") {
    const on = (value as { on: boolean }).on;
    return on
      ? "Maintenance mode is ON. Signed-in families and tutors see the notice instead of their dashboard; the public pages and /admin are untouched, so you can turn it off again from this page. If you are ever locked out entirely, the flag is one row: UPDATE ibgram_app.\"SiteSetting\" SET value = '{\"on\":false,\"message\":\"\",\"until\":\"\"}' WHERE key = 'settings.maintenance';"
      : "Maintenance mode is OFF. Dashboards are back exactly as they were — nothing was queued or dropped while it was on.";
  }
  if (group === "retention") {
    return "Saved. This records the policy; it does not delete anything. No scheduled job reads these numbers yet, so treat them as the commitment, not the mechanism.";
  }
  if (group === "seo") {
    return "Saved. Pages rendered per request pick this up immediately; the statically generated marketing pages carry their build-time values until the next deploy.";
  }
  return "Saved.";
}
