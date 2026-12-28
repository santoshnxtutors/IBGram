"use client";

import { useEffect, useState, useTransition } from "react";

import {
  clearReadNotificationsAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
  type NotificationActionResult,
} from "../_lib/notification-actions";

/**
 * The two controls an inbox needs: read this one, read all of them.
 *
 * Both call server actions that return `{ ok }` or `{ error }` and never
 * throw, so a failure says what went wrong in the row instead of arriving as
 * an opaque digest.
 *
 * Styled from the same tokens as the demand desk's row controls, because this
 * is the same gesture in the same kind of queue.
 */

const CONTROL: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 8px",
  cursor: "pointer",
};

export function InboxRowActions({ id, read }: { id: string; read: boolean }) {
  const [result, setResult] = useState<NotificationActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  // Already-read rows keep their place in the list — the inbox is also the
  // record of what you were told — so there is nothing to act on.
  if (read) return <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Read</span>;

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <button
        type="button"
        style={CONTROL}
        disabled={pending}
        onClick={() => {
          const form = new FormData();
          form.append("id", id);
          startTransition(async () => setResult(await markNotificationReadAction(form)));
        }}
      >
        Mark read
      </button>
      {result && !result.ok && (
        <span role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
          {result.error}
        </span>
      )}
    </span>
  );
}

export function MarkAllReadBar({ unread, total }: { unread: number; total: number }) {
  const [result, setResult] = useState<NotificationActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!result) return;
    const id = setTimeout(() => setResult(null), 4000);
    return () => clearTimeout(id);
  }, [result]);

  const readCount = total - unread;

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "10px",
        padding: "10px 12px",
        borderBottom: "1px solid var(--ac-line)",
        background: "var(--ac-surface-2)",
      }}
    >
      <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
        {unread > 0 ? `${unread} unread` : "Nothing unread"}
      </span>

      {unread > 0 && (
        <button
          type="button"
          style={{ ...CONTROL, height: "30px" }}
          disabled={pending}
          onClick={() => startTransition(async () => setResult(await markAllNotificationsReadAction()))}
        >
          Mark all read
        </button>
      )}

      {readCount > 0 && (
        <button
          type="button"
          style={{ ...CONTROL, height: "30px", color: "var(--ac-danger)" }}
          disabled={pending}
          onClick={() => startTransition(async () => setResult(await clearReadNotificationsAction()))}
        >
          Clear read ({readCount})
        </button>
      )}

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
  );
}
