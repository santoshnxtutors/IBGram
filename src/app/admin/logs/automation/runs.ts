import type { RunStatus } from "@/lib/automation/types";

import type { LogCursor } from "../../_lib/logs-admin";

/**
 * The run log's filter, shared by the page and its export so the file is the
 * question the screen asked. No `server-only` and no database: pure, tested.
 */

export const RUN_STATUSES: RunStatus[] = ["ok", "skipped", "failed", "ceiling", "looped", "killed"];

/**
 * Everything but `skipped` — the default view.
 *
 * Same reasoning as the payments desk defaulting to `paid`: an unfiltered list
 * buries the runs that did something under the ones that evaluated and
 * declined. Every enabled rule is offered every matching event, so `skipped`
 * is the bulk of this table by a wide margin, and scanning past it by eye is
 * how a failed run goes unnoticed. Nothing is hidden — `skipped` has its own
 * chip and `?status=all` still shows the lot.
 */
export const ACTED: RunStatus[] = ["ok", "failed", "ceiling", "looped", "killed"];

export function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === "string" && (RUN_STATUSES as string[]).includes(value);
}

export type RunFilter = {
  /** "acted", "all" or one status. */
  statusKey: string;
  dryKey: "all" | "yes" | "no";
  where: Record<string, unknown>;
};

/** Anything unrecognised falls back to the default view. `before` pages back by startedAt, then id. */
export function runFilter(status: unknown, dry: unknown, before?: LogCursor): RunFilter {
  const statusKey = status === "all" || isRunStatus(status) ? status : "acted";
  const statuses = statusKey === "all" ? null : isRunStatus(statusKey) ? [statusKey] : ACTED;
  const dryKey = dry === "yes" || dry === "no" ? dry : "all";

  return {
    statusKey,
    dryKey,
    where: {
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(dryKey === "all" ? {} : { dryRun: dryKey === "yes" }),
      ...(before
        ? { startedAt: { lte: before.at }, NOT: { startedAt: before.at, id: { gte: before.id } } }
        : {}),
    },
  };
}
