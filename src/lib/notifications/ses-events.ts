/**
 * What an SES notification means — no database, no network, no `server-only`.
 *
 * The §5.3 half that was never built: "bounce and complaint handling — SES
 * notifications feed the suppression list automatically". The route that
 * receives them is `src/app/api/webhooks/ses/route.ts`; this file is the part
 * that decides what a notification is worth, and it is separate so the four
 * decisions that actually matter can be tested without a database:
 *
 *   1. A **Permanent** bounce is a dead mailbox. Suppress it.
 *   2. A **Transient** bounce is a full mailbox or a greylist. Do NOT suppress
 *      — suppressing one permanently stops a paying customer's receipts.
 *      "Undetermined" is treated the same way: we do not know, so we do not
 *      take an irreversible action.
 *   3. A **Complaint** is somebody pressing "spam". It is the most damaging
 *      signal there is and the one that put this account in the SES sandbox
 *      once already, so it suppresses regardless of anything else.
 *   4. Every address is lower-cased before it is stored or compared, because
 *      `A@b.com` and `a@b.com` are one inbox and `EmailSuppression.address` is
 *      unique.
 */

export type SesSuppressionReason = "bounce" | "complaint";

export type SesVerdict = {
  /** Lower-cased, de-duplicated recipients. Empty means "nothing to act on". */
  addresses: string[];
  /** The `OutboundMessage.status` to stamp, or null to leave the rows alone. */
  stamp: "bounced" | "complained" | null;
  /** The suppression to write, or null when this must NOT suppress. */
  suppress: SesSuppressionReason | null;
  /** SES's id for the original send, matched against `OutboundMessage.providerId`. */
  providerId: string | null;
  /**
   * An engagement signal, which is a different kind of fact from a bounce.
   *
   * A bounce or complaint is about the ADDRESS and changes what we may send it
   * ever again. An open or a click is about ONE message and changes nothing
   * about permission. Keeping them in separate fields is what stops a future
   * change from routing an open into the suppression path — a bug that would
   * suppress the most engaged recipients on the list.
   */
  engagement: "opened" | "clicked" | null;
  /** One sentence, stored on the suppression and on the message. */
  detail: string;
};

function bag(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * One inbox, one spelling.
 *
 * SES normally reports a bare address, but a bounce relayed through a mailing
 * list can arrive as `Name <addr@example.com>`. Storing that whole string as a
 * suppression would suppress nothing, because nothing else in this codebase
 * ever writes `toRef` in that shape.
 */
export function sesAddress(raw: string): string {
  const angled = /<([^>]+)>/.exec(raw);
  return (angled ? angled[1] : raw).trim().toLowerCase();
}

function recipientAddresses(value: unknown): string[] {
  const out = new Set<string>();
  if (!Array.isArray(value)) return [];
  for (const entry of value) {
    const address = sesAddress(str(bag(entry).emailAddress));
    if (address) out.add(address);
  }
  return [...out];
}

/**
 * Classify one SES notification body.
 *
 * Accepts both shapes AWS uses: the SNS notification format (`notificationType`)
 * and the event-publishing format (`eventType`). Anything unrecognised comes
 * back as a no-op verdict rather than an error — the endpoint must answer 200
 * to a `Delivery` it does not care about, or SNS retries it forever.
 */
export function classifySesNotification(raw: unknown): SesVerdict {
  const message = bag(raw);
  const providerId = str(bag(message.mail).messageId) || null;
  const type = str(message.notificationType) || str(message.eventType);

  if (type === "Bounce") {
    const bounce = bag(message.bounce);
    const bounceType = str(bounce.bounceType);
    const subType = str(bounce.bounceSubType);
    const addresses = recipientAddresses(bounce.bouncedRecipients);
    const what = `SES ${bounceType || "unclassified"} bounce${subType ? ` (${subType})` : ""}`;

    if (bounceType !== "Permanent") {
      return {
        addresses,
        stamp: "bounced",
        suppress: null,
        providerId,
        engagement: null,
        detail: `${what} — not suppressed, the mailbox may still be alive`,
      };
    }
    return { addresses, stamp: "bounced", suppress: "bounce", providerId, engagement: null, detail: what };
  }

  if (type === "Complaint") {
    const complaint = bag(message.complaint);
    const feedback = str(complaint.complaintFeedbackType);
    return {
      addresses: recipientAddresses(complaint.complainedRecipients),
      stamp: "complained",
      suppress: "complaint",
      providerId,
      engagement: null,
      detail: `SES complaint${feedback ? ` (${feedback})` : ""}`,
    };
  }

  /**
   * Open and Click, which arrive only when SES event publishing is configured.
   *
   * Neither may stamp a status and neither may suppress: `stamp` here would
   * overwrite a real `delivered`/`bounced` with an engagement word, and
   * `suppress` would block the people who are reading the mail. They set a
   * timestamp on one message and nothing else.
   *
   * `addresses` stays empty on purpose. Everything that consumes it treats it
   * as "addresses to act against", and an open is not an action against an
   * address. The message is found by `providerId`, which is why it is recorded
   * at send time.
   */
  if (type === "Open" || type === "Click") {
    return {
      addresses: [],
      stamp: null,
      suppress: null,
      providerId,
      engagement: type === "Open" ? "opened" : "clicked",
      detail:
        type === "Open"
          ? "SES reported the message was opened"
          : "SES reported a link in the message was clicked",
    };
  }

  return {
    addresses: [],
    stamp: null,
    suppress: null,
    providerId,
    engagement: null,
    // Delivery, DeliveryDelay, Send and Reject land here: recorded as a 200
    // and otherwise ignored. Open and Click are handled above.
    detail: type ? `ignored ${type} notification` : "not an SES notification",
  };
}

/**
 * What to write to `EmailSuppression`, given what is already there.
 *
 * Separate from the classification because of one rule: an operator who
 * deliberately released an address made a decision, and a redelivered bounce
 * must not quietly undo it. Re-suppressing is still correct — a mailbox that
 * bounces permanently after a release is still dead, and a complaint after a
 * release is a legal problem as well as a reputation one — but the row has to
 * say that is what happened, so the operator can see their release was
 * overridden instead of concluding they never made it.
 *
 * Returns null when nothing should be written at all.
 */
export function suppressionWrite(
  verdict: SesVerdict,
  existing: { releasedAt: Date | null } | null,
): { reason: SesSuppressionReason; detail: string } | null {
  if (!verdict.suppress) return null;
  if (existing?.releasedAt) {
    return {
      reason: verdict.suppress,
      detail: `${verdict.detail} — re-suppressed, overriding the release of ${existing.releasedAt
        .toISOString()
        .slice(0, 10)}`,
    };
  }
  return { reason: verdict.suppress, detail: verdict.detail };
}

/**
 * SNS publishes its signing certificate from `sns.<region>.amazonaws.com`, and
 * nowhere else.
 *
 * The webhook used to accept any host ending in `.amazonaws.com`, which is a
 * far wider set than it looks: **every S3 bucket is one**. So
 * `attacker-bucket.s3.amazonaws.com` passed, and that completes the attack --
 * upload your own certificate to a public bucket, point `SigningCertURL` at
 * it, sign a "bounce" for any address, and the endpoint verifies it against
 * the attacker's key and permanently suppresses a real customer's email.
 *
 * The topic-ARN check does not save us: it is read from the same message the
 * attacker wrote. The certificate host is the independent check.
 *
 * Anchored at both ends, because an unanchored test is how
 * `sns.evil.com.amazonaws.com.attacker.net` gets in.
 */
export const SNS_CERT_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** Is this a URL SNS could legitimately have published its certificate at? */
export function isSnsCertificateUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    return SNS_CERT_HOST.test(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
