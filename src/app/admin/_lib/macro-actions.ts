"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError } from "./access";
import { BulkRefusedError } from "./bulk";
import { MacroError } from "./macro-schema";
import { createMacro, deleteMacro, runMacro, setMacroEnabled } from "./macros";
import type { BulkTarget } from "./bulk";

/**
 * Server actions for macros.
 *
 * Each returns `{ ok }` or `{ error }` rather than throwing. A server action
 * that throws reaches the browser as an opaque digest in production, so
 * "Status must be one of new, reviewing, contacted" — the thing the operator
 * needs in order to fix their macro — would be replaced by a reference number.
 */

export type MacroActionResult =
  | { ok: true; message?: string; operationId?: string; undoableUntil?: string }
  | { ok: false; error: string };

/** Only the failures a user can act on are converted; a real bug still throws. */
async function run(work: () => Promise<string | MacroActionResult | void>): Promise<MacroActionResult> {
  try {
    const result = await work();
    if (result && typeof result === "object") return result;
    return { ok: true, ...(result ? { message: result } : {}) };
  } catch (caught) {
    if (caught instanceof MacroError || caught instanceof BulkRefusedError) {
      return { ok: false, error: caught.message };
    }
    if (caught instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters before running this."
            : "You do not have access to do that.",
      };
    }
    throw caught;
  }
}

export async function createMacroAction(form: FormData): Promise<MacroActionResult> {
  return run(async () => {
    const surfaceKey = String(form.get("surface") ?? "");
    const name = String(form.get("name") ?? "");
    const reason = String(form.get("reason") ?? "");
    const rawActions = String(form.get("actions") ?? "[]");

    let actions: unknown;
    try {
      actions = JSON.parse(rawActions);
    } catch {
      throw new MacroError("The macro's actions could not be read.");
    }

    const macro = await createMacro({
      surfaceKey,
      name,
      actions,
      reason,
      scopeKind: form.get("scopeKind"),
      scopeRef: form.get("scopeRef"),
    });
    revalidatePath(`/admin/${surfaceKey}`);
    return `Saved "${macro.name}".`;
  });
}

export async function setMacroEnabledAction(form: FormData): Promise<MacroActionResult> {
  return run(async () => {
    const id = String(form.get("id") ?? "");
    const enabled = String(form.get("enabled") ?? "") === "true";
    const reason = String(form.get("reason") ?? "");
    await setMacroEnabled({ id, enabled, reason });
    revalidatePath(`/admin/${String(form.get("surface") ?? "")}`);
    return enabled ? "Macro switched on." : "Macro switched off.";
  });
}

export async function deleteMacroAction(form: FormData): Promise<MacroActionResult> {
  return run(async () => {
    await deleteMacro({ id: String(form.get("id") ?? ""), reason: String(form.get("reason") ?? "") });
    revalidatePath(`/admin/${String(form.get("surface") ?? "")}`);
    return "Macro deleted.";
  });
}

export async function runMacroAction(form: FormData): Promise<MacroActionResult> {
  return run(async () => {
    const macroId = String(form.get("macroId") ?? "");
    const reason = String(form.get("reason") ?? "");
    const surface = String(form.get("surface") ?? "");

    let targets: BulkTarget[];
    try {
      const parsed = JSON.parse(String(form.get("targets") ?? "[]")) as unknown;
      if (!Array.isArray(parsed)) throw new Error("not an array");
      targets = parsed
        .filter((entry): entry is BulkTarget =>
          Boolean(
            entry &&
              typeof entry === "object" &&
              typeof (entry as BulkTarget).entityId === "string" &&
              typeof (entry as BulkTarget).entityType === "string",
          ),
        )
        .map((entry) => ({ entityType: entry.entityType, entityId: entry.entityId }));
    } catch {
      throw new MacroError("The selected rows could not be read.");
    }

    const result = await runMacro({ macroId, targets, reason });
    revalidatePath(`/admin/${surface}`);

    const failedNote = result.failed > 0 ? `, ${result.failed} failed` : "";
    const emailNote =
      result.emailed + result.notEmailed > 0
        ? ` ${result.emailed} email(s) sent${result.notEmailed > 0 ? `, ${result.notEmailed} not sent (no address, or refused: see the email log)` : ""}.`
        : "";
    return {
      ok: true as const,
      message: `"${result.macroName}" ran on ${result.succeeded} of ${result.total} rows${failedNote}.${emailNote}`,
      operationId: result.operationId,
      undoableUntil: result.undoableUntil.toISOString(),
    };
  });
}
