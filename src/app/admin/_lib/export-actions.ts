"use server";

import { z } from "zod";

import { AccessDeniedError } from "./access";
import { AuditRequiredError } from "./audit";
import {
  type ExportRequestSummary,
  decideExportRequest,
  fulfilExportRequest,
  listExportRequests,
  requestExport,
} from "./export";

/**
 * The browser-facing wrappers.
 *
 * Every argument here arrives from a client component, so each one is parsed
 * before it reaches the export module — a server action is a public endpoint
 * with a nicer calling convention, not a private function.
 *
 * Failures come back as `{ error }` rather than thrown: the dialog that called
 * the action has to show the refusal in place, and an uncaught server-action
 * throw loses the typed reason the person just wrote.
 */

const REASON = z.string({ message: "Write a reason." }).trim().min(8, "Write a reason of at least 8 characters.");
const SURFACE = z.string({ message: "Which table?" }).trim().min(1, "Which table?").max(64, "Unknown table.");
const FORMAT = z.enum(["csv", "xlsx"], { message: "Choose CSV or Excel." });

const requestSchema = z.object({
  surface: SURFACE,
  /** The serialised `f` query param; parsed and validated server-side. */
  filters: z.string().max(4000, "That filter is too long.").nullish(),
  columns: z.array(z.string().trim().min(1).max(64)).max(80, "Too many columns.").nullish(),
  rowCount: z.number().int().min(0).max(10_000_000).nullish(),
  format: FORMAT.default("csv"),
  reason: REASON,
});

const decideSchema = z.object({
  id: z.string({ message: "Which request?" }).trim().min(1, "Which request?").max(64, "Which request?"),
  approve: z.boolean({ message: "Approve or deny?" }),
  note: z.string().trim().max(500, "Keep the note under 500 characters.").optional(),
  reason: REASON,
});

const listSchema = z.object({
  status: z.enum(["pending", "approved", "denied", "fulfilled", "expired"]).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export type ActionError = { error: string };

export type RequestExportActionResult =
  | { ok: true; immediate: true; rowCount: number; containsPii: boolean }
  | { ok: true; immediate: false; requestId: string; rowCount: number; containsPii: boolean }
  | ActionError;

/** The first message zod produced, so the dialog says what to fix. */
function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "That request was not valid.";
}

/**
 * AccessDeniedError and AuditRequiredError are the two refusals worth
 * explaining. `notFound()` — thrown by the gate when the capability is missing
 * — is deliberately not caught: it is Next's control flow, and swallowing it
 * would turn "you may not be here" into a generic error toast.
 */
function explain(caught: unknown): ActionError | null {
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

export async function requestExportAction(input: unknown): Promise<RequestExportActionResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  try {
    const result = await requestExport({
      surface: parsed.data.surface,
      filters: parsed.data.filters ?? null,
      columns: parsed.data.columns ?? null,
      rowCount: parsed.data.rowCount ?? undefined,
      format: parsed.data.format,
      reason: parsed.data.reason,
    });
    return result.ok ? result : { error: result.error };
  } catch (caught) {
    const explained = explain(caught);
    if (explained) return explained;
    throw caught;
  }
}

export async function decideExportRequestAction(input: unknown): Promise<{ ok: true; status: string } | ActionError> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  try {
    const result = await decideExportRequest(parsed.data);
    return result.ok ? { ok: true, status: result.status } : { error: result.error };
  } catch (caught) {
    const explained = explain(caught);
    if (explained) return explained;
    throw caught;
  }
}

/**
 * Marks an approved request as redeemed without streaming anything.
 *
 * The download itself goes through `GET /admin/api/export`, because a server
 * action returns a value and not a response with Content-Disposition. This
 * exists for the approvals screen's "cancel this download" style flows and for
 * tests, so the one-shot claim is reachable without an HTTP request.
 */
export async function fulfilExportRequestAction(
  input: unknown,
): Promise<{ ok: true; surface: string; rowCount: number } | ActionError> {
  const parsed = decideSchema.pick({ id: true }).safeParse(input);
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  try {
    const result = await fulfilExportRequest({ id: parsed.data.id });
    return result.ok
      ? { ok: true, surface: result.request.surface, rowCount: result.request.rowCount }
      : { error: result.error };
  } catch (caught) {
    const explained = explain(caught);
    if (explained) return explained;
    throw caught;
  }
}

export async function listExportRequestsAction(input: unknown = {}): Promise<ExportRequestSummary[]> {
  const parsed = listSchema.safeParse(input ?? {});
  if (!parsed.success) return [];
  return listExportRequests(parsed.data);
}
