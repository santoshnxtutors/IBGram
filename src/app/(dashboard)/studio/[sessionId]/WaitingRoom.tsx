"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { reloadIfDeployed, startPoll, useReloadOnDeploy } from "@/lib/studio/poll";
import { reportNobodyJoinedAction } from "@/app/(dashboard)/student/schedule/actions";

import { knockLobbyAction, lobbyStateAction } from "./lobby-actions";

/**
 * The waiting room, BEFORE a token exists.
 *
 * ## Why this is not `Lobby.tsx`
 *
 * `Lobby` is the in-room queue: it takes a connected LiveKit `Room` and shows
 * the tutor who is waiting. It cannot serve the student's side of the same
 * moment, because a `Room` needs a token and a token is exactly what an
 * unadmitted student does not have. That circularity is the whole problem.
 *
 * ## The bug this fixes
 *
 * Closing the admission gate in `src/lib/studio/tokens.ts` made the lobby
 * real — a student is now genuinely held outside until the tutor lets them in,
 * rather than being connected with `canPublish` behind a caption that said
 * "Waiting to come in". That was the right fix and it created this one:
 * `joinStudio` refused, `page.tsx` rendered `Refused`, and `Refused` is a
 * static page. So the student saw a polite sentence asking them to wait, and:
 *
 *   1. **nobody was told they had arrived** — no knock was ever recorded, so
 *      the tutor's queue stayed empty and the wait was indefinite; and
 *   2. **nothing ever changed on screen** — even after the tutor admitted
 *      them, the page had no reason to re-render, so they sat on a dead
 *      screen until they thought to reload.
 *
 * A door that locks and a doorbell that does not ring is worse than no lock.
 * This component is the doorbell.
 *
 * ## How it resolves
 *
 * Knock once, then poll. When the server says `admitted`, call
 * `router.refresh()`, which re-runs the server component — `joinStudio` runs
 * again, this time mints a token, and the classroom replaces this screen.
 * There is no client-side state to hand over and no second code path deciding
 * who may enter: the same function makes the same decision, one fact later.
 */

/**
 * Five seconds, for the first two minutes; then fifteen.
 *
 * The in-room `Lobby` polls every ten, which is right for a tutor glancing at
 * a queue while teaching. This is a person standing at a door with nothing
 * else to look at, and the gap between being admitted and seeing it is the
 * whole of their experience of the feature. Two minutes covers the ordinary
 * wait, a tutor finishing a sentence. Anybody still here after it is early, or
 * their tutor is late, and fifteen seconds is soon enough for either. Coming
 * back to the tab asks at once and starts the two minutes over.
 *
 * One request at a time, slower after a failure, and none at all once the
 * server says the class has closed — a tab left at the door used to poll for
 * as long as it stayed open.
 */
const POLL_MS = 5_000;
const QUICK_FOR_MS = 2 * 60_000;
const SLOW_POLL_MS = 15_000;
/** The longest gap when requests are failing, at either pace. */
const MAX_POLL_MS = 40_000;

/** After this long with no answer, stop blaming the student's patience. */
const TOO_LONG_MS = 5 * 60_000;

export function WaitingRoom({
  roomId,
  message,
  tutorName,
  reportSessionId,
}: {
  roomId: string;
  /**
   * The class to escalate after five minutes. Set only for a student — the
   * action is scoped to the student's own timetable, and a tutor is never held.
   */
  reportSessionId?: string;
  /** The sentence `joinStudio` already wrote. Not re-worded here. */
  message: string;
  tutorName?: string | null;
}) {
  const router = useRouter();
  const [waitingSince] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  /** When they last arrived at this page, or came back to its tab: the quick pace runs from here. */
  const [lookingSince, setLookingSince] = useState(waitingSince);
  const [knocked, setKnocked] = useState(false);
  const [closed, setClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState(false);
  const [reportNote, setReportNote] = useState<string | null>(null);

  // This page holds no LiveKit connection, so after a deploy its server
  // actions are all it has — and they all stop working at once.
  useReloadOnDeploy();

  /** Set once we have been let in, so the poll cannot fire a second refresh. */
  const entering = useRef(false);

  /**
   * One look at the door. Throws when the request fails — `startPoll` backs
   * off on that — and a failed poll is NOT shown as an error: a dropped
   * request while waiting at a door means nothing, and "Something went wrong"
   * in front of a student whose class is about to start normally is worse.
   * Only a failure to KNOCK is said out loud, because that one does not retry.
   */
  const check = useCallback(async () => {
    if (entering.current) return;
    const state = await lobbyStateAction({ roomId });
    if (state.admitted && !entering.current) {
      entering.current = true;
      // Re-runs the server component, which re-runs `joinStudio`. The
      // decision is made once, by the same code, with one more fact.
      router.refresh();
    }
    if (state.closed) setClosed(true);
    setError(null);
  }, [roomId, router]);

  // Knock once. The `.then()` shape is required: the lint rule against setting
  // state in an effect is flow-insensitive and only accepts a continuation.
  useEffect(() => {
    let live = true;
    knockLobbyAction({ roomId }).then(
      () => {
        if (!live) return;
        setKnocked(true);
        check().catch(() => undefined);
      },
      (error: unknown) => {
        if (!live || reloadIfDeployed(error)) return;
        // This one DOES matter: without a knock the tutor's queue never shows
        // them, so the wait really is indefinite and they need the fallback.
        setError("We could not tell your tutor you are here.");
      },
    );
    return () => {
      live = false;
    };
  }, [roomId, check]);

  // `now` moves on each poll, so the pace changes on the one that ends the two minutes.
  const everyMs = now - lookingSince < QUICK_FOR_MS ? POLL_MS : SLOW_POLL_MS;
  useEffect(() => {
    if (closed) return;
    return startPoll(
      async () => {
        setNow(Date.now());
        await check();
      },
      everyMs,
      MAX_POLL_MS,
    );
  }, [check, closed, everyMs]);

  useEffect(() => {
    if (closed) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      setNow(Date.now());
      setLookingSince(Date.now());
      check().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [check, closed]);

  const waited = now - waitingSince;
  const minutes = Math.floor(waited / 60_000);
  const tooLong = waited >= TOO_LONG_MS && !closed;

  /** A row in the ops queue. Once only: the button stays disabled after it lands. */
  async function tellIbgram() {
    if (!reportSessionId || reporting || reported) return;
    setReporting(true);
    const form = new FormData();
    form.set("id", reportSessionId);
    try {
      const result = await reportNobodyJoinedAction(form);
      if (result.ok) setReported(true);
      setReportNote(result.ok ? result.message : result.error);
    } catch (failure) {
      if (!reloadIfDeployed(failure)) setReportNote("We could not reach IBGram. Message your tutor instead.");
    } finally {
      setReporting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center px-4 py-10">
      <div
        className="rounded-[var(--ac-radius)] border p-6"
        style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
        // Announced, so a screen-reader user is told they are waiting rather
        // than landing on a page that appears to have finished loading and
        // then says nothing for four minutes.
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center gap-3">
          {!closed && (
            <span
              aria-hidden
              className="size-2.5 shrink-0 animate-pulse rounded-full"
              style={{ background: "var(--ac-azure-500)" }}
            />
          )}
          <h1 className="text-xl font-semibold" style={{ color: "var(--ac-ink)" }}>
            {closed ? "This class has closed" : "Waiting to come in"}
          </h1>
        </div>

        <p className="mt-3 leading-7" style={{ color: "var(--ac-ink-2)" }}>
          {closed
            ? "This class has closed, so nobody can be let in now. If you need to reschedule, you can do that from your dashboard."
            : message}
        </p>

        <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {closed
            ? null
            : knocked
            ? // True to what happens next: once admitted the page moves on by
              // itself to the camera and microphone check, which has a "Go in"
              // button. "Nothing to press" was a promise the next screen broke.
              `${tutorName ? `${tutorName} has` : "Your tutor has"} been told you are here. ` +
              `When they let you in, this page moves on by itself to a quick camera and microphone check.`
            : "Letting your tutor know you are here…"}
          {!closed && minutes >= 1 && ` Waiting ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`}
        </p>

        {error && (
          <p
            className="mt-4 rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)]"
            style={{
              borderColor: "var(--ac-warn)",
              background: "var(--ac-warn-50)",
              color: "var(--ac-warn)",
            }}
          >
            {error} Message them below and they will let you in.
          </p>
        )}

        {/**
         * After five minutes, stop implying this is normal.
         *
         * The tutor is late, or is not coming. §S2 names this exact state and
         * asks for two ways out rather than a reassurance that keeps getting
         * more obviously false the longer it stays on screen.
         */}
        {tooLong && (
          <div
            className="mt-4 rounded-[var(--ac-radius-sm)] border px-3 py-2.5"
            style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)" }}
          >
            <p className="font-semibold" style={{ color: "var(--ac-warn)" }}>
              Your tutor has not opened the classroom yet.
            </p>
            <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              You have waited {minutes} minutes. This is not your connection — you are at the door and it
              has not been answered. Tell us and we will chase it.
            </p>
            {reportNote && (
              <p className="mt-2 text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                {reportNote}
              </p>
            )}
          </div>
        )}

        <div className="mt-5 flex flex-wrap gap-3">
          {tooLong && reportSessionId && (
            <button
              type="button"
              onClick={tellIbgram}
              disabled={reporting || reported}
              className="rounded-[var(--ac-radius-sm)] border px-4 py-2.5 font-semibold disabled:opacity-60"
              style={{
                borderColor: "var(--ac-navy-500)",
                background: "var(--ac-navy-500)",
                color: "var(--ac-ink-on-fill)",
              }}
            >
              {reported ? "IBGram has been told" : reporting ? "Telling IBGram…" : "Tell IBGram"}
            </button>
          )}
          <Link
            href="/student/messages/"
            className="rounded-[var(--ac-radius-sm)] border px-4 py-2.5 font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
          >
            Message my tutor
          </Link>
          <Link
            href="/student/schedule/"
            className="rounded-[var(--ac-radius-sm)] border px-4 py-2.5 font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
          >
            Back to my classes
          </Link>
        </div>
      </div>
    </main>
  );
}
