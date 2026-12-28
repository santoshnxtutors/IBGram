/**
 * What can be notified about, who hears it, and the ceilings that stop it
 * becoming a flood.
 *
 * Pure types and pure functions. No Prisma, no `server-only`, no process
 * environment — so the guard can be unit tested without a database, which is
 * the only way a limit like "five emails an hour" is ever actually proven.
 *
 * ## Why a guard exists at all
 *
 * SES in ap-south-1 has already put this project in the sandbox once. An
 * account gets there by sending volume to addresses that bounce, and right now
 * nothing in this codebase counts sends, remembers a bounce, or can be
 * switched off without a deploy. The first mistake would therefore be
 * discovered by Amazon rather than by us, and the cost would be every
 * transactional email — receipts, password resets, demo confirmations — going
 * nowhere until a human at AWS reads an appeal.
 */

/* -------------------------------------------------------------------------- */
/* Channels and audiences                                                     */
/* -------------------------------------------------------------------------- */

export const CHANNELS = ["inapp", "email", "digest"] as const;
export type Channel = (typeof CHANNELS)[number];

export const CHANNEL_LABELS: Record<Channel, string> = {
  inapp: "In-app",
  email: "Email",
  digest: "Weekly digest",
};

export const AUDIENCES = ["student", "tutor", "parent", "staff", "role", "user"] as const;
export type Audience = (typeof AUDIENCES)[number];

export const AUDIENCE_LABELS: Record<Audience, string> = {
  student: "Students",
  tutor: "Tutors",
  parent: "Parents",
  staff: "All staff",
  role: "A staff level",
  user: "One person",
};

export type Priority = "normal" | "urgent";

export function isChannel(value: unknown): value is Channel {
  return typeof value === "string" && (CHANNELS as readonly string[]).includes(value);
}

export function isAudience(value: unknown): value is Audience {
  return typeof value === "string" && (AUDIENCES as readonly string[]).includes(value);
}

/* -------------------------------------------------------------------------- */
/* The event catalogue                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Every event a rule may watch, with the audiences the plan's coverage matrix
 * gives it.
 *
 * Declared rather than inferred from whatever has happened to be logged. An
 * inferred list is empty on a fresh database and then grows as things go
 * wrong, which makes the rules page a list of past incidents instead of a
 * description of the system.
 *
 * `transactional: true` marks the events that must reach the recipient
 * regardless of volume — a receipt, a password reset, a credential. Those are
 * exempt from the per-recipient ceiling and from the kill switch, because
 * somebody who cannot receive their password reset cannot use the site at all.
 * Nothing on a marketing path is ever marked transactional.
 */
export type EventDefinition = {
  type: string;
  label: string;
  group: string;
  audiences: readonly Audience[];
  /** Exempt from the volume ceiling and the kill switch. */
  transactional?: boolean;
  /** Breaks a digest. Reserved for things somebody has to act on today. */
  urgent?: boolean;
  /**
   * Does anything in the codebase actually raise this event?
   *
   * The catalogue describes what the system COULD notify about. It does not
   * follow that something calls `dispatchEvent` for each one, and for most of
   * them nothing does.
   *
   * That gap is not a documentation problem, it is a lie told to an operator.
   * Without this flag somebody opens the rules grid, configures "Payment
   * failed → Student → Email", switches it live, sees it listed as live — and
   * it never fires, not once, for anybody. There is no feedback: no error, no
   * empty run log, nothing to notice. They find out when a customer says they
   * were never told.
   *
   * So an event with no emitter says so on the grid, and a rule on one cannot
   * be presented as live. `wired: true` is a claim that a `dispatchEvent` call
   * exists for this type — `notification-wiring.test.ts` checks that claim
   * against the source and fails if it drifts in either direction.
   */
  wired?: boolean;
  /** What the code already sends itself, shown in the rule editor. */
  directSend?: string;
};

export const EVENTS: readonly EventDefinition[] = [
  // --- account ------------------------------------------------------------
  { type: "user.signup", label: "Signup", group: "Account", audiences: ["student", "tutor", "parent", "staff"], transactional: true },
  { type: "user.verification", label: "Email verification", group: "Account", audiences: ["student", "tutor", "parent"], transactional: true },
  { type: "user.credentials", label: "Credentials issued", group: "Account", audiences: ["student", "tutor"], transactional: true },
  { type: "access.granted", label: "Access granted", group: "Account", audiences: ["student", "tutor", "parent", "staff"] },
  { type: "access.revoked", label: "Access revoked", group: "Account", audiences: ["student", "tutor", "parent", "staff"] },
  // Sent by the bell sweep (src/lib/notify/staff-alerts.ts) to staff who
  // switched email on for an alert on their People & access page. Transactional
  // because they asked for each one; batched to one email per person per tick.
  { type: "staff.alert_email", label: "Staff alert email", group: "Account", audiences: ["staff"], transactional: true, directSend: "Each staff member switches these on for themselves on their People & access page, so a rule here would send them a second copy." },
  // Raised by `getServerUser` on the first authenticated request from a device
  // the account has not used before, because the session row itself is written
  // by the Express backend, which cannot reach this module.
  { type: "auth.new_device", label: "Sign-in from a new device", group: "Account", audiences: ["student", "tutor", "parent", "staff"], transactional: true, wired: true },

  // --- applications -------------------------------------------------------
  { type: "application.received", label: "Application received", group: "Applications", audiences: ["tutor", "staff"] },
  // The bulk nudge in scripts/tutors/remind-incomplete-profiles.ts. Not
  // transactional on purpose: a profile reminder sent in a loop over every
  // incomplete signup is exactly the shape of mail the ceilings exist to bound.
  { type: "tutor.profile_incomplete", label: "Tutor profile unfinished", group: "Applications", audiences: ["tutor"] },
  { type: "application.approved", label: "Application approved", group: "Applications", audiences: ["tutor", "staff"] },
  { type: "application.rejected", label: "Application rejected", group: "Applications", audiences: ["tutor", "staff"] },
  { type: "document.verified", label: "Document verified", group: "Applications", audiences: ["tutor", "staff"], wired: true },
  { type: "document.rejected", label: "Document rejected", group: "Applications", audiences: ["tutor", "staff"], wired: true },

  // --- demos --------------------------------------------------------------
  { type: "demo.requested", label: "Demo requested", group: "Demos", audiences: ["student", "tutor", "parent", "staff"], wired: true },
  { type: "demo.confirmed", label: "Demo confirmed", group: "Demos", audiences: ["student", "tutor", "parent", "staff"], transactional: true, wired: true },
  { type: "demo.reminder_24h", label: "Demo reminder (24h)", group: "Demos", audiences: ["student", "tutor", "parent"] },
  { type: "demo.reminder_1h", label: "Demo reminder (1h)", group: "Demos", audiences: ["student", "tutor", "parent"] },
  // Dispatched by cancelDemoAction / markDemoAttendanceAction (admin demo desk).
  { type: "demo.cancelled", label: "Demo cancelled", group: "Demos", audiences: ["student", "tutor", "parent", "staff"], wired: true },
  { type: "demo.no_show", label: "Demo no-show", group: "Demos", audiences: ["student", "tutor", "parent", "staff"], wired: true },
  // In-app notices to the tutor when a family answers a proposal (notifyUsers,
  // not dispatchEvent, so not `wired` in the rules-grid sense).
  { type: "proposal.booked", label: "Proposal accepted", group: "Demos", audiences: ["tutor"] },
  { type: "proposal.declined", label: "Proposal declined", group: "Demos", audiences: ["tutor"] },
  { type: "proposal.replied", label: "Proposal reply", group: "Demos", audiences: ["tutor"] },

  // --- conversations ------------------------------------------------------
  { type: "message.first", label: "First message", group: "Conversations", audiences: ["student", "tutor", "staff"], wired: true },
  { type: "message.unanswered_24h", label: "Unanswered for 24h", group: "Conversations", audiences: ["student", "tutor"], wired: true },
  { type: "message.unanswered_48h", label: "Unanswered for 48h", group: "Conversations", audiences: ["student", "tutor", "staff"], wired: true },
  { type: "message.parent", label: "Message between a parent and a tutor", group: "Conversations", audiences: ["tutor", "parent"], wired: true },
  // Dispatched by fileReport() in src/lib/chat/safety.ts. Staff only, and
  // urgent: a family reporting or blocking the person teaching their child is
  // something operations must see the same day, not in a weekly digest. Who in
  // staff hears it is a NotificationRule row, so the rota lives in data.
  { type: "message.reported", label: "Message reported", group: "Conversations", audiences: ["staff"], urgent: true, wired: true },
  // Dispatched on every student, parent or tutor message to the support thread
  // (src/lib/support/routing.ts); the rule's throttle bounds email.
  { type: "support.message", label: "Support message from a student, parent or tutor", group: "Conversations", audiences: ["staff"], wired: true },

  // --- classes ------------------------------------------------------------
  { type: "class.reminder", label: "Class reminder", group: "Classes", audiences: ["student", "tutor", "parent"] },
  // Sent directly by the tutor's "Schedule a class" (tutor/_lib/t3-actions.ts) and by
  // the admin assignment (admin/accounts/actions.ts), not through a rule.
  { type: "class.scheduled", label: "Class scheduled by the tutor", group: "Classes", audiences: ["student"], transactional: true, directSend: "IB Gram already emails the student when their tutor schedules a class, so a rule here would send a second copy." },
  { type: "package.assigned", label: "Tutor assigned to a student", group: "Classes", audiences: ["student", "tutor"], transactional: true, directSend: "IB Gram already emails the student and the tutor when an assignment is made, so a rule here would send a second copy." },
  // class.cancelled / class.rescheduled / attendance.marked: dispatched by the
  // admin session actions (session-actions.ts) after their write commits.
  { type: "class.cancelled", label: "Class cancelled", group: "Classes", audiences: ["student", "tutor", "parent"], wired: true },
  { type: "class.rescheduled", label: "Class rescheduled", group: "Classes", audiences: ["student", "tutor", "parent"], wired: true },
  { type: "class.completed", label: "Class completed", group: "Classes", audiences: ["student", "tutor", "parent"], wired: true },
  { type: "attendance.marked", label: "Attendance marked", group: "Classes", audiences: ["student", "parent", "staff"], wired: true },
  { type: "attendance.absent", label: "Absence recorded", group: "Classes", audiences: ["student", "parent", "staff"], wired: true },

  // --- packages and money -------------------------------------------------
  // package.low: emitLowBalance (src/lib/automation/emit.ts), on every consume path.
  { type: "package.low", label: "Package low (2 left)", group: "Money", audiences: ["student", "tutor", "parent", "staff"], wired: true },
  { type: "package.expired", label: "Package expired", group: "Money", audiences: ["student", "tutor", "parent", "staff"], wired: true },
  { type: "package.renewed", label: "Package renewed", group: "Money", audiences: ["student", "tutor", "parent", "staff"], wired: true },
  { type: "payment.succeeded", label: "Payment succeeded", group: "Money", audiences: ["student", "parent", "staff"], transactional: true, wired: true },
  // payment.failed: syncPayment (razorpay.ts); payment.refunded: refund settle;
  // invoice.issued: issueInvoiceAction; payout.paid: markPayoutPaidAction.
  { type: "payment.failed", label: "Payment failed", group: "Money", audiences: ["student", "parent", "staff"], transactional: true, wired: true },
  { type: "payment.refunded", label: "Payment refunded", group: "Money", audiences: ["student", "parent", "staff"], transactional: true, wired: true },
  { type: "invoice.issued", label: "Invoice issued", group: "Money", audiences: ["student", "parent"], transactional: true, wired: true, directSend: "IB Gram already emails the payer when an invoice is issued, so an email rule here does not send that person a second copy." },
  { type: "payout.initiated", label: "Payout initiated", group: "Money", audiences: ["tutor", "staff"], transactional: true, wired: true },
  { type: "payout.paid", label: "Payout paid", group: "Money", audiences: ["tutor", "staff"], transactional: true, wired: true, directSend: "The tutor already gets an in-app notice when a payout is marked paid, so an in-app rule does not add a second one." },
  { type: "payout.failed", label: "Payout failed", group: "Money", audiences: ["tutor", "staff"], transactional: true, urgent: true },
  // Sent directly by `alertPayoutChange` (tutor/_lib/payout-alert.ts), not through a rule: a security notice
  // the tutor must get even when the marketing kill switch or the volume ceiling is on.
  { type: "payout.details_changed", label: "Payout details changed", group: "Money", audiences: ["tutor"], transactional: true, urgent: true, directSend: "IB Gram already emails and notifies the tutor whenever their bank or UPI details change, so a rule here would send a second copy." },

  // --- resources team licences --------------------------------------------
  // All sent directly by src/lib/resources (licenses.ts, orgs.ts, licence-reminders.ts), not through rules.
  { type: "resources.seat.invite", label: "Team licence invitation", group: "Resources", audiences: ["student"], transactional: true, directSend: "IB Gram already emails each learner their join link when a teacher adds them, so a rule here would send a second copy." },
  { type: "resources.licence.renewal", label: "Team licence ends soon", group: "Resources", audiences: ["student", "tutor", "parent"], directSend: "IB Gram already reminds the licence owner 14 days before the end, so a rule here would send a second copy." },
  { type: "resources.licence.ended", label: "Team licence ended", group: "Resources", audiences: ["student", "tutor", "parent"], directSend: "IB Gram already tells the licence owner when it ends, so a rule here would send a second copy." },
  { type: "resources.org.code", label: "School check code", group: "Resources", audiences: ["tutor", "parent"], transactional: true, directSend: "IB Gram sends the code itself when a school asks for it." },
  { type: "resources.org.review", label: "School check decision", group: "Resources", audiences: ["tutor", "parent"], transactional: true, directSend: "IB Gram already emails the applicant when staff approve or reject a school." },
  // In-app notice from sweepReviewReminders (src/lib/resources/review-reminders.ts); notifyUsers, so not `wired`.
  { type: "resources.review.due", label: "Saved questions ready to review", group: "Resources", audiences: ["student"] },
  { type: "resources.pay.request", label: "Pay link sent to a parent", group: "Resources", audiences: ["parent"], transactional: true, directSend: "IB Gram emails the pay link itself when a student asks, so a rule here would send a second copy." },
  { type: "resources.pay.paid", label: "Pay link paid", group: "Resources", audiences: ["student"], transactional: true, directSend: "IB Gram already tells the student when their pay link is paid, so a rule here would send a second copy." },

  // --- reviews ------------------------------------------------------------
  { type: "review.requested", label: "Review requested", group: "Reviews", audiences: ["student", "tutor", "staff"] },
  { type: "review.received", label: "Review received", group: "Reviews", audiences: ["student", "tutor", "staff"] },
  { type: "review.published", label: "Review published", group: "Reviews", audiences: ["student", "tutor", "staff"], wired: true },

  // --- operations ---------------------------------------------------------
  { type: "lead.assigned", label: "Lead assigned", group: "Operations", audiences: ["staff"], wired: true },
  { type: "lead.reassigned", label: "Lead reassigned", group: "Operations", audiences: ["staff"], wired: true },
  { type: "lead.sla_breached", label: "Lead SLA breached", group: "Operations", audiences: ["staff"], urgent: true },
  { type: "work.assigned", label: "Job assigned", group: "Operations", audiences: ["staff"] },
  { type: "work.overdue", label: "Job overdue", group: "Operations", audiences: ["staff"] },
  { type: "work.handover", label: "Job handed over", group: "Operations", audiences: ["staff"] },
  { type: "export.approved", label: "Export approved", group: "Operations", audiences: ["staff"] },
  { type: "export.denied", label: "Export denied", group: "Operations", audiences: ["staff"] },

  // --- platform -----------------------------------------------------------
  { type: "broadcast.sent", label: "Broadcast", group: "Platform", audiences: ["student", "tutor", "parent", "staff"], wired: true },
  // Deliberately NOT transactional: a rule firing across a whole table is
  // exactly what the ceilings exist to bound.
  { type: "automation.email", label: "Automation email", group: "Platform", audiences: ["student", "tutor", "parent", "staff"] },
  { type: "integration.failed", label: "Integration failure", group: "Platform", audiences: ["staff"], urgent: true },
  // The four below are raised by `sweepPlatformAlerts` (src/lib/platform/alerts.ts) when it opens an alert.
  { type: "webhook.failed", label: "Webhook failure", group: "Platform", audiences: ["staff"], urgent: true, wired: true },
  { type: "queue.failed", label: "Queue failure", group: "Platform", audiences: ["staff"], urgent: true, wired: true },
  { type: "deploy.succeeded", label: "Deploy succeeded", group: "Platform", audiences: ["staff"] },
  { type: "deploy.failed", label: "Deploy failed", group: "Platform", audiences: ["staff"], urgent: true, wired: true },
  { type: "db.connections_high", label: "Postgres connections above 80", group: "Platform", audiences: ["staff"], urgent: true, wired: true },
  // Every other platform alert: restart loop, 5xx, SES reputation, disk, TLS.
  { type: "platform.alert", label: "Platform alert", group: "Platform", audiences: ["staff"], urgent: true, wired: true },
] as const;

const EVENT_BY_TYPE = new Map(EVENTS.map((e) => [e.type, e]));

export function eventDefinition(type: string): EventDefinition | null {
  return EVENT_BY_TYPE.get(type) ?? null;
}

/** The groups, in the order the rules grid should show them. */
export function eventGroups(): string[] {
  const seen: string[] = [];
  for (const event of EVENTS) if (!seen.includes(event.group)) seen.push(event.group);
  return seen;
}

/**
 * Is this event exempt from the ceiling and the kill switch?
 *
 * An unknown event type is NOT transactional. Defaulting an unrecognised event
 * to exempt would turn a typo in a rule into an un-throttled send path, which
 * is precisely the mistake the guard exists to prevent.
 */
export function isTransactional(type: string): boolean {
  return eventDefinition(type)?.transactional === true;
}

/* -------------------------------------------------------------------------- */
/* The volume guard                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The ceilings, from the plan's §5.3.
 *
 * Constants rather than environment variables. A limit that can be raised by
 * editing a deploy variable gets raised at 2am by whoever is being paged, and
 * the reason it existed is forgotten by morning. Changing these should be a
 * commit somebody reviews.
 */
export const PER_RECIPIENT_HOURLY = 5;
export const PER_RECIPIENT_DAILY = 15;
export const GLOBAL_HOURLY = 500;
/**
 * Transactional mail's own room above `GLOBAL_HOURLY`.
 *
 * Everything else stops at the global cap, so a busy hour of chat nudges can
 * spend at most that much and a receipt still goes after it. Receipts are not
 * uncapped: a loop that sends them stops here.
 */
export const TRANSACTIONAL_HEADROOM_HOURLY = 500;

/**
 * The one ceiling an operator may move: `GLOBAL_HOURLY`, stored in
 * `SiteSetting` as `{ perHour: n }`. Absent or unreadable means the constant.
 * Set only from System → Notifications by somebody holding
 * `settings.manage`, with a typed reason on the audit row, and only
 * inside `GLOBAL_HOURLY_RANGE`: still a reviewed decision with a name on it,
 * not a deploy variable edited at 2am.
 */
export const EMAIL_HOURLY_CAP_KEY = "notifications.email.hourlyCap";
export const GLOBAL_HOURLY_RANGE = { min: 50, max: 5_000 } as const;

/** The configured global cap from its `SiteSetting` value, or `GLOBAL_HOURLY`. */
export function hourlyCapFromSetting(value: unknown): number {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return GLOBAL_HOURLY;
  const perHour = (value as Record<string, unknown>).perHour;
  return typeof perHour === "number" &&
    Number.isInteger(perHour) &&
    perHour >= GLOBAL_HOURLY_RANGE.min &&
    perHour <= GLOBAL_HOURLY_RANGE.max
    ? perHour
    : GLOBAL_HOURLY;
}

export type GuardDecision =
  | { allow: true; reason: null }
  | { allow: false; reason: GuardRefusal; detail: string };

export type GuardRefusal =
  | "kill-switch"
  | "suppressed"
  | "per-recipient-hourly"
  | "per-recipient-daily"
  | "global-hourly"
  | "rule-throttle"
  | "no-address";

export const GUARD_REFUSAL_STATUS: Record<GuardRefusal, string> = {
  "kill-switch": "suppressed",
  suppressed: "suppressed",
  "per-recipient-hourly": "throttled",
  "per-recipient-daily": "throttled",
  "global-hourly": "queued",
  "rule-throttle": "throttled",
  "no-address": "failed",
};

/**
 * What the guard was asked about.
 *
 * Counts are passed in rather than queried here, so this decision is a pure
 * function of numbers and can be tested exhaustively. The caller does the
 * counting, which is also the only place that knows what "this hour" means for
 * the current request.
 */
export type GuardInput = {
  eventType: string;
  address: string;
  killSwitchOn: boolean;
  suppressed: boolean;
  sentToThisAddressLastHour: number;
  sentToThisAddressLastDay: number;
  sentGloballyLastHour: number;
  /** Minutes since this rule last sent to this address, or null if never. */
  minutesSinceRuleLastSent: number | null;
  ruleThrottleMinutes: number;
  /** The configured global cap (`hourlyCapFromSetting`); `GLOBAL_HOURLY` when absent. */
  globalHourlyCap?: number;
};

/**
 * May this email be sent?
 *
 * Order matters and is deliberate:
 *
 *   1. **no address** first — nothing else is meaningful without one.
 *   2. **suppression** next, and it binds even transactional mail. A hard
 *      bounce means the mailbox does not exist; re-sending a receipt to it
 *      cannot help the customer and does measurable harm to the sending
 *      reputation that every other email depends on.
 *   3. **kill switch** — exempts transactional mail. Halting marketing must
 *      never stop a password reset, or the switch becomes one nobody dares
 *      use, which makes it useless at the moment it is needed.
 *   4. **per-recipient ceilings** — also exempt for transactional mail. A
 *      family buying three packages in an hour gets three receipts, and being
 *      throttled out of a receipt is a billing dispute.
 *   5. **rule throttle** — the per-rule minimum gap. Applies to everything,
 *      including transactional: it is set per rule and defaults to 0, so a
 *      non-zero value is somebody's explicit decision.
 *   6. **global ceiling** — queues rather than drops, and the caller raises an
 *      urgent notification. Crossing it usually means a loop, and the useful
 *      response is to notice, not to lose the mail. Transactional mail binds
 *      `TRANSACTIONAL_HEADROOM_HOURLY` later, so other mail cannot use up the
 *      hour a receipt needs.
 */
export function guard(input: GuardInput): GuardDecision {
  const transactional = isTransactional(input.eventType);

  if (!input.address.trim()) {
    return { allow: false, reason: "no-address", detail: "no email address for this recipient" };
  }

  if (input.suppressed) {
    return {
      allow: false,
      reason: "suppressed",
      detail: `${input.address} is on the suppression list`,
    };
  }

  if (input.killSwitchOn && !transactional) {
    return {
      allow: false,
      reason: "kill-switch",
      detail: "non-transactional email is halted by the kill switch",
    };
  }

  if (!transactional) {
    if (input.sentToThisAddressLastHour >= PER_RECIPIENT_HOURLY) {
      return {
        allow: false,
        reason: "per-recipient-hourly",
        detail: `${input.address} has had ${input.sentToThisAddressLastHour} emails this hour (limit ${PER_RECIPIENT_HOURLY})`,
      };
    }
    if (input.sentToThisAddressLastDay >= PER_RECIPIENT_DAILY) {
      return {
        allow: false,
        reason: "per-recipient-daily",
        detail: `${input.address} has had ${input.sentToThisAddressLastDay} emails today (limit ${PER_RECIPIENT_DAILY})`,
      };
    }
  }

  if (
    input.ruleThrottleMinutes > 0 &&
    input.minutesSinceRuleLastSent !== null &&
    input.minutesSinceRuleLastSent < input.ruleThrottleMinutes
  ) {
    return {
      allow: false,
      reason: "rule-throttle",
      detail: `this rule last emailed ${input.address} ${input.minutesSinceRuleLastSent} minute(s) ago, throttle is ${input.ruleThrottleMinutes}`,
    };
  }

  const base = input.globalHourlyCap ?? GLOBAL_HOURLY;
  const cap = transactional ? base + TRANSACTIONAL_HEADROOM_HOURLY : base;
  if (input.sentGloballyLastHour >= cap) {
    return {
      allow: false,
      reason: "global-hourly",
      detail: `${input.sentGloballyLastHour} emails sent this hour (cap ${cap}); queued`,
    };
  }

  return { allow: true, reason: null };
}

/**
 * Which channels actually apply, after the recipient's own preference.
 *
 * An absent preference means "follow the rule". A preference that exists with
 * an empty `channels` array means "nothing" — a deliberate opt-out, and the
 * reason the distinction has to be `undefined` versus `[]` rather than a
 * falsy check. Reading an explicit opt-out as "no preference" would re-enable
 * email for everybody who had turned it off.
 *
 * `urgent` overrides a digest, and only a digest: it does not override an
 * opt-out, because somebody who switched email off did not consent to
 * receiving it when we decide it is important.
 */
export function effectiveChannels(input: {
  ruleChannels: readonly string[];
  preferenceChannels: readonly string[] | undefined;
  priority: Priority;
}): Channel[] {
  const source = input.preferenceChannels ?? input.ruleChannels;
  const channels = source.filter(isChannel);

  if (input.priority === "urgent" && channels.includes("digest")) {
    const promoted = channels.filter((c) => c !== "digest");
    if (!promoted.includes("email")) promoted.push("email");
    if (!promoted.includes("inapp")) promoted.push("inapp");
    return promoted;
  }

  return channels;
}

/** The key under which the kill switch lives in `SiteSetting`. */
export const EMAIL_KILL_SWITCH_KEY = "notifications.email.halted";
