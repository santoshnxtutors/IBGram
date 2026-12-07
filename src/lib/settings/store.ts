import "server-only";

import { cache } from "react";

import { prisma } from "@/lib/db";
import type { BusinessHours } from "@/lib/leads/sla";
import type { CancellationPolicy } from "@/lib/sessions/cancellation";

import {
  SETTINGS_DEFAULTS,
  SETTINGS_KEYS,
  parseGroup,
  type SettingsGroup,
  type SettingsValues,
} from "./types";

/**
 * Reading the settings, from anywhere on the server.
 *
 * `server-only` on purpose: this file holds the Prisma import, so a client
 * component that value-imported it would take every page in its route group to
 * a 500. The schemas and the defaults live in `./types`, which is free of both
 * Prisma and `server-only` — but a client component must not value-import that
 * either, because it reaches `@/lib/money/decimal` and therefore
 * `@prisma/client`, which has no business in a browser bundle. The settings
 * form takes its values as props instead, and the server page is what reads
 * them here.
 *
 * ## Never throws
 *
 * Every read falls back to the shipped default, including when the
 * `SiteSetting` table or a column is missing. That is not politeness: the
 * cancellation policy is read on the path that prices a cancellation, and the
 * business-hours value is read while a lead is being created from the public
 * contact form. Neither may fail because a settings row is absent or
 * unreadable. An environment with no rows behaves exactly as the deploy before
 * this surface existed.
 *
 * `isSchemaGapError` is matched by CODE, never by message text — a message
 * match breaks the day Prisma rewords it, and the failure mode is a 500 on a
 * public form.
 */

/** Prisma P2021 / P2022 and the raw SQLSTATEs they wrap. Code only. */
export function isSchemaGapError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "42P01" || code === "P2022" || code === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isSchemaGapError(cause));
}

export type GroupState<G extends SettingsGroup> = {
  value: SettingsValues[G];
  /** True when a row exists and parsed. False means the default is in force. */
  configured: boolean;
  /**
   * Set when a row EXISTS but could not be read as this group's shape — written
   * by an older build, or by hand. The default is being served in the
   * meantime, and the admin surface says so rather than pretending the stored
   * value is live.
   */
  unreadable: boolean;
  /**
   * The row's `updatedAt` as an ISO string, or null when there is no row.
   *
   * The form posts it back and the save compares it in the Prisma `where`, so
   * two operators with the page open cannot silently overwrite each other.
   */
  version: string | null;
};

type Snapshot = { [G in SettingsGroup]: GroupState<G> } & {
  /** Null unless the table or a column is missing. */
  schemaGap: string | null;
};

const GROUPS = Object.keys(SETTINGS_KEYS) as SettingsGroup[];
const KEY_TO_GROUP = new Map<string, SettingsGroup>(
  GROUPS.map((group) => [SETTINGS_KEYS[group], group]),
);

function allDefaults(schemaGap: string | null): Snapshot {
  const out = { schemaGap } as Snapshot;
  for (const group of GROUPS) {
    (out as Record<string, unknown>)[group] = {
      value: SETTINGS_DEFAULTS[group],
      configured: false,
      unreadable: false,
      version: null,
    };
  }
  return out;
}

/**
 * Every group, in one query, memoised for the request.
 *
 * One query rather than six: the settings page renders all of them, and
 * `react.cache` means a page that also calls `activeCancellationPolicy()`
 * reuses the same read instead of going back to the database.
 */
export const readSettings = cache(async (): Promise<Snapshot> => {
  let rows: Array<{ key: string; value: unknown; updatedAt: Date }>;
  try {
    rows = await prisma.siteSetting.findMany({
      where: { key: { in: GROUPS.map((group) => SETTINGS_KEYS[group]) } },
      select: { key: true, value: true, updatedAt: true },
    });
  } catch (error) {
    if (!isSchemaGapError(error)) throw error;
    return allDefaults(
      "The SiteSetting table is not on this environment yet, so every group below is showing its built-in default. Nothing is broken: that is exactly what the code used before settings were editable.",
    );
  }

  const snapshot = allDefaults(null);
  for (const row of rows) {
    const group = KEY_TO_GROUP.get(row.key);
    if (!group) continue;
    const parsed = parseGroup(group, row.value);
    (snapshot as Record<string, unknown>)[group] = {
      value: parsed.value,
      configured: parsed.ok,
      unreadable: !parsed.ok,
      version: row.updatedAt.toISOString(),
    };
  }
  return snapshot;
});

/** One group's live value. The default when nothing is configured. */
export async function readGroup<G extends SettingsGroup>(group: G): Promise<SettingsValues[G]> {
  const snapshot = await readSettings();
  // Indexing a mapped type with a generic key widens to the union of every
  // group; the mapping itself is what guarantees the pair lines up.
  return snapshot[group].value as unknown as SettingsValues[G];
}

/* -------------------------------------------------------------------------- */
/* The named accessors the rest of the app calls                              */
/* -------------------------------------------------------------------------- */

/**
 * The cancellation policy in force.
 *
 * This is the whole point of the phase. `quoteCancellation` keeps its signature
 * — it still takes a `policy` argument and still falls back to `DEFAULT_POLICY`
 * when given none — and the callers now hand it the configured value instead of
 * the constant. An unconfigured environment hands it a copy of the same
 * constant, so the arithmetic is identical.
 */
export async function activeCancellationPolicy(): Promise<CancellationPolicy> {
  return readGroup("cancellation");
}

/**
 * The hours the lead SLA clock counts against.
 *
 * A lead that arrives at 19:00 on Friday with a 60-minute policy is not late at
 * 20:00, and which hours those are is a business decision, not a constant.
 */
export async function activeBusinessHours(): Promise<BusinessHours> {
  return readGroup("businessHours");
}

/**
 * Is the platform in maintenance, and what should people be told?
 *
 * Deliberately returns the message and the expected-back line too, so a caller
 * cannot show "we are down" without the sentence that says for how long.
 */
export async function maintenanceState(): Promise<{
  on: boolean;
  message: string;
  until: string;
}> {
  const value = await readGroup("maintenance");
  return {
    on: value.on,
    message: value.message.trim() || "IB Gram is briefly down for maintenance. Nothing you have booked is affected.",
    until: value.until.trim(),
  };
}
