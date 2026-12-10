"use client";

import { useEffect, useRef, useState } from "react";

/** At most one "someone is here" ping a minute, however busy the mouse is. */
const PING_EVERY_MS = 60_000;
/** Only ever called from effects and handlers, never during render (see hydration-safety.test). */
const now = () => Date.now();
const WARN_BEFORE_MS = 60_000;
/** Shared by every console tab, so working in one keeps the others signed in. */
const SHARED_KEY = "ibgram-admin-last-ping";
/**
 * Real input only. Polling, the bell and timers never count as someone being
 * here, and neither does `scroll`: the browser fires it by itself (scroll
 * anchoring when a live log tail inserts rows), while a person scrolling also
 * sends wheel, keydown, touchstart or pointerdown.
 */
const INPUTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

/**
 * POST the "someone is here" ping and share its time with the other console
 * tabs. Exported for work a person started and is waiting on (the generator
 * queue run), which counts as being here although nobody touches the page.
 */
export async function sendActivityPing(): Promise<"ok" | "signed-out" | "failed"> {
  try {
    const response = await fetch("/admin/api/auth/activity/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
      credentials: "same-origin",
    });
    if (response.status === 401) return "signed-out";
    if (!response.ok) return "failed";
    try {
      window.localStorage.setItem(SHARED_KEY, String(now()));
    } catch {
      // Storage blocked: the tab that pinged still counts it.
    }
    return "ok";
  } catch {
    return "failed";
  }
}

/** When this or another console tab last pinged, from the shared mark. */
export function lastSharedPing(): number {
  try {
    return Number(window.localStorage.getItem(SHARED_KEY)) || 0;
  } catch {
    return 0;
  }
}

/**
 * For work a person started and is waiting on (the generator queue run): keep
 * the console signed in while it runs, at most one ping a minute.
 */
export function keepAliveForWork(): void {
  if (now() - lastSharedPing() >= PING_EVERY_MS) void sendActivityPing();
}

/**
 * Signs the console out after `idleSeconds` without a click, key, wheel or touch.
 *
 * The server is the authority: it refuses a session whose activity mark is
 * older than the limit, and only POST /admin/api/auth/activity moves the mark.
 * This component is the part a person sees: it sends that ping on real input,
 * warns a minute before the limit, and then signs out and goes to the login
 * page, so an unattended screen does not keep showing the console.
 */
export function IdleWatch({ idleSeconds, idleLeftMs }: { idleSeconds: number; idleLeftMs: number }) {
  const idleMs = idleSeconds * 1000;
  const lastPing = useRef(0);
  const ping = useRef<() => Promise<void>>(async () => undefined);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const stay = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // A render never moves the server's mark, so a mount is not activity: the
    // clock starts where the server's mark is. Time left rather than a
    // timestamp, so the two machines' clocks need not agree.
    lastPing.current = now() - (idleMs - idleLeftMs);
    let ended = false;
    let pinging = false;

    const latest = () => Math.max(lastPing.current, lastSharedPing());

    const signOut = async () => {
      if (ended) return;
      ended = true;
      try {
        await fetch("/admin/api/auth/logout/", { method: "POST", cache: "no-store", credentials: "same-origin" });
      } catch {
        // The server refuses the idle session anyway; the login page re-checks.
      }
      window.location.href = "/admin/login/?reason=idle";
    };

    ping.current = async () => {
      if (pinging || ended) return;
      pinging = true;
      try {
        const result = await sendActivityPing();
        if (result === "signed-out") {
          await signOut();
        } else if (result === "ok") {
          lastPing.current = now();
          setSecondsLeft(null);
        }
        // "failed": offline for a moment, so the next input tries again.
      } finally {
        pinging = false;
      }
    };

    const onInput = () => {
      if (!ended && now() - latest() >= PING_EVERY_MS) void ping.current();
    };

    const tick = () => {
      if (ended) return;
      const left = idleMs - (now() - latest());
      if (left <= 0) {
        void signOut();
        return;
      }
      setSecondsLeft(left <= WARN_BEFORE_MS ? Math.ceil(left / 1000) : null);
    };

    for (const name of INPUTS) window.addEventListener(name, onInput, { passive: true, capture: true });
    // A laptop that slept, or a tab left in the background, is checked the moment it is looked at again.
    document.addEventListener("visibilitychange", tick);
    const timer = window.setInterval(tick, 1000);
    return () => {
      for (const name of INPUTS) window.removeEventListener(name, onInput, { capture: true });
      document.removeEventListener("visibilitychange", tick);
      window.clearInterval(timer);
    };
  }, [idleMs, idleLeftMs]);

  const warning = secondsLeft !== null;
  useEffect(() => {
    if (!warning) return;
    // Hand focus back afterwards, so a keyboard user carries on where they were.
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    stay.current?.focus();
    return () => {
      if (before?.isConnected) before.focus();
    };
  }, [warning]);

  if (!warning) return null;
  const minutes = Math.round(idleSeconds / 60);
  return (
    <div
      role="alertdialog"
      aria-labelledby="idle-watch-title"
      aria-describedby="idle-watch-body"
      className="fixed bottom-4 right-4 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-[var(--ac-radius)] border p-4 shadow-lg"
      style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
    >
      <p id="idle-watch-title" className="text-[length:var(--ac-text-base)] font-semibold">
        Signing you out in {secondsLeft} s
      </p>
      <p id="idle-watch-body" className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        Nothing has happened here for almost {minutes} minutes. For security, the console signs out when it is left unattended.
      </p>
      <button
        ref={stay}
        type="button"
        onClick={() => void ping.current()}
        className="mt-3 inline-flex min-h-11 items-center rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold text-white"
        style={{ background: "var(--ac-navy-500)" }}
      >
        Stay signed in
      </button>
    </div>
  );
}
