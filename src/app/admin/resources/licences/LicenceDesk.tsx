"use client";

import { useState, useTransition } from "react";

import { reviewOrgAction, setLicenceStatusAction } from "./actions";

/**
 * The buttons on the Licences desk. Each asks for its reason in a prompt, so
 * a rejection always carries the note the applicant will read, and a pause
 * always carries the reason the audit log keeps.
 */

const btn = "inline-flex h-8 items-center rounded-[var(--ac-radius-sm)] px-3 text-[0.8rem] font-semibold disabled:opacity-50";

export function OrgButtons({ id, ready, status }: { id: string; ready: boolean; status: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function act(decision: "approve" | "reject" | "suspend") {
    let note = "";
    if (decision !== "approve") {
      const ask = decision === "reject" ? "Why is it rejected? The applicant reads this." : "Why suspend this organisation? (kept in the audit log)";
      note = window.prompt(ask)?.trim() ?? "";
      if (!note) return;
    } else if (!window.confirm("Approve this organisation for School and Tutor plans?")) return;
    setError(null);
    start(async () => {
      const result = await reviewOrgAction({ id, decision, note });
      if (!result.ok) setError(result.error);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {status !== "approved" && (
        <button type="button" disabled={pending || !ready} onClick={() => act("approve")} className={btn} style={{ background: "var(--ac-ok)", color: "#fff" }} title={ready ? undefined : "Needs a confirmed email and a document"}>
          Approve
        </button>
      )}
      {status !== "rejected" && status !== "approved" && (
        <button type="button" disabled={pending} onClick={() => act("reject")} className={btn} style={{ border: "1px solid var(--ac-line)" }}>
          Reject
        </button>
      )}
      {status !== "suspended" && (
        <button type="button" disabled={pending} onClick={() => act("suspend")} className={btn} style={{ color: "var(--ac-danger, #a32020)" }}>
          Suspend
        </button>
      )}
      {error && <span className="text-xs font-semibold" style={{ color: "var(--ac-danger, #a32020)" }}>{error}</span>}
    </div>
  );
}

export function LicenceButton({ id, suspended }: { id: string; suspended: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          const reason = window.prompt(suspended ? "Why restore it? (audit log)" : "Why pause it? Every learner loses access until it is restored. (audit log)")?.trim();
          if (!reason) return;
          setError(null);
          start(async () => {
            const result = await setLicenceStatusAction({ id, suspend: !suspended, reason });
            if (!result.ok) setError(result.error);
          });
        }}
        className={btn}
        style={suspended ? { border: "1px solid var(--ac-line)" } : { color: "var(--ac-danger, #a32020)" }}
      >
        {suspended ? "Restore" : "Pause"}
      </button>
      {error && <span className="text-xs font-semibold" style={{ color: "var(--ac-danger, #a32020)" }}>{error}</span>}
    </span>
  );
}
