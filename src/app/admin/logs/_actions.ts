"use server";

import { z } from "zod";

import { AccessDeniedError } from "../_lib/access";
import { AuditRequiredError } from "../_lib/audit";
import { fulfilLogExport, isLogSurface, parseLogFilters, requestLogExport } from "../_lib/logs-admin";

/**
 * The browser-facing wrappers for the logs console.
 *
 * Everything here arrives from a client component, so every argument is parsed
 * before it reaches the log module: a server action is a public endpoint with a
 * nicer calling convention, not a private function. Nothing in this file
 * decides anything — the capability, the row count and the approval threshold
 * are all settled server-side in `logs-admin.ts`.
 *
 * Only async functions are exported, because this file carries "use server".
 */

const REASON = z
  .string({ message: "Write a reason." })
  .trim()
  .min(8, "Write a reason of at least 8 characters.")
  .max(500, "Keep the reason under 500 characters.");

const requestSchema = z.object({
  surface: z
    .string({ message: "Which log?" })
    .trim()
    .min(1, "Which log?")
    .max(32, "That log does not exist."),
  window: z.string({ message: "Which window?" }).trim().max(8, "That window does not exist.").optional(),
  kind: z.string({ message: "Which filter?" }).trim().max(32, "That filter does not exist.").optional(),
  q: z.string({ message: "What are you searching for?" }).trim().max(120, "Keep the search under 120 characters.").optional(),
  reason: REASON,
});

const fulfilSchema = z.object({
  id: z.string({ message: "Which request?" }).trim().min(1, "Which request?").max(64, "Which request?"),
});

/** The first message zod produced, so the dialog says what to fix. */
function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "That request was not valid.";
}

/**
 * The two refusals worth explaining. `notFound()` — thrown by the gate when a
 * capability is missing — is deliberately not caught: it is Next's control
 * flow, and swallowing it would turn "you may not be here" into a toast.
 */
function explain(caught: unknown): { error: string } | null {
  if (caught instanceof AccessDeniedError) {
    return {
      error:
        caught.reason === "no-reason"
          ? "Write a reason of at least 8 characters."
          : "You do not have the capability to export data.",
    };
  }
  if (caught instanceof AuditRequiredError) return { error: caught.message };
  return null;
}

export async function requestLogExportAction(input: unknown): Promise<
  | { ok: true; immediate: true; filename: string; csv: string; rowCount: number }
  | { ok: true; immediate: false; requestId: string; rowCount: number }
  | { error: string }
> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: firstIssue(parsed.error) };
  if (!isLogSurface(parsed.data.surface)) return { error: "That log does not exist." };

  const filters = parseLogFilters(
    { window: parsed.data.window, kind: parsed.data.kind, q: parsed.data.q },
    parsed.data.surface,
  );

  try {
    const result = await requestLogExport({
      surface: parsed.data.surface,
      filters,
      reason: parsed.data.reason,
    });
    return result.ok ? result : { error: result.error };
  } catch (caught) {
    const explained = explain(caught);
    if (explained) return explained;
    throw caught;
  }
}

export async function fulfilLogExportAction(
  input: unknown,
): Promise<{ ok: true; filename: string; csv: string; rowCount: number } | { error: string }> {
  const parsed = fulfilSchema.safeParse(input);
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  try {
    const result = await fulfilLogExport({ id: parsed.data.id });
    return result.ok ? result : { error: result.error };
  } catch (caught) {
    const explained = explain(caught);
    if (explained) return explained;
    throw caught;
  }
}
