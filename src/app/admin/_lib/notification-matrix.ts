/**
 * The §5.3 coverage matrix, as a grid the page can draw.
 *
 * Pure: it reads `EVENTS` from the notification contract and the rules as plain
 * rows, and says what belongs in each cell. No Prisma, so the layout decisions
 * — which cells exist at all, which are empty, what a cell says — are testable
 * without a database.
 *
 * The load-bearing rule is `applicable`. `EventDefinition.audiences` says which
 * audiences an event even has, and a cell for one it does not have must render
 * as a dash. An editable cell for "notify parents that a payout failed" is an
 * invitation to configure a notification that can never be delivered, and the
 * operator would have no way to tell that from one that simply is not set up
 * yet.
 */

import {
  EVENTS,
  eventGroups,
  isChannel,
  type Channel,
  type EventDefinition,
} from "@/lib/notifications/types";

/**
 * The grid's columns.
 *
 * Four of the six audiences. "role" and "user" are meaningless as a column
 * because both need an `audienceRef` — a staff level or one person's id — so a
 * single cell cannot stand for them. Rules for those exist in the table and are
 * listed under the grid instead of being drawn as a column that silently means
 * "the first one of these".
 */
export const GRID_AUDIENCES = ["student", "tutor", "parent", "staff"] as const;
export type GridAudience = (typeof GRID_AUDIENCES)[number];

export function isGridAudience(value: unknown): value is GridAudience {
  return typeof value === "string" && (GRID_AUDIENCES as readonly string[]).includes(value);
}

/** A `NotificationRule` row, with only the columns the grid uses. */
export type MatrixRule = {
  id: string;
  eventType: string;
  audience: string;
  audienceRef: string;
  channels: string[];
  templateKey: string | null;
  throttleMinutes: number;
  dryRun: boolean;
  enabled: boolean;
};

export type MatrixCell = {
  event: EventDefinition;
  audience: GridAudience;
  /** False means this event has no such audience: render a dash, not a cell. */
  applicable: boolean;
  rule: MatrixRule | null;
};

/** The events, in the contract's group order. Drives the grid's row bands. */
export function matrixGroups(): Array<{ group: string; events: EventDefinition[] }> {
  return eventGroups().map((group) => ({
    group,
    events: EVENTS.filter((event) => event.group === group),
  }));
}

/**
 * The rules, keyed for cell lookup.
 *
 * Only whole-audience rules (`audienceRef === ""`) land in the index. A rule
 * narrowed to a staff level or one person is not what a column cell edits, and
 * folding it in would show its channels as though they applied to everybody in
 * that audience.
 */
export function ruleIndex(rules: readonly MatrixRule[]): Map<string, MatrixRule> {
  const index = new Map<string, MatrixRule>();
  for (const rule of rules) {
    if (rule.audienceRef !== "") continue;
    index.set(cellKey(rule.eventType, rule.audience), rule);
  }
  return index;
}

export function cellKey(eventType: string, audience: string): string {
  return `${eventType}|${audience}`;
}

export function cellFor(
  event: EventDefinition,
  audience: GridAudience,
  index: Map<string, MatrixRule>,
): MatrixCell {
  const applicable = (event.audiences as readonly string[]).includes(audience);
  return {
    event,
    audience,
    applicable,
    // A rule may exist for a cell the catalogue no longer considers
    // applicable — the event's audiences were narrowed after somebody
    // configured it. It is still returned, so the grid can show it and let
    // them delete it, rather than hiding a rule that is still being evaluated.
    rule: index.get(cellKey(event.type, audience)) ?? null,
  };
}

/** Channels off a `String[]` column, dropping anything the contract rejects. */
export function parseChannels(value: unknown): Channel[] {
  if (!Array.isArray(value)) return [];
  const out: Channel[] = [];
  for (const entry of value) {
    if (!isChannel(entry)) continue;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/**
 * What a cell says, in as few characters as a grid cell has room for.
 *
 * Six states, and every one of them means something different:
 *   —            this event has no such audience
 *   not set      no rule: nobody is told
 *   off          a rule exists and is disabled
 *   dry run      enabled, writing log rows, reaching nobody
 *   In-app +…    live, and these are the channels
 *   can't fire   configured, but nothing in the codebase raises this event
 *
 * The last one is the important addition. Most events in the catalogue have no
 * emitter: nothing calls `dispatchEvent` for them. Without this state an
 * operator configures "Payment failed → Student → Email", switches it live,
 * sees a cell reading "Email", and it fires for nobody — ever. No error, no
 * run log, nothing to notice. They find out when a customer says they were
 * never told.
 *
 * It is deliberately checked BEFORE the channel label, so a rule that cannot
 * fire never gets to describe itself as though it can. `notifications/types.ts`
 * carries the flag and `wiring.test.ts` keeps it honest against the source.
 */
export function describeCell(cell: MatrixCell, wired?: boolean): string {
  if (!cell.applicable && !cell.rule) return "—";
  const rule = cell.rule;
  if (!rule) return "not set";
  if (!rule.enabled) return "off";
  if (wired === false) return "can't fire";
  const channels = parseChannels(rule.channels);
  if (channels.length === 0) return "no channels";
  const label = channels.map((channel) => SHORT_CHANNEL[channel]).join(" + ");
  return rule.dryRun ? `${label} (dry run)` : label;
}

/**
 * The warning a cell carries, or null.
 *
 * Separate from `describeCell` because the grid has room for a short label and
 * a tooltip, and the reason a rule cannot fire does not fit in a cell.
 */
export function cellWarning(event: { label: string; wired?: boolean }, cell: MatrixCell): string | null {
  if (!cell.rule || !cell.rule.enabled) return null;
  if (event.wired) return null;
  return (
    `Nothing in the application raises "${event.label}" yet, so this rule will never fire. ` +
    `It is saved and will start working the day an emitter is added — but until then it ` +
    `notifies nobody.`
  );
}

const SHORT_CHANNEL: Record<Channel, string> = {
  inapp: "In-app",
  email: "Email",
  digest: "Digest",
};

/** The counts for the page's metric rail. */
export function matrixSummary(rules: readonly MatrixRule[]): {
  configured: number;
  live: number;
  dryRun: number;
  emailing: number;
  inapplicable: number;
} {
  const byType = new Map(EVENTS.map((event) => [event.type, event]));
  let live = 0;
  let dryRun = 0;
  let emailing = 0;
  let inapplicable = 0;

  for (const rule of rules) {
    const channels = parseChannels(rule.channels);
    if (rule.enabled && channels.length > 0) {
      if (rule.dryRun) dryRun += 1;
      else live += 1;
      if (channels.includes("email")) emailing += 1;
    }
    const event = byType.get(rule.eventType);
    // A rule nothing can ever deliver: an unknown event type, or an audience
    // the event does not have. It is counted and listed rather than ignored,
    // because it is invisible from every other page.
    if (!event) inapplicable += 1;
    else if (rule.audienceRef === "" && !(event.audiences as readonly string[]).includes(rule.audience)) {
      inapplicable += 1;
    }
  }

  return { configured: rules.length, live, dryRun, emailing, inapplicable };
}

/** Why this cell cannot be saved, or null. */
export function rulePatchProblem(input: {
  eventType: string;
  audience: string;
  channels: readonly string[];
  throttleMinutes: number;
  templateKey: string;
}): string | null {
  const event = EVENTS.find((candidate) => candidate.type === input.eventType);
  if (!event) {
    return "That event is not in the catalogue, so no rule can watch it. Pick one from the grid.";
  }
  if (!isGridAudience(input.audience)) {
    return "That audience is not one of the grid's four columns.";
  }
  if (!(event.audiences as readonly string[]).includes(input.audience)) {
    return `"${event.label}" has no ${input.audience} audience, so a rule for it could never be delivered.`;
  }
  if (input.channels.some((channel) => !isChannel(channel))) {
    return "Channels are any of in-app, email and weekly digest.";
  }
  /**
   * A digest-only rule is refused, because the digest does not carry events.
   *
   * The weekly digest exists (src/lib/notifications/digest.ts, run from the
   * automation tick) but it summarises a PERSON'S WEEK — classes, earnings,
   * what still needs them. It is not a queue that individual events are added
   * to. `dispatchEvent` counts a digest recipient for a rule and then
   * `continue`s: no `Notification` row, no `OutboundMessage` row, nothing the
   * Monday email ever reads. So on a rule, "digest" alone notifies nobody about
   * this event.
   *
   * That makes it the worst option on the form — and it is the one the editor
   * preselects for a staff audience. Paired with in-app or email the rule still
   * delivers through those; alone it is a switch wired to nothing.
   */
  if (input.channels.length > 0 && input.channels.every((channel) => channel === "digest")) {
    return (
      "The weekly digest summarises a person's week and does not carry individual events, " +
      "so a digest-only rule would notify nobody. Add in-app or email as well."
    );
  }
  if (!Number.isInteger(input.throttleMinutes) || input.throttleMinutes < 0 || input.throttleMinutes > 10_080) {
    return "A throttle is a whole number of minutes between 0 and 10080 (one week).";
  }
  if (input.templateKey && !/^[a-z][a-z0-9._-]{1,59}$/.test(input.templateKey)) {
    return "A template key is lower-case and dotted, like payment.receipt. Leave it empty to use the built-in.";
  }
  return null;
}
