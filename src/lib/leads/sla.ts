/**
 * When a lead becomes late, and who hears about it.
 *
 * Pure, like the router: this computes deadlines and breaches, it does not
 * write. The caller stamps `slaDueAt` at assignment and `slaBreachedAt` once,
 * from a sweep — deliberately stored rather than derived on read, because a
 * breach recomputed every time a page opens is a breach that silently changes
 * when a policy is edited, and the escalation that already fired cannot be
 * unfired.
 *
 * Business hours are the part that is easy to get wrong. A lead arriving at
 * 19:00 on Friday with a 60-minute policy is NOT breached at 20:00 — nobody was
 * meant to be working. Counting wall-clock minutes through a weekend produces a
 * console full of red that operators learn to ignore, which is worse than
 * having no SLA at all.
 */

export type BusinessHours = {
  /** Local hour work starts, 0–23. */
  startHour: number;
  /** Local hour work ends, 0–23, exclusive. */
  endHour: number;
  /** Days that count, 0 = Sunday … 6 = Saturday. */
  workingDays: readonly number[];
};

/**
 * IST, Monday–Saturday, 09:00–19:00.
 *
 * Saturday included because this is a tutoring business: parents enquire at the
 * weekend and an enquiry sitting untouched until Monday is a lost enquiry.
 */
export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  startHour: 9,
  endHour: 19,
  workingDays: [1, 2, 3, 4, 5, 6],
};

export type SlaPolicyInput = {
  id: string;
  stage: string;
  minutes: number;
  businessHoursOnly: boolean;
  escalateToId: string | null;
  enabled: boolean;
};

const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;

function isWorkingDay(date: Date, hours: BusinessHours): boolean {
  return hours.workingDays.includes(date.getDay());
}

/** Minutes from midnight, local time. */
function minutesIntoDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
}

function atMinutes(day: Date, minutes: number): Date {
  const out = new Date(day);
  out.setHours(0, 0, 0, 0);
  return new Date(out.getTime() + minutes * MINUTE);
}

/**
 * Advance `from` by `minutes` of business time.
 *
 * Walks day by day rather than minute by minute: a 40-hour policy over a
 * Christmas break would otherwise be a million-iteration loop. The guard is a
 * year of days, which is far past any real policy and still terminates if
 * `workingDays` is ever empty.
 */
export function addBusinessMinutes(from: Date, minutes: number, hours: BusinessHours): Date {
  if (minutes <= 0) return new Date(from);
  if (hours.workingDays.length === 0) {
    // No working days declared means the clock can never advance. Returning
    // the start is the honest answer; inventing a deadline would be worse.
    return new Date(from);
  }

  const openAt = hours.startHour * 60;
  const closeAt = hours.endHour * 60;
  const dayCapacity = Math.max(0, closeAt - openAt);
  if (dayCapacity === 0) return new Date(from);

  let remaining = minutes;
  let cursor = new Date(from);

  for (let guard = 0; guard < 366 && remaining > 0; guard += 1) {
    if (!isWorkingDay(cursor, hours)) {
      cursor = atMinutes(new Date(cursor.getTime() + DAY_MINUTES * MINUTE), openAt);
      continue;
    }

    const position = minutesIntoDay(cursor);
    // Arrived before opening: the clock starts at open, not on arrival.
    if (position < openAt) {
      cursor = atMinutes(cursor, openAt);
      continue;
    }
    // Arrived after closing: roll to the next day and let the loop re-check
    // whether that day is a working one.
    if (position >= closeAt) {
      cursor = atMinutes(new Date(cursor.getTime() + DAY_MINUTES * MINUTE), openAt);
      continue;
    }

    const leftToday = closeAt - position;
    if (remaining <= leftToday) return new Date(cursor.getTime() + remaining * MINUTE);

    remaining -= leftToday;
    cursor = atMinutes(new Date(cursor.getTime() + DAY_MINUTES * MINUTE), openAt);
  }

  return cursor;
}

/**
 * The deadline for a lead that entered `stage` at `from`.
 *
 * Returns null when no enabled policy covers the stage — no policy means no
 * deadline, which the console renders as "no clock" rather than as "on time".
 */
export function dueAt(
  policy: SlaPolicyInput | null | undefined,
  from: Date,
  hours: BusinessHours = DEFAULT_BUSINESS_HOURS,
): Date | null {
  if (!policy || !policy.enabled) return null;
  if (policy.minutes <= 0) return null;
  return policy.businessHoursOnly
    ? addBusinessMinutes(from, policy.minutes, hours)
    : new Date(from.getTime() + policy.minutes * MINUTE);
}

export type SlaState = "none" | "stopped" | "ok" | "due-soon" | "breached";

export type SlaView = {
  state: SlaState;
  /** Negative once past the deadline. Null when there is no clock. */
  minutesRemaining: number | null;
  dueAt: Date | null;
};

/** Inside this many minutes of the deadline, the row warns before it breaks. */
export const DUE_SOON_MINUTES = 15;

/**
 * How a lead's clock reads right now.
 *
 * `firstResponseAt` stops the clock permanently: an SLA measures time to first
 * response, so a lead answered inside the window must not turn red later just
 * because nobody closed it.
 */
export function slaView(
  lead: {
    slaDueAt: Date | null;
    firstResponseAt: Date | null;
    slaBreachedAt: Date | null;
    closedAt?: Date | null;
  },
  now: Date,
): SlaView {
  if (lead.firstResponseAt || lead.closedAt) {
    return { state: "stopped", minutesRemaining: null, dueAt: lead.slaDueAt };
  }
  // An already-stamped breach stays breached even if the policy later changes.
  if (lead.slaBreachedAt) {
    return { state: "breached", minutesRemaining: null, dueAt: lead.slaDueAt };
  }
  if (!lead.slaDueAt) return { state: "none", minutesRemaining: null, dueAt: null };

  const remaining = (lead.slaDueAt.getTime() - now.getTime()) / MINUTE;
  if (remaining <= 0) return { state: "breached", minutesRemaining: remaining, dueAt: lead.slaDueAt };
  if (remaining <= DUE_SOON_MINUTES) {
    return { state: "due-soon", minutesRemaining: remaining, dueAt: lead.slaDueAt };
  }
  return { state: "ok", minutesRemaining: remaining, dueAt: lead.slaDueAt };
}

/** The ledger spine tone for a clock. Orange on breach, per the spec. */
export function slaSpine(state: SlaState): "idle" | "active" | "attention" | "danger" | "done" {
  if (state === "breached") return "danger";
  if (state === "due-soon") return "attention";
  if (state === "stopped") return "done";
  return "idle";
}

/**
 * Who an unanswered lead escalates to.
 *
 * The policy's named target first, then the owner's team lead. Returns null
 * when neither exists, which the caller must treat as "notify every lead" —
 * silently dropping an escalation is how a breach goes unnoticed.
 */
export function escalationTarget(
  policy: SlaPolicyInput | null | undefined,
  context: { ownerTeamLeadId?: string | null } = {},
): string | null {
  if (policy?.escalateToId) return policy.escalateToId;
  return context.ownerTeamLeadId ?? null;
}

/**
 * Leads whose deadline has passed and which have not been stamped yet.
 *
 * Separate from `slaView` because the sweep must be idempotent: running it
 * twice must not escalate twice, and that is decided by `slaBreachedAt` being
 * absent rather than by the clock reading red.
 */
export function newlyBreached<T extends {
  slaDueAt: Date | null;
  firstResponseAt: Date | null;
  slaBreachedAt: Date | null;
  closedAt?: Date | null;
}>(leads: readonly T[], now: Date): T[] {
  return leads.filter((lead) => {
    if (lead.slaBreachedAt) return false;
    if (lead.firstResponseAt || lead.closedAt) return false;
    if (!lead.slaDueAt) return false;
    return lead.slaDueAt.getTime() <= now.getTime();
  });
}
