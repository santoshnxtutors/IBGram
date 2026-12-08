"use server";

import { z } from "zod";

import { parseAppLogQuery, SEARCH_MAX_LENGTH, sliceText } from "@/lib/platform/app-log";
import { pm2Apps } from "@/lib/platform/log-file";
import { AccessDeniedError, requireConfirmed } from "../../_lib/access";
import { AuditRequiredError, EXPORT_APPROVAL_THRESHOLD, recordExport } from "../../_lib/audit";
import { loadAppLogView } from "../../_lib/platform-admin";

/**
 * The app log viewer's one write: a slice download, which is an export.
 *
 * Same bar as every other file that leaves the logs console — `data.export`
 * with a written reason, `logs.view` on top so the export is not a side door
 * into logs the person cannot read, and an ExportLog row written before the
 * text is handed back. The slice is the newest `EXPORT_APPROVAL_THRESHOLD`
 * matching entries at most, so it never reaches the size that needs sign-off,
 * and it is redacted exactly as the screen is.
 */

const schema = z.object({
  app: z.string({ message: "Which app?" }).trim().min(1, "Which app?").max(64, "That app does not exist."),
  stream: z.enum(["error", "out"], { message: "Choose the error or the out stream." }),
  level: z.enum(["all", "warn", "error"], { message: "Choose a level." }),
  mode: z.enum(["text", "regex"], { message: "Choose text or pattern." }),
  q: z
    .string({ message: "The search must be text." })
    .max(SEARCH_MAX_LENGTH, `Keep the search under ${SEARCH_MAX_LENGTH} characters.`),
  from: z.string({ message: "The start time must be text." }).max(25, "That start time is not valid."),
  to: z.string({ message: "The end time must be text." }).max(25, "That end time is not valid."),
  at: z
    .number({ message: "That entry link is not valid." })
    .int("That entry link is not valid.")
    .min(0, "That entry link is not valid.")
    .nullable(),
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, "Write a reason of at least 8 characters.")
    .max(500, "Keep the reason under 500 characters."),
});

export type AppLogDownloadInput = Omit<z.input<typeof schema>, "reason">;

export async function downloadAppLogAction(
  input: unknown,
): Promise<{ ok: true; filename: string; text: string; rowCount: number } | { error: string }> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "That request was not valid." };
  const { reason, at, ...rest } = parsed.data;

  try {
    const ctx = await requireConfirmed("data.export", reason);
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

  if (!pm2Apps().includes(rest.app)) return { error: "That app's logs are not readable here." };
  const query = parseAppLogQuery({ ...rest, at: at == null ? undefined : String(at) }, pm2Apps());

  const result = await loadAppLogView(query, EXPORT_APPROVAL_THRESHOLD);
  if (!result.ok) return { error: result.reason };
  if (result.view.searchError) return { error: result.view.searchError };
  if (!result.view.entries.length) return { error: "Nothing matches, so there is nothing to download." };

  // File order in the download, the way the log itself reads.
  const entries = [...result.view.entries].reverse();
  try {
    await recordExport({
      surface: "logs:app",
      rowCount: entries.length,
      containsPii: false,
      filters: {
        app: query.app,
        stream: query.stream,
        level: query.level,
        mode: query.mode,
        q: query.q,
        from: query.from,
        to: query.to,
        at: query.at,
      },
    });
  } catch (caught) {
    if (caught instanceof AuditRequiredError) return { error: caught.message };
    throw caught;
  }

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return {
    ok: true,
    filename: `${query.app}-${query.stream}-${stamp}.log`,
    text: sliceText(entries),
    rowCount: entries.length,
  };
}
