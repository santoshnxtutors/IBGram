/**
 * How deep a chain of automation runs is, and when to stop it.
 *
 * A rule whose action re-triggers it is the failure mode that turns a
 * misconfigured rule into an outage: "payment failed -> create a job" plus
 * "job created -> set a field on the payment" is a pair of individually
 * sensible rules that will run until something gives. The ceiling catches it
 * eventually, an hour and a hundred runs later; this catches it on the fourth.
 */

import { prisma } from "@/lib/db";

import { MAX_HOPS } from "./types";

/**
 * How many parent rows one depth check may read.
 *
 * `parentRunId` is a plain nullable column with no constraint stopping a cycle,
 * so corrupt data -- a row edited in psql, a self-referencing id written by a
 * half-finished migration -- can make the chain circular. Walking it then never
 * reaches a null, and the walk becomes an infinite sequence of single-row
 * reads that holds a connection open until the pool starves. The cap makes
 * termination a property of the loop rather than a property of the data.
 *
 * Ten rather than `MAX_HOPS`, so the number stays diagnostic: a chain that
 * really is eight deep reports eight and gets stopped for being over the limit,
 * instead of being indistinguishable from a cycle.
 */
const WALK_LIMIT = 10;

/**
 * Has this run gone too far?
 *
 * `>=` because `hop` is the depth this run would execute AT, not the depth it
 * came from: hop 3 is the third re-trigger, which is the one the spec stops.
 *
 * The finite check is not defensive padding. `hop` arrives from a `RunContext`
 * that other modules build, and `NaN >= 3` is `false`, so a hop that failed to
 * parse would read as "plenty of room left" -- the one answer a loop guard must
 * never give by accident.
 */
export function exceedsHopLimit(hop: number): boolean {
  return !Number.isFinite(hop) || hop >= MAX_HOPS;
}

/**
 * The hop number a child of `parentRunId` should execute at.
 *
 * Counted by walking the chain rather than by reading the parent's stored
 * `hop` and adding one. The stored value is only ever as good as the code that
 * wrote it, and a single row written with hop 0 by an older build, a replay, or
 * a hand-made run resets the depth of everything beneath it -- which is exactly
 * the case loop detection exists for. The chain itself cannot lie.
 *
 * A parent id that resolves to nothing still counts as a hop. The caller named
 * a parent, so this is at least a re-trigger; treating a deleted ancestor as
 * "no chain" would hand a looping rule a fresh budget every time its oldest
 * run was pruned.
 *
 * ponytail: one read per ancestor, so at most ten for a chain the guard will
 * refuse anyway. Replace with a recursive CTE if runs ever chain legitimately
 * deeper than that.
 */
export async function nextHop(parentRunId: string | null): Promise<number> {
  let cursor = parentRunId;
  let depth = 0;

  while (cursor && depth < WALK_LIMIT) {
    depth += 1;
    const parent = await prisma.automationRun.findUnique({
      where: { id: cursor },
      select: { parentRunId: true },
    });
    cursor = parent?.parentRunId ?? null;
  }

  return depth;
}
