/**
 * What the email centre knows about a sent message, with no database in sight.
 *
 * Pure, so the page, the client island and the test all read the same
 * vocabulary. The statuses live here rather than in the page because the
 * distinction between them is the entire product of this surface: somebody
 * arrives saying "they never got the email", and the only useful answer is
 * which of eight different things happened to it. A page that renders the raw
 * string leaves the reader to guess whether "suppressed" means we refused or
 * they unsubscribed.
 */

import type { DotTone, SpineState } from "../_ui/marks";

/** Exactly the values `OutboundMessage.status` documents. */
export const MESSAGE_STATUSES = [
  "queued",
  "sent",
  "failed",
  "bounced",
  "complained",
  "suppressed",
  "dry-run",
  "throttled",
] as const;

export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export function isMessageStatus(value: unknown): value is MessageStatus {
  return typeof value === "string" && (MESSAGE_STATUSES as readonly string[]).includes(value);
}

/**
 * One sentence per status, written for the person fielding the complaint.
 *
 * "throttled" and "suppressed" get the longest explanations on purpose. They
 * are the two answers that are not failures and not successes — we decided not
 * to send — and they are the ones nobody guesses from the word.
 */
export const STATUS_MEANING: Record<MessageStatus, string> = {
  queued: "written, not yet handed to SES. A row stuck here means the sender stopped mid-flight",
  sent: "SES accepted it. Delivery to the inbox is a separate thing — if it bounces, SES tells us and this row flips to bounced",
  failed: "the send itself errored. The reason is in the error column — usually credentials or a bad address",
  bounced: "the mailbox rejected it. A hard bounce also adds the address to the suppression list",
  complained: "the recipient pressed 'spam'. The address is suppressed; do not send to it again",
  suppressed:
    "WE refused to send: the address is on the suppression list, or the kill switch was on. Nothing was handed to SES",
  "dry-run": "a rule in rehearsal. This is what it WOULD have sent — nobody received it",
  throttled:
    "WE held it back: the per-recipient ceiling or the rule's own throttle. Nothing was handed to SES, and it was not retried",
};

export const STATUS_TONE: Record<MessageStatus, DotTone> = {
  queued: "info",
  sent: "ok",
  failed: "danger",
  bounced: "danger",
  complained: "danger",
  suppressed: "warn",
  "dry-run": "idle",
  throttled: "warn",
};

export const STATUS_SPINE: Record<MessageStatus, SpineState> = {
  queued: "attention",
  sent: "done",
  failed: "danger",
  bounced: "danger",
  complained: "danger",
  suppressed: "attention",
  "dry-run": "idle",
  throttled: "attention",
};

/**
 * The default view: everything that did not reach a mailbox.
 *
 * Same reasoning as the automation log defaulting to "acted" — on a healthy
 * system `sent` is the overwhelming bulk of this table, and the four rows that
 * explain a complaint are invisible underneath it. Nothing is hidden; `sent`
 * and `all` have their own chips.
 */
export const NOT_DELIVERED: MessageStatus[] = [
  "failed",
  "bounced",
  "complained",
  "suppressed",
  "throttled",
  "queued",
];

export const CHANNELS = ["email", "inapp"] as const;
export type MessageChannel = (typeof CHANNELS)[number];

export function isMessageChannel(value: unknown): value is MessageChannel {
  return typeof value === "string" && (CHANNELS as readonly string[]).includes(value);
}

/** `EmailSuppression.reason`, as the schema documents it. */
export const SUPPRESSION_REASONS = ["bounce", "complaint", "manual", "unsubscribe"] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export const SUPPRESSION_MEANING: Record<SuppressionReason, string> = {
  bounce: "the mailbox rejected us. Releasing this sends to an address that is probably still dead",
  complaint: "they marked us as spam. Releasing this is a legal as well as a reputation decision",
  manual: "somebody added it here by hand",
  unsubscribe: "they asked to stop. Releasing this without their say-so is not a technical decision",
};

/* -------------------------------------------------------------------------- */
/* Addresses                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * One inbox, one spelling.
 *
 * `EmailSuppression.address` is unique and documented as lower-cased on write,
 * so every read and every write goes through this. Suppressing "A@b.com" and
 * then sending to "a@b.com" is the whole bug this prevents.
 */
export function normaliseAddress(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Deliberately loose: one @, something either side, no whitespace.
 *
 * This gate exists to stop a typo becoming a permanent suppression row, not to
 * decide what RFC 5322 permits. A stricter pattern would refuse real addresses
 * and the operator's only recourse would be psql.
 */
export function looksLikeAddress(value: string): boolean {
  const address = normaliseAddress(value);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

export type EmailLogFilters = {
  /** A status, "all", or "stuck" — the default, meaning NOT_DELIVERED. */
  status: MessageStatus | "all" | "stuck";
  channel: MessageChannel | "all";
  template: string;
  /** Recipient search. Matched against `toRef`. */
  q: string;
};

export const DEFAULT_FILTERS: EmailLogFilters = {
  status: "stuck",
  channel: "all",
  template: "",
  q: "",
};

function one(value: string | string[] | undefined): string {
  return (typeof value === "string" ? value : "").trim();
}

/**
 * Narrow whatever arrived in the query string.
 *
 * Anything unrecognised falls back to the default rather than being passed to
 * Prisma. A `status` of `{ in: ["../../etc"] }` is harmless to Postgres, but a
 * filter the page cannot describe renders as an empty table with every chip
 * inactive, which reads as "no emails were sent".
 */
export function readEmailLogFilters(params: Record<string, string | string[] | undefined>): EmailLogFilters {
  const status = one(params.status);
  const channel = one(params.channel);
  return {
    status: status === "all" || status === "stuck" ? status : isMessageStatus(status) ? status : "stuck",
    channel: isMessageChannel(channel) ? channel : "all",
    // Template keys are dotted lower-case; anything else cannot match a row.
    template: /^[a-z0-9._-]{1,60}$/.test(one(params.template)) ? one(params.template) : "",
    q: one(params.q).slice(0, 120),
  };
}

/** The statuses a filter selects, or null for "no status clause". */
export function statusesFor(filters: EmailLogFilters): MessageStatus[] | null {
  if (filters.status === "all") return null;
  if (filters.status === "stuck") return NOT_DELIVERED;
  return [filters.status];
}

/** A link that changes one filter and keeps the rest. */
export function emailLogHref(current: EmailLogFilters, change: Partial<EmailLogFilters>): string {
  const next = { ...current, ...change };
  const params = new URLSearchParams();
  if (next.status !== DEFAULT_FILTERS.status) params.set("status", next.status);
  if (next.channel !== DEFAULT_FILTERS.channel) params.set("channel", next.channel);
  if (next.template) params.set("template", next.template);
  if (next.q) params.set("q", next.q);
  const query = params.toString();
  return `/admin/email-log${query ? `?${query}` : ""}`;
}

/**
 * HTML stripped back to something readable in a log row and sendable as a
 * text part.
 *
 * `OutboundMessage.body` is one string and the column does not say whether it
 * is HTML, so a resend has to produce both parts from it. Crude on purpose: a
 * real parser here would be a dependency and a parsing surface for strings
 * that arrived from a template an operator typed.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
