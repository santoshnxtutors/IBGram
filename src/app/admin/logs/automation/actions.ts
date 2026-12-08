"use server";

import { z } from "zod";

import { prisma } from "@/lib/db";

import { AccessDeniedError, requireConfirmed } from "../../_lib/access";
import { AuditRequiredError, EXPORT_APPROVAL_THRESHOLD, recordExport } from "../../_lib/audit";
import { toCsv } from "../../_lib/export";
import { runFilter } from "./runs";

/**
 * The run log's export: the runs the chips on screen select, newest first, at
 * most `EXPORT_APPROVAL_THRESHOLD` of them so it never needs sign-off. Same bar
 * as every logs export: `data.export` with a written reason, `logs.view` on
 * top, and an ExportLog row written before the file is handed back.
 */

const schema = z.object({
  status: z.string({ message: "Which outcome?" }).trim().max(16, "That outcome does not exist."),
  dry: z.enum(["all", "yes", "no"], { message: "Choose dry run, live or either." }),
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, "Write a reason of at least 8 characters.")
    .max(500, "Keep the reason under 500 characters."),
});

const COLUMNS = [
  { key: "startedAt", label: "Started (UTC)" },
  { key: "rule", label: "Rule" },
  { key: "subjectType", label: "Subject type" },
  { key: "subjectId", label: "Subject id" },
  { key: "status", label: "Outcome" },
  { key: "mode", label: "Mode" },
  { key: "hop", label: "Hop" },
  { key: "tookMs", label: "Took (ms)" },
  { key: "error", label: "Error" },
];

export async function exportAutomationRunsAction(
  input: unknown,
): Promise<{ ok: true; immediate: true; filename: string; csv: string; rowCount: number } | { error: string }> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "That request was not valid." };

  try {
    const ctx = await requireConfirmed("data.export", parsed.data.reason);
    // 404-equivalent, as on every logs export: no logs.view, no logs.
    if (!ctx.capabilities.has("logs.view")) return { error: "Not found." };
  } catch (caught) {
    if (caught instanceof AccessDeniedError) {
      return {
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters."
            : "You do not have the capability to export data.",
      };
    }
    throw caught;
  }

  const filter = runFilter(parsed.data.status, parsed.data.dry);
  const runs = await prisma.automationRun.findMany({
    where: filter.where,
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: EXPORT_APPROVAL_THRESHOLD,
    // Named columns: the rule's creator would drag a User row with a passwordHash.
    select: {
      status: true,
      error: true,
      dryRun: true,
      hop: true,
      subjectType: true,
      subjectId: true,
      startedAt: true,
      finishedAt: true,
      rule: { select: { name: true } },
    },
  });
  if (!runs.length) return { error: "No runs match, so there is nothing to export." };

  try {
    await recordExport({
      surface: "logs:automation",
      rowCount: runs.length,
      containsPii: false,
      filters: { status: filter.statusKey, dry: filter.dryKey },
    });
  } catch (caught) {
    if (caught instanceof AuditRequiredError) return { error: caught.message };
    throw caught;
  }

  const rows = runs.map((run) => ({
    startedAt: run.startedAt.toISOString(),
    rule: run.rule.name,
    subjectType: run.subjectType ?? "",
    subjectId: run.subjectId ?? "",
    status: run.status,
    mode: run.dryRun ? "dry run" : "live",
    hop: run.hop,
    tookMs: run.finishedAt ? Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime()) : "",
    error: run.error ?? "",
  }));
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return {
    ok: true,
    immediate: true,
    filename: `automation-runs-${stamp}.csv`,
    csv: toCsv(rows, COLUMNS),
    rowCount: rows.length,
  };
}
