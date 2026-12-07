"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { approvePayoutAction, type PayoutActionResult } from "../_lib/payout-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";
import { decideRefundAction, type ApprovalResult } from "./actions";

/**
 * The act in the approvals queue.
 *
 * Every button here opens `ReasonDialog` — there is deliberately no path from
 * a single click to a money decision, because that is the failure the whole
 * phase exists to prevent. The dialog holds the same 8-character floor the
 * server does, so somebody typing "ok" is told why it is refused rather than
 * meeting a 422 they cannot interpret.
 */

const BUTTON: React.CSSProperties = {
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

type Choice = "approve" | "decline";

export function ApprovalActions({
  kind,
  id,
  who,
  amount,
}: {
  kind: "refund" | "payout";
  id: string;
  who: string;
  /** Formatted on the server; the browser never does money arithmetic. */
  amount: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function confirm(reason: string) {
    if (!open) return;
    setBusy(true);
    setError(null);

    const data = new FormData();
    data.set("id", id);
    data.set("reason", reason);

    let result: ApprovalResult | PayoutActionResult;
    try {
      if (kind === "refund") {
        data.set("decision", open === "approve" ? "approved" : "declined");
        result = await decideRefundAction(data);
      } else {
        result = await approvePayoutAction(data);
      }
    } catch {
      // The actions do not throw, so this is the request itself failing — a
      // deploy mid-click, or the browser offline. Nothing was written.
      setBusy(false);
      setError("The decision did not reach the server. Nothing was changed. Try again.");
      return;
    }

    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }

    setOpen(null);
    setDone(result.message);
    router.refresh();
  }

  if (done) {
    return (
      <span role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ok)", fontWeight: 600 }}>
        {done}
      </span>
    );
  }

  const approveTitle =
    kind === "refund" ? `Approve ${who}'s refund of ${amount}` : `Approve ${who}'s payout of ${amount}`;

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
      <button type="button" style={{ ...BUTTON, color: "var(--ac-navy-500)" }} onClick={() => setOpen("approve")}>
        Approve…
      </button>
      {kind === "refund" && (
        <button type="button" style={{ ...BUTTON, color: "var(--ac-danger)" }} onClick={() => setOpen("decline")}>
          Decline…
        </button>
      )}

      <ReasonDialog
        open={open !== null}
        title={open === "decline" ? `Decline ${who}'s refund of ${amount}` : approveTitle}
        detail={
          open === "decline"
            ? "The requester is shown exactly what you write, so say what would change your mind. A declined refund cannot be decided again."
            : kind === "refund"
              ? "Clears the refund for the gateway. No money moves yet and no ledger entry is written until the gateway confirms it."
              : "Clears the statement for payment. It is re-checked against the payments behind it first and refused if it no longer adds up."
        }
        confirmLabel={open === "decline" ? "Decline" : "Approve"}
        tone={open === "decline" ? "danger" : "normal"}
        busy={busy}
        error={error}
        onCancel={() => {
          if (busy) return;
          setOpen(null);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}
