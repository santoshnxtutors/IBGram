import "server-only";

import { prisma } from "@/lib/db";
import {
  FILTER_PARAM,
  type FilterClause,
  describeFilters,
  filtersTouchPii,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
} from "../_ui/ledger-filters";
import {
  type MultiSortState,
  type PageState,
  type QueryInput,
  NEWEST_FIRST,
  finishPage,
  groupedOrderBy,
  planPage,
  parseGroup,
  parseMultiSort,
  parsePage,
} from "../_ui/ledger-state";
import { type ScopeRow, type ScopedSurface, scopeWhere, withScope } from "./scope";
import { type SurfaceDefinition, getSurface, heldSortKeys } from "./surfaces";

/**
 * Turning a URL into a page of rows.
 *
 * One place does this for every surface, because the alternative is each page
 * re-deriving `where` from `searchParams` and one of them eventually forgetting
 * `validateFilters`. The count returned here is also what "select all 4,812
 * matching" means, and what the export gate measures — so if this and the table
 * ever disagreed, a bulk action would touch a different set than the one the
 * operator was shown.
 */

/**
 * Prisma delegate and default ordering per surface.
 *
 * An explicit map: `prisma[surface.entityType]` driven by a URL segment is how
 * a list page becomes a read of any table. Kept here rather than in
 * `surfaces.ts` so that file stays free of Prisma and can be imported by client
 * components.
 */
const QUERYABLE = {
  leads: {
    model: "contactLead",
    scope: "leads" as ScopedSurface,
    baseWhere: {},
    defaultOrderBy: [{ createdAt: "desc" as const }],
    /** Columns loaded for the table. Never a blanket select. */
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      inquiryType: true,
      status: true,
      sourcePage: true,
      createdAt: true,
    },
  },
  tutors: {
    model: "tutor",
    scope: "tutors" as ScopedSurface,
    // Soft-deleted tutors are archived, not gone: the table, bulk and export
    // all leave them out, so the count behind "select all N" must too.
    baseWhere: { deletedAt: null },
    defaultOrderBy: [{ createdAt: "desc" as const }],
    select: {
      id: true,
      displayName: true,
      slug: true,
      email: true,
      phone: true,
      status: true,
      verified: true,
      approved: true,
      rating: true,
      reviewCount: true,
      experienceYears: true,
      createdAt: true,
    },
  },
} as const;

type QueryableKey = keyof typeof QUERYABLE;

function queryableFor(surface: SurfaceDefinition) {
  if (!Object.hasOwn(QUERYABLE, surface.key)) return null;
  return QUERYABLE[surface.key as QueryableKey];
}

/**
 * Whose territory the rows are read for, and what they may filter and sort by.
 * Omitted only by callers with no viewer (scheduled reports). `capabilities`
 * matters because a filter or sort on a money field answers "what is the
 * amount" through which rows match; without it every published field stands.
 */
export type SurfaceViewer = { scopes: readonly ScopeRow[]; capabilities?: ReadonlySet<string> };

/**
 * The validated URL filter, the surface's always-on conditions, and the
 * viewer's territory, in one `where`, so no entry point can skip one of them.
 */
function whereOf(
  queryable: NonNullable<ReturnType<typeof queryableFor>>,
  filters: FilterClause[],
  surface: SurfaceDefinition,
  viewer: SurfaceViewer | undefined,
): Record<string, unknown> {
  // `toPrismaWhere` returns only an `AND` key, so the spread cannot clobber it.
  const where = { ...queryable.baseWhere, ...toPrismaWhere(filters, surface.filterFields) };
  return viewer ? withScope(where, scopeWhere(viewer, queryable.scope)) : where;
}

export function isQueryableSurface(key: string): boolean {
  return Object.hasOwn(QUERYABLE, key);
}

export type SurfaceQueryResult<Row> = {
  surface: SurfaceDefinition;
  rows: Row[];
  /** Rows matching the filter across every page — the number bulk and export use. */
  total: number;
  filters: FilterClause[];
  /** The raw `f` parameter, re-serialised from the VALIDATED clauses. */
  filterParam: string | null;
  describedFilters: string[];
  containsPii: boolean;
  sort: MultiSortState;
  /** The column rows are banded by, or null. */
  group: string | null;
  page: PageState;
};

/**
 * Load one page of a surface from the URL.
 *
 * Returns `total` as a separate count query rather than `rows.length`: with a
 * page size of 50, `rows.length` is 50 no matter how many match, and every
 * "select all N matching" and export estimate downstream would be wrong.
 */
export async function querySurface<Row = Record<string, unknown>>(
  surfaceKey: string,
  query: QueryInput,
  viewer: SurfaceViewer,
): Promise<SurfaceQueryResult<Row> | null> {
  const surface = getSurface(surfaceKey);
  if (!surface) return null;
  const queryable = queryableFor(surface);
  if (!queryable) return null;

  // Validated, not merely parsed: parseFilters only checks the SHAPE. Dropping
  // clauses whose key the surface never published is what stops a crafted URL
  // filtering on a column that is not on screen.
  const filters = validateFilters(
    parseFilters(readParam(query, FILTER_PARAM)),
    surface.filterFields,
    viewer.capabilities,
  );
  const where = whereOf(queryable, filters, surface, viewer);
  const sort = parseMultiSort(
    query,
    viewer.capabilities ? heldSortKeys(surface, viewer.capabilities) : surface.sortableKeys,
  );
  // Against groupableKeys, not sortableKeys: the surface decides what is worth
  // banding by, and every groupable key is a sortable one (asserted in tests).
  const group = parseGroup(query, surface.groupableKeys);
  const page = parsePage(query);

  // Grouping is implemented as ordering, so the group key is forced to the
  // front of orderBy. Without that the bands fragment — "new, contacted, new"
  // — and a band header appears above each run of one row.
  const grouped = groupedOrderBy(group, sort);
  const orderBy = grouped.length > 0 ? grouped : queryable.defaultOrderBy;
  const delegate = (prisma as unknown as Record<string, DelegateShape>)[queryable.model]!;
  // Past KEYSET_THRESHOLD rows the default order pages by cursor, never OFFSET.
  const plan = planPage(query, page, grouped.length > 0 ? null : NEWEST_FIRST);

  const [found, total] = await Promise.all([
    delegate.findMany({
      where: plan.where ? { AND: [where, plan.where] } : where,
      orderBy: plan.orderBy ?? orderBy,
      select: queryable.select,
      skip: plan.skip,
      take: plan.take,
    }) as Promise<Array<{ id: string; createdAt: Date }>>,
    delegate.count({ where }),
  ]);
  const shown = finishPage(plan, found, total, (row) => row.createdAt);
  const rows = shown.rows as unknown as Row[];

  return {
    surface,
    rows,
    total,
    filters,
    // Re-serialised from the validated clauses so a link copied out of the page
    // carries the filter that was actually applied, not the one that was asked
    // for — those differ whenever a clause was dropped.
    filterParam: filters.length > 0 ? serialiseFilters(filters) : null,
    describedFilters: describeFilters(filters, surface.filterFields),
    containsPii: filtersTouchPii(filters, surface.filterFields),
    sort,
    group,
    page: shown.page,
  };
}

/**
 * Count rows matching a filter, for "select all matching" and the export gate.
 *
 * Deliberately a separate entry point: bulk and export must re-derive the count
 * from the filter server-side rather than trusting a number the browser sent,
 * which could have been edited to make a 4,812-row action look like 12.
 */
export async function countMatching(
  surfaceKey: string,
  filterParam: string | null,
  viewer?: SurfaceViewer,
): Promise<number> {
  const surface = getSurface(surfaceKey);
  if (!surface) return 0;
  const queryable = queryableFor(surface);
  if (!queryable) return 0;

  const filters = validateFilters(parseFilters(filterParam), surface.filterFields, viewer?.capabilities);
  const where = whereOf(queryable, filters, surface, viewer);
  const delegate = (prisma as unknown as Record<string, DelegateShape>)[queryable.model]!;
  return delegate.count({ where });
}

/**
 * Every id matching a filter, for a bulk action over "all matching".
 *
 * Capped, because materialising an unbounded id list is how a bulk action
 * becomes an out-of-memory error on the server rather than a refusal the
 * operator can read.
 */
export async function idsMatching(
  surfaceKey: string,
  filterParam: string | null,
  options: { limit?: number; excluded?: readonly string[]; viewer?: SurfaceViewer } = {},
): Promise<{ ids: string[]; truncated: boolean }> {
  const limit = options.limit ?? 10_000;
  const surface = getSurface(surfaceKey);
  if (!surface) return { ids: [], truncated: false };
  const queryable = queryableFor(surface);
  if (!queryable) return { ids: [], truncated: false };

  const filters = validateFilters(parseFilters(filterParam), surface.filterFields, options.viewer?.capabilities);
  const where = whereOf(queryable, filters, surface, options.viewer);
  const delegate = (prisma as unknown as Record<string, DelegateShape>)[queryable.model]!;

  // limit + 1 so "there was more" is distinguishable from "exactly limit".
  const rows = (await delegate.findMany({
    where,
    select: { id: true },
    take: limit + 1,
  })) as Array<{ id: string }>;

  const excluded = new Set(options.excluded ?? []);
  const ids = rows.map((row) => row.id).filter((id) => !excluded.has(id));
  return { ids: ids.slice(0, limit), truncated: rows.length > limit };
}

type DelegateShape = {
  findMany: (args: unknown) => Promise<unknown>;
  count: (args: unknown) => Promise<number>;
};

function readParam(query: QueryInput, key: string): string | undefined {
  if (query instanceof URLSearchParams) return query.get(key) ?? undefined;
  const value = query[key];
  return Array.isArray(value) ? value[0] : value;
}
