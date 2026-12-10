import type { NextRequest } from "next/server";

import { jsonNoStore } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { recordExport } from "../../_lib/audit";
import { requireAdminRequest } from "../../_lib/admin-auth";
import {
  MAX_EXPORT_ROWS,
  buildExport,
  countExportRows,
  exportNeedsApproval,
  exportTouchesPii,
  fetchExportRows,
  fulfilExportRequest,
  mayExport,
  type ExportFormat,
} from "../../_lib/export";
import { FILTER_PARAM, parseFilters, type FilterClause } from "../../_ui/ledger-filters";

/**
 * The one place rows leave the console.
 *
 * Two ways in:
 *   - `?id=<requestId>` redeems an approval. `fulfilExportRequest` owns the
 *     ownership check, the expiry check, the one-shot claim and the log row.
 *   - `?surface=leads&…` runs an export small and impersonal enough not to need
 *     approval. The threshold is re-tested here against the server's own count,
 *     because this handler is reachable directly and must not trust that the
 *     caller went through the button.
 */

export const dynamic = "force-dynamic";

/** Matches `requireConfirmed` in _lib/access.ts. */
const MIN_REASON_LENGTH = 8;

function formatOf(raw: string | null): ExportFormat {
  return raw === "xlsx" || raw === "xls" ? "xlsx" : "csv";
}

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const url = new URL(request.url);
  const id = url.searchParams.get("id");

  /**
   * An approved request carries the reason that was typed when it was raised,
   * and that is the reason the step-up is satisfied with. Asking again at
   * download time would only invite a second, different answer onto the same
   * export. Read before the gate because the gate needs it; nothing from this
   * row reaches the response.
   */
  const stored = id
    ? await prisma.exportRequest.findUnique({ where: { id }, select: { reason: true } })
    : null;

  // The header keeps a written reason out of access logs and Referer; the query
  // parameter stays supported for a plain link.
  const reason =
    stored?.reason ?? request.headers.get("x-export-reason") ?? url.searchParams.get("reason") ?? undefined;

  const ctx = await requireCapabilityForApi("data.export", { reason });
  if (isResponse(ctx)) return ctx;

  let surface: string;
  let filters: FilterClause[];
  let columns: string[] | null;
  let format: ExportFormat;
  let limit: number | undefined;

  if (id) {
    const fulfilled = await fulfilExportRequest({ id });
    if (!fulfilled.ok) {
      return jsonNoStore({ error: fulfilled.error }, { status: fulfilled.httpStatus });
    }
    surface = fulfilled.request.surface;
    filters = fulfilled.request.filters;
    columns = fulfilled.request.columns.length > 0 ? fulfilled.request.columns : null;
    format = fulfilled.request.format;
    /**
     * Sign-off was for a number of rows. If the table has grown since, the
     * extra rows were never approved, so they are not sent.
     *
     * ponytail: the cap is "the newest N", not "the N that existed then" —
     * pinning the exact set would mean snapshotting ids at request time. Cap
     * first; snapshot if anyone ever needs the set to be identical.
     */
    limit = fulfilled.request.rowCount;
  } else {
    surface = url.searchParams.get("surface") ?? "";
    // 404 rather than 400 for an unknown surface, so probing the parameter
    // tells the caller nothing about which tables exist. A surface they may not
    // export (payments without money.view) answers the same way.
    if (!mayExport(surface, ctx)) return jsonNoStore({ error: "Not found." }, { status: 404 });

    if (!reason || reason.trim().length < MIN_REASON_LENGTH) {
      return jsonNoStore(
        { error: `Send a written reason of at least ${MIN_REASON_LENGTH} characters.` },
        { status: 422 },
      );
    }

    filters = parseFilters(url.searchParams.getAll(FILTER_PARAM));
    const requested = url.searchParams.get("columns");
    columns = requested ? requested.split(",").map((key) => key.trim()).filter(Boolean) : null;
    format = formatOf(url.searchParams.get("format"));
  }

  const { rows, columns: resolved, truncated } = await fetchExportRows({ surface, filters, columns, limit });

  if (!id) {
    // Re-tested with the real numbers: a direct call to this handler must not
    // be able to pull an approval-sized export by claiming it is small.
    const rowCount = await countExportRows(surface, filters);
    const containsPii = exportTouchesPii(surface, resolved, filters);
    if (exportNeedsApproval(rowCount, containsPii)) {
      return jsonNoStore(
        {
          error:
            "This export needs sign-off before it can run. Raise it from the table so an owner or lead can approve it.",
          rowCount,
          containsPii,
        },
        { status: 409 },
      );
    }

    await recordExport({
      surface,
      rowCount: rows.length,
      containsPii,
      filters: { clauses: filters, columns: resolved.map((column) => column.key), truncated },
    });
  }

  /**
   * Masking is a separate decision from approval: approval signs off on the
   * volume, `pii.reveal` signs off on seeing real contact details. An approved
   * export still arrives masked for someone who does not hold the capability.
   */
  const built = buildExport({
    surface,
    columns: resolved,
    rows,
    format,
    maskPii: !ctx.capabilities.has("pii.reveal"),
  });

  return new Response(built.body, {
    status: 200,
    headers: {
      "content-type": built.contentType,
      // `exportFilename` reduces the surface to [a-z0-9-], so there is no
      // quote, semicolon or line break left here to inject a header with.
      "content-disposition": `attachment; filename="${built.filename}"`,
      "cache-control": "no-store, max-age=0, must-revalidate",
      "x-export-rows": String(rows.length),
      ...(truncated ? { "x-export-truncated": String(MAX_EXPORT_ROWS) } : {}),
    },
  });
}
