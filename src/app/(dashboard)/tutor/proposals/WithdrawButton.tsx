"use client";

/**
 * Take a live proposal back.
 *
 * The only interactive thing on the proposals screen, so it is the only part
 * of it that is a client component — the list itself renders on the server.
 *
 * Withdrawn, not deleted: `proposal-state.ts` lets a tutor pitch the same
 * family again after a withdrawal precisely because nobody said no, and that
 * only holds if the withdrawal is a recorded state rather than a missing row.
 * The button says so, because "Withdraw" on its own reads as "give up".
 */

import { useState, useTransition } from "react";

import { tutorButton } from "@/components/tutor";

import type { T2Result } from "../_lib/t2-rules";
import { withdrawProposalAction } from "../_lib/t2-actions";

export function WithdrawButton({ proposalId }: { proposalId: string }) {
  const [result, setResult] = useState<T2Result | null>(null);
  const [pending, start] = useTransition();

  if (result?.ok) {
    return (
      <p role="status" className="text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
        {result.message}
      </p>
    );
  }

  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row-reverse sm:items-center sm:gap-3">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          const form = new FormData();
          form.set("proposalId", proposalId);
          start(async () => setResult(await withdrawProposalAction(form)));
        }}
        {...tutorButton("ghost", "w-full sm:w-auto")}
      >
        {pending ? "Withdrawing…" : "Withdraw"}
      </button>
      {result && !result.ok && (
        <span role="alert" className="text-[14px] font-medium" style={{ color: "var(--ac-danger)" }}>
          {result.error}
        </span>
      )}
    </div>
  );
}
