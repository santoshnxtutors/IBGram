"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import {
  approveRefundAction,
  declineRefundAction,
  settleRefundAction,
  type MoneyActionResult,
} from "../_lib/payment-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * The decisions on a refund: approve, decline, settle.
 *
 * Why this is a client island and not three forms:
 *
 *   1. **Approve and decline both open ReasonDialog.** Each is a money
 *      decision, each is refused server-side without a reason of at least 8
 *      characters, and neither may fire from a single click.
 *   2. **`mine` is passed in, and the button is simply absent.** The server
 *      refuses a requester approving their own refund — that is the control —
 *      but offering a button that always fails is a worse console than
 *      explaining why there is none.
 *   3. **Settle carries no reason.** The decision was already made and
 *      recorded; this is the mechanical retry of the gateway call, and asking
 *      for a second sentence teaches people to type "retry" until the reason
 *      field means nothing anywhere.
 */

const FIELD = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-xs)",
} as const;

function Quiet({
  children,
  onClick,
  disabled,
  tone,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: "danger";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="h-8 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
      style={{
        borderColor: "var(--ac-line-strong)",
        color: tone === "danger" ? "var(--ac-danger)" : "var(--ac-ink-2)",
        background: "var(--ac-surface)",
      }}
    >
      {children}
    </button>
  );
}

export function RefundRowActions({
  refundId,
  status,
  amountLabel,
  orderId,
  /** True when the signed-in person asked for this refund. */
  mine,
  mayApprove,
  /** False for an off-platform payment: the money has to be sent by hand. */
  hasGatewayPayment,
}: {
  refundId: string;
  status: string;
  amountLabel: string;
  orderId: string;
  mine: boolean;
  mayApprove: boolean;
  hasGatewayPayment: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MoneyActionResult | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [asking, setAsking] = useState<"approve" | "decline" | null>(null);
  const [reference, setReference] = useState("");

  async function act(work: () => Promise<MoneyActionResult>) {
    setBusy(true);
    const outcome = await work();
    setBusy(false);
    setResult(outcome);
    if (outcome.ok) router.refresh();
    return outcome;
  }

  async function confirmed(reason: string) {
    setDialogError(null);
    const outcome = await act(() =>
      asking === "approve" ? approveRefundAction({ refundId, reason }) : declineRefundAction({ refundId, reason }),
    );
    if (outcome.ok) setAsking(null);
    else setDialogError(outcome.error);
  }

  const decidable = status === "requested" && mayApprove;
  // `processing` too: a send that stopped part way, or one Razorpay sent that was not recorded.
  const settleable = (status === "approved" || status === "failed" || status === "processing") && mayApprove;

  return (
    <div className="flex flex-col gap-1.5">
      {decidable && !mine && (
        <Quiet
          disabled={busy}
          onClick={() => {
            setDialogError(null);
            setAsking("approve");
          }}
        >
          Approve
        </Quiet>
      )}

      {decidable && mine && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          You asked for this one, so somebody else approves it.
        </p>
      )}

      {decidable && (
        <Quiet
          tone="danger"
          disabled={busy}
          onClick={() => {
            setDialogError(null);
            setAsking("decline");
          }}
        >
          Decline
        </Quiet>
      )}

      {settleable && (
        <>
          {!hasGatewayPayment && (
            <input
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder="Bank reference"
              aria-label={`Bank reference for the refund on ${orderId}`}
              className="h-8 w-full rounded-[var(--ac-radius-sm)] border px-2"
              style={FIELD}
            />
          )}
          <Quiet disabled={busy} onClick={() => void act(() => settleRefundAction({ refundId, reference }))}>
            {status === "failed" || status === "processing" ? "Retry settlement" : "Settle"}
          </Quiet>
        </>
      )}

      {result && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] px-2 py-1 font-semibold"
          style={{
            background: result.ok ? "var(--ac-ok-50)" : "var(--ac-danger-50)",
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {result.ok ? result.message : result.error}
        </p>
      )}

      <ReasonDialog
        open={asking !== null}
        tone={asking === "decline" ? "danger" : "normal"}
        title={asking === "approve" ? `Approve ${amountLabel} back on ${orderId}` : `Decline the refund on ${orderId}`}
        detail={
          asking === "approve"
            ? "Approving sends the refund to Razorpay and writes its ledger entries. If the gateway cannot be reached the approval stands and the settlement can be retried — nothing is invented."
            : "The amount becomes available to refund again. Your reason is kept on the record."
        }
        confirmLabel={asking === "approve" ? "Approve refund" : "Decline refund"}
        busy={busy}
        error={dialogError}
        onCancel={() => setAsking(null)}
        onConfirm={confirmed}
      />
    </div>
  );
}
