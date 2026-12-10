/**
 * What a notification says, and when it is the same notification twice.
 *
 * Pure on purpose. The de-duplication rule is the part that has to be right —
 * a breach that escalates twice trains people to ignore the inbox, which is
 * the same outcome as not escalating at all — and a rule that needs a database
 * to exercise is a rule nobody exercises. `index.ts` holds the two queries
 * that surround this.
 */

export type NotificationPriority = "normal" | "urgent";

/** A notification before it has a recipient. One event, many inboxes. */
export type NotificationDraft = {
  /** Dotted, and the same string as the audit action that raised it. */
  kind: string;
  title: string;
  body: string | null;
  href: string | null;
  priority: NotificationPriority;
  subjectType: string;
  subjectId: string;
};

/** The part of a draft that identifies the EVENT rather than the wording. */
export type NaturalKey = Pick<NotificationDraft, "kind" | "subjectType" | "subjectId">;

export type NotificationKeyRow = {
  /**
   * Nullable because the column is: Phase 7 made `Notification.staffId`
   * optional so a notification can belong to a User instead. A staff-side
   * query filtered on `staffId: { in: … }` never returns a null one, but the
   * row type has to admit what the column admits or the read does not
   * typecheck at all.
   */
  staffId: string | null;
  kind: string;
  subjectType: string | null;
  subjectId: string | null;
};

/**
 * The natural key of a notification: `staffId` + `kind` + subject.
 *
 * `kind` + `subjectType` + `subjectId` names the event ("lead X breached"),
 * and the recipient completes it, because the same breach legitimately reaches
 * several people — the fan-out to every lead writes one row each, and those
 * are not duplicates of each other.
 *
 * Title and body are deliberately NOT in the key. Rewording the sentence must
 * not make an already-delivered notice look new, or every deploy that improves
 * the copy re-notifies the whole backlog.
 *
 * Nothing in Postgres enforces this — `Notification` carries two lookup
 * indexes and no unique constraint — so it is enforced here, by reading the
 * keys that already exist before writing.
 *
 * ponytail: read-then-write, so two sweeps racing inside the same second could
 * both find nothing and both insert. The breach sweep already serialises
 * itself on a guarded `updateMany`, so the window is not reachable from the
 * one caller that exists; add a unique index on
 * (staffId, kind, subjectType, subjectId) before raising notifications from
 * anywhere less careful.
 */
export function notificationKey(row: NotificationKeyRow): string {
  // NUL as the separator, because it cannot appear in a cuid, a dotted kind or
  // a model name. With a printable separator, ("a", "b:c") and ("a:b", "c")
  // would collide into one key and silently suppress a real notification.
  return [row.staffId ?? "", row.kind, row.subjectType ?? "", row.subjectId ?? ""].join("\u0000");
}

/**
 * Which of these recipients has not been told about this event yet.
 *
 * Also de-duplicates the recipient list itself, which is not theoretical: an
 * SLA policy may name the very person who is also the owner's team lead, and
 * somebody with two team memberships resolves twice. Both would write one
 * person two rows from a single raise, before any second sweep got involved.
 */
export function pendingRecipients(
  recipients: readonly string[],
  key: NaturalKey,
  existing: readonly NotificationKeyRow[],
): string[] {
  const told = new Set(existing.map(notificationKey));
  const seen = new Set<string>();
  const out: string[] = [];

  for (const staffId of recipients) {
    if (!staffId || seen.has(staffId)) continue;
    seen.add(staffId);
    if (told.has(notificationKey({ staffId, ...key }))) continue;
    out.push(staffId);
  }
  return out;
}

/**
 * ISO trimmed to the minute, rather than a locale string.
 *
 * Deterministic on purpose: this text is rendered by the server and hydrated
 * in the browser, and a locale-formatted date differs between the two — which
 * is a hydration mismatch, and has shipped here twice for other reasons.
 */
function deadlineLabel(dueAt: Date): string {
  return `${dueAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Where a notice about one lead sends the reader: the enquiry itself.
 *
 * The demand desk has no detail panel, so `?focus=` there only preselects the
 * lead for "Hand over" and leaves the reader looking at the whole queue. A
 * contact-form enquiry opens in Leads & messages; a job application has its
 * own desk. Anything else still lands on the demand desk.
 */
export function leadRecordHref(lead: { id: string; sourceType?: string | null; sourceId?: string | null }): string {
  if (lead.sourceType === "ContactLead" && lead.sourceId) return `/admin/leads/?inspect=${encodeURIComponent(lead.sourceId)}`;
  if (lead.sourceType === "JobApplication") return "/admin/job-applications/";
  return `/admin/demand?focus=${lead.id}`;
}

/**
 * A breached SLA, as the escalation target reads it in their inbox.
 *
 * `urgent` because the schema reserves that for the only notices allowed to
 * break a digest, and a breach is the example the spec gives: the lead is
 * already late, so a notice that waits until tomorrow's summary is a notice
 * about something nobody can still fix.
 *
 * The href opens the lead itself where it has a record page (see
 * `leadRecordHref`), and the demand desk focused on it otherwise.
 */
export function breachNotification(input: {
  leadId: string;
  dueAt: Date | null;
  sourceType?: string | null;
  sourceId?: string | null;
}): NotificationDraft {
  return {
    kind: "lead.sla_breached",
    title: "A lead went unanswered past its SLA",
    body: input.dueAt
      ? `The reply deadline passed at ${deadlineLabel(input.dueAt)} and nobody has answered. Answer it, or hand it to somebody who can.`
      : "Nobody has answered this lead and its reply deadline has passed. Answer it, or hand it to somebody who can.",
    href: leadRecordHref({ id: input.leadId, sourceType: input.sourceType, sourceId: input.sourceId }),
    priority: "urgent",
    subjectType: "Lead",
    subjectId: input.leadId,
  };
}
