"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Live tail: re-render the server page on an interval while the tab is visible.
 *
 * `router.refresh()` re-runs the server component and keeps scroll and client
 * state, so following a log is the same bounded read repeated — no socket, no
 * stream held open on the app process. A hidden tab does not poll.
 */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [router, seconds]);
  return null;
}
