import { getStaffContext } from "../_lib/access";
import { listViews, viewHref } from "../_lib/saved-views";
import { type MultiSortState, serialiseMultiSort } from "./ledger-state";
import { SavedViewTabs, type SavedViewTab } from "./SavedViewTabs";

/**
 * The saved-view tab strip for any surface (gap 18), so a new table gets its
 * tabs in one line instead of a fifth copy of the per-surface wrappers.
 *
 * A server component: the tabs are plain links built from stored filters, and
 * building them here keeps every view's filter payload off the client. Views
 * that fail to load degrade to the "All" tab — a table without its tabs is
 * still a usable table.
 */
export async function SurfaceViewTabs({
  surface,
  surfacePath,
  allLabel,
  allHref,
  activeViewId,
  filters,
  sort,
}: {
  /** The `SURFACES` key the views are filed under. */
  surface: string;
  surfacePath: string;
  allLabel: string;
  /** Where the "All" tab goes, when the bare path is a filtered default. */
  allHref?: string;
  activeViewId: string | null;
  /** The serialised `f` the table is showing, for "save this view". */
  filters: string | null;
  sort: MultiSortState;
}) {
  const [views, ctx] = await Promise.all([listViews({ surface }).catch(() => []), getStaffContext()]);

  const tabs: SavedViewTab[] = views.map((view) => ({
    id: view.id,
    name: view.name,
    href: viewHref(surfacePath, view),
    shared: view.shared,
    pinned: view.pinned,
    workOrder: view.workOrder,
    mine: view.mine,
    ownerLabel: view.ownerLabel,
  }));

  return (
    <SavedViewTabs
      surface={surface}
      surfacePath={surfacePath}
      activeViewId={activeViewId}
      views={tabs}
      allHref={allHref ?? surfacePath}
      allLabel={allLabel}
      // A view is owned by a StaffMember row; the cutover owner's `env:` id has
      // none, so saving is not offered rather than refused by a foreign key.
      canSave={Boolean(ctx && !ctx.staffId.startsWith("env:"))}
      current={{ filters, columns: [], sort: serialiseMultiSort(sort), density: "cozy" }}
    />
  );
}
