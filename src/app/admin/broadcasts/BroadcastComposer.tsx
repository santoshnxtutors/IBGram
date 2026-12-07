"use client";

import { useState, useTransition } from "react";
import Link from "next/link";

import { sendBroadcastAction, type ThreadActionResult } from "../_lib/thread-actions";
// `../_lib/threads-shared`, NOT `../_lib/threads`. The latter begins with
// `import "server-only"`, and a VALUE import of it from a client component
// pulls that into the browser bundle — which webpack refuses, failing the
// compilation that every page under /admin shares. Importing three constants
// from the wrong file took the whole console down with a Build Error.
import {
  AUDIENCE_LABELS,
  AUDIENCE_TYPES,
  USER_STATUSES,
  type AudienceFilter,
  type PersonOption,
} from "../_lib/threads-shared";
import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * Compose a broadcast.
 *
 * Two forms, on purpose:
 *
 *   1. **The audience is a GET form.** Changing it reloads the page and the
 *      server resolves the count. So the number next to "Send" was produced by
 *      the same `where` clause the send will use, rather than by a guess in the
 *      browser.
 *   2. **The message is a client island.** `ReasonDialog` is how every
 *      irreversible action in this console is confirmed, and the server refuses
 *      a reason under eight characters anyway.
 *
 * No `new Date()` or `Math.random()` in a `useState` initialiser anywhere here
 * — that is a real hydration bug this codebase has already shipped once.
 */

const FIELD: React.CSSProperties = {
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
  padding: "6px 8px",
  width: "100%",
};

const SELECT: React.CSSProperties = { ...FIELD, height: "32px", width: "auto", minWidth: "11rem", fontSize: "var(--ac-text-xs)" };

const BUTTON: React.CSSProperties = {
  height: "32px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 10px",
  cursor: "pointer",
};

export function BroadcastComposer({
  basePath,
  audience,
  count,
  sample,
  audienceError,
  emailCap,
}: {
  basePath: string;
  audience: AudienceFilter;
  count: number;
  sample: PersonOption[];
  audienceError: string | null;
  /** The notification dispatcher's per-send recipient ceiling. */
  emailCap: number;
}) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [asking, setAsking] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [result, setResult] = useState<ThreadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const ready = subject.trim().length >= 4 && body.trim().length >= 20 && count > 0;
  // Said before the send, not after. Everybody gets the in-app message; the
  // email fan-out happens inside the request, so it stops at the cap — and a
  // broadcast that emailed 200 of 412 people silently is indistinguishable
  // from one that worked.
  const overCap = Math.max(0, count - emailCap);

  function confirmed(reason: string) {
    setDialogError(null);
    startTransition(async () => {
      const outcome = await sendBroadcastAction({
        subject,
        body,
        reason,
        audience: { type: audience.type, city: audience.city, status: audience.status },
        // Recorded on the audit row as what the sender was shown. The server
        // re-resolves the audience itself and never trusts this number.
        previewedCount: count,
      });
      setResult(outcome);
      if (outcome.ok) {
        setAsking(false);
        setSubject("");
        setBody("");
      } else {
        setDialogError(outcome.error);
      }
    });
  }

  return (
    <div
      style={{
        marginBottom: "20px",
        padding: "14px",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface-2)",
        display: "flex",
        flexDirection: "column",
        gap: "12px",
      }}
    >
      <form
        method="get"
        action={basePath}
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}
      >
        <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Audience
        </span>
        <select name="audience" defaultValue={audience.type} aria-label="Account type" style={SELECT}>
          {AUDIENCE_TYPES.map((type) => (
            <option key={type} value={type}>
              {AUDIENCE_LABELS[type]}
            </option>
          ))}
        </select>
        <input
          type="search"
          name="city"
          defaultValue={audience.city}
          placeholder="Any city"
          aria-label="City"
          style={SELECT}
        />
        <select name="status" defaultValue={audience.status} aria-label="Account status" style={SELECT}>
          {USER_STATUSES.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
        <button type="submit" style={BUTTON}>
          Resolve
        </button>
        {(audience.city || audience.type !== "student" || audience.status !== "active") && (
          <Link href={basePath} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
            Reset
          </Link>
        )}
      </form>

      {audienceError ? (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>{audienceError}</p>
      ) : (
        <p style={{ fontSize: "var(--ac-text-xs)", color: count > 0 ? "var(--ac-ink-2)" : "var(--ac-warn)" }}>
          <strong className="ac-num">{count}</strong>{" "}
          {count === 1 ? "person matches" : "people match"} this filter
          {sample.length > 0 && (
            <span style={{ color: "var(--ac-ink-3)" }}>
              {" — "}
              {sample.map((person) => person.name).join(", ")}
              {count > sample.length ? ` and ${count - sample.length} more` : ""}
            </span>
          )}
        </p>
      )}

      {overCap > 0 && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
          All <strong className="ac-num">{count}</strong> get this in-app, but email stops at{" "}
          <strong className="ac-num">{emailCap}</strong> recipients per send — so{" "}
          <strong className="ac-num">{overCap}</strong> of them will not be emailed this time. The{" "}
          <strong className="ac-num">{emailCap}</strong> picked are whoever has gone longest without
          one, so sending the same broadcast again reaches the next batch rather than the same
          people — or narrow the audience by city and do it deliberately.
        </p>
      )}

      <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
        <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Subject
        </span>
        <input
          type="text"
          value={subject}
          maxLength={160}
          onChange={(event) => setSubject(event.target.value)}
          placeholder="Half-term timetable changes"
          style={FIELD}
        />
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
        <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Message
        </span>
        <textarea
          value={body}
          rows={5}
          maxLength={5000}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Nobody can reply to this, so say everything they need and where to go with questions."
          style={{ ...FIELD, resize: "vertical" }}
        />
      </label>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
        <button
          type="button"
          style={{ ...BUTTON, opacity: ready && !pending ? 1 : 0.5 }}
          disabled={!ready || pending}
          onClick={() => {
            setDialogError(null);
            setResult(null);
            setAsking(true);
          }}
        >
          Send to {count}
        </button>
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Recipients cannot reply. Read and acknowledgement are tracked per person.
        </span>
        {result && (
          <span
            role="status"
            style={{
              fontSize: "var(--ac-text-xs)",
              fontWeight: 600,
              color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
            }}
          >
            {result.ok ? result.message : result.error}
          </span>
        )}
      </div>

      <ReasonDialog
        open={asking}
        title={`Send “${subject.trim() || "this broadcast"}” to ${count} people`}
        detail={
          overCap > 0
            ? `This cannot be recalled. All ${count} get it in-app; ${emailCap} of them are emailed — whoever has gone longest without one — and ${overCap} are not.`
            : "This cannot be recalled. Every recipient gets it in-app and by email, subject to their own notification preferences."
        }
        confirmLabel="Send broadcast"
        onCancel={() => setAsking(false)}
        onConfirm={confirmed}
        error={dialogError}
        busy={pending}
      />
    </div>
  );
}
