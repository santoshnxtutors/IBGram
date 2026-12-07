"use server";

import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { emailLayout, sendMailRaw } from "@/lib/mail";

import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { normaliseAddress } from "./email-centre";
import {
  TEMPLATE_LIMITS,
  builtInTemplate,
  draftProblem,
  readVariables,
  renderDraft,
  type TemplateDraft,
} from "./email-template-catalogue";

/**
 * Editing the wording of the platform's emails.
 *
 * Three decisions in this file are worth knowing before changing anything.
 *
 * **A new row changes nothing.** `EmailTemplate.enabled` defaults to false and
 * nothing here flips it as a side effect of a save. Drafting a template must
 * not alter what a customer receives, because the person drafting it is
 * iterating on wording and would otherwise be editing live transactional mail
 * one keystroke at a time. Going live is a separate, reasoned act.
 *
 * **The version row is written in the same transaction as the save.** Email
 * wording carries payment and legal detail, so "what did we actually send them
 * in March" has to be answerable, and the answer cannot depend on somebody
 * having remembered to keep a copy. Each version holds the content AS SAVED,
 * so the highest version always equals the current row and the history is a
 * complete append-only list of every state the template has been in.
 *
 * **The test email cannot be aimed.** `sendTestToSelfAction` takes no
 * recipient. It reads the signed-in staff member's own address off the session
 * and sends there, and there is no parameter, form field or override that can
 * change that. A "send a test to…" box on this page would be a one-click way
 * to email a customer an unfinished draft.
 */

export type TemplateActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/email-templates";
const CAPABILITY = "settings.manage" as const;

const MIGRATION_PENDING =
  "Email templates are not set up on this environment yet — the Phase 7 migration has not been run.";

function describe(caught: unknown): string {
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? `Write a reason of at least ${TEMPLATE_LIMITS.reasonMin} characters before confirming.`
      : "You do not have access to change email templates.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (isMissingTableError(caught)) return MIGRATION_PENDING;
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * Narrow a submitted draft.
 *
 * `draftProblem` is shared with the editor, so a form that accepts something
 * this action will refuse cannot exist — and the refusal arrives here anyway,
 * because a direct call to a server action does not go through the form.
 */
function parseDraft(input: {
  key?: unknown;
  subject?: unknown;
  bodyHtml?: unknown;
  bodyText?: unknown;
  variables?: unknown;
}): { ok: true; value: TemplateDraft } | { ok: false; error: string } {
  const draft: TemplateDraft = {
    key: typeof input.key === "string" ? input.key.trim().toLowerCase() : "",
    subject: typeof input.subject === "string" ? input.subject : "",
    bodyHtml: typeof input.bodyHtml === "string" ? input.bodyHtml : "",
    bodyText: typeof input.bodyText === "string" ? input.bodyText : "",
    variables: readVariables(input.variables),
  };

  const problem = draftProblem(draft);
  if (problem) return { ok: false, error: problem };
  return { ok: true, value: draft };
}

/** `variables` is a declared shape; Prisma's Json input type cannot express it. */
function asJson(value: unknown): Prisma.InputJsonValue {
  return value as unknown as Prisma.InputJsonValue;
}

/* -------------------------------------------------------------------------- */
/* Save                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Create or update a template, with its version row.
 *
 * `enabled` is deliberately absent from both the create and the update. A new
 * row arrives disabled, an existing row keeps whatever it was, and only
 * `setTemplateEnabledAction` moves it — which is the one guarantee that makes
 * this editor safe to use on a live site.
 */
export async function saveTemplateAction(input: {
  key?: unknown;
  subject?: unknown;
  bodyHtml?: unknown;
  bodyText?: unknown;
  variables?: unknown;
}): Promise<TemplateActionResult> {
  try {
    const ctx = await requireCapability(CAPABILITY);
    const parsed = parseDraft(input);
    if (!parsed.ok) return parsed;
    const draft = parsed.value;

    const authorId = ctx.userId.startsWith("env:") ? null : ctx.userId;

    const saved = await mutateAs(ctx, {
      action: "email_template.save",
      entityType: "EmailTemplate",
      metadata: { key: draft.key, variables: draft.variables.map((variable) => variable.name) },
      run: async (tx) => {
        const existing = await tx.emailTemplate.findUnique({
          where: { key: draft.key },
          select: { id: true, subject: true, bodyHtml: true, bodyText: true, variables: true, enabled: true },
        });

        if (!existing) {
          const created = await tx.emailTemplate.create({
            data: {
              key: draft.key,
              subject: draft.subject.trim(),
              bodyHtml: draft.bodyHtml,
              bodyText: draft.bodyText,
              variables: asJson(draft.variables),
              updatedById: authorId,
            },
            select: { id: true, enabled: true },
          });
          await tx.emailTemplateVersion.create({
            data: {
              templateId: created.id,
              version: 1,
              subject: draft.subject.trim(),
              bodyHtml: draft.bodyHtml,
              bodyText: draft.bodyText,
              variables: asJson(draft.variables),
              savedById: authorId,
            },
          });
          return { id: created.id, enabled: created.enabled, version: 1, created: true };
        }

        /**
         * The next version number, read inside the transaction.
         *
         * `@@unique([templateId, version])` is what actually enforces this: two
         * concurrent saves both reading version 3 means one of them fails the
         * insert and its whole transaction rolls back, taking its update with
         * it. A lost save with an error on screen is the right failure; a save
         * that silently overwrote another person's version row is not.
         */
        const latest = await tx.emailTemplateVersion.findFirst({
          where: { templateId: existing.id },
          orderBy: { version: "desc" },
          select: { version: true },
        });
        const version = (latest?.version ?? 0) + 1;

        await tx.emailTemplateVersion.create({
          data: {
            templateId: existing.id,
            version,
            subject: draft.subject.trim(),
            bodyHtml: draft.bodyHtml,
            bodyText: draft.bodyText,
            variables: asJson(draft.variables),
            savedById: authorId,
          },
        });

        await tx.emailTemplate.update({
          where: { id: existing.id },
          data: {
            subject: draft.subject.trim(),
            bodyHtml: draft.bodyHtml,
            bodyText: draft.bodyText,
            variables: asJson(draft.variables),
            updatedById: authorId,
          },
          select: { id: true },
        });

        return { id: existing.id, enabled: existing.enabled, version, created: false };
      },
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: saved.enabled
        ? `Saved as version ${saved.version}. This template IS live, so the next matching email uses it.`
        : `Saved as version ${saved.version}. It is not live — customers still get the built-in version until you switch it on.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Switch a template between the stored row and the built-in.
 *
 * Going live needs a typed reason: from that moment the next real email uses
 * this wording, with no further confirmation. Going back to the built-in needs
 * nothing — it is the brake, and a brake with a form in front of it does not
 * get pulled in time.
 */
export async function setTemplateEnabledAction(
  key: string,
  enabled: boolean,
  reason?: string,
): Promise<TemplateActionResult> {
  try {
    if (!key) return { ok: false, error: "Which template?" };

    const ctx = enabled
      ? await requireConfirmed(CAPABILITY, reason ?? "")
      : await requireCapability(CAPABILITY);

    const before = await prisma.emailTemplate.findUnique({
      where: { key },
      select: { id: true, key: true, subject: true, enabled: true },
    });
    if (!before) return { ok: false, error: "There is no stored row for that template yet. Save one first." };
    if (before.enabled === enabled) {
      return { ok: true, message: enabled ? "Already live." : "Already using the built-in." };
    }

    await mutateAs(ctx, {
      action: enabled ? "email_template.enable" : "email_template.disable",
      entityType: "EmailTemplate",
      entityId: before.id,
      before,
      reason: enabled ? reason : undefined,
      metadata: { key },
      run: (tx) => tx.emailTemplate.update({ where: { id: before.id }, data: { enabled }, select: { id: true } }),
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: enabled
        ? `"${key}" is live. The next email of this kind uses your wording.`
        : `"${key}" is back to the built-in version. Your row is kept, with its history.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Restore                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Put an old version back.
 *
 * It does not delete anything: the restored content is written as a NEW version
 * on top, so the history still shows that version 4 happened and that somebody
 * went back to version 2 afterwards. An in-place rollback would make the log
 * disagree with itself.
 *
 * A reason is required only when the template is live, where the restore
 * changes what customers receive immediately. Restoring a draft is editing a
 * draft.
 */
export async function restoreTemplateVersionAction(
  versionId: string,
  reason?: string,
): Promise<TemplateActionResult> {
  try {
    if (!versionId) return { ok: false, error: "Which version?" };

    const version = await prisma.emailTemplateVersion.findUnique({
      where: { id: versionId },
      select: {
        id: true,
        version: true,
        subject: true,
        bodyHtml: true,
        bodyText: true,
        variables: true,
        template: { select: { id: true, key: true, enabled: true } },
      },
    });
    if (!version) return { ok: false, error: "That version no longer exists." };

    const live = version.template.enabled;
    const ctx = live ? await requireConfirmed(CAPABILITY, reason ?? "") : await requireCapability(CAPABILITY);

    const authorId = ctx.userId.startsWith("env:") ? null : ctx.userId;

    const written = await mutateAs(ctx, {
      action: "email_template.restore",
      entityType: "EmailTemplate",
      entityId: version.template.id,
      reason: live ? reason : undefined,
      metadata: { key: version.template.key, restoredFrom: version.version, live },
      run: async (tx) => {
        const latest = await tx.emailTemplateVersion.findFirst({
          where: { templateId: version.template.id },
          orderBy: { version: "desc" },
          select: { version: true },
        });
        const next = (latest?.version ?? 0) + 1;

        await tx.emailTemplateVersion.create({
          data: {
            templateId: version.template.id,
            version: next,
            subject: version.subject,
            bodyHtml: version.bodyHtml,
            bodyText: version.bodyText,
            variables: asJson(version.variables),
            savedById: authorId,
          },
        });

        await tx.emailTemplate.update({
          where: { id: version.template.id },
          data: {
            subject: version.subject,
            bodyHtml: version.bodyHtml,
            bodyText: version.bodyText,
            variables: asJson(version.variables),
            updatedById: authorId,
          },
          select: { id: true },
        });

        return { version: next };
      },
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `Version ${version.version} is back, saved on top as version ${written.version}.${
        live ? " This template is live, so it is already in effect." : ""
      }`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Send-to-self test                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Email the draft to the signed-in staff member, and to nobody else.
 *
 * There is no recipient parameter. The address comes from the session context,
 * which is resolved from the admin session cookie and the `StaffMember` row —
 * nothing a caller supplies reaches `to`. That is the guard: not a check that
 * an address is internal, but the absence of any way to name one.
 *
 * It sends the DRAFT rather than whatever is stored, because the point of the
 * test is to see unsaved wording in a real inbox. It therefore does not go
 * through the production renderer and proves nothing about row-versus-built-in
 * resolution — which is what the preview panel's "built-in" side is for.
 *
 * It ignores the kill switch, which halts customer mail. One message to a staff
 * member's own inbox is how somebody fixes the wording that caused the halt. It
 * does NOT ignore the suppression list: if your own address has bounced, a
 * second send to it damages the same reputation as any other.
 */
export async function sendTestToSelfAction(input: {
  key?: unknown;
  subject?: unknown;
  bodyHtml?: unknown;
  bodyText?: unknown;
  variables?: unknown;
}): Promise<TemplateActionResult> {
  try {
    const ctx = await requireCapability(CAPABILITY);

    const parsed = parseDraft(input);
    if (!parsed.ok) return parsed;
    const draft = parsed.value;

    const to = normaliseAddress(ctx.email ?? "");
    if (!to) {
      return {
        ok: false,
        error:
          "Your staff account has no email address on it, so there is nowhere to send the test. Add one to your account first — the test cannot be pointed anywhere else.",
      };
    }

    const suppressed = await prisma.emailSuppression
      .findFirst({ where: { address: to, releasedAt: null }, select: { reason: true } })
      .catch((error: unknown) => {
        // Pre-migration the table does not exist. A missing suppression list
        // must not block a staff member testing their own wording.
        if (isMissingTableError(error)) return null;
        throw error;
      });
    if (suppressed) {
      return {
        ok: false,
        error: `Your own address is on the suppression list (${suppressed.reason}). Release it on the email centre before testing.`,
      };
    }

    const rendered = renderDraft(draft);
    const subject = `[TEST] ${rendered.subject}`;
    // Wrapped in the site shell only when the draft is not already a document,
    // so a template authored as a full HTML email is sent exactly as written.
    const html = /<html[\s>]/i.test(rendered.html) ? rendered.html : emailLayout(rendered.subject, rendered.html);

    // Raw on purpose: this mails a staff member's own inbox, and it is how you
    // fix the wording that caused a halt — so it must work while the kill
    // switch is on. Suppression is checked by hand above instead.
    const sent = await sendMailRaw({ to, subject, html, text: rendered.text });

    await mutateAs(ctx, {
      action: "email_template.test_sent",
      entityType: "EmailTemplate",
      metadata: { key: draft.key, to, delivered: sent },
      // Nothing to change: the audit row IS the record of this send. Written
      // after the send, so a logging failure cannot report a test that never
      // left while the mail is already in somebody's inbox.
      run: async () => ({ tested: draft.key }),
    }).catch(() => {
      console.error(`[email-templates] could not audit the test send of ${draft.key}`);
    });

    if (!sent) {
      return {
        ok: false,
        error:
          "The send failed. SMTP is either not configured on this environment or rejected the message — check the server log.",
      };
    }

    const builtIn = builtInTemplate(draft.key);
    return {
      ok: true,
      message: `Sent to ${to}, and nowhere else.${
        builtIn && !builtIn.transactional ? "" : " Note this template is transactional: the kill switch never stops it."
      }`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
