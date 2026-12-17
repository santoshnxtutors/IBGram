import { recall, remember } from "./remember";

/**
 * A tab that has been through a class's door, and the choice it went in with.
 *
 * Kept per class in `sessionStorage`, so a reload in the middle of a lesson —
 * or a breakout's recall, which is a navigation — goes straight back in
 * rather than through checks the person passed ten minutes ago. A new tab, or
 * another lesson, gets the full check. The door itself is the server's and is
 * not skipped: a reload still mints its token through `joinStudio`.
 */
const keyFor = (sessionId: string) => `ibgram.studio.entered.${sessionId}`;

/** Past the longest lesson and its grace; a tab left open until tomorrow checks again. */
const ENTRY_MS = 4 * 60 * 60_000;

/**
 * Classes this page has gone into itself. Only an earlier page of the tab is
 * coming back: walking into the room again without a reload — left through
 * the app, then back — is a new entry, and gets the check (`forgetEntry`
 * covers the same walk back when the way out was a navigation).
 */
const enteredHere = new Set<string>();

export function keepEntry(sessionId: string, choice: object, now: number): void {
  enteredHere.add(sessionId);
  remember(keyFor(sessionId), JSON.stringify({ at: now, choice }));
}

/**
 * Out of the class on purpose — Leave, or End class. Both go out by a full
 * navigation, so the next page of this tab would otherwise read the entry
 * as a reload and switch the microphone and camera straight back on.
 */
export function forgetEntry(sessionId: string): void {
  try {
    sessionStorage.removeItem(keyFor(sessionId));
  } catch {
    // No storage: the four-hour limit ends it instead.
  }
}

/** Whether an earlier page of this tab went into this class. How long ago is `keptEntry`'s to judge. */
export function hasEntry(sessionId: string): boolean {
  return !enteredHere.has(sessionId) && recall(keyFor(sessionId)) !== null;
}

/** What an earlier page of this tab went in with, while that is recent enough to skip the check. */
export function keptEntry<T extends object>(sessionId: string, now: number): T | null {
  if (!hasEntry(sessionId)) return null;
  try {
    const kept = JSON.parse(recall(keyFor(sessionId)) ?? "") as { at?: unknown; choice?: unknown };
    if (typeof kept.at !== "number" || now - kept.at > ENTRY_MS) return null;
    return kept.choice && typeof kept.choice === "object" ? (kept.choice as T) : null;
  } catch {
    return null;
  }
}
