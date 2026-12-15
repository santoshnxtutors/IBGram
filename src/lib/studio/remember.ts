/**
 * What this tab should still know after a reload: the page that was open, the
 * tab the room was on, words typed here that the server has not got yet. Never
 * anything from the lesson itself.
 *
 * `sessionStorage`, so it belongs to this tab and goes with it. A browser may
 * refuse storage outright, and a lesson must not stop over that.
 */
export function remember(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Forgotten, then: the reload starts where a first visit would.
  }
}

export function recall(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
