"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import { ReasonDialog } from "../_ui/ReasonDialog";
import { grantProAction, revokeProAction } from "./actions";

/**
 * The act on the subscriptions desk.
 *
 * Every button here opens `ReasonDialog`. There is deliberately no path from a
 * single click to a changed plan, for the same reason there is none on
 * /admin/approvals: this moves a thing of value and the only record of WHY is
 * the sentence the dialog collects. The dialog holds the same 8-character floor
 * the server does, so somebody typing "ok" is told why rather than meeting a
 * refusal they cannot interpret.
 *
 * The end date is captured BESIDE the button rather than inside the dialog —
 * `ReasonDialog` is shared with eleven other surfaces and widening it to carry
 * arbitrary fields would make every one of them pay for this screen.
 */

/** Structurally identical to what `actions.ts` returns; see the note there. */
type Result = { ok: true; message: string } | { ok: false; error: string };

export type TutorOption = { id: string; name: string };

const CONTROL: React.CSSProperties = {
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
  padding: "8px 10px",
  minHeight: "40px",
};

/** Matches every other row action in the console. */
const ROW_BUTTON: React.CSSProperties = {
  height: "30px",
  padding: "0 10px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const LABEL: React.CSSProperties = {
  display: "block",
  marginBottom: "4px",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  color: "var(--ac-ink-2)",
};

/**
 * Submit a plan change, collect the outcome.
 *
 * Shared by the panel and the row actions because both need the identical
 * four-state dance — busy, refused, failed-to-reach-the-server, done — and the
 * third state is the one a second copy would forget: an action that never
 * arrived changed nothing, and telling somebody "it failed" without telling
 * them nothing happened is how a grant gets issued twice.
 */
function usePlanChange() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function submit(
    action: (form: FormData) => Promise<Result>,
    fields: Record<string, string>,
  ): Promise<boolean> {
    setBusy(true);
    setError(null);

    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);

    let result: Result;
    try {
      result = await action(data);
    } catch {
      // The actions do not throw, so this is the request itself failing — a
      // deploy mid-click, or the browser offline. Nothing was written.
      setBusy(false);
      setError("The change did not reach the server. Nothing was changed. Try again.");
      return false;
    }

    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    setDone(result.message);
    router.refresh();
    return true;
  }

  return { busy, error, setError, done, submit };
}

/**
 * Grant Pro to any tutor, including one with no subscription row at all.
 *
 * The ledger below lists only tutors who already have a row, so without this
 * the desk could extend and revoke but never start anything — which is the one
 * thing it exists for.
 */
export function GrantPanel({ tutors }: { tutors: TutorOption[] }) {
  const [tutorId, setTutorId] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [open, setOpen] = useState(false);
  const { busy, error, setError, done, submit } = usePlanChange();

  const chosen = tutors.find((tutor) => tutor.id === tutorId);

  return (
    <div style={{ display: "grid", gap: "12px" }}>
      <div
        style={{
          display: "grid",
          gap: "12px",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
          alignItems: "end",
        }}
      >
        {/* A div, not a <label>: the picker's menu renders inside its wrapper,
            and a click on the menu's padding would reach the label and toggle
            the picker shut. */}
        <div>
          <span style={LABEL}>Tutor</span>
          <SearchSelect
            label="Tutor"
            value={tutorId}
            onChange={(next) => {
              setTutorId(next);
              setError(null);
            }}
            options={tutors.map((tutor) => ({ value: tutor.id, label: tutor.name }))}
            placeholder="Choose a tutor…"
            searchPlaceholder={`Search ${tutors.length} tutors by name`}
            className=""
            style={{ ...CONTROL, width: "100%" }}
            menuClassName={AC_MENU}
          />
        </div>

        <label>
          <span style={LABEL}>Ends on — blank means it never expires</span>
          {/* Native date input: it brings its own calendar, its own keyboard on
              a phone and its own locale, none of which a picker library would
              get more right. */}
          <input
            type="date"
            value={endsOn}
            onChange={(event) => setEndsOn(event.target.value)}
            style={{ ...CONTROL, width: "100%" }}
          />
        </label>

        <button
          type="button"
          disabled={!tutorId}
          onClick={() => setOpen(true)}
          style={{
            ...CONTROL,
            fontWeight: 700,
            cursor: tutorId ? "pointer" : "not-allowed",
            opacity: tutorId ? 1 : 0.5,
            background: "var(--ac-navy-500)",
            borderColor: "var(--ac-navy-500)",
            color: "#ffffff",
          }}
        >
          Grant or extend Pro…
        </button>
      </div>

      {done && (
        <p role="status" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)", fontWeight: 600 }}>
          {done}
        </p>
      )}
      {error && !open && (
        <p role="alert" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-danger)", fontWeight: 600 }}>
          {error}
        </p>
      )}

      <ReasonDialog
        open={open}
        title={`Give ${chosen?.name ?? "this tutor"} Teacher Pro`}
        detail={
          (endsOn
            ? `Their plan will run until ${endsOn}. `
            : "Their plan will have no end date, so it runs until somebody revokes it. ") +
          "Nothing is charged and nothing is refunded. Write why they are getting it — a comped plan with no stated reason is indistinguishable from a billing bug."
        }
        confirmLabel="Grant Pro"
        tone="normal"
        busy={busy}
        error={error}
        onCancel={() => {
          if (busy) return;
          setOpen(false);
          setError(null);
        }}
        onConfirm={async (reason) => {
          const ok = await submit(grantProAction, { tutorId, reason, endsOn });
          if (ok) {
            setOpen(false);
            setEndsOn("");
          }
        }}
      />
    </div>
  );
}

/**
 * Extend or revoke the plan on one row.
 *
 * Revoke is only offered where there is something to take away; a button that
 * can only answer "there is nothing to revoke" is a button that teaches an
 * operator to distrust the screen.
 */
export function PlanActions({
  tutorId,
  tutorName,
  live,
  paidTerm,
}: {
  tutorId: string;
  tutorName: string;
  /** False once the plan has lapsed or been revoked — nothing left to remove. */
  live: boolean;
  /** A live paid term: the end date is required, and `source` stays "paid". */
  paidTerm: boolean;
}) {
  const [open, setOpen] = useState<"extend" | "revoke" | null>(null);
  const [endsOn, setEndsOn] = useState("");
  const { busy, error, setError, done, submit } = usePlanChange();

  if (done) {
    return (
      <span role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)", fontWeight: 600 }}>
        {done}
      </span>
    );
  }

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
      <input
        type="date"
        value={endsOn}
        onChange={(event) => setEndsOn(event.target.value)}
        aria-label={`New end date for ${tutorName}`}
        style={{ ...ROW_BUTTON, padding: "0 6px", fontWeight: 400, cursor: "text" }}
      />

      <button
        type="button"
        onClick={() => setOpen("extend")}
        style={{ ...ROW_BUTTON, color: "var(--ac-navy-500)" }}
      >
        Extend…
      </button>

      {live && (
        <button
          type="button"
          onClick={() => setOpen("revoke")}
          style={{ ...ROW_BUTTON, color: "var(--ac-danger)" }}
        >
          Revoke…
        </button>
      )}

      <ReasonDialog
        open={open !== null}
        title={
          open === "revoke"
            ? `Put ${tutorName} back on the free plan`
            : `Extend ${tutorName}'s plan${endsOn ? ` to ${endsOn}` : ""}`
        }
        detail={
          open === "revoke"
            ? "Takes past papers, breakout rooms and the IA/EE workspace away immediately. It refunds nothing, and it does not cancel anything at the payment gateway. Everything they use to earn — attendance, notes, reports, earnings, messages and the Studio — is free and stays."
            : paidTerm
              ? "This tutor pays us, so the end date is required and their plan stays marked as paid. A blank date would wipe the date they paid up to."
              : "Leave the date blank to make the plan open-ended. A date earlier than the one they already have is refused rather than applied — shortening a plan quietly is the one mistake here nobody notices."
        }
        confirmLabel={open === "revoke" ? "Revoke Pro" : "Extend"}
        tone={open === "revoke" ? "danger" : "normal"}
        busy={busy}
        error={error}
        onCancel={() => {
          if (busy) return;
          setOpen(null);
          setError(null);
        }}
        onConfirm={async (reason) => {
          const ok =
            open === "revoke"
              ? await submit(revokeProAction, { tutorId, reason })
              : await submit(grantProAction, { tutorId, reason, endsOn });
          if (ok) setOpen(null);
        }}
      />
    </div>
  );
}
