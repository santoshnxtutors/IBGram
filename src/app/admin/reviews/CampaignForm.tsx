"use client";

import { useState, useTransition } from "react";

import { runReviewCampaignAction } from "../_lib/review-actions";

/**
 * Start a review-request campaign. Props-free and RPC-only, like
 * `ReviewControls`: it imports the `"use server"` action and nothing that
 * carries `server-only`.
 */

const BOX: React.CSSProperties = {
  width: "100%",
  padding: "8px 10px",
  fontSize: "var(--ac-text-sm)",
  border: "1px solid var(--ac-line)",
  borderRadius: "6px",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
};

const LABEL: React.CSSProperties = { display: "block", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" };

export function CampaignForm() {
  const [campaign, setCampaign] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const ready = campaign.trim().length >= 3 && from !== "" && to !== "" && reason.trim().length >= 8;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const form = new FormData();
    form.set("campaign", campaign.trim());
    form.set("from", from);
    form.set("to", to);
    form.set("reason", reason.trim());
    start(async () => {
      const outcome = await runReviewCampaignAction(form);
      setResult(outcome.ok ? { ok: true, text: outcome.message } : { ok: false, text: outcome.error });
    });
  }

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "grid", gap: "10px", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
        <label style={LABEL}>
          Campaign name
          <input
            value={campaign}
            onChange={(event) => setCampaign(event.target.value.toLowerCase())}
            placeholder="dec-2026-dp-cohort"
            maxLength={60}
            required
            style={{ ...BOX, marginTop: "4px" }}
          />
        </label>
        <label style={LABEL}>
          Classes completed from (India date)
          <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} required style={{ ...BOX, marginTop: "4px" }} />
        </label>
        <label style={LABEL}>
          To (inclusive)
          <input type="date" value={to} onChange={(event) => setTo(event.target.value)} required style={{ ...BOX, marginTop: "4px" }} />
        </label>
      </div>
      <label style={LABEL}>
        Reason (at least 8 characters, kept on the audit row)
        <input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="End of term: ask the DP cohort"
          required
          style={{ ...BOX, marginTop: "4px" }}
        />
      </label>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
        <button
          type="submit"
          disabled={pending || !ready}
          style={{
            padding: "7px 12px",
            fontSize: "var(--ac-text-xs)",
            fontWeight: 600,
            border: "1px solid var(--ac-line)",
            borderRadius: "6px",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
            cursor: pending || !ready ? "not-allowed" : "pointer",
          }}
        >
          {pending ? "Queuing…" : "Queue invitations"}
        </button>
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Each family is asked once, about their latest class, and never if they opted out, already reviewed the
          tutor or were asked in the last 90 days.
        </span>
      </div>
      {result && (
        <p
          role="status"
          style={{ margin: 0, fontSize: "var(--ac-text-xs)", color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)" }}
        >
          {result.text}
        </p>
      )}
    </form>
  );
}
