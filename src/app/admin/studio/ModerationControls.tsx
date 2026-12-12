"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import {
  MODERATION_SHAPE,
  type ModerationAction,
  type ModerationShape,
} from "@/lib/studio/admin-moderation";

import { JOIN_SHAPE } from "./join-shape";
import { joinStudioRoomAction, moderateStudioAction } from "./moderation-actions";

/**
 * Reaching into a live lesson, from the console.
 *
 * adminplan.md Phase 11. Four actions, one capability (`studio.moderate`,
 * which is absent from every level baseline on purpose), and a reason that
 * cannot be skipped.
 *
 * ## The shape of this control is the safety feature
 *
 * Three of these four cannot be undone by the people they happen to: a removed
 * student is out of a lesson their family paid for, an ended class cannot be
 * reopened, and an erased board is the only record of what was taught because
 * nothing is recorded. So the control is deliberately NOT four buttons.
 *
 * It is: pick the action, read what it does in plain words, type why, confirm.
 * Four steps for something that takes four seconds and lasts for ever. The
 * consequence sentence comes from `MODERATION_SHAPE` — the same constant the
 * server validates against — so what the operator reads above the box and what
 * the rule enforces cannot drift apart.
 *
 * The reason is validated server-side too (`checkModeration`), because a form
 * check is a suggestion that a direct call to the action declines.
 *
 * ## Why muting is the default selection
 *
 * It is the only reversible one, and it is the one an operator reaches for
 * most. The three that stick require a deliberate change of selection, which
 * is one more moment to think.
 *
 * ## Why joining visibly lives here too
 *
 * It needs the same capability for the same reason — it puts an adult's voice
 * into a lesson between a tutor and a child — so it gets the same reason box.
 * It has its own button rather than a place in the select because it acts on
 * nobody, and because the person looking for "join" on this wall will not
 * think to open "Moderate".
 */

const ORDER: ModerationAction[] = ["mute", "remove", "end", "erase"];

type PanelAction = ModerationAction | "join";

const LABEL: Record<PanelAction, string> = {
  join: "Join the class visibly",
  mute: "Mute somebody",
  remove: "Remove somebody",
  end: "End the class",
  erase: "Erase the board",
};

const SHAPE: Record<PanelAction, ModerationShape> = { ...MODERATION_SHAPE, join: JOIN_SHAPE };

const ENTRY: React.CSSProperties = {
  minHeight: 36,
  padding: "0 12px",
  border: "1px solid var(--ac-line-strong)",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
};

export function ModerationControls({
  roomId,
  people,
  roomLabel,
}: {
  roomId: string;
  /** The visible participants on this row. An observer is never listed. */
  people: Array<{ userId: string; role: string }>;
  /** Which class, for a screen reader — every row's buttons read the same otherwise. */
  roomLabel: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<PanelAction>("mute");
  const [target, setTarget] = useState(people[0]?.userId ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const shape = SHAPE[action];
  const joining = action === "join";
  const needsTarget = shape.target === "participant";
  const short = reason.trim().length < shape.minReasonLength;

  if (!open) {
    const openAs = (next: PanelAction) => {
      setAction(next);
      setOpen(true);
    };
    return (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
        <button
          type="button"
          onClick={() => openAs("join")}
          aria-label={`Join visibly: ${roomLabel}`}
          style={ENTRY}
        >
          Join visibly…
        </button>
        <button
          type="button"
          onClick={() => openAs("mute")}
          aria-label={`Moderate: ${roomLabel}`}
          style={ENTRY}
        >
          Moderate…
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        marginTop: 10,
        padding: 12,
        border: "1px solid var(--ac-line-strong)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface-2)",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {joining ? (
          <p style={{ margin: 0, fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink)" }}>
            {LABEL.join}
          </p>
        ) : (
          <label style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
            Action
            <select
              value={action}
              onChange={(event) => {
                setAction(event.target.value as ModerationAction);
                setError(null);
              }}
              style={{
                marginLeft: 6,
                minHeight: 36,
                padding: "0 8px",
                border: "1px solid var(--ac-line-strong)",
                borderRadius: "var(--ac-radius-sm)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink)",
              }}
            >
              {ORDER.map((value) => (
                <option key={value} value={value}>
                  {LABEL[value]}
                </option>
              ))}
            </select>
          </label>
        )}

        {needsTarget && (
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: "var(--ac-text-xs)",
              color: "var(--ac-ink-2)",
            }}
          >
            Who
            <SearchSelect
              label="Who"
              value={target}
              onChange={setTarget}
              className="w-full"
              style={{
                minHeight: 36,
                padding: "0 8px",
                border: "1px solid var(--ac-line-strong)",
                borderRadius: "var(--ac-radius-sm)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink)",
              }}
              menuClassName={AC_MENU}
              options={people.map((person) => ({
                value: person.userId,
                label: `${person.role} · ${person.userId.slice(0, 10)}…`,
              }))}
              placeholder={people.length === 0 ? "Nobody is in this room" : "Pick someone"}
              searchPlaceholder={`Search ${people.length} people in this room`}
            />
          </div>
        )}
      </div>

      {/* What it does, in the words the server validates against. */}
      <p
        style={{
          margin: "10px 0 0",
          fontSize: "var(--ac-text-xs)",
          lineHeight: 1.6,
          color: shape.recoverable ? "var(--ac-ink-2)" : "var(--ac-danger)",
          fontWeight: shape.recoverable ? 400 : 600,
        }}
      >
        {shape.recoverable ? "" : "This cannot be undone. "}
        {shape.consequence}
      </p>

      <label
        style={{
          display: "block",
          margin: "10px 0 0",
          fontSize: "var(--ac-text-xs)",
          color: "var(--ac-ink-2)",
        }}
      >
        {/* A join writes no room event of its own — the room's history shows
            the arrival, not the reason — so the label must not promise one. */}
        {joining
          ? "Why — recorded against your name in the audit trail"
          : "Why — recorded against your name, in the audit trail and in the room's own history"}
        <textarea
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setError(null);
          }}
          rows={2}
          placeholder="What happened, in one sentence."
          style={{
            display: "block",
            width: "100%",
            marginTop: 4,
            padding: 8,
            border: "1px solid var(--ac-line-strong)",
            borderRadius: "var(--ac-radius-sm)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
            fontFamily: "inherit",
            fontSize: "var(--ac-text-xs)",
            resize: "vertical",
          }}
        />
      </label>

      {error && (
        <p
          role="alert"
          style={{
            margin: "8px 0 0",
            padding: "6px 8px",
            border: "1px solid var(--ac-danger)",
            borderRadius: "var(--ac-radius-sm)",
            background: "var(--ac-danger-50)",
            color: "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {error}
        </p>
      )}

      {done && (
        <p
          role="status"
          style={{
            margin: "8px 0 0",
            fontSize: "var(--ac-text-xs)",
            color: "var(--ac-ok)",
            fontWeight: 600,
          }}
        >
          {done}
        </p>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button
          type="button"
          disabled={pending || short || (needsTarget && !target)}
          onClick={() =>
            start(async () => {
              setError(null);
              setDone(null);
              if (joining) {
                const joined = await joinStudioRoomAction({ roomId, reason });
                if (joined.ok) router.push(joined.href);
                else setError(joined.message);
                return;
              }
              const result = await moderateStudioAction({
                roomId,
                action,
                reason,
                targetUserId: needsTarget ? target : null,
              });
              if (result.ok) {
                setDone(`${LABEL[action]} — done, and recorded.`);
                setReason("");
                // Left OPEN rather than closed: during an incident an operator
                // usually does two things in a row, and a panel that collapses
                // after each one makes the second one slower.
              } else {
                setError(result.message);
              }
            })
          }
          style={{
            minHeight: 36,
            padding: "0 14px",
            border: "1px solid",
            borderColor: shape.recoverable ? "var(--ac-navy-500)" : "var(--ac-danger)",
            borderRadius: "var(--ac-radius-sm)",
            background: shape.recoverable ? "var(--ac-navy-500)" : "var(--ac-danger)",
            color: "#fff",
            fontSize: "var(--ac-text-xs)",
            fontWeight: 700,
            opacity: pending || short || (needsTarget && !target) ? 0.5 : 1,
          }}
        >
          {pending ? "Working…" : short ? `Say why first` : `Yes — ${LABEL[action].toLowerCase()}`}
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setReason("");
            setError(null);
            setDone(null);
          }}
          style={{
            minHeight: 36,
            padding: "0 14px",
            border: "1px solid var(--ac-line-strong)",
            borderRadius: "var(--ac-radius-sm)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
            fontSize: "var(--ac-text-xs)",
            fontWeight: 600,
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
