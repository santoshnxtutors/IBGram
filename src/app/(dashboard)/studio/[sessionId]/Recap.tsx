"use client";

import { useCallback, useEffect, useState } from "react";

import { reloadIfDeployed } from "@/lib/studio/poll";

import { loadRecapAction, saveRecapAction } from "./note-actions";

/**
 * The recap, assembled and then edited.
 *
 * §5.7.9 of `adminplan.md`: *"Auto recap is assembled, not generated"* — the
 * lesson note's topics, the board pages, the homework, the pinned doubts and
 * the attendance, in a fixed template. **There is no language model in this
 * path and there must not be one.** Every line comes from a row that exists,
 * which is why the recap cannot describe a lesson that did not happen, and why
 * an empty section says "No homework was set" instead of reaching for filler.
 *
 * It is a textarea rather than a preview because the template is a starting
 * point: the tutor knows the one sentence about the lesson that no row holds,
 * and a recap nobody can edit is a recap nobody sends.
 *
 * Reassembling discards edits, so it asks first. The private note is not in
 * here and was never loaded — `loadRecapAction` does not select the column.
 */

type Props = {
  roomId: string;
  sessionId: string;
  role: string;
};

export function Recap({ roomId, sessionId, role }: Props) {
  const [body, setBody] = useState("");
  const [original, setOriginal] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  /**
   * Assembles, and RETURNS. The caller decides whether it still matters.
   *
   * A call that never arrived is answered like one the server refused, so the
   * panel says so instead of waiting on it for ever.
   */
  const assemble = useCallback(
    () =>
      loadRecapAction({ roomId }).catch((failure: unknown) => {
        reloadIfDeployed(failure);
        return { ok: false as const };
      }),
    [roomId],
  );

  /**
   * Put an assembled recap on screen.
   *
   * Split out because BOTH the mount effect and the "Rebuild from the lesson"
   * button need it. When `assemble` was changed to return its result rather
   * than write state — to satisfy `set-state-in-effect` — the button kept
   * calling `void assemble()` and silently threw the answer away. It fetched,
   * it succeeded, and nothing on screen moved: a dead control that looked
   * alive, which is worse than one that is visibly disabled.
   */
  const apply = useCallback((result: Awaited<ReturnType<typeof assemble>>) => {
    if (result.ok) {
      setBody(result.body);
      setOriginal(result.body);
    } else {
      // The action returns a bare `{ ok: false }` — it deliberately carries no
      // reason, because the refusals it can give (not a participant, not the
      // tutor, tables unmigrated) are all things a tutor can do nothing about
      // mid-lesson. One honest sentence beats a leaked internal cause.
      setError(
        "The recap could not be put together. Press Rebuild from the lesson to try again. Your notes and attendance are unaffected.",
      );
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    let live = true;
    void assemble().then((result) => {
      if (live) apply(result);
    });
    return () => {
      live = false;
    };
  }, [assemble, apply]);

  const save = useCallback(async () => {
    setSaving(true);
    setError("");
    setStatus("");
    const result = await saveRecapAction({ roomId, body }).catch((failure: unknown) => {
      reloadIfDeployed(failure);
      return { ok: false as const, error: "The recap was not kept. Check your connection and press Keep this recap again." };
    });
    setSaving(false);
    if (result.ok) setStatus(result.message);
    else setError(result.error);
  }, [roomId, body]);

  if (role !== "tutor") return null;

  const edited = loaded && body !== original;

  return (
    <section
      className="flex w-full flex-col gap-3 rounded-[var(--ac-radius)] border p-3"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-labelledby="recap-heading"
    >
      <h2
        id="recap-heading"
        className="text-[length:var(--ac-text-base)] font-semibold"
        style={{ color: "var(--ac-ink)" }}
      >
        The recap
      </h2>
      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
        Put together from this class&rsquo;s note, board pages, homework, pinned
        questions and attendance. Nothing here was written by a machine — edit
        it before the family reads it.
      </p>

      <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        <span className="sr-only">Recap for the family</span>
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value.slice(0, 20_000))}
          rows={14}
          aria-label="Recap for the family"
          placeholder={loaded ? "" : "Putting the recap together…"}
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-2 text-[length:var(--ac-text-sm)]"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
          }}
        />
      </label>

      <div className="flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !body.trim()}
          className="w-full rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40 sm:flex-1"
          style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
        >
          {saving ? "Keeping…" : "Keep this recap"}
        </button>
        <button
          type="button"
          onClick={() => {
            // Reassembling throws away typing, so it asks. A tutor who has
            // written three sentences into this box must not lose them to a
            // mis-tap on a phone.
            if (edited && !window.confirm("Rebuild the recap and lose your edits?")) return;
            setError("");
            setStatus("");
            void assemble().then(apply);
          }}
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold sm:flex-1"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
            minHeight: 44,
          }}
        >
          Rebuild from the lesson
        </button>
      </div>

      {error ? (
        <p role="alert" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {status}
        </p>
      ) : null}

      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        Sharing with the family happens from the lesson note, so there is one
        record of what was sent. Class {sessionId.slice(-6)}.
      </p>
    </section>
  );
}
