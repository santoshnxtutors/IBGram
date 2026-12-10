import type { NextRequest } from "next/server";

import { jsonNoStore } from "@/lib/cache/revalidation";
import { contentSet } from "@/lib/seo/orphans";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { recordExport } from "../../../_lib/audit";
import { exportFilename, toCsv } from "../../../_lib/export";
import { internalLinksHref, loadOrphans } from "../data";

/**
 * Every orphan from the last crawl, as CSV. `?set=uae` narrows it to one
 * content set. Same gate as the board (seo.manage), and logged like every
 * other export: URLs only, no personal data, so no approval step.
 */

export const dynamic = "force-dynamic";

const SITE = "https://www.ibgram.com";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;

  const { report, age, detail } = await loadOrphans();
  if (!report) return jsonNoStore({ error: detail }, { status: 404 });

  const set = new URL(request.url).searchParams.get("set")?.trim() || null;
  const rows = report.orphans
    .filter((path) => !set || contentSet(path) === set)
    .map((path) => ({
      path,
      set: contentSet(path),
      url: `${SITE}${path}`,
      edit: `${SITE}${internalLinksHref(path)}`,
    }));

  await recordExport({
    surface: "seo-orphans",
    rowCount: rows.length,
    containsPii: false,
    filters: { set, builtAt: age?.builtAt?.toISOString() ?? null },
  });

  const body = toCsv(rows, [
    { key: "path", label: "Path" },
    { key: "set", label: "Content set" },
    { key: "url", label: "Live URL" },
    { key: "edit", label: "Internal links admin" },
  ]);

  return new Response(`﻿${body}`, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${exportFilename(set ? `orphans-${set}` : "orphans", "csv")}"`,
      "cache-control": "no-store, max-age=0, must-revalidate",
      "x-export-rows": String(rows.length),
    },
  });
}
