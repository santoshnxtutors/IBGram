import { getStaffContext } from "../_lib/access";
import { listViews, viewHref } from "../_lib/saved-views";
import { type MultiSortState, serialiseMultiSort } from "../_ui/ledger-state";
import { SavedViewTabs, type SavedViewTab } from "../_ui/SavedViewTabs";

/**
 * The students surface's saved-view tab strip.
 *
 * A server component, because the tabs are plain links whose hrefs are built
 * from stored filters — resolving them on the client would mean shipping every
 * view's filter payload to the browser and rebuilding the URLs there.
 *
 * Failing to load views must not take the page down: a surface with a broken
 * tab strip is still a usable table, so the list degrades to empty.
 */
export async function StudentsViewTabs({
  activeViewId,
  surfacePath,
  filters,
  sort,
}: {
  activeViewId: string | null;
  surfacePath: string;
  /** The serialised `f` parameter currently applied, for "save this view". */
  filters: string | null;
  sort: MultiSortState;
}) {
  const [views, ctx] = await Promise.all([
    listViews({ surface: "students" }).catch(() => []),
    getStaffContext(),
  ]);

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
      surface="students"
      surfacePath={surfacePath}
      activeViewId={activeViewId}
      views={tabs}
      allHref={surfacePath}
      allLabel="All students"
      // Saving a view writes a row owned by a StaffMember. The cutover owner
      // signs in with an `env:` id that has no such row, so the control is
      // hidden rather than offered and then refused by a foreign key.
      canSave={Boolean(ctx && !ctx.staffId.startsWith("env:"))}
      current={{
        filters: filters ?? null,
        columns: [],
        sort: serialiseMultiSort(sort),
        density: "cozy",
      }}
    />
  );
}
