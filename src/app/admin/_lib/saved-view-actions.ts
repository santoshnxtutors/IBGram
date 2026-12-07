"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError } from "./access";
import { AuditRequiredError } from "./audit";
import {
  SavedViewError,
  createView,
  deleteView,
  duplicateView,
  reorderViews,
  setPinned,
  setShared,
  updateView,
  type MultiSortInput,
  type SavedView,
} from "./saved-views";

/**
 * Server actions behind the saved-view tab strip.
 *
 * Every one returns a result object rather than throwing. A thrown error in a
 * server action reaches the browser as an opaque digest in production, so
 * "You already have a view called 'Overdue' on this table" would arrive as
 * "An error occurred in the Server Components render" — which tells the person
 * nothing and makes the collision look like a bug.
 *
 * The capability gate lives on the surfaces themselves: a view is a stored
 * query, and you cannot save one over a table you were not allowed to open.
 * What is enforced here is ownership, inside `_lib/saved-views.ts`, where every
 * write also goes through `mutate()` so the audit row commits with the change.
 */

export type SavedViewResult = { ok: true; view: SavedView } | { ok: false; error: string };
export type SavedViewVoidResult = { ok: true; message?: string } | { ok: false; error: string };

/**
 * Only /admin paths may be revalidated.
 *
 * The path arrives from the browser alongside the rest of the payload, and
 * `revalidatePath` on an attacker-chosen path is a way to dump someone else's
 * cache from a logged-in tab. A bad path is ignored rather than failing the
 * write that already succeeded.
 */
const ADMIN_PATH = /^\/admin(?:\/[A-Za-z0-9._~-]+)*\/?$/;

function refreshSurface(surfacePath: unknown): void {
  if (typeof surfacePath !== "string" || !ADMIN_PATH.test(surfacePath)) return;
  revalidatePath(surfacePath);
}

/** Expected failures become sentences; anything unexpected still throws. */
function readableError(caught: unknown): string {
  if (caught instanceof SavedViewError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  throw caught;
}

export type SaveViewArgs = {
  surface: string;
  surfacePath: string;
  name: string;
  filters?: unknown;
  columns?: unknown;
  sort?: MultiSortInput;
  density?: string | null;
  shared?: boolean;
  pinned?: boolean;
  workOrder?: boolean;
};

export async function saveViewAction(args: SaveViewArgs): Promise<SavedViewResult> {
  try {
    const view = await createView({
      surface: args.surface,
      name: args.name,
      filters: args.filters,
      columns: args.columns,
      sort: args.sort,
      density: args.density,
      shared: args.shared,
      pinned: args.pinned,
      workOrder: args.workOrder,
    });
    refreshSurface(args.surfacePath);
    return { ok: true, view };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export type UpdateViewArgs = {
  id: string;
  surfacePath: string;
  name?: string;
  filters?: unknown;
  columns?: unknown;
  sort?: MultiSortInput;
  density?: string | null;
  workOrder?: boolean;
};

export async function updateViewAction(args: UpdateViewArgs): Promise<SavedViewResult> {
  try {
    const view = await updateView({
      id: args.id,
      name: args.name,
      filters: args.filters,
      columns: args.columns,
      sort: args.sort,
      density: args.density,
      workOrder: args.workOrder,
    });
    refreshSurface(args.surfacePath);
    return { ok: true, view };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function renameViewAction(args: {
  id: string;
  name: string;
  surfacePath: string;
}): Promise<SavedViewResult> {
  try {
    const view = await updateView({ id: args.id, name: args.name });
    refreshSurface(args.surfacePath);
    return { ok: true, view };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function duplicateViewAction(args: {
  id: string;
  name?: string;
  surfacePath: string;
}): Promise<SavedViewResult> {
  try {
    const view = await duplicateView({ id: args.id, name: args.name });
    refreshSurface(args.surfacePath);
    return { ok: true, view };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function setViewPinnedAction(args: {
  id: string;
  pinned: boolean;
  surfacePath: string;
}): Promise<SavedViewResult> {
  try {
    const view = await setPinned({ id: args.id, pinned: args.pinned });
    refreshSurface(args.surfacePath);
    return { ok: true, view };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function setViewSharedAction(args: {
  id: string;
  shared: boolean;
  reason?: string;
  surfacePath: string;
}): Promise<SavedViewResult> {
  try {
    const view = await setShared({ id: args.id, shared: args.shared, reason: args.reason });
    refreshSurface(args.surfacePath);
    return { ok: true, view };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function deleteViewAction(args: {
  id: string;
  reason: string;
  surfacePath: string;
}): Promise<SavedViewVoidResult> {
  try {
    await deleteView({ id: args.id, reason: args.reason });
    refreshSurface(args.surfacePath);
    return { ok: true, message: "View deleted." };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function reorderViewsAction(args: {
  ids: string[];
  surfacePath: string;
}): Promise<SavedViewVoidResult> {
  try {
    const moved = await reorderViews({ ids: args.ids });
    refreshSurface(args.surfacePath);
    return { ok: true, message: moved === 0 ? "Nothing to reorder." : `Reordered ${moved} view(s).` };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}
