"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  approvePayoutAction,
  markPayoutPaidAction,
  runPayoutsAction,
  type PayoutActionResult,
} from "../_lib/payout-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * The two controls on the payouts page that write.
 *
 * Neither can fire from a single click. Approval and mark-paid both open
 * `ReasonDialog`, which holds the same 8-character floor the server does, and
 * mark-paid additionally refuses to open the dialog without the bank
 * reference — because a payout recorded as paid with no reference cannot be
 * reconciled against a bank statement, which is the only way anybody ever
 * finds out it did not actually go.
 *
 * Everything shown here arrives display-ready from the server: the net is
 * already formatted, because formatting it in the browser would mean shipping
 * an amount as a float.
 */

const FIELD: React.CSSProperties = {
  height: "32px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  padding: "0 8px",
  fontSize: "var(--ac-text-xs)",
  width: "100%",
};

const BUTTON: React.CSSProperties = {
  height: "32px",
  padding: "0 10px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-navy-500)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

function Notice({ result }: { result: PayoutActionResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      style={{
        marginTop: "8px",
        fontSize: "var(--ac-text-xs)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </p>
  );
}

export function PayoutRunForm({ defaultStart, defaultEnd }: { defaultStart: string; defaultEnd: string }) {
  const router = useRouter();
  const [result, setResult] = useState<PayoutActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <section
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "16px",
      }}
    >
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        Drafts one statement per tutor with paid earnings in the period. The end date is{" "}
        <strong>exclusive</strong>, so 1 Nov → 1 Dec is the whole of November and two consecutive periods cannot
        both claim a session. Running it again refreshes the drafts; statements already approved or paid are left
        alone.
      </p>
      <form
        action={(formData) => {
          startTransition(async () => {
            setResult(await runPayoutsAction(formData));
            router.refresh();
          });
        }}
        style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end", marginTop: "12px" }}
      >
        <label style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
          From
          <input type="date" name="periodStart" defaultValue={defaultStart} required style={FIELD} />
        </label>
        <label style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
          Up to (exclusive)
          <input type="date" name="periodEnd" defaultValue={defaultEnd} required style={FIELD} />
        </label>
        <button
          type="submit"
          disabled={pending}
          style={{ ...BUTTON, background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)", border: "none" }}
        >
          {pending ? "Drafting…" : "Draft statements"}
        </button>
      </form>
      <Notice result={result} />
    </section>
  );
}

type Decision = "approve" | "pay";

export function PayoutRowActions({
  payoutId,
  status,
  who,
  net,
}: {
  payoutId: string;
  status: string;
  /** The tutor's name, so the dialog names the subject rather than an id. */
  who: string;
  /** Already formatted on the server. */
  net: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Decision | null>(null);
  const [reference, setReference] = useState("");
  // Empty: pay the way the tutor asked (their payout preference).
  const [method, setMethod] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PayoutActionResult | null>(null);

  async function confirm(reason: string) {
    if (!open) return;
    setBusy(true);
    setError(null);

    const data = new FormData();
    data.set("id", payoutId);
    data.set("reason", reason);
    if (open === "pay") {
      data.set("reference", reference);
      data.set("method", method);
    }

    let outcome: PayoutActionResult;
    try {
      outcome = open === "approve" ? await approvePayoutAction(data) : await markPayoutPaidAction(data);
    } catch {
      // The actions do not throw, so reaching here means the request itself
      // failed — a deploy mid-click or the browser going offline. Nothing was
      // written, and saying so is better than leaving it ambiguous.
      setBusy(false);
      setError("The decision did not reach the server. Nothing was changed. Try again.");
      return;
    }

    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }

    setOpen(null);
    setResult(outcome);
    router.refresh();
  }

  if (status === "paid") {
    return (
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Settled</span>
    );
  }
  if (status !== "draft" && status !== "approved") {
    return <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>—</span>;
  }

  return (
    <div style={{ display: "grid", gap: "6px" }}>
      {status === "draft" ? (
        <button type="button" style={BUTTON} onClick={() => setOpen("approve")}>
          Approve…
        </button>
      ) : (
        <>
          <input
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="Bank reference"
            aria-label={`Bank reference for ${who}`}
            style={FIELD}
          />
          <select
            value={method}
            onChange={(event) => setMethod(event.target.value)}
            aria-label={`How ${who} was paid`}
            style={FIELD}
          >
            <option value="">As the tutor asked</option>
            <option value="bank">Bank transfer</option>
            <option value="upi">UPI</option>
            <option value="manual">Manual</option>
          </select>
          <button
            type="button"
            style={BUTTON}
            disabled={reference.trim().length < 4}
            onClick={() => setOpen("pay")}
          >
            Mark paid…
          </button>
        </>
      )}

      <Notice result={result} />

      <ReasonDialog
        open={open !== null}
        title={open === "pay" ? `Mark ${who}'s payout as paid` : `Approve ${who}'s payout`}
        detail={
          open === "pay"
            ? `Records that ${net} has left under reference ${reference.trim() || "—"} and settles the liability in the ledger, in one transaction. This cannot be undone from here.`
            : `Clears ${net} for payment. The statement is re-checked against the payments behind it first and refused if it no longer adds up.`
        }
        confirmLabel={open === "pay" ? "Mark paid" : "Approve"}
        tone={open === "pay" ? "danger" : "normal"}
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
