/**
 * The Ledger — the console's table engine.
 *
 * A server component: sorting and pagination are links, so a sorted, paged view
 * is a URL you can share and it works with JavaScript disabled. The only client
 * code is a small keyboard island.
 *
 * Below 768px the table restacks into cards (see .ac-ledger in tokens.css) so a
 * phone never gets a horizontal scrollbar.
 */
import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { LedgerKeyboard } from "./LedgerKeyboard";
import { HeaderCheckbox, RowCheckbox, SelectAllMatchingBar } from "./LedgerSelection";
import { LedgerSortHeader } from "./LedgerSortHeader";
import {
  KEYSET_THRESHOLD,
  PAGE_SIZES,
  type MultiSortState,
  type PageState,
  type QueryInput,
  type SortState,
  buildHref,
  pageCount,
  pageHref,
  pageSizeHref,
  pageWindow,
  rangeLabel,
  sortHref,
  bandRows,
} from "./ledger-state";
import type { SpineState } from "./marks";

export type LedgerColumn<Row> = {
  /** Stable id, also the `?sort=` value when sortable. */
  key: string;
  header: string;
  cell: (row: Row, index: number) => ReactNode;
  /** Sortable columns render a header link. Needs `basePath` + `query`. */
  sortable?: boolean;
  align?: "left" | "right";
  /** A CSS width for the column, e.g. "12rem" or "1fr". */
  width?: string;
  /** Hidden in the card layout below 768px — for low-value columns. */
  hideOnMobile?: boolean;
  /**
   * In the card layout below 768px, the cell sits under its label at the
   * card's full width instead of beside it — for a cell of controls, which
   * beside its label is left too little room to be operable.
   */
  stackOnMobile?: boolean;
  /** Renders as the card's heading on mobile instead of a labelled row. */
  primary?: boolean;
};

export type LedgerProps<Row> = {
  columns: Array<LedgerColumn<Row>>;
  rows: Row[];
  /** Stable React key per row. Index is the fallback but a real id is better. */
  getRowKey?: (row: Row, index: number) => string;
  /** Drives the 3px left spine. */
  getRowState?: (row: Row, index: number) => SpineState;
  /** Makes the whole row a link. */
  getRowHref?: (row: Row, index: number) => string | undefined;

  caption: string;
  empty?: { title: string; detail?: string };
  error?: string | null;
  loading?: boolean;

  /** Required for sorting and pagination links. */
  basePath?: string;
  query?: QueryInput;
  sort?: SortState;
  /** Total across all pages — omit for a client-side/complete list. */
  total?: number;
  pageState?: PageState;

  /** Freeze the first column horizontally. Default true when >4 columns. */
  freezeFirstColumn?: boolean;
  toolbar?: ReactNode;
  className?: string;
  /**
   * Ordered sort keys. When present this replaces the single-key `sort`, so a
   * surface opts into multi-column sorting without every existing caller
   * having to change.
   */
  multiSort?: MultiSortState;
  /**
   * Turns on the checkbox column. Requires a LedgerSelectionProvider above this
   * table; without one the checkboxes render nothing rather than throwing, so a
   * misconfigured page degrades instead of breaking.
   */
  selectable?: boolean;
  /** Label read out for a row's checkbox, e.g. the person's name. */
  getRowLabel?: (row: Row, index: number) => string;
  /** Rendered under the toolbar: filter chips, the bulk bar, banners. */
  banner?: ReactNode;
  /**
   * Column key the rows are banded by. The ROWS must already arrive ordered by
   * it (see `groupedOrderBy`) — this only draws the headers.
   */
  groupBy?: string | null;
  /** The value each row contributes to its band. Required when groupBy is set. */
  getGroupValue?: (row: Row, index: number) => string;
  /** Band header text. Defaults to the raw value. */
  getGroupLabel?: (value: string) => ReactNode;
};

export function Ledger<Row>({
  columns,
  rows,
  getRowKey,
  getRowState,
  getRowHref,
  caption,
  empty,
  error,
  loading,
  basePath,
  query,
  sort,
  total,
  pageState,
  freezeFirstColumn,
  toolbar,
  className,
  multiSort,
  selectable,
  getRowLabel,
  banner,
  groupBy,
  getGroupValue,
  getGroupLabel,
}: LedgerProps<Row>) {
  if (loading) return <LedgerSkeleton columns={columns.length} />;
  if (error) return <LedgerError message={error} />;
  // rows can arrive undefined across an `any` boundary; that threw straight
  // past the error and empty states that exist for exactly this.
  const safeRows = Array.isArray(rows) ? rows : [];

  const freeze = freezeFirstColumn ?? columns.length > 4;
  // Multi-sort wins when a surface supplies it; the single-key `sort` stays for
  // the four surfaces already using it, and both read the same `?sort=` param.
  const sortKeys: MultiSortState =
    multiSort ?? (sort?.key ? [{ key: sort.key, direction: sort.direction }] : []);
  const canSort = Boolean(basePath && query && (multiSort || sort));
  const useMultiSort = Boolean(multiSort && basePath && query);

  // Rows are paired with their original index BEFORE banding, so the roving
  // tabindex and every cell callback keep the position they had in the page.
  const indexed = safeRows.map((row, index) => ({ row, index }));
  const bands =
    groupBy && getGroupValue
      ? bandRows(indexed, (entry) => getGroupValue(entry.row, entry.index))
      : [{ value: "", rows: indexed }];
  const columnCount = columns.length + (selectable ? 1 : 0);
  const showPager = Boolean(basePath && query && pageState && typeof total === "number");

  /**
   * Fixed layout, but only when the surface has actually budgeted every column.
   *
   * With `table-layout: auto` the browser sizes columns by their content, and
   * on a wide table that is not a layout, it is an auction. Tutor signups lost
   * it badly: a `PersonChip` carrying a name and a headline claimed roughly 900
   * pixels, every text column was squeezed to one word per line, and the
   * publish button — which declared `width: "7.5rem"` — was compressed to about
   * ten pixels and rendered one LETTER per line. A declared width is only a
   * hint under `auto`; the browser is free to ignore it, and it did.
   *
   * `fixed` makes the declared widths binding, so the table is as wide as the
   * surface said and scrolls horizontally inside `.ac-ledger-scroll` instead of
   * crushing itself to fit. It is opted into by data rather than by a flag: a
   * surface that has not sized its columns keeps the old behaviour exactly, so
   * this cannot reflow a page nobody has looked at.
   */
  const allColumnsSized = columns.length > 0 && columns.every((column) => Boolean(column.width));

  return (
    <div
      className={cn("ac-ledger", className)}
      data-freeze={freeze ? "1" : undefined}
      data-fixed={allColumnsSized ? "1" : undefined}
    >
      {toolbar && <div className="ac-ledger-toolbar">{toolbar}</div>}
      {banner}
      {selectable && <SelectAllMatchingBar />}

      {safeRows.length === 0 ? (
        <LedgerEmpty title={empty?.title ?? "No records found"} detail={empty?.detail} />
      ) : (
        <>
          <LedgerKeyboard />
          <div className="ac-ledger-scroll ac-scroll" tabIndex={0} role="group" aria-label={caption}>
            <table>
              <caption className="sr-only">{caption}</caption>
              {/* The widths live here rather than only on the `th`, because
                  under `table-layout: fixed` the first row — colgroup included —
                  is what the browser sizes from. The checkbox column is sized
                  to match .ac-ledger-check-cell so it cannot steal from the
                  first real column. */}
              {allColumnsSized && (
                <colgroup>
                  {selectable && <col style={{ width: "2.75rem" }} />}
                  {columns.map((column) => (
                    <col key={column.key} style={{ width: column.width }} />
                  ))}
                </colgroup>
              )}
              <thead>
                <tr>
                  {selectable && (
                    <th scope="col" className="ac-ledger-check-cell">
                      <HeaderCheckbox />
                    </th>
                  )}
                  {columns.map((column, columnIndex) => (
                    <th
                      key={column.key}
                      scope="col"
                      data-freeze-cell={columnIndex === 0 ? "1" : undefined}
                      style={column.width ? { width: column.width } : undefined}
                      data-align={column.align === "right" ? "right" : undefined}
                      aria-sort={(() => {
                        if (!canSort || !column.sortable) return undefined;
                        const entry = sortKeys.find((candidate) => candidate.key === column.key);
                        if (!entry) return "none";
                        return entry.direction === "asc" ? "ascending" : "descending";
                      })()}
                    >
                      {canSort && column.sortable ? (
                        useMultiSort ? (
                          <LedgerSortHeader
                            basePath={basePath!}
                            query={query!}
                            sort={sortKeys}
                            columnKey={column.key}
                            header={column.header}
                          />
                        ) : (
                          <Link
                            href={sortHref(basePath!, query!, sort!, column.key)}
                            className="ac-ledger-sort"
                            data-active={sort?.key === column.key ? "1" : undefined}
                          >
                            <span>{column.header}</span>
                            <SortGlyph active={sort?.key === column.key} direction={sort?.direction} />
                          </Link>
                        )
                      ) : (
                        column.header
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {bands.map((band) => (
                  <Fragment key={`band:${band.value}`}>
                    {groupBy && (
                      <tr className="ac-ledger-band">
                        {/* scope="colgroup" because the heading labels the rows
                            beneath it across every column, which is what a band
                            header is; a plain <td> would leave it unannounced. */}
                        <th scope="colgroup" colSpan={columnCount}>
                          <span>{getGroupLabel ? getGroupLabel(band.value) : band.value || "—"}</span>
                          <span className="ac-ledger-band-count">{band.rows.length}</span>
                        </th>
                      </tr>
                    )}
                    {band.rows.map(({ row, index }) => {
                  const href = getRowHref?.(row, index);
                  const key = getRowKey?.(row, index) ?? String(index);
                  return (
                    <tr
                      key={key}
                      data-state={getRowState?.(row, index) ?? undefined}
                      // Roving tabindex: the table is one tab stop and the arrow
                      // keys move within it, rather than 50 stops before the pager.
                      tabIndex={index === 0 ? 0 : -1}
                      data-href={href}
                    >
                      {selectable && (
                        <td className="ac-ledger-check-cell" data-label="Select">
                          <RowCheckbox id={key} label={getRowLabel?.(row, index) ?? key} />
                        </td>
                      )}
                      {columns.map((column, columnIndex) => {
                        const content = column.cell(row, index);
                        // A real <Link> in the first cell, so a mouse click,
                        // middle-click and open-in-new-tab all work — the
                        // keyboard path alone left mouse users stranded.
                        const body =
                          href && columnIndex === 0 ? (
                            <Link href={href} className="ac-ledger-row-link">
                              {content}
                            </Link>
                          ) : (
                            content
                          );
                        // `scope` is valid only on <th>; on a <td> browsers and
                        // AT ignore it, leaving rows with no row header.
                        const Cell = columnIndex === 0 ? "th" : "td";
                        return (
                          <Cell
                            key={column.key}
                            data-label={column.header}
                            data-align={column.align === "right" ? "right" : undefined}
                            data-primary={column.primary ? "1" : undefined}
                            data-freeze-cell={columnIndex === 0 ? "1" : undefined}
                            data-hide-mobile={column.hideOnMobile ? "1" : undefined}
                            data-stack-mobile={column.stackOnMobile ? "1" : undefined}
                            scope={columnIndex === 0 ? "row" : undefined}
                          >
                            {body}
                          </Cell>
                        );
                      })}
                    </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {showPager && (
        <LedgerPager
          basePath={basePath!}
          query={query!}
          pageState={pageState!}
          total={total!}
          shown={safeRows.length}
        />
      )}
    </div>
  );
}

function SortGlyph({ active, direction }: { active?: boolean; direction?: "asc" | "desc" }) {
  if (!active) return <ChevronsUpDown aria-hidden className="ac-ledger-sort-glyph" />;
  return direction === "desc" ? (
    <ArrowDown aria-hidden className="ac-ledger-sort-glyph" />
  ) : (
    <ArrowUp aria-hidden className="ac-ledger-sort-glyph" />
  );
}

function LedgerPager({
  basePath,
  query,
  pageState,
  total,
  shown,
}: {
  basePath: string;
  query: QueryInput;
  pageState: PageState;
  total: number;
  /** Rows on this page, for the label when paging by cursor. */
  shown: number;
}) {
  const { keyset } = pageState;
  // A sorted ledger past the threshold pages by number through that many rows only.
  const reachable = pageState.capped ? Math.min(total, KEYSET_THRESHOLD) : total;
  const pages = pageCount(reachable, pageState.pageSize);
  const window = pageWindow(pageState.page, pages);
  const atStart = pageState.page <= 1;
  const atEnd = pageState.page >= pages;
  const cursorHref = (param: "after" | "before", value: string) =>
    buildHref(basePath, query, { page: null, [param]: value });

  return (
    <nav className="ac-ledger-pager" aria-label="Pagination">
      <p className="ac-num">
        {keyset
          ? `${shown.toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")}`
          : rangeLabel(total, pageState)}
        {pageState.capped &&
          ` — a sorted list pages through its first ${KEYSET_THRESHOLD.toLocaleString("en-IN")} rows; clear the sort to reach the rest.`}
      </p>

      {keyset ? (
        <div className="ac-ledger-pages">
          <PagerLink href={buildHref(basePath, query, { page: null })} disabled={!keyset.previous} label="First page">
            First
          </PagerLink>
          <PagerLink
            href={keyset.previous ? cursorHref("before", keyset.previous) : ""}
            disabled={!keyset.previous}
            label="Previous page"
          >
            <ChevronLeft aria-hidden className="size-3.5" />
          </PagerLink>
          <PagerLink
            href={keyset.next ? cursorHref("after", keyset.next) : ""}
            disabled={!keyset.next}
            label="Next page"
          >
            <ChevronRight aria-hidden className="size-3.5" />
          </PagerLink>
        </div>
      ) : (
        <div className="ac-ledger-pages">
          <PagerLink href={pageHref(basePath, query, pageState.page - 1)} disabled={atStart} label="Previous page">
            <ChevronLeft aria-hidden className="size-3.5" />
          </PagerLink>

          {window.map((page, index) =>
            page === null ? (
              <span key={`gap-${index}`} className="ac-ledger-gap" aria-hidden>
                …
              </span>
            ) : (
              <Link
                key={page}
                href={pageHref(basePath, query, page)}
                className="ac-ledger-page ac-num"
                data-current={page === pageState.page ? "1" : undefined}
                aria-current={page === pageState.page ? "page" : undefined}
              >
                {page}
              </Link>
            ),
          )}

          <PagerLink href={pageHref(basePath, query, pageState.page + 1)} disabled={atEnd} label="Next page">
            <ChevronRight aria-hidden className="size-3.5" />
          </PagerLink>
        </div>
      )}

      <div className="ac-ledger-sizes">
        <span className="ac-section">Rows</span>
        {PAGE_SIZES.map((size) => (
          <Link
            key={size}
            href={pageSizeHref(basePath, query, size)}
            className="ac-ledger-size ac-num"
            data-current={size === pageState.pageSize ? "1" : undefined}
          >
            {size}
          </Link>
        ))}
      </div>
    </nav>
  );
}

function PagerLink({
  href,
  disabled,
  label,
  children,
}: {
  href: string;
  disabled: boolean;
  label: string;
  children: ReactNode;
}) {
  if (disabled) {
    return (
      <span className="ac-ledger-page" data-disabled="1" role="button" aria-disabled="true" aria-label={label}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href} className="ac-ledger-page" aria-label={label}>
      {children}
    </Link>
  );
}

export function LedgerEmpty({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="ac-ledger-empty">
      <p className="ac-ledger-empty-title">{title}</p>
      {detail && <p className="ac-ledger-empty-detail">{detail}</p>}
    </div>
  );
}

export function LedgerError({ message }: { message: string }) {
  return (
    <div className="ac-ledger-error" role="alert">
      <p className="ac-ledger-error-title">This table could not load</p>
      <p className="ac-ledger-error-detail">{message}</p>
    </div>
  );
}

/** Shaped like the table that is coming, so the page does not jump when it lands. */
export function LedgerSkeleton({ columns = 5, rows = 8 }: { columns?: number; rows?: number }) {
  return (
    <div className="ac-ledger-skeleton" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading table</span>
      {Array.from({ length: rows }, (_, rowIndex) => (
        <div key={rowIndex} className="ac-ledger-skeleton-row">
          {Array.from({ length: columns }, (_, columnIndex) => (
            <span key={columnIndex} className="ac-ledger-skeleton-cell" />
          ))}
        </div>
      ))}
    </div>
  );
}
