"use server";

/**
 * Server actions for the integrations hub.
 *
 * Each returns `{ ok }` or `{ error }` rather than throwing: a server action
 * that throws reaches the browser as an opaque digest in production, and the
 * thing an operator needs here — "Cloudinary has no cloud named ibgram" — would
 * be replaced by a reference number.
 *
 * Nothing in any return value is a secret. The forms post secrets in; nothing
 * sends one back.
 */
import { revalidatePath } from "next/cache";

import { AccessDeniedError } from "../_lib/access";
import { IntegrationsError, saveIntegration, setIntegrationStatus, testIntegration } from "../_lib/integrations-admin";

export type IntegrationActionResult = { ok: true; message: string } | { ok: false; error: string };

async function run(work: () => Promise<string>): Promise<IntegrationActionResult> {
  try {
    return { ok: true, message: await work() };
  } catch (caught) {
    if (caught instanceof IntegrationsError) return { ok: false, error: caught.message };
    if (caught instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters before saving a credential."
            : "You do not have access to do that.",
      };
    }
    throw caught;
  }
}

/** Reads the `config.*` and `secret.*` fields a form posted. */
function fieldsFrom(form: FormData, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (!name.startsWith(`${prefix}.`) || typeof value !== "string") continue;
    out[name.slice(prefix.length + 1)] = value;
  }
  return out;
}

export async function saveIntegrationAction(form: FormData): Promise<IntegrationActionResult> {
  return run(async () => {
    const result = await saveIntegration({
      key: String(form.get("key") ?? ""),
      config: fieldsFrom(form, "config"),
      secrets: fieldsFrom(form, "secret"),
      clear: form.getAll("clear").map(String),
      reason: String(form.get("reason") ?? ""),
      rotation: String(form.get("rotation") ?? "") === "true",
    });
    revalidatePath("/admin/integrations");
    return result.message;
  });
}

export async function testIntegrationAction(form: FormData): Promise<IntegrationActionResult> {
  return run(async () => {
    const result = await testIntegration(String(form.get("key") ?? ""));
    revalidatePath("/admin/integrations");
    if (!result.ok) throw new IntegrationsError(result.message);
    return `${result.message} (${result.ms}ms)`;
  });
}

export async function setIntegrationStatusAction(form: FormData): Promise<IntegrationActionResult> {
  return run(async () => {
    const raw = String(form.get("status") ?? "");
    if (raw !== "live" && raw !== "disabled") {
      throw new IntegrationsError("An integration is either live or disabled.");
    }
    const result = await setIntegrationStatus({
      key: String(form.get("key") ?? ""),
      status: raw,
      reason: String(form.get("reason") ?? ""),
    });
    revalidatePath("/admin/integrations");
    return result.message;
  });
}
