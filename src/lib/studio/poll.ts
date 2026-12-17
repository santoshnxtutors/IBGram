import { useEffect } from "react";

/**
 * How the classroom asks the server again, and what a deploy does to it.
 *
 * ## One call at a time, and slower when it fails
 *
 * Next runs a tab's server actions one after another. A poll on a fixed
 * `setInterval` keeps adding calls whether or not the last one came back, so a
 * slow server grew a queue in every tab — and the hand raise, the vote and the
 * reconnect token sat behind it. `startPoll` schedules the next call only once
 * the previous one has settled, and doubles the wait after a failure, so a
 * struggling server is asked less rather than more.
 *
 * ## After a deploy
 *
 * Next mints new server action ids on every build. A classroom tab opened
 * before the deploy goes on calling ids the new server has never heard of, and
 * every call fails with "Server Action ... was not found on the server" — the
 * room looks open and nothing in it works. `reloadIfDeployed` reloads once, so
 * the person rejoins through the new build on a fresh token.
 */

/** sessionStorage key: when this tab last reloaded for a deploy. */
const RELOADED_AT = "ibgram.studio.reloadedForDeploy";

/**
 * A second "not found" this soon after reloading for one is not a deploy any
 * more — the new build is not answering yet, or never will — and reloading
 * again would loop the page.
 */
const RELOAD_GUARD_MS = 5 * 60_000;

/**
 * Next's error for an action id the server does not know.
 *
 * By name, which Next sets in the class's constructor — the same error its own
 * `unstable_isUnrecognizedActionError` recognises — so this module does not
 * import `next/navigation` into every test that mocks it.
 */
export function isStaleDeploy(error: unknown): boolean {
  return error instanceof Error && error.name === "UnrecognizedActionError";
}

/**
 * Reload once when `error` says the page is from an older build.
 *
 * Returns true when it was that error — whether or not it reloaded — so the
 * caller stops treating it as an ordinary failure. Without storage there is no
 * loop guard, so there is no reload either.
 */
export function reloadIfDeployed(error: unknown): boolean {
  if (!isStaleDeploy(error)) return false;
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return true;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch {
    return true;
  }
  window.location.reload();
  return true;
}

/**
 * Catch the actions nobody awaited.
 *
 * Most writes in the room are fire-and-forget (`void saveX()`), so their
 * failure surfaces only as an unhandled rejection. Mounted once per page.
 */
export function useReloadOnDeploy(): void {
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      if (reloadIfDeployed(event.reason)) event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, []);
}

/**
 * Run `task` every `everyMs` until the returned function is called.
 *
 * The first run is `everyMs` from now — the caller does its own first read.
 * A failure doubles the wait, up to `maxMs`; a success puts it back. A deploy
 * stops the poll for good, having reloaded the page if it could.
 *
 * A run that falls while the tab is hidden is skipped, not queued: nobody is
 * looking at its answer, and a class left open in a background tab asked the
 * server all lesson for nothing. One that was skipped runs the moment the tab
 * is looked at again, so a tutor back from another tab sees the knock at the
 * door now, not a whole wait later.
 */
export function startPoll(task: () => Promise<unknown>, everyMs: number, maxMs = everyMs * 8): () => void {
  let stopped = false;
  let wait = everyMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The last run fell while the tab was hidden. */
  let skipped = false;

  const tick = async () => {
    skipped = document.hidden;
    if (!skipped) {
      try {
        await task();
        wait = everyMs;
      } catch (error) {
        if (reloadIfDeployed(error)) return;
        wait = Math.min(wait * 2, maxMs);
      }
    }
    if (!stopped) timer = setTimeout(tick, wait);
  };

  const onShown = () => {
    if (stopped || !skipped || document.hidden) return;
    clearTimeout(timer);
    void tick();
  };

  timer = setTimeout(tick, everyMs);
  document.addEventListener("visibilitychange", onShown);
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onShown);
  };
}

/**
 * `run`, never twice at once.
 *
 * A call while one is in flight is folded into a single re-run after it, so a
 * burst of doorbells — four people pinging in the same second — costs two
 * reads, and the last one starts after the last ring.
 */
export function coalesce(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;

  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await run();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}
