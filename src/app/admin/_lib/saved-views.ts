import "server-only";

import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/db";
import {
  FILTER_PARAM,
  isFilterOperator,
  parseFilters,
  serialiseFilters,
  validateFilters,
  type FilterClause,
  type FilterField,
} from "../_ui/ledger-filters";
import {
  buildHref,
  parseMultiSort,
  serialiseMultiSort,
  type MultiSortState,
  type QueryInput,
} from "../_ui/ledger-state";
import { getStaffContext, isMissingTableError } from "./access";
import { mutate } from "./audit";
import { getSurface } from "./surfaces";

/**
 * Saved views: a named, stored query over one table.
 *
 * Because every piece of Ledger state already lives in the query string, a
 * saved view is nothing more than a persisted URL plus a name. That is the
 * whole design: there is no second representation of "what this table is
 * showing" to drift from the link you can paste to a colleague.
 *
 * Three rules hold:
 *
 *   1. **Stored filters are shape-checked here, field-checked at apply time.**
 *      This module cannot know which columns a surface exposes, so it refuses
 *      anything that is not a well-formed clause and leaves the allow-list to
 *      `validateFilters` when the view is applied. A view naming a column that
 *      was later removed therefore degrades to fewer filters rather than
 *      erroring — and can never widen past what the surface published.
 *   2. **Visibility is one predicate.** `canSeeView` governs the list, the
 *      single read, and every write check. Two predicates would eventually
 *      disagree and the one guarding writes is the one that matters.
 *   3. **Only the owner edits.** A shared view is a teammate's work; adapting
 *      it means duplicating it, which is why `duplicateView` exists.
 */

export class SavedViewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SavedViewError";
  }
}

export type SavedViewDensity = "compact" | "cozy" | "comfortable";

/**
 * A sort as a caller may supply it: the parsed form, or the serialised token
 * already stored on the row. Both are accepted so a round trip through the
 * database needs no conversion at the call site.
 */
export type MultiSortInput = MultiSortState | string | null;

/** The part of a view that is a query — exactly what the URL carries. */
export type ViewQueryShape = {
  filters: FilterClause[];
  /** Column keys in display order. Empty means the surface default. */
  columns: string[];
  sort: MultiSortState;
  density: SavedViewDensity;
};

export type SavedView = {
  id: string;
  staffId: string;
  surface: string;
  name: string;
  filters: FilterClause[];
  columns: string[];
  /** The serialised multi-sort, e.g. "-updatedAt,name". Parsed at apply time. */
  sort: string | null;
  density: SavedViewDensity;
  shared: boolean;
  pinned: boolean;
  workOrder: boolean;
  position: number;
  createdAt: Date;
  updatedAt: Date;
  /** True when the signed-in person owns it, and so may edit it. */
  mine: boolean;
  /** Whose view this is. Null for your own, so the UI need not repeat you. */
  ownerLabel: string | null;
};

/* -------------------------------------------------------------------------- */
/* Pure helpers — no database, safe for a server page to call while rendering  */
/* -------------------------------------------------------------------------- */

export const VIEW_PARAM = "view";
export const COLUMNS_PARAM = "cols";
export const DENSITY_PARAM = "density";

export const MAX_VIEW_NAME = 60;
export const MAX_VIEW_COLUMNS = 64;
export const MAX_VIEW_FILTERS = 25;
export const DEFAULT_DENSITY: SavedViewDensity = "cozy";

const DENSITIES: readonly SavedViewDensity[] = ["compact", "cozy", "comfortable"];
/** Matches the Ledger's column keys; also what may appear in `?cols=`. */
const COLUMN_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const SORT_TOKENS = /^-?[A-Za-z0-9_.]+(?:,-?[A-Za-z0-9_.]+)*$/;
const MAX_SORT_LENGTH = 200;

export function isSavedViewDensity(value: unknown): value is SavedViewDensity {
  return typeof value === "string" && (DENSITIES as readonly string[]).includes(value);
}

/** Why this name is unusable, or null. Non-throwing so a form can show it. */
export function viewNameProblem(raw: string): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (name.length === 0) return "Give the view a name.";
  if (name.length > MAX_VIEW_NAME) return `Keep the name to ${MAX_VIEW_NAME} characters or fewer.`;
  return null;
}

export function normaliseViewName(raw: string): string {
  const problem = viewNameProblem(raw);
  if (problem) throw new SavedViewError(problem);
  return raw.trim();
}

export function serialiseColumns(columns: readonly string[]): string | null {
  const clean = sanitiseColumns(columns);
  return clean.length === 0 ? null : clean.join(",");
}

export function parseColumns(raw: string | string[] | undefined | null): string[] {
  const text = Array.isArray(raw) ? raw[0] : raw;
  if (!text) return [];
  return sanitiseColumns(text.split(","));
}

/**
 * Accept only well-formed column keys, deduped and capped.
 *
 * The list arrives from a query string or a Json column, and a column key is
 * fed straight into a Prisma `select` by the surfaces that honour it — so an
 * arbitrary string must never survive this function.
 */
export function sanitiseColumns(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  const out: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    const key = entry.trim();
    if (!COLUMN_KEY.test(key) || out.includes(key)) continue;
    out.push(key);
    if (out.length >= MAX_VIEW_COLUMNS) break;
  }
  return out;
}

/**
 * Accept only well-formed filter clauses.
 *
 * The boundary for the `filters` Json column, applied on write *and* on read:
 * a row written by an older build, or hand-edited in the database, must not be
 * able to put an unknown operator in front of the filter compiler.
 */
export function sanitiseClauses(input: unknown): FilterClause[] {
  const list = Array.isArray(input) ? input : [];
  const out: FilterClause[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const { key, op, value } = entry as { key?: unknown; op?: unknown; value?: unknown };
    if (typeof key !== "string" || !COLUMN_KEY.test(key)) continue;
    if (typeof op !== "string" || !isFilterOperator(op)) continue;

    if (value === undefined || value === null) {
      out.push({ key, op });
    } else if (typeof value === "string") {
      out.push({ key, op, value });
    } else if (Array.isArray(value)) {
      const values = value.filter((item): item is string => typeof item === "string");
      if (values.length === 0) continue;
      out.push({ key, op, value: values });
    } else {
      continue;
    }
    if (out.length >= MAX_VIEW_FILTERS) break;
  }
  return out;
}

/**
 * Shape-check a serialised sort without knowing the surface's columns.
 *
 * `parseMultiSort` is the one that drops keys the surface does not permit, and
 * it runs when the view is applied because only the surface knows the list.
 */
export function sanitiseSort(input: MultiSortInput | undefined): string | null {
  if (input == null) return null;
  if (typeof input !== "string") return serialiseMultiSort(input);
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_SORT_LENGTH) return null;
  return SORT_TOKENS.test(trimmed) ? trimmed : null;
}

function readParam(query: QueryInput, key: string): string | undefined {
  if (query instanceof URLSearchParams) return query.get(key) ?? undefined;
  const value = query[key];
  return Array.isArray(value) ? value[0] : value;
}

/** Which view the URL is showing. The only sanctioned reader of `?view=`. */
export function activeViewIdFrom(query: QueryInput): string | null {
  const raw = readParam(query, VIEW_PARAM)?.trim();
  return raw ? raw : null;
}

/**
 * A view's query, as URL params. The inverse of `viewFromQuery`.
 *
 * The default density is omitted rather than written out, so an unmodified
 * view produces the shortest link — and so two people who never touched the
 * density setting compare identical URLs.
 */
export function viewQuery(shape: ViewQueryShape): Record<string, string | undefined> {
  return {
    [FILTER_PARAM]: serialiseFilters(shape.filters) ?? undefined,
    [COLUMNS_PARAM]: serialiseColumns(shape.columns) ?? undefined,
    sort: serialiseMultiSort(shape.sort) ?? undefined,
    [DENSITY_PARAM]: shape.density === DEFAULT_DENSITY ? undefined : shape.density,
  };
}

/**
 * Read a view's query back out of a URL — what "Save current view" and
 * "Update this view" capture.
 *
 * Field and column allow-listing happens here because this is the first point
 * that knows the surface.
 */
export function viewFromQuery(
  query: QueryInput,
  options: { fields: readonly FilterField[]; sortableKeys: readonly string[] },
): ViewQueryShape {
  const density = readParam(query, DENSITY_PARAM);
  return {
    filters: validateFilters(parseFilters(readParam(query, FILTER_PARAM)), options.fields),
    columns: parseColumns(readParam(query, COLUMNS_PARAM)),
    sort: parseMultiSort(query, options.sortableKeys),
    density: isSavedViewDensity(density) ? density : DEFAULT_DENSITY,
  };
}

/** A stored view turned back into the shape a surface applies. */
export function viewShape(
  view: Pick<SavedView, "filters" | "columns" | "sort" | "density">,
  options: { fields: readonly FilterField[]; sortableKeys: readonly string[] },
): ViewQueryShape {
  return {
    filters: validateFilters(sanitiseClauses(view.filters), options.fields),
    columns: sanitiseColumns(view.columns),
    sort: parseMultiSort({ sort: view.sort ?? undefined }, options.sortableKeys),
    density: isSavedViewDensity(view.density) ? view.density : DEFAULT_DENSITY,
  };
}

/**
 * The link for a view's tab.
 *
 * Built from an empty query rather than the current one: a view is a complete
 * table state, so clicking its tab must not leave a stray search term or page
 * number from wherever you happened to be.
 */
export function viewHref(
  basePath: string,
  view: Pick<SavedView, "id" | "filters" | "columns" | "sort" | "density">,
): string {
  return buildHref(
    basePath,
    {},
    {
      [FILTER_PARAM]: serialiseFilters(sanitiseClauses(view.filters)),
      [COLUMNS_PARAM]: serialiseColumns(view.columns),
      sort: sanitiseSort(view.sort),
      [DENSITY_PARAM]: view.density === DEFAULT_DENSITY ? null : view.density,
      [VIEW_PARAM]: view.id,
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Visibility                                                                 */
/* -------------------------------------------------------------------------- */

export type ViewOwnership = {
  staffId: string;
  shared: boolean;
  /** Teams the view's owner is currently on. */
  ownerTeamIds: readonly string[];
};

export type Viewer = {
  staffId: string;
  /** Teams the signed-in person is currently on. */
  teamIds: readonly string[];
  /** Their capabilities: a field behind one they lack is kept out of every view they read or write. */
  held?: ReadonlySet<string>;
};

/**
 * A view's filters and sort without the fields this person may not use — a
 * money field without money access.
 *
 * Run when a view is written, because a scheduled report counts the stored
 * filter as it stands, and when one is read, because a teammate's shared view
 * carries its clauses in the tab's link. `held` omitted leaves both alone.
 */
export function withoutWithheld<T extends { filters: FilterClause[]; sort: string | null }>(
  surface: string,
  query: T,
  held: ReadonlySet<string> | undefined,
): T {
  if (!held) return query;
  const withheld = new Set(
    (getSurface(surface)?.filterFields ?? [])
      .filter((field) => field.capability && !held.has(field.capability))
      .map((field) => field.key),
  );
  if (withheld.size === 0) return query;
  const sort = query.sort
    ?.split(",")
    .filter((token) => !withheld.has(token.replace(/^-/, "")))
    .join(",");
  return { ...query, filters: query.filters.filter((clause) => !withheld.has(clause.key)), sort: sort || null };
}

/**
 * Your own views, plus shared views from someone on a team you are on.
 *
 * Shared deliberately does not mean "everyone": a lead's saved queries over
 * money are not something every operator should find in their tab strip.
 */
export function canSeeView(view: ViewOwnership, viewer: Viewer): boolean {
  if (view.staffId === viewer.staffId) return true;
  if (!view.shared) return false;
  return view.ownerTeamIds.some((teamId) => viewer.teamIds.includes(teamId));
}

/** Only the owner. Everyone else duplicates. */
export function canEditView(view: { staffId: string }, viewer: Viewer): boolean {
  return view.staffId === viewer.staffId;
}

/* -------------------------------------------------------------------------- */
/* Storage                                                                    */
/* -------------------------------------------------------------------------- */

type ViewerContext = Viewer & {
  /** False for the cutover owner, who has no StaffMember row to own a view. */
  canWrite: boolean;
};

const VIEW_SELECT = {
  id: true,
  staffId: true,
  surface: true,
  name: true,
  filters: true,
  columns: true,
  sort: true,
  density: true,
  shared: true,
  pinned: true,
  workOrder: true,
  position: true,
  createdAt: true,
  updatedAt: true,
  staff: {
    select: {
      // Fetched with the row so visibility needs no second round trip.
      memberships: { where: { leftAt: null }, select: { teamId: true } },
      user: { select: { username: true, firstName: true, lastName: true } },
    },
  },
} as const;

type ViewRow = {
  id: string;
  staffId: string;
  surface: string;
  name: string;
  filters: unknown;
  columns: unknown;
  sort: string | null;
  density: string;
  shared: boolean;
  pinned: boolean;
  workOrder: boolean;
  position: number;
  createdAt: Date;
  updatedAt: Date;
  staff?: {
    memberships: Array<{ teamId: string }>;
    user: { username: string; firstName: string | null; lastName: string | null } | null;
  } | null;
};

function ownershipOf(row: ViewRow): ViewOwnership {
  return {
    staffId: row.staffId,
    shared: row.shared,
    ownerTeamIds: (row.staff?.memberships ?? []).map((membership) => membership.teamId),
  };
}

function ownerLabelOf(row: ViewRow): string | null {
  const user = row.staff?.user;
  if (!user) return null;
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return full || user.username;
}

function toSavedView(row: ViewRow, viewer: Viewer): SavedView {
  const mine = row.staffId === viewer.staffId;
  const query = withoutWithheld(
    row.surface,
    { filters: sanitiseClauses(row.filters), sort: sanitiseSort(row.sort) },
    viewer.held,
  );
  return {
    id: row.id,
    staffId: row.staffId,
    surface: row.surface,
    name: row.name,
    filters: query.filters,
    columns: sanitiseColumns(row.columns),
    sort: query.sort,
    density: isSavedViewDensity(row.density) ? row.density : DEFAULT_DENSITY,
    shared: row.shared,
    pinned: row.pinned,
    workOrder: row.workOrder,
    position: row.position,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    mine,
    ownerLabel: mine ? null : ownerLabelOf(row),
  };
}

async function currentViewer(): Promise<ViewerContext | null> {
  const ctx = await getStaffContext();
  if (!ctx) return null;

  // `env:` ids belong to the cutover owner, who has no StaffMember row — and
  // SavedView.staffId is a foreign key onto it, so a write would be rejected
  // by the database. Refusing here produces a sentence instead of a P2003.
  if (ctx.staffId.startsWith("env:")) {
    return { staffId: ctx.staffId, teamIds: [], canWrite: false, held: ctx.capabilities };
  }

  try {
    const memberships = await prisma.teamMember.findMany({
      where: { staffId: ctx.staffId, leftAt: null },
      select: { teamId: true },
    });
    return {
      staffId: ctx.staffId,
      teamIds: memberships.map((row) => row.teamId),
      canWrite: true,
      held: ctx.capabilities,
    };
  } catch (error) {
    // Pre-migration: no Team tables yet. Own views still work; sharing has
    // nobody to share with, which is the honest answer rather than a 500 on
    // every surface that renders a tab strip.
    if (!isMissingTableError(error)) throw error;
    return { staffId: ctx.staffId, teamIds: [], canWrite: true, held: ctx.capabilities };
  }
}

async function requireWriter(): Promise<ViewerContext> {
  const viewer = await currentViewer();
  if (!viewer) throw new SavedViewError("You must be signed in to save a view.");
  if (!viewer.canWrite) {
    throw new SavedViewError(
      "Saved views need a staff record. Ask an owner to add you to the staff directory first.",
    );
  }
  return viewer;
}

function normaliseSurface(raw: string): string {
  const surface = typeof raw === "string" ? raw.trim() : "";
  if (!/^[a-z0-9][a-z0-9._-]{0,48}$/.test(surface)) {
    throw new SavedViewError("That is not a table a view can be saved against.");
  }
  return surface;
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "P2002");
}

function nameTaken(name: string): SavedViewError {
  return new SavedViewError(`You already have a view called "${name}" on this table. Pick another name.`);
}

/**
 * Translate the unique constraint into the same sentence the pre-check gives.
 *
 * The pre-check loses the race against a second tab saving the same name, and
 * "Unique constraint failed on the fields: (staffId,surface,name)" is not a
 * sentence anyone should be shown.
 */
function asFriendlyError(error: unknown, name: string): never {
  if (isUniqueViolation(error)) throw nameTaken(name);
  if (isMissingTableError(error)) {
    throw new SavedViewError("Saved views are not available yet — the database migration has not been run.");
  }
  throw error;
}

/** The migration may not have run yet; a missing table must not take a page down. */
async function readOrEmpty<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isMissingTableError(error)) return fallback;
    throw error;
  }
}

export async function listViews({ surface }: { surface: string }): Promise<SavedView[]> {
  const viewer = await currentViewer();
  if (!viewer) return [];
  const key = normaliseSurface(surface);

  return readOrEmpty(async () => {
    const rows = (await prisma.savedView.findMany({
      // Coarse at the database — own rows, plus anything shared at all.
      where: { surface: key, OR: [{ staffId: viewer.staffId }, { shared: true }] },
      select: VIEW_SELECT,
      orderBy: [{ position: "asc" }, { name: "asc" }],
    })) as unknown as ViewRow[];

    // ponytail: the team half of the rule runs in JS, so shared views belonging
    // to other teams are fetched and dropped. Worth it to keep `canSeeView` the
    // single predicate behind the list, the single read and every write check —
    // a surface holds tens of views, not thousands. Push the team filter into
    // the `where` if that ever stops being true.
    return rows.filter((row) => canSeeView(ownershipOf(row), viewer)).map((row) => toSavedView(row, viewer));
  }, []);
}

/**
 * One row, if this viewer may see it.
 *
 * Takes the viewer rather than resolving it, so a write that has already
 * resolved one does not repeat the membership query — three identical lookups
 * per click was the alternative.
 */
async function findVisible(id: string, viewer: Viewer): Promise<SavedView | null> {
  if (typeof id !== "string" || !id) return null;
  return readOrEmpty(async () => {
    const row = (await prisma.savedView.findUnique({
      where: { id },
      select: VIEW_SELECT,
    })) as unknown as ViewRow | null;
    if (!row) return null;
    return canSeeView(ownershipOf(row), viewer) ? toSavedView(row, viewer) : null;
  }, null);
}

export async function getView(id: string): Promise<SavedView | null> {
  const viewer = await currentViewer();
  if (!viewer) return null;
  return findVisible(id, viewer);
}

export type CreateViewInput = {
  surface: string;
  name: string;
  filters?: unknown;
  columns?: unknown;
  sort?: MultiSortInput;
  density?: string | null;
  shared?: boolean;
  pinned?: boolean;
  workOrder?: boolean;
};

export async function createView(input: CreateViewInput): Promise<SavedView> {
  const viewer = await requireWriter();
  const surface = normaliseSurface(input.surface);
  const name = normaliseViewName(input.name);

  const { filters, sort } = withoutWithheld(
    surface,
    { filters: sanitiseClauses(input.filters), sort: sanitiseSort(input.sort) },
    viewer.held,
  );
  const columns = sanitiseColumns(input.columns);
  const density = isSavedViewDensity(input.density) ? input.density : DEFAULT_DENSITY;
  const shared = input.shared === true;
  const workOrder = input.workOrder === true;

  // The id is generated here rather than by the column default so the audit row
  // written inside the same transaction can name the entity it created.
  const id = randomUUID();

  try {
    const row = await mutate({
      action: "view.create",
      entityType: "SavedView",
      entityId: id,
      after: { surface, name, shared, workOrder, filterCount: filters.length, sort },
      metadata: { surface },
      run: async (tx) => {
        const clash = await tx.savedView.findFirst({
          where: { staffId: viewer.staffId, surface, name },
          select: { id: true },
        });
        if (clash) throw nameTaken(name);

        // Appended to the end of this person's strip for this surface.
        const highest = await tx.savedView.aggregate({
          where: { staffId: viewer.staffId, surface },
          _max: { position: true },
        });

        return tx.savedView.create({
          data: {
            id,
            staffId: viewer.staffId,
            surface,
            name,
            filters: filters as never,
            columns: columns as never,
            sort,
            density,
            shared,
            pinned: input.pinned === true,
            workOrder,
            position: (highest._max.position ?? -1) + 1,
          },
          select: VIEW_SELECT,
        });
      },
    });
    return toSavedView(row as unknown as ViewRow, viewer);
  } catch (error) {
    asFriendlyError(error, name);
  }
}

export type UpdateViewPatch = {
  id: string;
  name?: string;
  filters?: unknown;
  columns?: unknown;
  sort?: MultiSortInput;
  density?: string | null;
  shared?: boolean;
  pinned?: boolean;
  workOrder?: boolean;
  /** Recorded on the audit row. Required by `deleteView`, optional here. */
  reason?: string;
};

/**
 * The one write path for an existing view.
 *
 * `setPinned`, `setShared` and `updateView` all land here so the ownership
 * check and the audit row cannot be skipped by whichever entry point someone
 * reaches for next.
 */
async function patchView(
  patch: UpdateViewPatch,
  options: { action: string; changed: string[] },
): Promise<SavedView> {
  const viewer = await requireWriter();
  if (typeof patch.id !== "string" || !patch.id) throw new SavedViewError("Which view?");

  const existing = await findVisible(patch.id, viewer);
  if (!existing) throw new SavedViewError("That view no longer exists.");
  if (!canEditView(existing, viewer)) {
    throw new SavedViewError(
      existing.ownerLabel
        ? `That view belongs to ${existing.ownerLabel}. Duplicate it to make your own copy.`
        : "That view belongs to someone else. Duplicate it to make your own copy.",
    );
  }

  const name = patch.name === undefined ? existing.name : normaliseViewName(patch.name);
  const narrowed = withoutWithheld(
    existing.surface,
    { filters: sanitiseClauses(patch.filters), sort: sanitiseSort(patch.sort) },
    viewer.held,
  );
  const data: Record<string, unknown> = {};
  if (patch.name !== undefined) data.name = name;
  if (patch.filters !== undefined) data.filters = narrowed.filters as never;
  if (patch.columns !== undefined) data.columns = sanitiseColumns(patch.columns) as never;
  if (patch.sort !== undefined) data.sort = narrowed.sort;
  if (patch.density !== undefined) {
    data.density = isSavedViewDensity(patch.density) ? patch.density : DEFAULT_DENSITY;
  }
  if (patch.shared !== undefined) data.shared = patch.shared === true;
  if (patch.pinned !== undefined) data.pinned = patch.pinned === true;
  if (patch.workOrder !== undefined) data.workOrder = patch.workOrder === true;

  if (Object.keys(data).length === 0) return existing;

  try {
    const row = await mutate({
      action: options.action,
      entityType: "SavedView",
      entityId: existing.id,
      reason: patch.reason,
      before: {
        name: existing.name,
        shared: existing.shared,
        pinned: existing.pinned,
        workOrder: existing.workOrder,
        sort: existing.sort,
        density: existing.density,
        filterCount: existing.filters.length,
      },
      after: {
        name,
        shared: data.shared === undefined ? existing.shared : data.shared,
        pinned: data.pinned === undefined ? existing.pinned : data.pinned,
        workOrder: data.workOrder === undefined ? existing.workOrder : data.workOrder,
        sort: data.sort === undefined ? existing.sort : data.sort,
        density: data.density === undefined ? existing.density : data.density,
        filterCount:
          patch.filters === undefined ? existing.filters.length : narrowed.filters.length,
      },
      metadata: { surface: existing.surface, changed: options.changed },
      run: async (tx) => {
        if (patch.name !== undefined && name !== existing.name) {
          const clash = await tx.savedView.findFirst({
            where: { staffId: viewer.staffId, surface: existing.surface, name, id: { not: existing.id } },
            select: { id: true },
          });
          if (clash) throw nameTaken(name);
        }
        // Scoped by staffId as well as id: the ownership check above is the
        // gate, and this makes the write itself unable to touch anyone else's
        // row even if that check is ever reordered away.
        const updated = await tx.savedView.updateMany({
          where: { id: existing.id, staffId: viewer.staffId },
          // Built key by key above so an absent field is left alone rather than
          // nulled; Prisma's generated input type cannot describe that shape.
          data: data as never,
        });
        if (updated.count === 0) throw new SavedViewError("That view no longer exists.");
        return tx.savedView.findUnique({ where: { id: existing.id }, select: VIEW_SELECT });
      },
    });

    if (!row) throw new SavedViewError("That view no longer exists.");
    return toSavedView(row as unknown as ViewRow, viewer);
  } catch (error) {
    asFriendlyError(error, name);
  }
}

export async function updateView(patch: UpdateViewPatch): Promise<SavedView> {
  // Only fields actually supplied. A caller that spreads a partial form passes
  // the rest as `undefined`, and listing those on the audit row would claim a
  // change to every column on every edit.
  const changed = Object.entries(patch)
    .filter(([key, value]) => key !== "id" && key !== "reason" && value !== undefined)
    .map(([key]) => key);
  return patchView(patch, { action: "view.update", changed });
}

export async function setPinned({ id, pinned }: { id: string; pinned: boolean }): Promise<SavedView> {
  // Owner-only like every other edit, because `pinned` is a column on the
  // owner's row: a teammate pinning a shared view would pin it for its owner
  // too. They duplicate it and pin their copy.
  return patchView({ id, pinned }, { action: "view.update", changed: ["pinned"] });
}

export async function setShared({
  id,
  shared,
  reason,
}: {
  id: string;
  shared: boolean;
  reason?: string;
}): Promise<SavedView> {
  // The reason is recorded when given but not demanded: sharing a view exposes
  // its filters to one team and is reversible in a click, so a mandatory
  // sentence on a toggle would buy friction rather than safety. `deleteView`,
  // which is not reversible, does demand one.
  return patchView({ id, shared, reason }, { action: "view.update", changed: ["shared"] });
}

export async function deleteView({ id, reason }: { id: string; reason: string }): Promise<void> {
  const viewer = await requireWriter();
  if (typeof id !== "string" || !id) throw new SavedViewError("Which view?");

  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (trimmed.length < 8) {
    throw new SavedViewError("Deleting a view is permanent. Write a reason of at least 8 characters.");
  }

  const existing = await findVisible(id, viewer);
  if (!existing) throw new SavedViewError("That view no longer exists.");
  if (!canEditView(existing, viewer)) {
    throw new SavedViewError(
      existing.ownerLabel
        ? `That view belongs to ${existing.ownerLabel}, so only they can delete it.`
        : "That view belongs to someone else, so only they can delete it.",
    );
  }

  try {
    await mutate({
      action: "view.delete",
      entityType: "SavedView",
      entityId: existing.id,
      reason: trimmed,
      before: {
        name: existing.name,
        surface: existing.surface,
        shared: existing.shared,
        workOrder: existing.workOrder,
        filters: existing.filters,
        columns: existing.columns,
        sort: existing.sort,
      },
      after: null,
      metadata: { surface: existing.surface },
      run: async (tx) => {
        const removed = await tx.savedView.deleteMany({
          where: { id: existing.id, staffId: viewer.staffId },
        });
        if (removed.count === 0) throw new SavedViewError("That view no longer exists.");
        return removed.count;
      },
    });
  } catch (error) {
    asFriendlyError(error, existing.name);
  }
}

/**
 * Reposition the caller's own views, in the order given.
 *
 * Ids the caller does not own are skipped rather than refused: the tab strip
 * deliberately mixes your views with your team's shared ones, and a shared
 * view's position belongs to its owner — one person reordering their strip
 * must not renumber someone else's.
 */
export async function reorderViews({ ids }: { ids: readonly string[] }): Promise<number> {
  const viewer = await requireWriter();
  const unique = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && id))];
  if (unique.length === 0) return 0;

  try {
    return await mutate({
      action: "view.reorder",
      entityType: "SavedView",
      metadata: { ids: unique },
      run: async (tx) => {
        const owned = await tx.savedView.findMany({
          where: { id: { in: unique }, staffId: viewer.staffId },
          select: { id: true },
        });
        const ownedIds = new Set(owned.map((row) => row.id));

        let position = 0;
        for (const id of unique) {
          if (!ownedIds.has(id)) continue;
          await tx.savedView.update({ where: { id }, data: { position } });
          position += 1;
        }
        return position;
      },
    });
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new SavedViewError("Saved views are not available yet — the database migration has not been run.");
    }
    throw error;
  }
}

/**
 * Copy a view the caller can see into one they own.
 *
 * This is what makes "only the owner may edit" workable: a shared view can be
 * adapted without touching the original, which is what people actually want
 * when they open someone else's queue and need one filter changed.
 */
export async function duplicateView({ id, name }: { id: string; name?: string }): Promise<SavedView> {
  const viewer = await requireWriter();
  const source = await findVisible(id, viewer);
  if (!source) throw new SavedViewError("That view no longer exists.");

  return createView({
    surface: source.surface,
    name: name?.trim() ? name : `${source.name} (copy)`.slice(0, MAX_VIEW_NAME),
    filters: source.filters,
    columns: source.columns,
    sort: source.sort,
    density: source.density,
    // A copy starts private and unpinned: inheriting `shared` would quietly
    // publish a teammate's query again under a new owner, and inheriting
    // `pinned` would add a rail entry nobody asked for.
    shared: false,
    pinned: false,
    workOrder: source.workOrder,
  });
}

/** Whether this person can save views at all — for hiding the control. */
export async function canSaveViews(): Promise<boolean> {
  const viewer = await currentViewer();
  return Boolean(viewer?.canWrite);
}
