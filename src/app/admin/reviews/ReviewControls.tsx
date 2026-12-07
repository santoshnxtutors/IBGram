"use client";

import { useState, useTransition } from "react";

import {
  approveReviewAction,
  rejectReviewAction,
  replyToReviewAction,
} from "../_lib/review-actions";

/**
 * The decision controls.
 *
 * `"use client"`, and it imports only from `../_lib/review-actions` — a
 * `"use server"` module, which is an RPC boundary and therefore safe. It must
 * never value-import from `../_lib/reviews` or `@/lib/db`: those carry
 * `import "server-only"`, and a value import of one from a client component
 * poisons the whole /admin compilation and returns HTTP 500 on **every** admin
 * page. That has happened on this project once already.
 *
 * The fraud evidence is passed in as plain props for the same reason. The rules
 * that produced it are pure and could be imported safely, but the loader that
 * ran them cannot be, and keeping the boundary at "props only" removes the
 * question entirely.
 */

const MIN_REASON = 8;

type Signal = { code: string; label: string; severity: string; detail: string };

export type ReviewCard = {
  id: string;
  tutorName: string;
  tutorSlug: string;
  authorName: string;
  authorEmail: string | null;
  rating: number;
  quote: string;
  status: string;
  createdAt: string;
  staffEntered: boolean;
  sessionId: string | null;
  replyBody: string | null;
  rejectionReason: string | null;
  riskScore: number;
  headline: string;
  signals: Signal[];
};

const BOX: React.CSSProperties = {
  width: "100%",
  padding: "8px 10px",
  fontSize: "var(--ac-text-sm)",
  border: "1px solid var(--ac-line)",
  borderRadius: "6px",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
};

const BUTTON: React.CSSProperties = {
  padding: "7px 12px",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  border: "1px solid var(--ac-line)",
  borderRadius: "6px",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  cursor: "pointer",
};

function severityColour(severity: string): string {
  if (severity === "high") return "var(--ac-danger)";
  if (severity === "medium") return "var(--ac-warn)";
  return "var(--ac-ink-3)";
}

export function ReviewDecision({ review }: { review: ReviewCard }) {
  const [reason, setReason] = useState("");
  const [reply, setReply] = useState(review.replyBody ?? "");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const reasonTooShort = reason.trim().length < MIN_REASON;

  function run(action: (form: FormData) => Promise<{ ok: boolean } & Record<string, unknown>>, extra?: Record<string, string>) {
    const form = new FormData();
    form.set("reviewId", review.id);
    form.set("reason", reason.trim());
    for (const [key, value] of Object.entries(extra ?? {})) form.set(key, value);
    start(async () => {
      const outcome = await action(form);
      setResult({
        ok: outcome.ok === true,
        text: String(("message" in outcome ? outcome.message : outcome.error) ?? ""),
      });
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* The evidence, before the buttons. An operator should read why this is
          flagged before deciding, not after. */}
      {review.signals.length > 0 && (
        <div
          style={{
            border: "1px solid var(--ac-line)",
            borderRadius: "6px",
            padding: "8px 10px",
            background: "var(--ac-warn-50, var(--ac-surface))",
          }}
        >
          <p style={{ margin: 0, fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink)" }}>
            {review.headline}
          </p>
          <ul style={{ margin: "6px 0 0", paddingLeft: "16px" }}>
            {review.signals.map((signal) => (
              <li
                key={signal.code}
                style={{ fontSize: "var(--ac-text-xs)", color: severityColour(signal.severity) }}
              >
                <strong>{signal.label}</strong> — {signal.detail}
              </li>
            ))}
          </ul>
          <p style={{ margin: "6px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {/* Said in words, because the number invites being treated as a verdict. */}
            These are prompts for a human, not decisions. Nothing here rejects a review on
            its own, and a flag can be wrong — a family with three children legitimately
            reviews three tutors.
          </p>
        </div>
      )}

      <label style={{ display: "block", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
        Reason (at least {MIN_REASON} characters — it is stored on the review and in the audit log)
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          style={{ ...BOX, marginTop: "4px", fontFamily: "inherit" }}
          placeholder="Why this decision?"
        />
      </label>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
        <button
          type="button"
          style={{ ...BUTTON, borderColor: "var(--ac-green-600)", color: "var(--ac-ok)" }}
          disabled={pending || reasonTooShort}
          onClick={() => run(approveReviewAction)}
        >
          Publish
        </button>
        <button
          type="button"
          style={{ ...BUTTON, borderColor: "var(--ac-danger)", color: "var(--ac-danger)" }}
          disabled={pending || reasonTooShort}
          onClick={() => run(rejectReviewAction)}
        >
          Reject
        </button>
        {reasonTooShort && (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", alignSelf: "center" }}>
            {/* The server enforces this too; saying it here saves a round trip
                and an error the operator has to read to understand. */}
            Write a reason first.
          </span>
        )}
      </div>

      <details>
        <summary style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)", cursor: "pointer" }}>
          Reply as IBGram{review.replyBody ? " (a reply exists)" : ""}
        </summary>
        <div style={{ marginTop: "6px", display: "flex", flexDirection: "column", gap: "6px" }}>
          <textarea
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            rows={3}
            style={{ ...BOX, fontFamily: "inherit" }}
            placeholder="This renders publicly under the review."
          />
          <button
            type="button"
            style={{ ...BUTTON, alignSelf: "flex-start" }}
            disabled={pending || reply.trim().length === 0}
            onClick={() => run(replyToReviewAction, { body: reply })}
          >
            Post reply
          </button>
        </div>
      </details>

      {result && (
        <p
          role="status"
          style={{
            margin: 0,
            fontSize: "var(--ac-text-xs)",
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
          }}
        >
          {result.text}
        </p>
      )}
    </div>
  );
}
