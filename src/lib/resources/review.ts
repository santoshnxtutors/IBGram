/**
 * The content pipeline for one question (RESOURCESADMINPLAN.md §3):
 *
 *   Draft → Checked → Approved → Published
 *
 * Pure rules, safe in the browser, so the admin screens show only the moves
 * a person may make and the server refuses everything else with the same
 * sentence. Capabilities are the existing ones (the plan's 16 Dec decision):
 * content.edit writes and checks, content.publish approves and publishes.
 * The second pair of eyes is enforced here rather than by a new capability:
 * whoever marked a question checked cannot also approve it.
 */

export const QUESTION_STATUSES = ["draft", "checked", "approved", "published"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const STATUS_LABEL: Record<QuestionStatus, string> = {
  draft: "Draft",
  checked: "Checked",
  approved: "Approved",
  published: "Published",
};

export function asStatus(value: string): QuestionStatus {
  return (QUESTION_STATUSES as readonly string[]).includes(value) ? (value as QuestionStatus) : "draft";
}

export type Move = "check" | "approve" | "sendBack" | "publish" | "unpublish";

type Capability = "content.edit" | "content.publish";

export const MOVES: Record<Move, { from: QuestionStatus[]; to: QuestionStatus; capability: Capability; reason: boolean; label: string; done: string }> = {
  check: { from: ["draft"], to: "checked", capability: "content.edit", reason: false, label: "Mark checked", done: "Marked checked" },
  approve: { from: ["checked"], to: "approved", capability: "content.publish", reason: false, label: "Approve", done: "Approved" },
  sendBack: { from: ["checked", "approved"], to: "draft", capability: "content.publish", reason: true, label: "Send back", done: "Sent back to draft" },
  publish: { from: ["approved"], to: "published", capability: "content.publish", reason: false, label: "Publish", done: "Published" },
  unpublish: { from: ["published"], to: "approved", capability: "content.publish", reason: true, label: "Unpublish", done: "Unpublished" },
};

export const MIN_NOTE = 8;

export type MoveContext = {
  status: QuestionStatus;
  capabilities: ReadonlySet<string>;
  actorId: string;
  /** Who made the latest "check" move, from the audit trail. */
  checkedBy: string | null;
  /** The computer check's errors for the question as it stands. */
  computerErrors: readonly string[];
  note?: string;
};

/** Why this move cannot happen, or null when it may. */
export function moveError(move: Move, ctx: MoveContext): string | null {
  const rule = MOVES[move];
  if (!ctx.capabilities.has(rule.capability)) return `${rule.label} needs the ${rule.capability} permission.`;
  if (!rule.from.includes(ctx.status)) return `A ${STATUS_LABEL[ctx.status].toLowerCase()} question cannot be ${rule.done.toLowerCase()}.`;
  if (move === "check" && ctx.computerErrors.length > 0) return `The computer check found ${ctx.computerErrors.length} problem(s); fix them first.`;
  if (move === "approve" && ctx.checkedBy && ctx.checkedBy === ctx.actorId) {
    return "A second person approves: you marked this question checked.";
  }
  if (rule.reason && (ctx.note?.trim().length ?? 0) < MIN_NOTE) return `Say why in at least ${MIN_NOTE} characters; it goes on the question's history.`;
  return null;
}

/** The moves to offer: those this person holds the permission for, from this status. Absent, not disabled. */
export function movesFor(status: QuestionStatus, capabilities: ReadonlySet<string>): Move[] {
  return (Object.keys(MOVES) as Move[]).filter((move) => MOVES[move].from.includes(status) && capabilities.has(MOVES[move].capability));
}

/**
 * Editing the question itself. Draft and checked need content.edit; a change
 * to a checked or approved question sends it back to draft, because what was
 * checked is no longer what is there. A published question is live: only
 * content.publish may correct it, it stays published, and the audit trail
 * keeps the old version for one-click restore.
 */
export function editRule(status: QuestionStatus, capabilities: ReadonlySet<string>): { error: string | null; after: QuestionStatus } {
  const needs: Capability = status === "published" || status === "approved" ? "content.publish" : "content.edit";
  if (!capabilities.has(needs)) return { error: `Editing a ${STATUS_LABEL[status].toLowerCase()} question needs ${needs}.`, after: status };
  return { error: null, after: status === "published" ? "published" : "draft" };
}
