import { multiply, round, toMoney, type Money } from "@/lib/money/decimal";
import type { NotificationDraft } from "@/lib/notify/notification";

/**
 * What is left on a package, and when somebody should be told.
 *
 * Pure on purpose, for the same reason `src/lib/money` is: these three
 * questions — how many sessions remain, is that low, has it expired — decide
 * whether a student can book, whether a tutor gets paid and whether a parent
 * is asked for money again. A rule that needs a database to exercise is a rule
 * nobody exercises, and the first person to notice a wrong one is a parent who
 * was billed for sessions they had already bought.
 *
 * `sessionsUsed` is only ever INCREMENTED, by a write guarded on
 * `sessionsUsed < sessionsTotal` in its `where`. Nothing here enforces that —
 * it cannot, it is pure — but everything here assumes it, which is why
 * `remainingSessions` still clamps: a historic row written before the guard
 * existed must read as "nothing left", not as a negative balance that a
 * booking screen would happily subtract from.
 */

/** The statuses a package may hold. Mirrors the comment on the schema column. */
export const PACKAGE_STATUSES = [
  "active",
  "exhausted",
  "expired",
  "cancelled",
  "transferred",
] as const;

export type PackageStatus = (typeof PACKAGE_STATUSES)[number];

/**
 * The spec's number: "low-balance alert at 2 sessions".
 *
 * A constant rather than a `2` at three call sites, because the screen badge,
 * the metric count and the notification must agree. They disagreed once in
 * this console for a different threshold, and the result was a banner that
 * appeared for rows the list did not highlight.
 */
export const LOW_BALANCE_SESSIONS = 2;

/** The least a package row has to carry for the questions below to be asked. */
export type PackageBalance = {
  sessionsTotal: number;
  sessionsUsed: number;
};

/**
 * Sessions still owed to the student.
 *
 * Clamped at zero. An over-consumed row is a bug upstream, and reporting it as
 * `-1` would let a caller "add" the deficit back — turning one bad write into
 * a balance that silently repairs itself and hides the original fault.
 */
export function remainingSessions(pkg: PackageBalance): number {
  const left = pkg.sessionsTotal - pkg.sessionsUsed;
  return left > 0 ? left : 0;
}

/** Nothing left to teach. */
export function isExhausted(pkg: PackageBalance): boolean {
  return remainingSessions(pkg) === 0;
}

/**
 * Worth warning about: some sessions left, but not many.
 *
 * Zero is deliberately NOT low — it is exhausted, which is a different message
 * ("buy more" versus "you are nearly out") and a different row state. Folding
 * the two would mean a parent whose package ran out last month keeps getting
 * told they have a couple of sessions left.
 */
export function isLowBalance(pkg: PackageBalance & { status?: string }): boolean {
  if (pkg.status !== undefined && pkg.status !== "active") return false;
  const left = remainingSessions(pkg);
  return left > 0 && left <= LOW_BALANCE_SESSIONS;
}

/**
 * The status a package holds after one more session is delivered.
 *
 * Computed here and written in the SAME update as the increment. Left to a
 * second write, a package sits at 10-of-10 and still `active`, which every
 * booking screen reads as bookable — the tutor teaches an eleventh session
 * that nobody has paid for.
 */
export function statusAfterDelivery(pkg: PackageBalance): PackageStatus {
  return pkg.sessionsUsed + 1 >= pkg.sessionsTotal ? "exhausted" : "active";
}

/** Past its expiry date. A package with no expiry never expires. */
export function isExpired(pkg: { expiresAt: Date | null }, now: Date): boolean {
  return pkg.expiresAt !== null && pkg.expiresAt.getTime() < now.getTime();
}

/**
 * The sweep's selection, as a Prisma `where`.
 *
 * Exported as data so the test can assert the shape, and so the two conditions
 * that make the sweep safe are visible in one place:
 *
 *   - `status: "active"` is the IDEMPOTENCE guard. It lives in the `where`, not
 *     in an `if` around the call, so running the sweep twice in the same second
 *     expires each package once: the second run matches nothing because the
 *     first already moved the rows out of `active`.
 *   - `expiresAt: { not: null }` keeps open-ended packages alive. Without it,
 *     `lt: now` on a null column is not a match in Postgres either — but the
 *     explicit condition states the intent, and a future `OR` added next to it
 *     cannot accidentally sweep every package that never had a date.
 */
export function expiredPackageWhere(now: Date) {
  return { status: "active", expiresAt: { not: null, lt: now } } as const;
}

/**
 * What a package is worth: rate times sessions, as a Decimal.
 *
 * Through `multiply`, never `rate * sessions`. The session count is an integer
 * so the float product would usually be exact — "usually" is the problem: at a
 * rate of 1,250.10 for 3 sessions, IEEE-754 gives 3750.2999999999997, which
 * stores as a Decimal one paisa light and leaves the package sale group
 * unbalanced against the invoice that quotes it.
 */
export function packageValue(ratePerSession: Money | number | string, sessions: number): Money {
  if (!Number.isInteger(sessions) || sessions < 0) {
    throw new RangeError(`A package has a whole, non-negative number of sessions, not ${sessions}.`);
  }
  return round(multiply(toMoney(ratePerSession), sessions));
}

/**
 * The low-balance alert, as it lands in somebody's inbox.
 *
 * `kind` + `subjectId` is the notification's natural key (see
 * `notify/notification.ts`), so this raises ONCE per package however many
 * times the packages screen is opened or the sweep runs. That is the right
 * trade: a nag that fires on every page view is a nag people filter out, and
 * the row stays flagged on screen regardless.
 *
 * `normal`, not `urgent`: urgent is reserved for notices allowed to break a
 * digest, and "two sessions left" is something to act on this week.
 */
export function lowBalanceNotification(pkg: {
  id: string;
  sessionsTotal: number;
  sessionsUsed: number;
  studentName?: string | null;
  subject?: string | null;
}): NotificationDraft {
  const left = remainingSessions(pkg);
  const who = pkg.studentName?.trim() || "A student";
  const what = pkg.subject?.trim() ? ` ${pkg.subject.trim()}` : "";
  return {
    kind: "package.low_balance",
    title: `${who} has ${left} session${left === 1 ? "" : "s"} left`,
    body: `The${what} package is down to ${left} of ${pkg.sessionsTotal} sessions. Ask about a top-up before it runs out, so teaching does not stop mid-term.`,
    href: `/admin/packages?focus=${pkg.id}`,
    priority: "normal",
    subjectType: "TuitionPackage",
    subjectId: pkg.id,
  };
}
