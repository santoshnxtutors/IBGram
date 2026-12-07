"use server";

/**
 * How the tutor's own public page is doing in Google search.
 *
 * ## Why this does not call `loadPerformance`
 *
 * The admin board's loader reads the whole property — two 10,000-row fetches —
 * and keeps the top 200 pages by impressions. That is wrong here twice over:
 * a tutor must never be handed another tutor's row, and almost no single
 * profile is in the site's top 200, so filtering its result would report "no
 * searches" for nearly every tutor. So this asks Search Console for ONE page,
 * through the same `searchAnalytics` that loader calls, with the same
 * credential.
 *
 * ## Scoped twice
 *
 * The request filter keeps other pages from being fetched at all. The row
 * filter before summing is the actual guarantee: it still holds if the request
 * filter is ever dropped or mistyped, which would otherwise make the "total"
 * the whole site's.
 *
 * ## The page comes from the session
 *
 * Nothing is taken from the client. The slug is read off the signed-in tutor's
 * own row, so there is no argument to change to read somebody else's page.
 */

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { searchAnalytics } from "@/lib/gsc/client";
import { DEFAULT_RANGE_DAYS, describeRange, recentWindow } from "@/lib/gsc/ranges";
import { aggregate } from "@/lib/gsc/scoring";
import { absoluteUrl } from "@/lib/seo/slug-utils";

export async function loadMyPageTraffic(): Promise<
  | { state: "ok"; rangeLabel: string; impressions: number; clicks: number; position: number }
  | { state: "none"; rangeLabel: string }
  | { state: "unavailable" }
> {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return { state: "unavailable" };

  const tutor = await prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: { slug: true },
  });
  if (!tutor) return { state: "unavailable" };

  // The canonical the profile declares and the sitemap lists — the URL Search
  // Console files the page's impressions under.
  const page = absoluteUrl(`/tutor-profile/${tutor.slug}/`);
  const range = recentWindow(DEFAULT_RANGE_DAYS);
  const result = await searchAnalytics(
    {
      ...range,
      dimensions: ["page"],
      dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "equals", expression: page }] }],
    },
    // One page is one row. The small ceiling stops a dropped filter from
    // paging the whole property in before the row filter throws it away.
    { maxRows: 10 },
  );
  // Not a zero: "Google could not be asked" and "Google never showed the page"
  // are different facts, and only the second one is about the tutor.
  if (!result.ok) return { state: "unavailable" };

  const rangeLabel = describeRange(range);
  const totals = aggregate(result.data.filter((row) => row.keys[0] === page));
  // No impressions means no position at all; a 0 would read as the top spot.
  if (totals.impressions === 0) return { state: "none", rangeLabel };

  return {
    state: "ok",
    rangeLabel,
    impressions: totals.impressions,
    clicks: totals.clicks,
    position: totals.position,
  };
}
