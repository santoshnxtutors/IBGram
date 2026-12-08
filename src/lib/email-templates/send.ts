import { sendGuardedEmail, type GuardedEmailInput, type GuardedSendResult } from "@/lib/notifications/send";
import { renderTemplate, type TemplateVariables } from "@/lib/notifications/templates";

export type TemplatedEmailInput = Omit<GuardedEmailInput, "subject" | "html" | "text" | "templateKey"> & {
  templateKey: string;
  variables: TemplateVariables;
  /** HTML the email is useless without (a new password). An edited row that drops it is not used. */
  mustShow?: string;
};

/**
 * Send one email whose body is an editable template.
 *
 * The body is the key's enabled `EmailTemplate` row when there is one and the
 * built-in otherwise, rendered at send time, so an edit in the email centre
 * changes the next email with no deploy. Every send still goes through the
 * guard (kill switch, suppression, ceilings, the `OutboundMessage` row).
 *
 * Never throws, like `sendGuardedEmail`. A key with no row and no built-in has
 * no body to send, and comes back as a failed send that says so.
 */
export async function sendTemplatedEmail(input: TemplatedEmailInput): Promise<GuardedSendResult> {
  const { variables, mustShow, ...guarded } = input;
  let body = await renderTemplate(input.templateKey, variables);
  if (mustShow && body?.source === "row" && !body.html.includes(mustShow)) {
    console.error(`[notifications] the template row "${input.templateKey}" leaves out the password; using the built-in`);
    body = await renderTemplate(input.templateKey, variables, null);
  }
  if (!body) {
    return {
      ok: false,
      messageId: null,
      status: "failed",
      refusal: null,
      detail: `There is no email body for the template "${input.templateKey}".`,
    };
  }
  // An edited template can put `{{password}}` in any sentence; the log copy loses it whatever the wording.
  const secrets = [...(guarded.secrets ?? []), variables.password ?? ""];
  return sendGuardedEmail({ ...guarded, secrets, subject: body.subject, html: body.html, text: body.text });
}
