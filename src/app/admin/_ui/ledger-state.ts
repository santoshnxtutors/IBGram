/**
 * URL state for the Ledger. Pure functions so sorting and pagination can be
 * unit-tested without a DOM or a router.
 *
 * Every piece of table state lives in the query string, which is what makes a
 * filtered, sorted, paginated view a link you can paste to a colleague.
 */

export type SortDirection = "asc" | "desc";

export type SortState = {
  key: string | null;
  direction: SortDirection;
};

export type PageState = {
  /** 1-based. */
  page: number;
  pageSize: number;
  /**
   * Set when the ledger pages by cursor (see `KEYSET_THRESHOLD`): the encoded
   * cursors for the pages either side, null at an end. The pager then shows
   * first / previous / next instead of page numbers.
   */
  keyset?: { previous: string | null; next: string | null };
  /** An operator-sorted ledger past `KEYSET_THRESHOLD` rows: only that many page by number. */
  capped?: boolean;
};

export const DEFAULT_PAGE_SIZE = 50;
export const PAGE_SIZES = [25, 50, 100, 200] as const;

/** Anything Next hands a server page as `searchParams`. */
export type QueryInput = Record<string, string | string[] | undefined> | URLSearchParams;

function readParam(query: QueryInput, key: string): string | undefined {
  if (query instanceof URLSearchParams) return query.get(key) ?? undefined;
  const value = query[key];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * `?sort=name` ascending, `?sort=-name` descending. One param rather than two
 * keeps the URL short and makes "clear the sort" a single deletion.
 */
export function parseSort(query: QueryInput, allowedKeys: readonly string[] = []): SortState {
  const raw = readParam(query, "sort")?.trim();
  if (!raw) return { key: null, direction: "asc" };

  const direction: SortDirection = raw.startsWith("-") ? "desc" : "asc";
  const key = raw.startsWith("-") ? raw.slice(1) : raw;
  if (!key) return { key: null, direction: "asc" };
  // SECURITY: an unvalidated key reaching `orderBy: { [key]: dir }` lets a URL
  // order by any column. An empty allow-list now means "nothing is sortable",
  // not "everything is" — callers must name their sortable columns.
  if (!allowedKeys.includes(key)) return { key: null, direction: "asc" };
  return { key, direction };
}

export function serialiseSort(sort: SortState): string | null {
  if (!sort.key) return null;
  return sort.direction === "desc" ? `-${sort.key}` : sort.key;
}

export function parsePage(query: QueryInput, pageSizeDefault = DEFAULT_PAGE_SIZE): PageState {
  const rawPage = Number.parseInt(readParam(query, "page") ?? "", 10);
  const rawSize = Number.parseInt(readParam(query, "per") ?? "", 10);

  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const pageSize =
    Number.isFinite(rawSize) && (PAGE_SIZES as readonly number[]).includes(rawSize) ? rawSize : pageSizeDefault;

  return { page, pageSize };
}

/**
 * Zero-based offset for a database query.
 *
 * Clamped at both ends: `?page=99999999999` previously produced an offset of
 * 4,999,999,999,900, which Prisma rejects as an i32 overflow and turns into a
 * 500 rather than an empty page.
 */
export const MAX_OFFSET = 1_000_000;

export function offsetFor({ page, pageSize }: PageState): number {
  if (!Number.isFinite(page) || !Number.isFinite(pageSize)) return 0;
  return Math.min(MAX_OFFSET, Math.max(0, (page - 1) * pageSize));
}

/**
 * Clamp a requested page into the range that actually exists.
 *
 * Without this, `?page=50` on a 9-page table showed an empty table captioned
 * "No records found" (untrue — 412 records exist) above a pager reading "No
 * rows on page 50", and Previous walked back one page at a time.
 */
export function clampPage(state: PageState, total: number): PageState {
  const pages = pageCount(Number.isFinite(total) ? total : 0, state.pageSize);
  return { ...state, page: Math.min(Math.max(1, state.page), pages) };
}

export function pageCount(total: number, pageSize: number): number {
  // NaN reaches here whenever a caller passes an aggregate that came back
  // undefined; it then poisoned the window and the range label.
  if (!Number.isFinite(total) || !Number.isFinite(pageSize) || pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

/**
 * Build an href that preserves every other param. This is what keeps a search
 * term alive when you click a sort header, and a sort alive when you page.
 */
export function buildHref(
  basePath: string,
  query: QueryInput,
  changes: Record<string, string | number | null | undefined>,
): string {
  const next = new URLSearchParams();

  if (query instanceof URLSearchParams) {
    for (const [key, value] of query.entries()) if (value) next.set(key, value);
  } else {
    for (const [key, value] of Object.entries(query)) {
      const single = Array.isArray(value) ? value[0] : value;
      if (single) next.set(key, single);
    }
  }

  // A cursor is a page: every change that resets `page` (a new filter, sort,
  // grouping, page size) must drop it too, or the new view opens mid-list.
  if (Object.hasOwn(changes, "page")) for (const key of CURSOR_PARAMS) next.delete(key);

  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === "") next.delete(key);
    else next.set(key, String(value));
  }

  // Keys are sorted so the same view always produces the same URL — two people
  // comparing links should not see a spurious difference from param order.
  const sorted = new URLSearchParams([...next.entries()].sort(([a], [b]) => a.localeCompare(b)));
  const qs = sorted.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * Clicking a header cycles asc → desc → off. The third click clearing the sort
 * matters: without it there is no way back to the table's natural order.
 */
export function nextSortFor(current: SortState, key: string): SortState {
  if (current.key !== key) return { key, direction: "asc" };
  if (current.direction === "asc") return { key, direction: "desc" };
  return { key: null, direction: "asc" };
}

export function sortHref(basePath: string, query: QueryInput, current: SortState, key: string): string {
  const next = nextSortFor(current, key);
  // Re-sorting returns to page 1; staying on page 7 of a new order is nonsense.
  return buildHref(basePath, query, { sort: serialiseSort(next), page: null });
}

export function pageHref(basePath: string, query: QueryInput, page: number): string {
  return buildHref(basePath, query, { page: page <= 1 ? null : page });
}

export function pageSizeHref(basePath: string, query: QueryInput, size: number): string {
  return buildHref(basePath, query, {
    per: size === DEFAULT_PAGE_SIZE ? null : size,
    page: null,
  });
}

/**
 * Page numbers with gaps: 1 … 4 5 [6] 7 8 … 20. Returns null for a gap so the
 * renderer can draw an ellipsis.
 */
export function pageWindow(current: number, total: number, span = 2): Array<number | null> {
  if (!Number.isFinite(total) || !Number.isFinite(current) || total <= 1) return [1];
  const pages = new Set<number>([1, total]);
  for (let offset = -span; offset <= span; offset += 1) {
    const page = current + offset;
    if (page >= 1 && page <= total) pages.add(page);
  }

  const ordered = [...pages].sort((a, b) => a - b);
  const out: Array<number | null> = [];
  let previous = 0;
  for (const page of ordered) {
    const skipped = previous ? page - previous - 1 : 0;
    // An ellipsis hiding a single page is absurd — it is the same width as the
    // number it replaces, so show the number instead.
    if (skipped === 1) out.push(page - 1);
    else if (skipped > 1) out.push(null);
    out.push(page);
    previous = page;
  }
  return out;
}

/** "1–50 of 412" — and "No rows" rather than "1–0 of 0". */
export function rangeLabel(total: number, { page, pageSize }: PageState): string {
  if (!Number.isFinite(total) || total <= 0) return "No rows";
  const first = offsetFor({ page, pageSize }) + 1;
  const last = Math.min(total, first + pageSize - 1);
  if (first > total) return `No rows on page ${page}`;
  return `${first.toLocaleString("en-IN")}–${last.toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")}`;
}

/* -------------------------------------------------------------------------- */
/* Keyset paging                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Past this many rows a ledger stops paging by OFFSET (plan §9).
 *
 * `OFFSET n` reads n rows and throws them away, so page 2,000 of a big table
 * is a 100,000-row scan on every click. Below this OFFSET is cheap and keeps
 * page numbers. Above it the default order pages by cursor — the sort column
 * and `id` of the last row seen — and an operator-chosen sort pages through
 * the first KEYSET_THRESHOLD rows only: a cursor over an arbitrary, nullable,
 * multi-key sort is a different query per column.
 */
export const KEYSET_THRESHOLD = 5_000;

/** `?after=` reads the rows past a row, `?before=` the rows ahead of it. */
export const CURSOR_PARAMS = ["after", "before"] as const;

/** A ledger's default order: one timestamp column, then `id` to make it total. */
export type KeysetOrder = { field: string; direction: SortDirection; idDirection: SortDirection };

/** The default order of most ledgers: newest row first. */
export const NEWEST_FIRST: KeysetOrder = { field: "createdAt", direction: "desc", idDirection: "desc" };

export type Cursor = { at: Date; id: string; direction: (typeof CURSOR_PARAMS)[number] };

/** Epoch milliseconds (the columns are timestamp(3), so nothing is lost) and the row id. */
export function encodeCursor(at: Date, id: string): string {
  return `${at.getTime()}.${id}`;
}

export function parseCursor(query: QueryInput): Cursor | null {
  for (const direction of CURSOR_PARAMS) {
    const match = /^(\d{1,15})\.([A-Za-z0-9_-]{1,64})$/.exec(readParam(query, direction) ?? "");
    if (match) return { at: new Date(Number(match[1])), id: match[2]!, direction };
  }
  return null;
}

/** What to ask the database for, from `planPage`; hand it back to `finishPage`. */
export type PagePlan = {
  page: PageState;
  cursor: Cursor | null;
  /** The rows come back in the keyset order, so cursor links can be offered. */
  keyed: boolean;
  /** AND this into the ledger's `where`; null when paging by offset. */
  where: Record<string, unknown> | null;
  /** Use instead of the ledger's own orderBy; null when an operator sort applies. */
  orderBy: Array<Record<string, SortDirection>> | null;
  skip: number;
  take: number;
};

const flip = (direction: SortDirection): SortDirection => (direction === "asc" ? "desc" : "asc");

/**
 * One page's query. `order` is the ledger's default order, or null when the
 * operator sorted or grouped — those page by OFFSET, capped at the threshold.
 */
export function planPage(query: QueryInput, page: PageState, order: KeysetOrder | null): PagePlan {
  const cursor = order ? parseCursor(query) : null;
  if (order && cursor) {
    // `before` reads backwards from the cursor and finishPage turns it round.
    const towards = (direction: SortDirection) => (cursor.direction === "after" ? direction : flip(direction));
    // Past the cursor in a descending column means smaller values.
    const past = (direction: SortDirection) => (towards(direction) === "desc" ? "lt" : "gt");
    return {
      page: { page: 1, pageSize: page.pageSize },
      cursor,
      keyed: true,
      where: {
        OR: [
          { [order.field]: { [past(order.direction)]: cursor.at } },
          { [order.field]: cursor.at, id: { [past(order.idDirection)]: cursor.id } },
        ],
      },
      orderBy: [{ [order.field]: towards(order.direction) }, { id: towards(order.idDirection) }],
      skip: 0,
      // One extra row answers "is there another page this way" without a count.
      take: page.pageSize + 1,
    };
  }
  const capped = { ...page, page: Math.min(page.page, Math.ceil(KEYSET_THRESHOLD / page.pageSize)) };
  return {
    page: capped,
    cursor: null,
    keyed: order !== null,
    where: null,
    orderBy: order ? [{ [order.field]: order.direction }, { id: order.idDirection }] : null,
    skip: offsetFor(capped),
    take: page.pageSize,
  };
}

/** The rows to show and the pager state, from what `planPage` asked for. */
export function finishPage<Row extends { id: string }>(
  plan: PagePlan,
  rows: readonly Row[],
  total: number,
  at: (row: Row) => Date,
): { rows: Row[]; page: PageState } {
  const { page, cursor } = plan;
  const shown = rows.slice(0, page.pageSize);
  if (cursor?.direction === "before") shown.reverse();
  const link = (row: Row | undefined, exists: boolean) => (row && exists ? encodeCursor(at(row), row.id) : null);

  if (cursor) {
    // The extra row says whether the direction of travel goes on; the way
    // back always exists, since the cursor came from a row over there.
    const more = rows.length > page.pageSize;
    const forward = cursor.direction === "after";
    return {
      rows: shown,
      page: { ...page, keyset: { previous: link(shown[0], forward || more), next: link(shown.at(-1), !forward || more) } },
    };
  }
  if (plan.keyed && total > KEYSET_THRESHOLD) {
    return {
      rows: shown,
      page: {
        ...page,
        keyset: { previous: link(shown[0], page.page > 1), next: link(shown.at(-1), plan.skip + shown.length < total) },
      },
    };
  }
  return { rows: shown, page: total > KEYSET_THRESHOLD ? { ...page, capped: true } : page };
}

/* -------------------------------------------------------------------------- */
/* Multi-column sort                                                          */
/* -------------------------------------------------------------------------- */

/**
 * `?sort=-updatedAt,name` — ordered, most significant first.
 *
 * The single-key `parseSort` above is kept because four surfaces already use
 * it; this reads the same parameter, so a one-key URL parses identically under
 * either and a view saved by one is readable by the other.
 */
export type MultiSortState = Array<{ key: string; direction: SortDirection }>;

/** How many sort keys a URL may carry. Beyond this the index stops helping. */
export const MAX_SORT_KEYS = 3;

export function parseMultiSort(query: QueryInput, allowedKeys: readonly string[] = []): MultiSortState {
  const raw = readParam(query, "sort")?.trim();
  if (!raw) return [];

  const seen = new Set<string>();
  const out: MultiSortState = [];
  for (const token of raw.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const direction: SortDirection = trimmed.startsWith("-") ? "desc" : "asc";
    const key = trimmed.startsWith("-") ? trimmed.slice(1) : trimmed;
    // Same rule as parseSort: an unvalidated key reaching `orderBy` lets a URL
    // order by any column, and a repeated key would make the order ambiguous.
    if (!key || !allowedKeys.includes(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, direction });
    if (out.length >= MAX_SORT_KEYS) break;
  }
  return out;
}

export function serialiseMultiSort(sort: MultiSortState): string | null {
  if (sort.length === 0) return null;
  return sort
    .slice(0, MAX_SORT_KEYS)
    .map((entry) => (entry.direction === "desc" ? `-${entry.key}` : entry.key))
    .join(",");
}

/**
 * Click behaviour for a header: plain click replaces the sort, shift-click adds
 * the column as a tiebreaker.
 *
 * Cycles asc -> desc -> removed, so a third click clears rather than sticking
 * on descending with no way back except editing the URL.
 */
export function nextMultiSortFor(
  current: MultiSortState,
  key: string,
  options: { additive?: boolean } = {},
): MultiSortState {
  const existing = current.find((entry) => entry.key === key);

  if (!options.additive) {
    if (!existing) return [{ key, direction: "asc" }];
    if (existing.direction === "asc") return [{ key, direction: "desc" }];
    return [];
  }

  if (!existing) {
    return current.length >= MAX_SORT_KEYS ? current : [...current, { key, direction: "asc" }];
  }
  if (existing.direction === "asc") {
    return current.map((entry) => (entry.key === key ? { key, direction: "desc" as const } : entry));
  }
  return current.filter((entry) => entry.key !== key);
}

/** `orderBy` for Prisma. Array form preserves precedence; `[]` means default. */
export function toPrismaOrderBy(sort: MultiSortState): Array<Record<string, SortDirection>> {
  return sort.map((entry) => ({ [entry.key]: entry.direction }));
}

/* -------------------------------------------------------------------------- */
/* Selection                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * What a bulk action will run against.
 *
 * `mode: "matching"` is the dangerous one and is why this is a type rather than
 * a `string[]`: "select all 4,812 matching rows" cannot be represented as a
 * list of ids on the page, and a bulk action that quietly ran against only the
 * 50 visible rows — while the toolbar said 4,812 — would be the worst kind of
 * wrong, because it looks like it worked.
 */
export type Selection =
  | { mode: "none" }
  | { mode: "ids"; ids: string[] }
  | { mode: "matching"; excluded: string[]; estimated: number };

export const EMPTY_SELECTION: Selection = { mode: "none" };

export function selectionCount(selection: Selection, totalMatching: number): number {
  if (selection.mode === "none") return 0;
  if (selection.mode === "ids") return selection.ids.length;
  return Math.max(0, totalMatching - selection.excluded.length);
}

export function isRowSelected(selection: Selection, id: string): boolean {
  if (selection.mode === "none") return false;
  if (selection.mode === "ids") return selection.ids.includes(id);
  return !selection.excluded.includes(id);
}

export function toggleRow(selection: Selection, id: string): Selection {
  if (selection.mode === "matching") {
    const excluded = selection.excluded.includes(id)
      ? selection.excluded.filter((candidate) => candidate !== id)
      : [...selection.excluded, id];
    return { ...selection, excluded };
  }
  const ids = selection.mode === "ids" ? selection.ids : [];
  const next = ids.includes(id) ? ids.filter((candidate) => candidate !== id) : [...ids, id];
  return next.length === 0 ? EMPTY_SELECTION : { mode: "ids", ids: next };
}

/**
 * Shift-click: select the inclusive range between the anchor and the clicked
 * row, in the order the rows are currently displayed.
 */
export function selectRange(
  selection: Selection,
  orderedIds: readonly string[],
  anchorId: string,
  targetId: string,
): Selection {
  const from = orderedIds.indexOf(anchorId);
  const to = orderedIds.indexOf(targetId);
  if (from === -1 || to === -1) return toggleRow(selection, targetId);

  const [low, high] = from <= to ? [from, to] : [to, from];
  const range = orderedIds.slice(low, high + 1);

  if (selection.mode === "matching") {
    // In "all matching" mode a range re-includes rows rather than adding them.
    return { ...selection, excluded: selection.excluded.filter((id) => !range.includes(id)) };
  }
  const existing = selection.mode === "ids" ? selection.ids : [];
  return { mode: "ids", ids: [...new Set([...existing, ...range])] };
}

/** True when every row on the page is selected. Drives the header checkbox. */
export function allOnPageSelected(selection: Selection, orderedIds: readonly string[]): boolean {
  if (orderedIds.length === 0) return false;
  return orderedIds.every((id) => isRowSelected(selection, id));
}

/* -------------------------------------------------------------------------- */
/* Grouping                                                                   */
/* -------------------------------------------------------------------------- */

export const GROUP_PARAM = "group";

/**
 * `?group=status` — rows are banded under a header per distinct value.
 *
 * Allow-listed against the surface's sortable keys rather than its filterable
 * ones: grouping is implemented by ordering, so a key that cannot be ordered by
 * cannot be grouped by either, and letting a URL name an arbitrary column here
 * would reach `orderBy` exactly as an unvalidated sort key would.
 */
export function parseGroup(query: QueryInput, allowedKeys: readonly string[] = []): string | null {
  const raw = readParam(query, GROUP_PARAM)?.trim();
  if (!raw || !allowedKeys.includes(raw)) return null;
  return raw;
}

/**
 * `orderBy` with the group key forced to the front.
 *
 * Without this the groups fragment: rows sorted by name but grouped by status
 * would produce "new, contacted, new, closed, new…" and a band header above
 * each one. The group key must be the primary sort for banding to mean
 * anything, and the user's chosen sort becomes the order WITHIN each band.
 *
 * A page boundary can still split one group across two pages — that is honest,
 * since the page is a window on an ordered list, and the band header repeats at
 * the top of the next page.
 */
export function groupedOrderBy(
  group: string | null,
  sort: MultiSortState,
  groupDirection: SortDirection = "asc",
): Array<Record<string, SortDirection>> {
  if (!group) return toPrismaOrderBy(sort);
  const rest = sort.filter((entry) => entry.key !== group);
  const direction = sort.find((entry) => entry.key === group)?.direction ?? groupDirection;
  return [{ [group]: direction }, ...toPrismaOrderBy(rest)];
}

/** Toggle a column's grouping. Clicking the active group clears it. */
export function groupHref(
  basePath: string,
  query: QueryInput,
  current: string | null,
  key: string,
): string {
  // Back to page 1: staying on page 7 of the ungrouped order shows a slice of
  // rows unrelated to the bands now on screen.
  return buildHref(basePath, query, { [GROUP_PARAM]: current === key ? null : key, page: null });
}

export type LedgerBand<Row> = {
  /** The raw value every row in this band shares. */
  value: string;
  rows: Row[];
};

/**
 * Split an ALREADY-ORDERED page of rows into contiguous bands.
 *
 * Contiguous, not bucketed by value: if the rows arrive out of group order the
 * result shows that honestly as repeated bands, rather than silently
 * reordering the page and disagreeing with what the database returned.
 */
export function bandRows<Row>(
  rows: readonly Row[],
  valueOf: (row: Row) => string,
): Array<LedgerBand<Row>> {
  const bands: Array<LedgerBand<Row>> = [];
  for (const row of rows) {
    const value = valueOf(row);
    const last = bands[bands.length - 1];
    if (last && last.value === value) last.rows.push(row);
    else bands.push({ value, rows: [row] });
  }
  return bands;
}

/* -------------------------------------------------------------------------- */
/* Column visibility                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Apply a saved/URL column preference to a surface's column list.
 *
 * Generic over `{ key, primary? }` rather than importing LedgerColumn, which
 * would close an import cycle with ledger.tsx.
 *
 * Three rules, each there for a reason:
 *
 *   1. **Empty means "the surface default".** Not "no columns". So a view that
 *      stored nothing keeps following the surface as its columns change,
 *      rather than freezing the list as it was the day it was saved.
 *   2. **Unknown keys are dropped.** A stored view naming a column that has
 *      since been removed degrades to fewer columns instead of rendering a
 *      blank one or throwing.
 *   3. **The primary column cannot be hidden.** It is the row's header cell,
 *      so hiding it leaves every row with no accessible name — the table would
 *      read as a grid of values belonging to nobody.
 */
export function applyColumnPreference<T extends { key: string; primary?: boolean }>(
  columns: readonly T[],
  selected: readonly string[],
): T[] {
  if (selected.length === 0) return [...columns];

  const byKey = new Map(columns.map((column) => [column.key, column]));
  const chosen: T[] = [];
  const seen = new Set<string>();

  for (const key of selected) {
    const column = byKey.get(key);
    if (!column || seen.has(key)) continue;
    seen.add(key);
    chosen.push(column);
  }

  // A preference that matched NOTHING is a stale one — every column it named
  // has since been removed — so it is discarded in favour of the surface
  // default. Checked before the primary is re-inserted, because otherwise that
  // re-insertion would leave a one-column table and look deliberate.
  if (chosen.length === 0) return [...columns];

  // Re-insert a primary column the preference left out. It is the row's header
  // cell, so hiding it leaves every row with no accessible name.
  for (const column of columns) {
    if (!column.primary || seen.has(column.key)) continue;
    chosen.unshift(column);
    seen.add(column.key);
  }

  return chosen;
}
