import type { ModerationShape } from "@/lib/studio/admin-moderation";

/**
 * Joining a live class visibly — adminplan.md Phase 11's "join or invisible
 * observe", the half that is seen.
 *
 * In the moderation panel's own shape, because that panel is where it is read
 * and the server checks the reason against this same number: what the operator
 * reads above the box and what the rule enforces cannot drift apart.
 *
 * Not one of `MODERATION_ACTIONS`. It acts on nobody, so there is no target to
 * check, no room notice to send and no moderation event to write — the room
 * learns about it by watching somebody arrive.
 *
 * A reason, although the plan says "one-click": it holds `studio.moderate`,
 * every act under which carries one, and the audit row is the only answer to
 * "why was somebody from the office in my child's lesson". Eight characters
 * is the console's step-up bar (`requireConfirmed`) — a visible join is
 * neither routine like a mute nor destructive like an end.
 */
export const JOIN_SHAPE: ModerationShape = {
  target: "room",
  // The operator can leave. What cannot be undone is the room having seen
  // them, which the consequence below says in words rather than in red.
  recoverable: true,
  consequence:
    "You arrive under your own name, and everybody in the room sees you join. Your microphone and camera start off. Muting, removing and ending stay here on the wall — inside the room, staff can do none of them.",
  minReasonLength: 8,
};
