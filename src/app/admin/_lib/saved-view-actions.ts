"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError, getStaffContext } from "./access";
import { AuditRequiredError } from "./audit";
import type { Capability } from "./capabilities";
import {
  SavedViewError,
  createView,
  deleteView,
  duplicateView,
  getView,
  reorderViews,
  setPinned,
  setShared,
  updateView,
  type MultiSortInput,
  type SavedView,
} from "./saved-views";
import { getSurface } from "./surfaces";

/**
 * Server actions behind the saved-view tab strip.
 *
 * Every one returns a result object rather than throwing. A thrown error in a
 * server action reaches the browser as an opaque digest in production, so
 * "You already have a view called 'Overdue' on this table" would arrive as
 * "An error occurred in the Server Components render" — which tells the person
 * nothing and makes the collision look like a bug.
 *
 * Ownership is enforced inside `_lib/saved-views.ts`, where every write also
 * goes through `mutate()` so the audit row commits with the change. What is
 * enforced HERE is the surface: every action first checks that the person may
 * open the table the view is over (its `viewCapability` in surfaces.ts), and
 * sharing additionally needs whoever runs that desk. A view over payments was
 * otherwise savable, and shareable to a team, by anyone signed in.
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

const MAX_REORDER = 50;

function refreshSurface(surfacePath: unknown): void {
  if (typeof surfacePath !== "string" || !ADMIN_PATH.test(surfacePath)) return;
  revalidatePath(surfacePath);
}

/**
 * Who may share a view with their team, per surface: whoever runs that desk,
 * or `people.edit`. A shared view lands in every teammate's tab strip, so it
 * is a decision about how a team works, not a personal shortcut.
 */
const SHARE_CAPABILITY: Readonly<Record<string, Capability>> = {
  demand: "leads.manage",
  leads: "leads.manage",
  tutors: "tutors.edit",
  students: "students.edit",
  people: "people.edit",
  sessions: "sessions.manage",
  payments: "payments.record",
  families: "families.manage",
};

/**
 * Throws unless the signed-in person may keep views on `surface` (and share
 * them, when `sharing`). A surface they cannot open reads exactly like one that
 * does not exist, so the refusal does not confirm the table is there.
 */
async function requireSurface(surface: string, sharing = false): Promise<void> {
  const ctx = await getStaffContext();
  if (!ctx) throw new SavedViewError("You must be signed in to save a view.");
  const definition = getSurface(surface);
  if (!definition || !ctx.capabilities.has(definition.viewCapability as Capability)) {
    throw new SavedViewError("That is not a table a view can be saved against.");
  }
  const manage = Object.hasOwn(SHARE_CAPABILITY, surface) ? SHARE_CAPABILITY[surface] : undefined;
  if (sharing && !ctx.capabilities.has("people.edit") && !(manage && ctx.capabilities.has(manage))) {
    throw new SavedViewError(
      "Sharing a view with your team needs edit access to this table. Keep it as your own view, or ask your manager to share it.",
    );
  }
}

/** The view, after checking the person may still work on its surface. */
async function requireViewSurface(id: string, sharing = false): Promise<void> {
  const view = await getView(id);
  if (!view) throw new SavedViewError("That view no longer exists.");
  await requireSurface(view.surface, sharing);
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
    await requireSurface(args.surface, args.shared === true);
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
    await requireViewSurface(args.id);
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
    await requireViewSurface(args.id);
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
    await requireViewSurface(args.id);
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
    await requireViewSurface(args.id);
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
    // Only making it shared needs the share capability: taking a view back to
    // private is always allowed, so nobody is stuck with a view they shared.
    await requireViewSurface(args.id, args.shared === true);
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
    // Someone else's view cannot be deleted at all: `deleteView` is owner-only.
    await requireViewSurface(args.id);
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
    // The tab strip sends one surface's views, a handful at most. A longer
    // list is not from the strip, and each id costs a read to check.
    const ids = [...new Set(Array.isArray(args.ids) ? args.ids : [])];
    if (ids.length > MAX_REORDER) return { ok: false, error: "Too many views to reorder at once." };
    for (const id of ids) {
      // A view deleted in another tab is skipped, as `reorderViews` skips it.
      const view = await getView(id);
      if (view) await requireSurface(view.surface);
    }
    const moved = await reorderViews({ ids });
    refreshSurface(args.surfacePath);
    return { ok: true, message: moved === 0 ? "Nothing to reorder." : `Reordered ${moved} view(s).` };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}
