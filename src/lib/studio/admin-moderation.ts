/**
 * Reaching into a live lesson between a tutor and a child.
 *
 * adminplan.md Phase 11 lists four moderation actions — mute, remove, end,
 * erase — and gives them a capability of their own, `studio.moderate`, which
 * is deliberately absent from every level baseline: "watching is a read an
 * operator does all day; reaching into a live lesson between a tutor and a
 * child is not, and the default for it has to be no."
 *
 * This file is the rules. The actions that carry them out are in
  * `src/app/admin/studio/moderation-actions.ts`; everything that can be
 * decided without a database is decided here, because the interesting
 * questions are all "may this, and is it recoverable" rather than "how do I
 * call LiveKit".
 *
 * ## Why every action takes a reason, and why it is not optional
 *
 * Three of these four are irreversible from the point of view of the people in
 * the room: a removed student is out of a lesson their family paid for, an
 * ended class cannot be reopened (`decideJoin` refuses `room-ended` before it
 * checks the clock), and an erased board is gone. Each is sometimes the right
 * thing to do — a stranger in a room, a safeguarding incident, a tutor who has
 * lost control of a class.
 *
 * What makes those cases survivable afterwards is the record. A removal with
 * no reason is a number on a dashboard that nobody can act on, defend, or
 * learn from, and the one certainty about a safeguarding action is that
 * somebody will ask about it weeks later. So the reason is a REQUIREMENT of
 * the type, not a nullable field somebody meant to fill in, and it is checked
 * here rather than in the form — a form check is a suggestion that a direct
 * call to the server action declines.
 *
 * ## What is deliberately NOT here
 *
 * There is no "observe silently" action and no transcript. An invisible staff
 * observer already exists for the watching case (§5.4) and is accounted for in
 * `AccessLog`; this module is only for acting, and a module that both watches
 * and acts invites a UI where one button does both.
 */

/** The four. Named as verbs, because each is a thing somebody DID. */
export const MODERATION_ACTIONS = ["mute", "remove", "end", "erase"] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** Written to `StudioEvent.kind`, so the room's own timeline carries it too. */
export const MODERATION_EVENT: Record<ModerationAction, string> = {
  mute: "moderation.mute",
  remove: "moderation.remove",
  end: "moderation.end",
  erase: "moderation.erase",
};

/** The dotted verb for `AuditLog.action`. */
export const MODERATION_AUDIT: Record<ModerationAction, string> = {
  mute: "studio.mute",
  remove: "studio.remove",
  end: "studio.end",
  erase: "studio.erase",
};

export type ModerationShape = {
  /** Does this act on one person, or on the whole room? */
  target: "participant" | "room";
  /**
   * Can the person undo it themselves within the lesson?
   *
   * Only muting is. A muted participant can unmute; everything else needs
   * somebody to do something outside the room. This is what decides whether
   * the console asks for a confirmation, and it is a property of the ACTION
   * rather than a judgement the UI makes.
   */
  recoverable: boolean;
  /** Shown above the reason box, so the operator knows what they are signing. */
  consequence: string;
  /** The minimum a reason has to say to be worth recording. */
  minReasonLength: number;
};

export const MODERATION_SHAPE: Record<ModerationAction, ModerationShape> = {
  mute: {
    target: "participant",
    recoverable: true,
    consequence: "Their microphone is turned off. They can turn it back on.",
    // Lower, because this one is routine and reversible — demanding an essay
    // for a mute is how an operator learns to type "x" into every reason box,
    // which then devalues the reason on the three that matter.
    minReasonLength: 3,
  },
  remove: {
    target: "participant",
    recoverable: false,
    consequence:
      "They are disconnected and cannot rejoin this class. If it is the student, they lose a lesson their family paid for.",
    minReasonLength: 10,
  },
  end: {
    target: "room",
    recoverable: false,
    consequence:
      "Everybody is disconnected and the room closes permanently. Nobody can rejoin, including the tutor.",
    minReasonLength: 10,
  },
  erase: {
    target: "room",
    recoverable: false,
    consequence:
      "The board is cleared for everybody and the snapshots are deleted. This is the only record of what was taught — there is no recording.",
    minReasonLength: 10,
  },
};

export type ModerationRefusal =
  | "not-permitted"
  | "no-reason"
  | "reason-too-short"
  | "no-target"
  | "self-target"
  | "room-already-ended"
  | "unknown-action";

export type ModerationCheck =
  | { ok: true; action: ModerationAction; reason: string; targetUserId: string | null }
  | { ok: false; refusal: ModerationRefusal; message: string };

const REFUSAL_COPY: Record<ModerationRefusal, string> = {
  "not-permitted": "You do not have permission to moderate a live classroom.",
  "no-reason": "A reason is required. It is recorded against your name and shown in the audit trail.",
  "reason-too-short": "That reason is too short to be useful to whoever reads it next. Say what happened.",
  "no-target": "No participant was named for an action that acts on one person.",
  "self-target": "You cannot apply this to yourself.",
  "room-already-ended": "This class has already ended.",
  "unknown-action": "That is not a moderation action.",
};

function isAction(value: string): value is ModerationAction {
  return (MODERATION_ACTIONS as readonly string[]).includes(value);
}

/**
 * Everything that can be refused without touching the database.
 *
 * Called by the server action BEFORE it reaches the provider, so an invalid
 * request costs nothing and — more to the point — cannot half-happen. The one
 * ordering rule: permission is checked first, so somebody without
 * `studio.moderate` cannot learn whether a room exists or who is in it by
 * reading which refusal they get.
 */
export function checkModeration(input: {
  action: string;
  reason: string | null | undefined;
  /** From the capability check at the call site. Never a claim from the client. */
  canModerate: boolean;
  targetUserId?: string | null;
  actorUserId: string;
  roomStatus?: string | null;
}): ModerationCheck {
  const refuse = (refusal: ModerationRefusal): ModerationCheck => ({
    ok: false,
    refusal,
    message: REFUSAL_COPY[refusal],
  });

  // First, always. See the note above on the disclosure ordering.
  if (!input.canModerate) return refuse("not-permitted");

  if (!isAction(input.action)) return refuse("unknown-action");
  const shape = MODERATION_SHAPE[input.action];

  const reason = (input.reason ?? "").trim();
  if (reason.length === 0) return refuse("no-reason");
  if (reason.length < shape.minReasonLength) return refuse("reason-too-short");

  if (shape.target === "participant") {
    const target = (input.targetUserId ?? "").trim();
    if (!target) return refuse("no-target");
    /**
     * Not a joke case. An operator working two rooms with the console open in
     * two tabs is one misclick from removing their own observer session and
     * losing the room they were watching — and for a tutor-facing version of
     * this control, muting yourself through the moderation path (rather than
     * the ordinary mic button) leaves an audit entry that reads like a
     * disciplinary action against a colleague.
     */
    if (target === input.actorUserId) return refuse("self-target");
  }

  // `end` on a room that has already ended is not harmful, but recording a
  // second ending makes the timeline lie about when the class stopped.
  if (input.action === "end" && input.roomStatus === "ended") {
    return refuse("room-already-ended");
  }

  return {
    ok: true,
    action: input.action,
    reason,
    targetUserId: shape.target === "participant" ? (input.targetUserId ?? "").trim() : null,
  };
}

/**
 * What the room's own event timeline records.
 *
 * Separate from the audit entry on purpose, and both are written. The audit
 * log answers "who did what, under whose name, from which IP" and lives in the
 * console. This lives in the room, beside the joins and the board snapshots,
 * and is what makes the lesson's own history make sense — a class that stops
 * at 16:52 with no event looks like a crash, which is what the tutor will
 * report it as.
 *
 * The reason is carried in BOTH. Somebody reading the room timeline should not
 * have to hold `studio.moderate` and open the audit trail to find out why the
 * lesson ended.
 */
export function moderationEventPayload(input: {
  action: ModerationAction;
  reason: string;
  targetUserId: string | null;
  actorUserId: string;
}): Record<string, unknown> {
  return {
    action: input.action,
    reason: input.reason,
    ...(input.targetUserId ? { targetUserId: input.targetUserId } : {}),
    by: input.actorUserId,
    recoverable: MODERATION_SHAPE[input.action].recoverable,
  };
}

/**
 * The sentence shown to the room when a moderator acts.
 *
 * Nobody is left guessing why their lesson stopped. The operator's REASON is
 * deliberately not included: it is written for the audit trail and may name a
 * safeguarding concern, a third party, or a suspicion that is not yet a fact
 * — none of which belongs on a thirteen-year-old's screen.
 */
export function roomNoticeFor(action: ModerationAction): string {
  switch (action) {
    case "mute":
      return "Your microphone was turned off by the IBGram team. You can turn it back on.";
    case "remove":
      return "You were removed from this class by the IBGram team. We will be in touch.";
    case "end":
      return "This class was ended by the IBGram team. Nothing you have paid for is lost — we will be in touch about rescheduling.";
    case "erase":
      return "The board was cleared by the IBGram team.";
  }
}
