import type { Metadata } from "next";

import { EmptyInvite, GroupNav, PageTitle } from "@/components/tutor";
import { prisma } from "@/lib/db";
import { entitlementOf } from "@/lib/tutor/subscription";

import { PlanDesk, type PlanView } from "./PlanDesk";
import { isNotMigrated, tutorScope, type TutorScope } from "../_lib/t3-data";
import { loadSubscriptionRow } from "../_lib/subscription-data";

export const metadata: Metadata = { title: "Your plan" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * The tutor's plan page.
 *
 * Reads nothing it does not show and shows nothing it did not read. Three
 * facts reach the client: the entitlement, the month that earned a free one,
 * and how many classes were taught in the months either side of it.
 *
 * ## Why `loadSubscriptionRow` rather than `loadEntitlement`
 *
 * This page needs `earnedForMonth` as well as the entitlement — it is the only
 * way to name the month that earned the free one, and naming it is the whole
 * point of the sentence at the top. `loadEntitlement` is
 * `entitlementOf(await loadSubscriptionRow(scope), new Date())`, so calling
 * both would be two reads of one row for one extra column. One read, then the
 * pure function, with a single `now` for the whole render.
 *
 * ## Dates and counts are resolved here, never in the client
 *
 * Every date arrives at `PlanDesk` already formatted in the tutor's own zone.
 * A client component formatting a date renders one string on the server and a
 * different one in the browser, which is a hydration mismatch — the same class
 * of bug as a random value in `useState`.
 *
 * Counts are `number | null`, and `null` means "could not read it", never
 * zero. "You have taught 0 classes this month" is a specific, discouraging
 * claim, and making it because the teaching table could not be read would be a
 * lie told to the tutor it is most likely to be wrong about.
 */

/** "2026-10" to the first instant of that month, UTC. Null when it is not a month key. */
function monthStart(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return new Date(Date.UTC(Number(match[1]), month - 1, 1));
}

/** UTC throughout, the convention `monthKey` in the contract sets and the grant job uses. */
function startOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function previousMonthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
}

function nextMonthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

/** "October", or "October 2025" when it was not this year. */
function monthName(start: Date, now: Date): string {
  const options: Intl.DateTimeFormatOptions =
    start.getUTCFullYear() === now.getUTCFullYear()
      ? { month: "long", timeZone: "UTC" }
      : { month: "long", year: "numeric", timeZone: "UTC" };
  return new Intl.DateTimeFormat("en-IN", options).format(start);
}

/**
 * "12 January 2027", in the tutor's own zone.
 *
 * The fallback is not defensive clutter: `Intl` throws on an unknown zone, and
 * a throw here would take the page down over a renewal date.
 */
function dayLabel(date: Date | null, timezone: string): string | null {
  if (!date) return null;
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };
  try {
    return new Intl.DateTimeFormat("en-IN", { ...options, timeZone: timezone }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-IN", { ...options, timeZone: "UTC" }).format(date);
  }
}

/**
 * Completed classes in a window, or `null` when the count could not be read.
 *
 * `completed` is the status the rest of the dashboard counts as taught (see
 * `loadDigest`), so the number here matches the number on Today rather than
 * being a second opinion about the same month.
 */
async function countCompleted(scope: TutorScope, from: Date, to: Date): Promise<number | null> {
  try {
    return await prisma.teachingSession.count({
      where: { tutorId: scope.tutorId, status: "completed", scheduledAt: { gte: from, lt: to } },
    });
  } catch (caught) {
    if (!isNotMigrated(caught)) console.error("[tutor-plan] could not count classes:", caught);
    return null;
  }
}

export default async function TutorPlanPage() {
  const scope = await tutorScope();

  if (!scope) {
    return (
      <div className="flex flex-col gap-6 md:gap-8">
        <PageTitle title="Your plan" lede="What you have, what it costs, and the way to never pay for it.">
          <GroupNav group="profile" label="Profile sections" />
        </PageTitle>
        <EmptyInvite title="Your tutor profile is not set up yet">
          A plan belongs to a tutor profile. Everything on the free plan — the timetable, attendance, notes, parent
          reports, earnings and the Studio — is waiting as soon as yours exists.
        </EmptyInvite>
      </div>
    );
  }

  const now = new Date();
  const row = await loadSubscriptionRow(scope);
  const entitlement = entitlementOf(row, now);

  // Which month's teaching earned the free one. Taken from the row rather than
  // assumed to be last month, so a grant still running from an earlier month
  // names the month that actually earned it.
  const grantedStart = (row?.earnedForMonth ? monthStart(row.earnedForMonth) : null) ?? startOfMonth(now);
  const qualifyingStart = previousMonthStart(grantedStart);
  const thisStart = startOfMonth(now);

  const [taughtThisMonth, taughtInQualifyingMonth] = await Promise.all([
    countCompleted(scope, thisStart, nextMonthStart(thisStart)),
    entitlement.source === "earned"
      ? countCompleted(scope, qualifyingStart, nextMonthStart(qualifyingStart))
      : Promise.resolve(null),
  ]);

  const view: PlanView = {
    plan: entitlement.plan,
    source: entitlement.source,
    inGrace: entitlement.inGrace,
    renewsOn: dayLabel(entitlement.renewsOn, scope.timezone),
    endingAt: dayLabel(entitlement.endingAt, scope.timezone),
    taughtInQualifyingMonth,
    qualifyingMonth: monthName(qualifyingStart, now),
    taughtThisMonth,
    thisMonth: monthName(thisStart, now),
  };

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Your plan"
        lede="Everything you teach with is free and stays free. One rule decides it: IBGram never charges you for the part of the product that earns IBGram money."
      >
        <GroupNav group="profile" label="Profile sections" />
      </PageTitle>
      <PlanDesk view={view} />
    </div>
  );
}
