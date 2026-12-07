/**
 * The admit queue: who is waiting outside the room, and who may let them in.
 *
 * §7 T6 states the whole requirement in one line — *"see who is waiting, admit
 * with one key. Nobody appears in the room unannounced; no student waits in
 * silence."* Both halves of that sentence are a rule, not a nicety:
 *
 *   - **nobody unannounced** — a tutor mid-explanation should never discover a
 *     third person has been listening for four minutes;
 *   - **nobody in silence** — a student who arrives first must be told they
 *     were seen, because the alternative is a spinner and a parent on the
 *     phone to support.
 *
 * ## Pure on purpose
 *
 * No LiveKit, no React, no Prisma. The queue is a fold over an append-only
 * record of knocks and admits, which is the same shape `applyHand` in
 * `channel.ts` uses for raised hands, and for the same reason: a reconnecting
 * client rebuilds the true state from the record rather than inheriting
 * whatever its last render happened to show.
 *
 * ## The record is the authority, not the wire
 *
 * The data channel carries a one-word hint ("something changed, re-read"), and
 * nothing else. A student who knocks before the tutor has connected publishes
 * into an empty room, so the knock that matters most is precisely the one no
 * browser receives — the `StudioEvent` rows are what the tutor's queue is
 * actually built from. Treating a wire frame as the fact would also let one
 * student forge another's admission.
 */

/** The data-channel topic this feature owns. */
import type { PreflightSummary } from "./preflight";

export const LOBBY_TOPIC = "lobby";

/** `StudioEvent.kind` for an arrival and for an admission. */
export const KNOCK_KIND = "lobby.knock";
export const ADMIT_KIND = "lobby.admit";

/**
 * How many lobby events the queue is ever folded from.
 *
 * A ceiling because this number reaches a database query on a public
 * endpoint. A class produces single digits of these; 500 is far more than any
 * real lesson and far less than a problem.
 */
export const MAX_LOBBY_RECORDS = 500;

/**
 * One thing that happened at the door.
 *
 * `userId` is always **the person the record is about** — who knocked, or who
 * was admitted — never who did the admitting. The admitter is accountable in
 * the `StudioEvent.actorUserId` column; the queue only cares who is outside.
 */
export type LobbyRecord = {
  kind: "knock" | "admit";
  userId: string;
  /** Epoch ms. */
  at: number;
  /** An invisible ops observer. Logged, never queued — see `waitingFrom`. */
  invisible?: boolean;
};

/** Somebody outside the room, and when they got there. */
export type Waiting = { userId: string; since: number };

/** A row the tutor actually reads. The name is joined on at the server. */
export type QueueEntry = Waiting & {
  name: string;
  /** Their most recent device check, so the tutor knows before letting them in. */
  preflight?: PreflightSummary | null;
};

/** What a client needs to render either side of the door. */
export type LobbyState = {
  /** Longest wait first. Empty for anybody who may not admit — see `mayAdmit`. */
  waiting: QueueEntry[];
  /** The caller's own status. A tutor and an observer are never gated. */
  admitted: boolean;
  /** When the class starts, ISO, so a waiting student is told rather than spun at. */
  startsAt: string | null;
  canAdmit: boolean;
  /** The class has ended or its doors have closed: nobody is coming in, so stop asking. */
  closed: boolean;
  /**
   * For whoever admits: somebody who has to be let in has not been yet. While
   * false nobody can be waiting, so the tutor's panel has nothing to poll for.
   */
  expecting: boolean;
};

/** The whole wire format. Deliberately carries no identity and no name. */
export type LobbyFrame = { kind: "knock" | "admit" };

/** A loosely-typed `StudioEvent` row, so this module needs no Prisma types. */
export type LobbyEventRow = {
  kind: string;
  actorUserId: string | null;
  at: Date | number;
  payload?: unknown;
};

function byTime(a: LobbyRecord, b: LobbyRecord): number {
  return a.at - b.at;
}

/**
 * Turn stored events into records.
 *
 * The asymmetry is the point. On a knock the actor **is** the subject, so the
 * user id comes from the column. On an admit the actor is the tutor and the
 * subject is in the payload — which is safe to read only because this server
 * wrote it, never a browser.
 */
export function recordsFromEvents(rows: readonly LobbyEventRow[]): LobbyRecord[] {
  const records: LobbyRecord[] = [];

  for (const row of rows) {
    const at = row.at instanceof Date ? row.at.getTime() : Number(row.at);
    if (!Number.isFinite(at)) continue;

    const payload =
      row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {};

    if (row.kind === KNOCK_KIND) {
      if (!row.actorUserId) continue;
      records.push({
        kind: "knock",
        userId: row.actorUserId,
        at,
        invisible: payload.invisible === true,
      });
      continue;
    }

    if (row.kind === ADMIT_KIND) {
      const userId = typeof payload.userId === "string" ? payload.userId : null;
      if (!userId) continue;
      records.push({ kind: "admit", userId, at });
    }
  }

  return records.sort(byTime);
}

/**
 * Who is still outside, longest wait first.
 *
 * Longest-first is the only fair order and it is also the one that makes a
 * single-key admit safe: the key always takes the person who has been waiting
 * worst, so a tutor pressing it four times never leaves somebody behind.
 *
 * **An invisible observer is never in this list.** Their arrival is a record
 * like any other — §5.4's rule is invisible to the room, never invisible to
 * the audit — but putting them in the queue would ask the tutor to admit
 * somebody they are not supposed to know is there, and a declined admission
 * would then reveal them anyway.
 *
 * A re-knock from somebody already waiting keeps their original time, so a
 * student who reloads the page does not go to the back of the queue. A knock
 * *after* an admit would start a new wait — which is why `knockLobbyAction`
 * does not write one for somebody already let in.
 */
export function waitingFrom(records: readonly LobbyRecord[]): Waiting[] {
  const waiting = new Map<string, number>();

  for (const record of [...records].sort(byTime)) {
    if (record.kind === "admit") {
      waiting.delete(record.userId);
      continue;
    }
    if (record.invisible === true) continue;
    if (!waiting.has(record.userId)) waiting.set(record.userId, record.at);
  }

  return [...waiting]
    .map(([userId, since]) => ({ userId, since }))
    .sort((a, b) => a.since - b.since);
}

/** Has this person been let in since their last arrival? */
export function isAdmitted(records: readonly LobbyRecord[], userId: string): boolean {
  let admitted = false;
  for (const record of [...records].sort(byTime)) {
    if (record.userId !== userId) continue;
    admitted = record.kind === "admit";
  }
  return admitted;
}

/** How long they have been standing there. */
export function waitedMs(entry: Waiting, now: number): number {
  return Math.max(0, now - entry.since);
}

/**
 * The wait, in the words a tutor would use.
 *
 * Rounded, because the precise number is noise: the decision "let them in" is
 * the same at 97 seconds as at 103, and a ticking seconds counter on a person
 * reads as a reprimand.
 */
export function describeWait(ms: number): string {
  if (!Number.isFinite(ms) || ms < 30_000) return "just arrived";
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes === 1 ? "waiting 1 min" : `waiting ${minutes} min`;
}

/**
 * Who may let somebody in: the tutor, visibly, and nobody else.
 *
 * The same rule `decideJoin` applies to `canModerate`, restated here because
 * this is a separate decision point. **Not staff** — an invisible observer who
 * could admit a participant would be an unseen presence acting on the room,
 * which is a much larger power than watching it. And not a student: a class
 * where one student can let another in is not a class the tutor controls.
 *
 * The UI honours this, and `lobby-actions.ts` enforces it, because a
 * `"use server"` module is a public endpoint and a hidden button is not a
 * permission.
 */
export function mayAdmit(participant: { role: string; invisible?: boolean }): boolean {
  return participant.role === "tutor" && participant.invisible !== true;
}

/** The person the one-key admit takes. Null when nobody is waiting. */
export function nextToAdmit<T extends Waiting>(waiting: readonly T[]): T | null {
  return waiting.length > 0 ? waiting[0] : null;
}

/**
 * Validate an incoming frame.
 *
 * Returns null for anything malformed, and a malformed frame is dropped rather
 * than thrown — one bad packet must not take the door off its hinges for the
 * rest of the lesson. Nothing but `kind` is read: the frame is a hint to
 * re-read the record, so there is nothing in it worth forging.
 */
export function parseLobbyFrame(raw: unknown): LobbyFrame | null {
  if (!raw || typeof raw !== "object") return null;
  const kind = (raw as Record<string, unknown>).kind;
  if (kind !== "knock" && kind !== "admit") return null;
  return { kind };
}

export function encodeLobbyFrame(frame: LobbyFrame): string {
  return JSON.stringify(frame);
}
