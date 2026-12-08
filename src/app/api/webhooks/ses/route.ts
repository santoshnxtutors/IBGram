import { createVerify } from "node:crypto";

import { prisma } from "@/lib/db";
import { recordInbound, settleInbound } from "@/lib/integrations/inbox";
import { secretOr } from "@/lib/integrations/runtime";
import { classifySesNotification, suppressionWrite, type SesVerdict,
  isSnsCertificateUrl,
} from "@/lib/notifications/ses-events";

export const dynamic = "force-dynamic";

/**
 * SES bounces and complaints, delivered by SNS.
 *
 * The missing half of §5.3. Until this existed, `EmailSuppression` was only
 * ever written by an operator typing an address in by hand, so the suppression
 * list the volume guard consults stayed empty while the account's bounce rate
 * climbed — which is exactly what put this domain in the SES sandbox once
 * already. Nothing wrote `OutboundMessage.status = "bounced"` either, so
 * "Failed or bounced" on `/admin/email-log` could only ever show failures.
 *
 * ## Why full signature verification rather than a shared secret
 *
 * The other public write endpoints in this repo (`/api/automation/tick`,
 * `/api/leads/sweep`) are gated by a shared secret in a query parameter,
 * because a cron job can be told to send one. SNS cannot: the subscription URL
 * is stored in AWS and the secret would sit in plaintext in the topic
 * configuration, in CloudTrail, and in every delivery log line. SNS instead
 * signs each message, and Node's own `crypto` verifies it in about thirty
 * lines with no new dependency — the lazier option is also the correct one
 * here, so this does the real thing.
 *
 * A signature alone is not enough. Anyone can create their own SNS topic and
 * publish a genuinely Amazon-signed "bounce" for any address they like, which
 * would let a stranger suppress a customer's email permanently. So the topic
 * ARN is checked against `SES_SNS_TOPIC_ARN` as well, and the endpoint refuses
 * to run at all while that is unset — the same env-var-or-refuse rule the cron
 * endpoints follow, for the same reason: an unconfigured gate must disable the
 * endpoint, never open it.
 *
 * ## Why almost everything answers 200
 *
 * SNS retries hard on a non-2xx, so a notification we understood, a
 * notification we deliberately ignored (`Delivery`, `Open`, `Click`) and a
 * body we could not parse all answer 200. Only a request that fails the gate
 * gets a 403 — SNS is not the sender of those, so there is nothing to retry.
 */

/**
 * The exact bytes SNS signed.
 *
 * Key order is fixed by AWS and is not alphabetical by accident — it is the
 * spec. `Subject` appears only when the message carries one, and including it
 * as an empty string fails every signature on a subject-less notification.
 */
const SIGNED_KEYS: Record<string, readonly string[]> = {
  Notification: ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"],
  SubscriptionConfirmation: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"],
  UnsubscribeConfirmation: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"],
};

function canonicalString(envelope: Record<string, unknown>): string | null {
  const keys = SIGNED_KEYS[String(envelope.Type)];
  if (!keys) return null;
  let out = "";
  for (const key of keys) {
    const value = envelope[key];
    if (typeof value !== "string") {
      // Only Subject is genuinely optional; a missing Timestamp or TopicArn
      // means this is not an SNS envelope and must not be signed over.
      if (key === "Subject") continue;
      return null;
    }
    out += `${key}\n${value}\n`;
  }
  return out;
}

/**
 * Signing certificates, cached for the life of the process.
 *
 * SNS rotates them rarely and fans out hard; fetching one per notification
 * would make every bounce a round trip to AWS inside the request.
 *
 * ponytail: unbounded Map, but it is keyed by a URL already restricted to
 * `*.amazonaws.com` and AWS publishes a handful. Add an LRU if that stops
 * being true.
 */
const certificates = new Map<string, string>();

async function signingCertificate(url: string): Promise<string | null> {
  const cached = certificates.get(url);
  if (cached) return cached;
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    const pem = await response.text();
    if (!pem.includes("BEGIN CERTIFICATE")) return null;
    certificates.set(url, pem);
    return pem;
  } catch {
    return null;
  }
}

async function signatureIsValid(envelope: Record<string, unknown>): Promise<boolean> {
  const certUrl = typeof envelope.SigningCertURL === "string" ? envelope.SigningCertURL : "";
  const signature = typeof envelope.Signature === "string" ? envelope.Signature : "";
  if (!isSnsCertificateUrl(certUrl) || !signature) return false;

  const canonical = canonicalString(envelope);
  if (canonical === null) return false;

  const pem = await signingCertificate(certUrl);
  if (!pem) return false;

  // SignatureVersion 1 is SHA1, 2 is SHA256. Anything else is not something
  // this code knows how to check, so it is not trusted.
  const version = String(envelope.SignatureVersion ?? "1");
  const algorithm = version === "2" ? "RSA-SHA256" : version === "1" ? "RSA-SHA1" : null;
  if (!algorithm) return false;

  try {
    return createVerify(algorithm).update(canonical, "utf8").verify(pem, signature, "base64");
  } catch {
    return false;
  }
}

/**
 * Suppress one address, and stamp the send it came from.
 *
 * Per address rather than in a batch because the released-suppression rule
 * needs to read the existing row before it writes, and because one malformed
 * address must not cost the rest of the notification its suppression.
 */
async function applyVerdict(address: string, verdict: SesVerdict): Promise<void> {
  const existing = await prisma.emailSuppression.findUnique({
    where: { address },
    select: { releasedAt: true },
  });

  const write = suppressionWrite(verdict, existing);
  if (write) {
    // Upsert on the unique address, so an SNS redelivery updates the one row
    // rather than racing to insert a second. `releasedAt: null` is set
    // deliberately: a mailbox that bounces permanently after an operator
    // released it is still dead, and `suppressionWrite` puts that override in
    // the detail so the release is visibly overridden rather than forgotten.
    await prisma.emailSuppression.upsert({
      where: { address },
      create: { address, reason: write.reason, detail: write.detail },
      update: { reason: write.reason, detail: write.detail, releasedAt: null, releasedById: null },
      select: { id: true },
    });
  }

  if (!verdict.stamp) return;

  /**
   * Match the send this is about.
   *
   * By `providerId` when SES gave us one and we recorded it; otherwise the
   * newest `sent` row to this address. The fallback is deliberately narrowed
   * to `sent`: without it, a redelivered notification would walk forward and
   * mark a LATER, perfectly delivered message as bounced. Narrowed this way a
   * second delivery finds nothing left to stamp, which is the idempotent
   * answer.
   */
  const row = await prisma.outboundMessage.findFirst({
    where: verdict.providerId
      ? { providerId: verdict.providerId }
      : { channel: "email", toRef: address, status: "sent" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!row) return;

  await prisma.outboundMessage.update({
    where: { id: row.id },
    data: { status: verdict.stamp, error: verdict.detail },
    select: { id: true },
  });
}

/**
 * Record an open or a click against the one message it belongs to.
 *
 * Separate from `applyVerdict` because the two are keyed differently:
 * suppression is per ADDRESS and changes what may be sent for ever, while an
 * open is per MESSAGE and changes nothing about permission. Routing an open
 * through the suppression path would be a bug that silences the most engaged
 * recipients on the list.
 *
 * Needs `providerId`. Without one there is no way to tell which of a
 * recipient's messages was opened, and the "newest sent row" fallback that is
 * acceptable for a bounce is not acceptable here: it would attribute an open
 * of last month's newsletter to this morning's invoice.
 */
async function applyEngagement(verdict: SesVerdict): Promise<boolean> {
  if (!verdict.engagement || !verdict.providerId) return false;

  const now = new Date();

  /**
   * FIRST open, not latest. The guard lives in the `where`, so two concurrent
   * notifications cannot both read null and both write.
   *
   * SES re-sends these, and mail clients fetch the tracking pixel repeatedly —
   * a prefetching proxy can open the same message a dozen times. `openedAt`
   * answers "when did this reach a human", and the first timestamp is the only
   * one that does.
   */
  if (verdict.engagement === "opened") {
    const stamped = await prisma.outboundMessage.updateMany({
      where: { providerId: verdict.providerId, openedAt: null },
      data: { openedAt: now },
    });
    return stamped.count > 0;
  }

  /**
   * A click also implies an open, because you cannot click a link in a message
   * you did not open.
   *
   * Worth inferring rather than leaving null: SES sends Open and Click as
   * independent events, image-blocking clients suppress the open pixel
   * entirely, and a row reading "clicked but never opened" looks like a bug and
   * invites somebody to "fix" the real data. Again guarded on null, so a
   * genuine earlier open keeps its own earlier timestamp.
   */
  const clicked = await prisma.outboundMessage.updateMany({
    where: { providerId: verdict.providerId, clickedAt: null },
    data: { clickedAt: now },
  });
  await prisma.outboundMessage.updateMany({
    where: { providerId: verdict.providerId, openedAt: null },
    data: { openedAt: now },
  });
  return clicked.count > 0;
}

export async function POST(request: Request) {
  // The integrations hub's SNS topic when its `ses` row names one, else SES_SNS_TOPIC_ARN.
  const allowedTopics = ((await secretOr("ses", "snsTopicArn", "SES_SNS_TOPIC_ARN")) ?? "")
    .split(",")
    .map((arn) => arn.trim())
    .filter(Boolean);
  if (allowedTopics.length === 0) {
    return Response.json(
      { error: "SES_SNS_TOPIC_ARN is not configured, so bounce handling is disabled." },
      { status: 503 },
    );
  }

  // Kept verbatim: it is both what SNS signed over and what the inbox stores,
  // and re-serialising a parsed envelope changes the bytes a replay would need.
  const rawBody = await request.text();

  let envelope: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
    envelope = parsed as Record<string, unknown>;
  } catch {
    // Not retryable: the body will be the same next time. Recorded anyway —
    // a body SNS could not have sent is worth seeing in the inbox.
    await recordInbound({ source: "ses", request, rawBody, signatureOk: false, kind: "unparseable" });
    return Response.json({ ok: true, ignored: "unparseable body" });
  }

  const type = String(envelope.Type ?? "");
  const topicAllowed = allowedTopics.includes(String(envelope.TopicArn ?? ""));
  const verified = topicAllowed && (await signatureIsValid(envelope));

  /**
   * Recorded before the verdict is acted on, and recorded even when it fails.
   *
   * A 403 with no record is indistinguishable from SES never calling, and the
   * two have different fixes — a changed SES_SNS_TOPIC_ARN versus an SNS
   * subscription that was never confirmed. `recordInbound` never throws: a
   * non-2xx has SNS redelivering for hours, so its own bookkeeping must not be
   * able to cause one.
   */
  const eventId = await recordInbound({
    source: "ses",
    request,
    rawBody,
    signatureOk: verified,
    kind: type || "unknown",
  });

  if (!verified) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  if (type === "SubscriptionConfirmation") {
    // Confirming is a GET of a URL AWS hands us, which is a request-forgery
    // primitive if the URL is not checked. Host-restricted, and the signature
    // above already proved AWS wrote it.
    const subscribeUrl = typeof envelope.SubscribeURL === "string" ? envelope.SubscribeURL : "";
    if (!isSnsCertificateUrl(subscribeUrl)) return Response.json({ ok: true, ignored: "bad SubscribeURL" });
    try {
      await fetch(subscribeUrl, { cache: "no-store" });
    } catch (caught) {
      console.error("[ses] could not confirm the SNS subscription:", caught);
    }
    return Response.json({ ok: true, confirmed: true });
  }

  if (type !== "Notification") {
    // UnsubscribeConfirmation and anything else: acknowledged, acted on by
    // nobody. An unsubscribe is AWS telling us the topic is gone, not a
    // recipient opting out, so it must not touch the suppression list.
    return Response.json({ ok: true, ignored: type || "unknown envelope" });
  }

  let verdict: SesVerdict;
  try {
    verdict = classifySesNotification(JSON.parse(String(envelope.Message ?? "{}")));
  } catch {
    return Response.json({ ok: true, ignored: "unparseable notification" });
  }

  /**
   * Engagement first, and it returns here: an Open or Click carries no
   * addresses, so falling through to the loop below would do nothing and
   * report `applied: 0` for a notification that was handled perfectly.
   */
  if (verdict.engagement) {
    try {
      const recorded = await applyEngagement(verdict);
      await settleInbound(eventId, { ok: true, kind: verdict.engagement });
      return Response.json({ ok: true, engagement: verdict.engagement, recorded, detail: verdict.detail });
    } catch (caught) {
      // Same rule as below: never a non-2xx, or SNS redelivers for hours. The
      // inbox is how this becomes visible instead — the row lands in the
      // failure queue and can be replayed once the cause is fixed.
      console.error(`[ses] could not record ${verdict.engagement}:`, caught);
      await settleInbound(eventId, {
        ok: false,
        kind: verdict.engagement,
        error: caught instanceof Error ? caught.message : `Could not record ${verdict.engagement}.`,
      });
      return Response.json({ ok: true, engagement: verdict.engagement, recorded: false });
    }
  }

  let applied = 0;
  const problems: string[] = [];
  for (const address of verdict.addresses) {
    try {
      await applyVerdict(address, verdict);
      applied += 1;
    } catch (caught) {
      // Never throw: a non-2xx has SNS redeliver this for hours, and the one
      // address that failed is not worth re-suppressing the others over. It is
      // collected instead, so the delivery lands in the inbox's failure queue.
      console.error(`[ses] could not record ${verdict.detail} for ${address}:`, caught);
      problems.push(address);
    }
  }

  await settleInbound(eventId, {
    ok: problems.length === 0,
    kind: verdict.detail || "Notification",
    error:
      problems.length > 0
        ? `${problems.length} of ${verdict.addresses.length} addresses could not be recorded. Replay once the cause is fixed — suppression is an upsert, so the addresses that did land will not be written twice.`
        : undefined,
  });

  return Response.json({ ok: true, applied, suppressed: verdict.suppress, detail: verdict.detail });
}
