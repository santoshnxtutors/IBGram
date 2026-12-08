"use client";

import { useId, useMemo, useState, useTransition } from "react";

import { ThreadView } from "@/components/threads/ThreadView";
import type { ThreadDetail } from "@/components/threads/types";
import type { Viewer } from "@/lib/threads/types";

import { replyAsStaffAction, type ThreadActionResult } from "../../_lib/thread-actions";

/** One entry in the canned-reply picker. */
export type CannedOption = { id: string; title: string; body: string; tags: string[] };

/**
 * The library as this page found it: the replies, or why there are none to pick.
 * `missing` is an environment without the Phase 6 table; `failed` is a read that broke.
 */
export type CannedLibrary =
  | { state: "ready"; replies: CannedOption[] }
  | { state: "missing" }
  | { state: "failed" };

/**
 * The admin inbox's thread: the shared `ThreadView`, with operations' own
 * reply box in place of the dashboards' composer.
 *
 * The dashboards' composer is not reused because its photo, file and voice
 * buttons post through `/api/chat`, which is the participants' API; a staff
 * reply goes through `replyAsStaffAction` (audited, seats the sender in a
 * support thread, stops the SLA clock, notifies the people waiting) and is
 * text only. Offering the attachment buttons here would be offering buttons
 * that cannot work.
 */
export function AdminThread({
  thread,
  viewer,
  refusal,
  canned,
  flaggedIds,
}: {
  thread: ThreadDetail;
  /** Primitives, so the props cross from the server page as plain data. */
  viewer: { userId: string; staffId: string; capabilities: string[] };
  /** Null when this viewer may reply here; otherwise why not, in their words. */
  refusal: string | null;
  canned: CannedLibrary;
  flaggedIds: string[];
}) {
  const staff: Viewer = useMemo(
    () => ({ kind: "staff", userId: viewer.userId, staffId: viewer.staffId, capabilities: new Set(viewer.capabilities) }),
    [viewer.userId, viewer.staffId, viewer.capabilities],
  );

  return (
    <ThreadView
      thread={thread}
      messages={thread.messages}
      viewer={staff}
      canSend={refusal === null}
      sendRefusal={null}
      flaggedIds={flaggedIds}
      composer={
        refusal === null ? (
          <StaffComposer threadId={thread.id} canned={canned} />
        ) : (
          <p
            style={{
              borderTop: "1px solid var(--ac-line)",
              background: "var(--ac-surface-2)",
              padding: "14px 16px",
              fontSize: "var(--ac-text-sm)",
              color: "var(--ac-ink-2)",
            }}
          >
            {refusal}
          </p>
        )
      }
      className="flex h-[70dvh] min-h-[26rem]"
    />
  );
}

const FIELD: React.CSSProperties = {
  height: "32px",
  maxWidth: "100%",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-xs)",
  padding: "0 8px",
};

const LABEL: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "6px",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  color: "var(--ac-ink-2)",
};

/**
 * The staff reply box, with the canned replies above it.
 *
 * Picking a canned reply inserts its text — it is a starting point, edited
 * before sending — and the reply's id rides along so its use is counted once
 * the message is actually sent. The draft is cleared only on success: a
 * refusal ("closed", "join first") must not cost the operator what they wrote.
 */
function StaffComposer({ threadId, canned }: { threadId: string; canned: CannedLibrary }) {
  const ids = useId();
  const [draft, setDraft] = useState("");
  const [cannedId, setCannedId] = useState("");
  const [tag, setTag] = useState("");
  const [result, setResult] = useState<ThreadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const replies = canned.state === "ready" ? canned.replies : [];
  const tags = [...new Set(replies.flatMap((reply) => reply.tags))].sort();
  const shown = tag ? replies.filter((reply) => reply.tags.includes(tag)) : replies;

  function insert(id: string) {
    const reply = replies.find((candidate) => candidate.id === id);
    if (!reply) return;
    setCannedId(reply.id);
    setDraft((current) => (current.trim() ? `${current.trimEnd()}\n\n${reply.body}` : reply.body));
    setResult(null);
  }

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData();
    form.append("threadId", threadId);
    form.append("body", draft);
    if (cannedId) form.append("cannedReplyId", cannedId);
    startTransition(async () => {
      const outcome = await replyAsStaffAction(form);
      setResult(outcome);
      if (outcome.ok) {
        setDraft("");
        setCannedId("");
      }
    });
  }

  return (
    <form
      onSubmit={send}
      style={{
        display: "grid",
        gap: "8px",
        borderTop: "1px solid var(--ac-line)",
        background: "var(--ac-surface)",
        padding: "12px",
      }}
    >
      {canned.state === "ready" && replies.length > 0 ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 12px" }}>
          {tags.length > 0 && (
            <label style={LABEL}>
              Tag
              <select value={tag} onChange={(e) => setTag(e.target.value)} style={FIELD}>
                <option value="">All tags</option>
                {tags.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label style={LABEL}>
            Canned reply
            {/* A picker, not a setting: it always rests on the prompt, so the
                same reply can be inserted twice. */}
            <select value="" onChange={(e) => insert(e.target.value)} style={{ ...FIELD, minWidth: "12rem" }}>
              <option value="">{shown.length > 0 ? "Insert a reply" : "No reply has this tag"}</option>
              {shown.map((reply) => (
                <option key={reply.id} value={reply.id}>
                  {reply.title}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {canned.state === "missing"
            ? "Canned replies are not set up on this environment yet."
            : canned.state === "failed"
              ? "The canned replies could not be loaded. Type the reply, or reload to try again."
              : "No canned replies have been written yet."}
        </p>
      )}

      <label htmlFor={`${ids}-body`} style={LABEL}>
        Reply as IB Gram operations
      </label>
      <textarea
        id={`${ids}-body`}
        name="body"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          if (!e.target.value.trim()) setCannedId("");
        }}
        maxLength={4000}
        rows={3}
        required
        style={{
          width: "100%",
          minHeight: "4.5rem",
          resize: "vertical",
          borderRadius: "var(--ac-radius-sm)",
          border: "1px solid var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          fontSize: "var(--ac-text-sm)",
          padding: "8px",
        }}
      />

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px" }}>
        <button
          type="submit"
          disabled={pending || !draft.trim()}
          style={{
            height: "34px",
            borderRadius: "var(--ac-radius-sm)",
            border: "none",
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
            fontSize: "var(--ac-text-xs)",
            fontWeight: 600,
            padding: "0 14px",
            cursor: pending || !draft.trim() ? "not-allowed" : "pointer",
            opacity: pending || !draft.trim() ? 0.6 : 1,
          }}
        >
          {pending ? "Sending" : "Send reply"}
        </button>
        <span style={{ minWidth: 0, flex: "1 1 14rem", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Text only. They are told in their dashboard, and the reply is on the audit log.
        </span>
        {result && (
          <span
            role="status"
            style={{ fontSize: "var(--ac-text-xs)", color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)" }}
          >
            {result.ok ? result.message : result.error}
          </span>
        )}
      </div>
    </form>
  );
}
