"use client";

import { useState, useTransition } from "react";

import {
  addSuppressionAction,
  releaseSuppressionAction,
  resendMessageAction,
  type EmailActionResult,
} from "../_lib/email-actions";
import { SUPPRESSION_MEANING, SUPPRESSION_REASONS, looksLikeAddress } from "../_lib/email-centre";

/**
 * The two things an operator does on the email centre: send one message again,
 * and manage the list of addresses we refuse to send to.
 *
 * Both are server actions that return a result rather than throwing, so the
 * outcome is a sentence on the page. Styles mirror RulesClient, which this is a
 * sibling of.
 */

const FIELD: React.CSSProperties = {
  height: "36px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  padding: "0 10px",
  fontSize: "var(--ac-text-sm)",
  width: "100%",
};

const LABEL: React.CSSProperties = {
  display: "block",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  color: "var(--ac-ink-2)",
  marginBottom: "4px",
};

const BUTTON: React.CSSProperties = {
  height: "36px",
  padding: "0 14px",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-sm)",
  fontWeight: 600,
  border: "none",
  cursor: "pointer",
};

const GHOST: React.CSSProperties = {
  ...BUTTON,
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  border: "1px solid var(--ac-line-strong)",
};

function Notice({ result }: { result: EmailActionResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      style={{
        marginTop: "8px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </p>
  );
}

/* -------------------------------------------------------------------------- */
/* Resend                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One row's resend.
 *
 * Two clicks, not one: the second is the confirmation, because the thing on the
 * other side of it is an email to a customer and there is no undo. The action
 * refuses a dry-run row and an in-app row anyway — the button is disabled here
 * as well so the reason is visible before the click rather than after it.
 */
export function ResendButton({ id, channel, status }: { id: string; channel: string; status: string }) {
  const [armed, setArmed] = useState(false);
  const [result, setResult] = useState<EmailActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const why =
    channel !== "email"
      ? "An in-app notice has no address to resend to."
      : status === "dry-run"
        ? "A rehearsal row was never sent to anybody. Take the rule live instead."
        : null;

  if (why) {
    return (
      <span title={why} style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
        —
      </span>
    );
  }

  if (result) return <Notice result={result} />;

  return (
    <span style={{ display: "inline-flex", gap: "4px", justifyContent: "flex-end" }}>
      {armed ? (
        <>
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                setResult(await resendMessageAction(id));
                setArmed(false);
              })
            }
            style={{ ...BUTTON, height: "28px", padding: "0 8px", fontSize: "var(--ac-text-xs)", opacity: pending ? 0.5 : 1 }}
          >
            {pending ? "Sending…" : "Confirm"}
          </button>
          <button
            type="button"
            onClick={() => setArmed(false)}
            style={{ ...GHOST, height: "28px", padding: "0 8px", fontSize: "var(--ac-text-xs)" }}
          >
            No
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setArmed(true)}
          style={{ ...GHOST, height: "28px", padding: "0 10px", fontSize: "var(--ac-text-xs)" }}
        >
          Resend
        </button>
      )}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Suppression list                                                          */
/* -------------------------------------------------------------------------- */

export type SuppressionRow = {
  id: string;
  address: string;
  reason: string;
  detail: string | null;
  releasedAt: Date | null;
  createdAt: Date;
};

function isSuppressionReason(value: string): value is (typeof SUPPRESSION_REASONS)[number] {
  return (SUPPRESSION_REASONS as readonly string[]).includes(value);
}

/**
 * The addresses we will not email, and the two ways that list changes.
 *
 * Releasing one takes a typed reason and is the consequential direction:
 * everything on this list is here because a mailbox rejected us or somebody
 * complained, and putting the sending reputation back in front of that address
 * is a decision somebody should be able to find later. Adding one needs no
 * reason — the safe direction must never be the slower one.
 */
export function SuppressionPanel({ rows }: { rows: SuppressionRow[] }) {
  const [address, setAddress] = useState("");
  const [detail, setDetail] = useState("");
  const [addResult, setAddResult] = useState<EmailActionResult | null>(null);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [releaseResult, setReleaseResult] = useState<EmailActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const active = rows.filter((row) => row.releasedAt === null);
  const released = rows.filter((row) => row.releasedAt !== null);

  return (
    <section
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "16px",
        marginTop: "24px",
      }}
    >
      <h2 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>
        Suppression list
      </h2>
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>
        {active.length} address{active.length === 1 ? "" : "es"} we refuse to send to. SES counts a send to a
        known-bad address against this account&apos;s reputation, and reputation is what put this project in the
        sandbox once. A suppression binds even transactional mail: a mailbox that does not exist cannot receive a
        receipt either.
      </p>

      <form
        action={() => {
          startTransition(async () => {
            const next = await addSuppressionAction(address, detail);
            setAddResult(next);
            if (next.ok) {
              setAddress("");
              setDetail("");
            }
          });
        }}
        style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end", marginTop: "12px" }}
      >
        <div style={{ flex: "1 1 240px", minWidth: "200px" }}>
          <label style={LABEL} htmlFor="suppress-address">
            Address to stop emailing
          </label>
          <input
            id="suppress-address"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            style={FIELD}
            placeholder="name@example.com"
            // type="email" would let the browser refuse a submit with its own
            // bubble, which the page cannot style or explain. The action
            // validates and says why.
            inputMode="email"
          />
        </div>
        <div style={{ flex: "1 1 240px", minWidth: "200px" }}>
          <label style={LABEL} htmlFor="suppress-detail">
            Note (optional — goes on the row)
          </label>
          <input
            id="suppress-detail"
            value={detail}
            onChange={(event) => setDetail(event.target.value)}
            style={FIELD}
            placeholder="Asked us to stop by phone"
          />
        </div>
        <button
          type="submit"
          disabled={pending || !looksLikeAddress(address)}
          style={{ ...BUTTON, opacity: pending || !looksLikeAddress(address) ? 0.5 : 1 }}
        >
          {pending ? "Working…" : "Suppress"}
        </button>
      </form>
      <Notice result={addResult} />

      {active.length > 0 && (
        <ul style={{ marginTop: "16px", borderTop: "1px solid var(--ac-line)" }}>
          {active.map((row) => (
            <li
              key={row.id}
              style={{ borderBottom: "1px solid var(--ac-line)", padding: "10px 0" }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "baseline" }}>
                <code className="ac-data" style={{ color: "var(--ac-ink)" }}>
                  {row.address}
                </code>
                <span
                  title={isSuppressionReason(row.reason) ? SUPPRESSION_MEANING[row.reason] : undefined}
                  style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-warn)" }}
                >
                  {row.reason}
                </span>
                {row.detail && (
                  <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{row.detail}</span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setReleasing(releasing === row.id ? null : row.id);
                    setReason("");
                    setReleaseResult(null);
                  }}
                  style={{ ...GHOST, height: "28px", padding: "0 10px", fontSize: "var(--ac-text-xs)", marginLeft: "auto" }}
                >
                  {releasing === row.id ? "Cancel" : "Release"}
                </button>
              </div>

              {isSuppressionReason(row.reason) && (
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
                  {SUPPRESSION_MEANING[row.reason]}
                </p>
              )}

              {releasing === row.id && (
                <form
                  action={() => {
                    startTransition(async () => {
                      const next = await releaseSuppressionAction(row.id, reason);
                      setReleaseResult(next);
                      if (next.ok) {
                        setReleasing(null);
                        setReason("");
                      }
                    });
                  }}
                  style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end", marginTop: "8px" }}
                >
                  <div style={{ flex: "1 1 280px", minWidth: "200px" }}>
                    <label style={LABEL} htmlFor={`release-${row.id}`}>
                      Why release it (8 characters or more — it goes on the audit row)
                    </label>
                    <input
                      id={`release-${row.id}`}
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                      style={FIELD}
                      placeholder="They confirmed the mailbox is working again"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={pending || reason.trim().length < 8}
                    style={{
                      ...BUTTON,
                      background: "var(--ac-danger)",
                      opacity: pending || reason.trim().length < 8 ? 0.5 : 1,
                    }}
                  >
                    {pending ? "Working…" : "Release"}
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      <Notice result={releaseResult} />

      {released.length > 0 && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "12px" }}>
          Released already:{" "}
          {released.map((row) => row.address).join(", ")}. The rows are kept, so a release stays visible.
        </p>
      )}
    </section>
  );
}
