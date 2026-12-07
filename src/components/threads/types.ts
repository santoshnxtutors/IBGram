/**
 * Client-side view models for the thread UI.
 *
 * Deliberately separate from `src/lib/threads/types.ts`: that file is the
 * server contract — who is in a thread and who may see or post. This one is
 * what a browser needs to *draw* a thread, which is a different set of fields
 * (names, avatars, optimistic send state, a pre-formatted preview line).
 *
 * The one place they touch is `ThreadParticipantView`, which is a structural
 * superset of the contract's `ParticipantLike`, so `visibleParticipants()` and
 * `sendRefusal()` accept it directly. That is the point: the privacy rule is
 * evaluated by the contract's own function, not re-implemented here.
 *
 * The small pure formatters live here too, because every leaf component needs
 * them and a separate 20-line module for four one-liners is not worth the
 * import.
 */
import { visibleParticipants, type ParticipantLike, type Viewer } from "@/lib/threads/types";

/** Which surface is rendering. `staff` covers the admin inbox and observers. */
export type ViewerRole = "student" | "tutor" | "staff";

export type MessageKind = "text" | "image" | "file" | "audio" | "meet" | "system";

/**
 * A participant as the UI shows them.
 *
 * `invisible` and `leftAt` are carried even though the UI never draws them —
 * they are the inputs `visibleParticipants()` filters on, and dropping them
 * from the payload is how an ops observer would leak into a student's header.
 */
export type ThreadParticipantView = ParticipantLike & {
  userId: string;
  role: string;
  invisible: boolean;
  leftAt: Date | null;
  name: string;
  email?: string;
  avatarUrl: string | null;
  online?: boolean;
  typing?: boolean;
  /** True for the viewer's own row, so the header can drop it. */
  isSelf?: boolean;
};

/** A row in the left rail. */
export type ThreadSummary = {
  id: string;
  kind: string;
  /** Thread title when it has one; a tutoring thread is titled by its people. */
  subject: string | null;
  status: string;
  permanent: boolean;
  lastMessageAt: string | null;
  unread: number;
  participants: ThreadParticipantView[];
  preview: string | null;
  previewMine: boolean;
};

export type MessageQuote = {
  id: string;
  body: string;
  kind: string;
  mine: boolean;
  deletedAt: string | null;
};

export type ThreadMessage = {
  id: string;
  senderId: string;
  body: string;
  kind: MessageKind;
  attachmentUrl: string | null;
  attachmentName: string | null;
  attachmentMime: string | null;
  attachmentSize: number | null;
  /**
   * A class card's details.
   *
   * `link` is a PATH (`/studio/<id>/`) for a class in the IB Gram Studio, and
   * an absolute URL for a Google Meet link from before the Studio shipped. The
   * renderer tells them apart by the leading slash — old threads are still
   * live and their cards must keep working.
   *
   * `sessionId` and `subject` are set only on Studio classes, so both are
   * optional rather than required: a card written last month has neither.
   */
  meta: {
    link?: string;
    startsAt?: string;
    minutes?: number;
    sessionId?: string;
    subject?: string;
  } | null;
  createdAt: string;
  readAt: string | null;
  deletedAt: string | null;
  /** The quoted message's id. A stream frame carries only this, and the quote is drawn from the copy on screen. */
  replyToId?: string | null;
  replyTo: MessageQuote | null;
  mine: boolean;
  /** Set on a locally-added bubble that has not come back from the server yet. */
  pending?: boolean;
  failed?: boolean;
  /** Kept on a failed bubble so the retry button can send it again. */
  retry?: { text: string; file?: File; replyToId: string | null };
};

export type ThreadDetail = {
  id: string;
  kind: string;
  subject: string | null;
  status: string;
  permanent: boolean;
  participants: ThreadParticipantView[];
  messages: ThreadMessage[];
};

/**
 * Everything a surface lets the viewer DO.
 *
 * Omitted entirely for a read-only observer: no object, no buttons. That is
 * one decision rather than five booleans, and it cannot be half-applied.
 */
export type ThreadActions = {
  sendText: (text: string, replyToId: string | null) => Promise<void>;
  sendFile: (file: File, caption: string, replyToId: string | null) => Promise<void>;
  deleteMessage: (message: ThreadMessage) => void | Promise<void>;
  retryMessage: (message: ThreadMessage) => void | Promise<void>;
  notifyTyping: () => void;
};

/* -------------------------------------------------------------------------- */
/* Who to draw                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The people to draw in a thread's header and title.
 *
 * Two filters, in this order, and neither is cosmetic:
 *
 *   1. `visibleParticipants()` — the contract's privacy rule. An invisible ops
 *      observer is dropped here, and it is dropped by the contract's own
 *      function so this file cannot get the rule subtly wrong.
 *   2. the viewer's own row — nobody's chat header lists themself.
 *
 * Every surface routes through this, which is why the student UI cannot show
 * an observer even if a careless API hands one over.
 */
export function otherParticipants(
  participants: readonly ThreadParticipantView[],
  viewer: Viewer,
): ThreadParticipantView[] {
  return visibleParticipants(participants, viewer).filter((p) => p.userId !== viewer.userId);
}

/** A thread's own subject if it has one, otherwise the people in it. */
export function threadTitle(
  thread: { subject: string | null; participants: readonly ThreadParticipantView[] },
  viewer: Viewer,
): string {
  if (thread.subject) return thread.subject;
  const names = otherParticipants(thread.participants, viewer).map((p) => p.name);
  return names.join(", ") || "Conversation";
}

/* -------------------------------------------------------------------------- */
/* Formatters                                                                 */
/* -------------------------------------------------------------------------- */

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/** "Today" / "Yesterday" / "12 Oct 2026" — the separator between day groups. */
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (same(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/** Sidebar timestamp: time for today, day name this week, date beyond. */
export function listTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const age = Date.now() - d.getTime();
  if (d.toDateString() === new Date().toDateString()) return clock(iso);
  if (age < 6 * 864e5) return d.toLocaleDateString("en-IN", { weekday: "short" });
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export const prettyBytes = (n: number | null) =>
  !n ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;

/** Local id for an optimistic bubble; replaced when the thread reloads. */
export const tempId = () => `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * Messages from the server merged into those on screen: the server's copy
 * wins (it carries read receipts and unsends), and the result is in thread
 * order whichever page or stream frame each came from.
 */
export function mergeMessages(current: readonly ThreadMessage[], incoming: readonly ThreadMessage[]): ThreadMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export const quoteText = (q: MessageQuote) =>
  q.deletedAt
    ? "This message was deleted"
    : q.body.trim() ||
      (q.kind === "image"
        ? "📷 Photo"
        : q.kind === "audio"
          ? "🎤 Voice message"
          : q.kind === "meet"
            ? "📹 Class"
            : "📎 Attachment");

/** Short double-beep for an incoming message. No asset to ship or cache. */
export function chime() {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1175, ctx.currentTime + 0.12);
    osc.connect(gain);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
    osc.onended = () => ctx.close();
  } catch {
    // Audio is a nicety — a blocked AudioContext must never break the chat.
  }
}
