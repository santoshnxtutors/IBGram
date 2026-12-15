"use client";

import { useCallback, useEffect, useState } from "react";

import { ATTENDANCE_LABELS, type AttendanceStatus } from "@/lib/sessions/attendance";
import { reloadIfDeployed } from "@/lib/studio/poll";

import { confirmAttendanceAction, loadAttendanceProposalAction } from "./note-actions";

/**
 * Attendance, proposed by the room and confirmed by a person.
 *
 * teacherplan §T6, and `adminplan.md` Phase 11 states the rule it follows:
 * **presence proposes, a human disposes, because attendance moves money.**
 * `markAttendanceAction` writes the family's package balance, the tutor's
 * earnings row and a notification in one transaction, so nothing in this file
 * writes a mark without a tap.
 *
 * ## The evidence is the feature
 *
 * A pre-filled form with no evidence is just a default nobody reads, and this
 * one would be a default that moves money. So each person's row carries what
 * the room actually saw — joined at, left at, minutes present, how many times
 * the line dropped — and `attendance.ts`'s own sentences underneath. The tutor
 * is confirming a fact, not accepting a guess.
 *
 * Where the room cannot honestly propose a mark (a timeline too fragmented to
 * read, or a partial attendance that has no equivalent among the four marks
 * the ledger understands) nothing is pre-selected. A blank is honest; a
 * confident wrong mark is not.
 *
 * ## Four reconnects are one attendance
 *
 * `StudioParticipant.rejoinCount` is a count on one row, so a flaky line
 * produces one proposal with `rejoins: 4` and never four proposals. The
 * confirm is idempotent for the same reason the dashboard's is: `attendanceChange`
 * replays the existing marks and writes only the delta, so a second tap on a
 * slow connection costs the family nothing.
 *
 * ## `connectionGrade` is not here
 *
 * Deliberately. It is recorded elsewhere so "the class was unwatchable" has
 * evidence attached, and it measures a tutor's ISP rather than their teaching.
 * Nothing on this screen reads it, shows it or scores it.
 */

type Props = {
  roomId: string;
  sessionId: string;
  role: string;
};

type Row = {
  userId: string;
  name: string;
  role: string;
  proposed: string;
  prefill: AttendanceStatus | null;
  joinedAt: string | null;
  leftAt: string | null;
  presentMinutes: number;
  coveragePercent: number;
  rejoins: number;
  reasons: string[];
  marked: AttendanceStatus | null;
};

const MARKS: readonly AttendanceStatus[] = ["present", "late", "absent", "excused"];

function clock(iso: string | null): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  return at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function AttendanceConfirm({ roomId, sessionId, role }: Props) {
  const [rows, setRows] = useState<Row[] | null>(null);
  /** The last read did not arrive or was refused. Not the same as nobody to mark. */
  const [unread, setUnread] = useState(false);
  const [tutorMark, setTutorMark] = useState<AttendanceStatus>("present");
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  /**
   * Fetches, and RETURNS. It sets no state.
   *
   * Splitting the read from the write is what lets the caller decide whether
   * the answer still matters — an effect can drop it when the panel has
   * closed, which a function that writes state directly can never do. It is
   * also what `set-state-in-effect` is pointing at: a fetch that writes state
   * is a fetch nobody can cancel.
   *
   * Null when the read did not arrive or was refused: an empty list would say
   * the class has nobody in it.
   */
  const load = useCallback(async (): Promise<Row[] | null> => {
    const result = await loadAttendanceProposalAction({ roomId }).catch((failure: unknown) => {
      reloadIfDeployed(failure);
      return { ok: false as const };
    });
    return result.ok ? result.rows : null;
  }, [roomId]);

  /** Put a fetched proposal on screen, or say that there is none to put. */
  const apply = useCallback((fetched: Row[] | null) => {
    setUnread(fetched === null);
    // What is already listed stays: it can still be marked, and read again.
    if (fetched === null) return;
    setRows(fetched);
    const mine = fetched.find((row) => row.role === "tutor");
    // The tutor pressing the button was there, so "present" stands unless the
    // room says otherwise or they change it. That is what keeps this one tap.
    setTutorMark(mine?.marked ?? mine?.prefill ?? "present");
  }, []);

  /**
   * A tutor who opens this panel and closes it before the proposal returns
   * would otherwise have `setRows` called on an unmounted component. The guard
   * is the real fix; the lint rule is what made the gap obvious.
   */
  useEffect(() => {
    let live = true;
    void load().then((fetched) => {
      if (live) apply(fetched);
    });
    return () => {
      live = false;
    };
  }, [load, apply]);

  const confirm = useCallback(
    async (studentStatus: AttendanceStatus, studentId: string) => {
      setBusy(studentId);
      setError("");
      setStatus("");
      const result = await confirmAttendanceAction({ roomId, studentStatus, tutorStatus: tutorMark }).catch(
        (failure: unknown) => {
          reloadIfDeployed(failure);
          // The mark is written before the answer is sent, so a call that fails
          // may have recorded it all the same. The same mark again changes nothing.
          return {
            ok: false as const,
            error: "That mark may not have been recorded. Press it again: pressing twice never counts twice.",
          };
        },
      );
      setBusy("");
      if (result.ok) {
        setStatus(result.message);
        apply(await load());
      } else {
        setError(result.error);
      }
    },
    [roomId, tutorMark, load, apply],
  );

  if (role !== "tutor") return null;

  const mine = rows?.find((row) => row.role === "tutor") ?? null;
  const students = rows?.filter((row) => row.role === "student") ?? [];

  return (
    <section
      className="flex w-full flex-col gap-3 rounded-[var(--ac-radius)] border p-3"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-labelledby="attendance-confirm-heading"
    >
      <h2
        id="attendance-confirm-heading"
        className="text-[length:var(--ac-text-base)] font-semibold"
        style={{ color: "var(--ac-ink)" }}
      >
        Mark attendance
      </h2>
      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
        The room filled this in from who joined and when. Check it and confirm —
        nothing is recorded until you do.
      </p>

      {unread ? (
        <>
          <p role="alert" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-danger)" }}>
            Who was in the room could not be loaded. Nothing is marked yet.
          </p>
          <button
            type="button"
            onClick={() => {
              setUnread(false);
              void load().then(apply);
            }}
            className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
            style={{
              minHeight: 44,
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
            }}
          >
            Try again
          </button>
        </>
      ) : rows === null ? (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Reading what the room saw…
        </p>
      ) : null}

      {mine ? (
        <div
          className="rounded-[var(--ac-radius-sm)] border p-2"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          <Evidence row={mine} />
          <label className="mt-2 flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            You were
            <select
              value={tutorMark}
              onChange={(event) => setTutorMark(event.target.value as AttendanceStatus)}
              className="w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
              style={{
                borderColor: "var(--ac-line-strong)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink)",
                minHeight: 44,
              }}
            >
              {MARKS.map((mark) => (
                <option key={mark} value={mark}>
                  {ATTENDANCE_LABELS[mark]}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {rows !== null && students.length === 0 ? (
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Nobody to mark for this class yet.
        </p>
      ) : null}

      {students.map((row) => (
        <div
          key={row.userId}
          className="rounded-[var(--ac-radius-sm)] border p-2"
          style={{ borderColor: "var(--ac-line)" }}
        >
          <Evidence row={row} />

          {/* One tap per student. Two columns at 360px, each target 44px. */}
          <div className="mt-2 grid grid-cols-2 gap-2">
            {MARKS.map((mark) => {
              const chosen = row.marked === mark;
              const suggested = row.marked === null && row.prefill === mark;
              return (
                <button
                  key={mark}
                  type="button"
                  disabled={busy === row.userId}
                  aria-pressed={chosen}
                  onClick={() => void confirm(mark, row.userId)}
                  className="rounded-[var(--ac-radius-sm)] border px-2 py-2 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
                  style={{
                    minHeight: 44,
                    borderColor: chosen || suggested ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                    background: chosen ? "var(--ac-navy-500)" : "var(--ac-surface)",
                    color: chosen ? "#fff" : "var(--ac-ink)",
                  }}
                >
                  {/* Colour never carries the meaning on its own — the word
                      says which one is recorded and which one is suggested. */}
                  {ATTENDANCE_LABELS[mark]}
                  {chosen ? " · recorded" : suggested ? " · suggested" : ""}
                </button>
              );
            })}
          </div>

          {row.marked === null && row.prefill === null ? (
            <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
              The room will not guess this one. Pick the mark yourself.
            </p>
          ) : null}
        </div>
      ))}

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
        Class {sessionId.slice(-6)}
      </p>
    </section>
  );
}

/**
 * What the room saw about one person.
 *
 * The four facts §T6 names, then the proposal's own sentences. Counts use
 * `ac-num` so a column of minutes lines up.
 */
function Evidence({ row }: { row: Row }) {
  return (
    <div>
      <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {row.name}
      </p>
      <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1 text-[length:var(--ac-text-xs)]">
        <Fact label="Joined" value={clock(row.joinedAt)} />
        <Fact label="Left" value={row.leftAt ? clock(row.leftAt) : "still in the room"} />
        <Fact label="In the room" value={`${row.presentMinutes} min (${row.coveragePercent}%)`} />
        <Fact
          label="Reconnections"
          value={row.rejoins === 0 ? "none" : `${row.rejoins} — still one attendance`}
        />
      </dl>
      {row.reasons.length > 0 ? (
        <ul className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          {row.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt style={{ color: "var(--ac-ink-3)" }}>{label}</dt>
      <dd className="ac-num" style={{ color: "var(--ac-ink)" }}>
        {value}
      </dd>
    </div>
  );
}
