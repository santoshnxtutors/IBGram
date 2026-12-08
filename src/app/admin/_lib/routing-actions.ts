"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError, isMissingTableError } from "./access";
import { AuditRequiredError } from "./audit";
import {
  RoutingAdminError,
  createRule,
  setRuleEnabled,
  updateRule,
  upsertPolicy,
  previewRouting,
} from "./routing-admin";

/**
 * Server actions behind the routing console.
 *
 * Every one returns `{ ok }` or `{ error }` and nothing throws, for the same
 * reason `family-actions.ts` does it: a thrown server action reaches the
 * browser as an opaque digest, so the operator who just saved a rule would not
 * know whether it took. The real failure still goes to the server log.
 */

export type RoutingActionResult = { ok: true; message: string } | { ok: false; error: string };

function describe(caught: unknown): string {
  if (caught instanceof RoutingAdminError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change routing.";
  }
  if (isMissingTableError(caught)) {
    return "Routing is not set up on this environment yet — the Phase 4 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

const PATH = "/admin/system/routing";

/** Form values arrive as strings; the facets are narrowed in `cleanMatch`. */
function readRule(form: FormData) {
  return {
    name: String(form.get("name") ?? ""),
    priority: Number(form.get("priority") ?? 100),
    strategy: String(form.get("strategy") ?? ""),
    surface: String(form.get("surface") ?? "leads"),
    match: {
      subject: form.get("subject"),
      curriculum: form.get("curriculum"),
      city: form.get("city"),
      language: form.get("language"),
      valueMin: form.get("valueMin"),
      valueMax: form.get("valueMax"),
    } as Record<string, unknown>,
    targetTeamId: (form.get("targetTeamId") as string) || null,
    targetStaffId: (form.get("targetStaffId") as string) || null,
    // An unchecked checkbox submits nothing at all, so absence is "off".
    enabled: form.get("enabled") === "on" || form.get("enabled") === "true",
  };
}

export async function createRuleAction(form: FormData): Promise<RoutingActionResult> {
  try {
    await createRule(readRule(form));
    revalidatePath(PATH);
    return { ok: true, message: "Rule created." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function updateRuleAction(form: FormData): Promise<RoutingActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which rule?" };
    await updateRule(id, readRule(form));
    revalidatePath(PATH);
    return { ok: true, message: "Rule saved." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function toggleRuleAction(form: FormData): Promise<RoutingActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    const enabled = String(form.get("next") ?? "") === "true";
    if (!id) return { ok: false, error: "Which rule?" };
    await setRuleEnabled(id, enabled);
    revalidatePath(PATH);
    return { ok: true, message: enabled ? "Rule enabled." : "Rule disabled." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function savePolicyAction(form: FormData): Promise<RoutingActionResult> {
  try {
    await upsertPolicy({
      name: String(form.get("name") ?? ""),
      stage: String(form.get("stage") ?? ""),
      minutes: Number(form.get("minutes") ?? 0),
      businessHoursOnly: form.get("businessHoursOnly") === "on" || form.get("businessHoursOnly") === "true",
      escalateToId: (form.get("escalateToId") as string) || null,
      enabled: form.get("enabled") === "on" || form.get("enabled") === "true",
    });
    revalidatePath(PATH);
    return { ok: true, message: "Policy saved." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export type PreviewResult =
  | { ok: true; ruleId: string | null; ruleName: string; strategy: string | null }
  | { ok: false; error: string };

/**
 * The dry run: which rule a hypothetical lead would hit.
 *
 * Creates nothing. An operator writing a rule can check it fires before a real
 * enquiry proves it does not — which is the difference between a safe change
 * and discovering on Monday that a week of leads went to the wrong queue.
 */
export async function previewRoutingAction(form: FormData): Promise<PreviewResult> {
  try {
    const value = form.get("value");
    const parsed = value === null || value === "" ? null : Number(value);
    const result = await previewRouting({
      subject: (form.get("subject") as string) || null,
      curriculum: (form.get("curriculum") as string) || null,
      city: (form.get("city") as string) || null,
      language: (form.get("language") as string) || null,
      value: parsed !== null && Number.isFinite(parsed) ? parsed : null,
    });
    return { ok: true, ...result };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
