import "server-only";

import { prisma } from "@/lib/db";
import type { StaffContext } from "./access";
import { isMissingTableError } from "./access";
import { DEFAULT_DENSITY, isSavedViewDensity, sanitiseClauses, sanitiseColumns, viewHref } from "./saved-views";
import { serialiseFilters } from "../_ui/ledger-filters";
import { countMatching, isQueryableSurface } from "./surface-query";
import { getSurface } from "./surfaces";

export type PinnedRailView = { id: string; label: string; href: string; count: number | null };

const MAX_PINNED = 8;

/**
 * The signed-in person's pinned views (their own and shared ones), with live
 * counts, for the rail's "Pinned" group. Only surfaces they may open. Never
 * throws: the rail must render if this table or a count fails.
 */
export async function pinnedRailViews(ctx: StaffContext): Promise<PinnedRailView[]> {
  // The cutover owner has no StaffMember row, so nothing can be pinned.
  if (ctx.staffId.startsWith("env:")) return [];
  const held = ctx.capabilities as ReadonlySet<string>;
  try {
    const rows = await prisma.savedView.findMany({
      where: { pinned: true, OR: [{ staffId: ctx.staffId }, { shared: true }] },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      take: MAX_PINNED * 2,
      select: { id: true, surface: true, name: true, filters: true, columns: true, sort: true, density: true },
    });
    const visible = rows
      .filter((row) => {
        const surface = getSurface(row.surface);
        return surface !== null && held.has(surface.viewCapability);
      })
      .slice(0, MAX_PINNED);

    return await Promise.all(
      visible.map(async (row) => {
        const filters = sanitiseClauses(row.filters);
        // A list countMatching cannot query answers 0; no badge beats a false "0".
        const count = isQueryableSurface(row.surface)
          ? await countMatching(row.surface, serialiseFilters(filters), ctx).catch(() => null)
          : null;
        return {
          id: row.id,
          label: row.name,
          href: viewHref(`/admin/${row.surface}`, {
            id: row.id,
            filters,
            columns: sanitiseColumns(row.columns),
            sort: row.sort,
            density: isSavedViewDensity(row.density) ? row.density : DEFAULT_DENSITY,
          }),
          count,
        };
      }),
    );
  } catch (error) {
    if (isMissingTableError(error)) return [];
    console.error("[admin] pinned views failed", error);
    return [];
  }
}
