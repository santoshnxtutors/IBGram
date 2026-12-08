"use client";

import { useState } from "react";

import { revealPayeeAction, type PayeeRevealResult, type PayeeView } from "../_lib/payout-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";

type Revealed = Extract<PayeeRevealResult, { ok: true }>;

const TERM: React.CSSProperties = { fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" };
const VALUE: React.CSSProperties = { fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)", overflowWrap: "anywhere" };

/**
 * Where this statement is paid: masked as the server rendered it, with the
 * full account number, IFSC and UPI id behind a reasoned, logged reveal.
 *
 * The revealed values live in this component's state only, so leaving the
 * statement masks them again rather than leaving them in a client cache.
 */
export function PayeeDetails({ payoutId, payee }: { payoutId: string; payee: PayeeView }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);
    const data = new FormData();
    data.set("id", payoutId);
    data.set("reason", reason);

    let result: PayeeRevealResult;
    try {
      result = await revealPayeeAction(data);
    } catch {
      setBusy(false);
      setError("The reveal did not reach the server. Nothing was shown.");
      return;
    }
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setRevealed(result);
    setOpen(false);
  }

  const rows: Array<[string, string]> = revealed
    ? [
        ["Account holder", revealed.accountName ?? "—"],
        ["Account number", revealed.accountNumber ?? "—"],
        ["IFSC", revealed.ifsc ?? "—"],
        ["Bank", revealed.bankName ?? "—"],
        ["UPI id", revealed.upiId ?? "—"],
      ]
    : [
        ["Paid by", payee.method],
        ["Bank account", payee.bank ?? "None on file"],
        ["UPI id", payee.upi ?? "None on file"],
        ["Minimum", payee.minimum ?? "None: pay whatever is owed"],
      ];

  return (
    <div className="mt-3" style={{ borderTop: "1px solid var(--ac-line)", paddingTop: "12px" }}>
      <dl className="grid gap-x-6 gap-y-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        {rows.map(([term, value]) => (
          <div key={term} className="min-w-0">
            <dt style={TERM}>{term}</dt>
            <dd className="ac-num" style={VALUE}>
              {value}
            </dd>
          </div>
        ))}
      </dl>

      {payee.blockers.length > 0 && (
        <ul className="mt-2" style={{ color: "var(--ac-danger)", fontSize: "var(--ac-text-sm)" }}>
          {payee.blockers.map((blocker) => (
            <li key={blocker}>{blocker}</li>
          ))}
        </ul>
      )}

      <div className="mt-2 flex flex-wrap items-baseline gap-2">
        {revealed ? (
          <>
            <button
              type="button"
              onClick={() => setRevealed(null)}
              className="underline"
              style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
            >
              Hide account details
            </button>
            <span style={TERM}>({revealed.remaining} reveals left today)</span>
          </>
        ) : (
          payee.revealable && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setOpen(true);
              }}
              className="underline"
              style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
            >
              Reveal account details to pay
            </button>
          )
        )}
        {error && !open && (
          <span role="alert" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
            {error}
          </span>
        )}
      </div>

      <ReasonDialog
        open={open}
        title="Reveal the tutor's account details"
        detail="Shows the full account number, IFSC and UPI id. Recorded against your name with your reason and counted against your daily reveal cap."
        confirmLabel="Reveal"
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}
