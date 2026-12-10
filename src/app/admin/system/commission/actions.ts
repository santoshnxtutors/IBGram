"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError, isMissingTableError, requireCapability } from "../../_lib/access";
import { AuditRequiredError } from "../../_lib/audit";
import {
  CommissionAdminError,
  createRule,
  previewCommission,
  setRuleEnabled,
  updateRule,
  type CommissionPreview,
  type RuleInput,
} from "../../_lib/commission-admin";

/**
 * Server actions behind the commission console.
 *
 * Thin on purpose: the validation, the audit write and the capability live in
 * `_lib/commission-admin.ts`, exactly as routing splits its rules engine from
 * its actions. These only translate a form into that input and an exception
 * into a sentence — because a thrown server action reaches the browser as an
 * opaque digest, and "did my rate change save?" is the worst possible question
 * to be left with.
 */

export type CommissionActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/system/commission";

/**
 * Next signals control flow by throwing an Error carrying a `digest`, and
 * `requireCapability` calls `notFound()`. Read here so a capability refusal
 * becomes a sentence instead of `NEXT_HTTP_ERROR_FALLBACK;404` under the form;
 * any other digest is a `redirect()` and has to keep travelling.
 */
function describe(caught: unknown): string {
  const digest =
    typeof caught === "object" && caught !== null && typeof (caught as { digest?: unknown }).digest === "string"
      ? (caught as { digest: string }).digest
      : null;
  if (digest) {
    if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
    return "You do not have access to change commission rules.";
  }
  if (caught instanceof CommissionAdminError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change commission rules.";
  }
  if (isMissingTableError(caught)) {
    return "Commission rules are not available on this environment yet — the Phase 5 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/** Form values are strings; the amounts are parsed as Decimals in the lib. */
function readRule(form: FormData): RuleInput {
  return {
    scope: String(form.get("scope") ?? ""),
    refId: String(form.get("refId") ?? ""),
    percentage: String(form.get("percentage") ?? ""),
    flatFee: String(form.get("flatFee") ?? ""),
    appliesTo: String(form.get("appliesTo") ?? "tuition"),
    priority: Number(form.get("priority") ?? 100),
    effectiveFrom: String(form.get("effectiveFrom") ?? ""),
    effectiveTo: String(form.get("effectiveTo") ?? ""),
    // An unchecked checkbox submits nothing at all, so absence is "off".
    enabled: form.get("enabled") === "on" || form.get("enabled") === "true",
    note: String(form.get("note") ?? ""),
  };
}

export async function createCommissionRuleAction(form: FormData): Promise<CommissionActionResult> {
  try {
    // The reason is typed by the operator and recorded verbatim. The
    // `no-reason` branch in `describe()` below used to be unreachable because
    // nothing on this path asked for one.
    await createRule(readRule(form), String(form.get("reason") ?? ""));
    revalidatePath(PATH);
    return { ok: true, message: "Rule created. It prices earnings from its start date onwards." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function updateCommissionRuleAction(form: FormData): Promise<CommissionActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which rule?" };
    await updateRule(id, readRule(form), String(form.get("reason") ?? ""));
    revalidatePath(PATH);
    return { ok: true, message: "Rule saved." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function toggleCommissionRuleAction(form: FormData): Promise<CommissionActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    const enabled = String(form.get("next") ?? "") === "true";
    if (!id) return { ok: false, error: "Which rule?" };
    await setRuleEnabled(id, enabled, String(form.get("reason") ?? ""));
    revalidatePath(PATH);
    return { ok: true, message: enabled ? "Rule enabled." : "Rule disabled — past statements keep citing it." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export type PreviewResult = { ok: true; preview: CommissionPreview } | { ok: false; error: string };

/**
 * What rate would this tutor get for this subject, on this date?
 *
 * Writes nothing. The ladder is the whole feature and it is otherwise only
 * ever proved by the next payout — by which point the wrong rate has already
 * been approved and paid.
 */
export async function previewCommissionAction(form: FormData): Promise<PreviewResult> {
  try {
    // The answer is a rate, which is finance: the page needs money.view, so
    // its preview does too, whatever `previewCommission` itself asks for.
    await requireCapability("money.view");
    const onText = String(form.get("on") ?? "").trim();
    const on = onText ? new Date(onText) : new Date();
    if (Number.isNaN(on.getTime())) return { ok: false, error: "That is not a date." };

    const preview = await previewCommission({
      tutorId: String(form.get("tutorId") ?? "") || null,
      citySlug: String(form.get("citySlug") ?? "") || null,
      subject: String(form.get("subject") ?? "") || null,
      appliesTo: String(form.get("appliesTo") ?? "tuition"),
      on,
    });
    return { ok: true, preview };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
