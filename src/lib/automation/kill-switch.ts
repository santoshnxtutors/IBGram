/**
 * The global automation kill switch.
 *
 * One row in `SiteSetting`, read at the top of every run. Per-rule rails stop
 * one rule; this is the thing an operator reaches for when they do not yet know
 * which rule is wrong, which is the normal state of affairs at the moment the
 * phone starts ringing. Turning it on must not require finding and disabling
 * seven rules one at a time, and turning it off must put them all back exactly
 * as they were -- so this flag deliberately does not touch `enabled` on any
 * rule.
 */

import { prisma } from "@/lib/db";

import { KILL_SWITCH_KEY } from "./types";

/** The shape this module writes into `SiteSetting.value`. */
type KillSwitchValue = {
  on: boolean;
  reason: string | null;
  at: string;
};

/**
 * Is automation globally halted?
 *
 * Never throws, and an unreachable settings table reads as NOT killed.
 *
 * The instinct is the other way round -- fail closed, a safety switch should
 * default to safe -- and it is wrong here, for a specific reason: a run cannot
 * begin without reading `AutomationRule` from the same database. If
 * `SiteSetting` is unreachable then the rule row is unreachable too, so there
 * is no scenario in which failing open lets an action fire. The choice is not
 * "run or do not run"; it is only "report a halt that nobody ordered, or do
 * not".
 *
 * Reporting one is strictly worse. A thirty-second connection blip becomes a
 * global stop whose cause is a switch the console shows as OFF, and the
 * operator is left debugging a rail instead of the outage. Failing open keeps
 * the halt attributable to the person who asked for it.
 *
 * A row with a value this module did not write reads as not killed as well,
 * for the same reason `parseRule` refuses rather than coerces: the only writer
 * is `setKillSwitch`, so an unrecognised value means somebody edited the row by
 * hand, and guessing their intent from a shape we do not recognise is how a
 * typo in psql halts the business.
 */
export async function automationKilled(): Promise<boolean> {
  try {
    const row = await prisma.siteSetting.findUnique({
      where: { key: KILL_SWITCH_KEY },
      select: { value: true },
    });

    const value = row?.value;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    return (value as Record<string, unknown>).on === true;
  } catch {
    return false;
  }
}

/**
 * Throw the switch.
 *
 * This one DOES throw. It is a deliberate act by a named person at a moment
 * when they need to know whether it worked, and a kill switch that reports
 * success after failing to write is the single worst behaviour in this file --
 * the operator walks away believing automation is stopped. The caller surfaces
 * the error.
 *
 * `reason` is kept on the way off as well as on the way on, so the audit trail
 * reads as a pair: who stopped everything and why, then who decided it was
 * safe to resume.
 */
export async function setKillSwitch(on: boolean, reason: string | null): Promise<void> {
  const value: KillSwitchValue = { on, reason, at: new Date().toISOString() };

  await prisma.siteSetting.upsert({
    where: { key: KILL_SWITCH_KEY },
    update: { value },
    // `isPublic` is set on create only: this is operational state, it must
    // never reach a public settings payload, and leaving it out of `update`
    // means a later schema default cannot quietly expose an existing row.
    create: { key: KILL_SWITCH_KEY, value, isPublic: false },
  });
}
