"use client";

import { useState, useTransition } from "react";

import {
  createReplyAction,
  deleteReplyAction,
  toggleReplyAction,
  updateReplyAction,
  type ReplyActionResult,
} from "../_lib/reply-actions";

/**
 * Writing, editing and retiring a canned reply.
 *
 * The editor is one card that loads a reply into controlled fields rather than
 * a row of inline edit buttons. A canned reply is a paragraph, not a cell — an
 * inline editor would have to grow a textarea inside a table row, and the
 * Ledger restacks into cards below 768px, where that falls apart.
 *
 * Deleting asks for a reason, and the reason is not decoration: the audit row
 * is the only trace of a reply once the row is gone.
 */

type Reply = { id: string; title: string; body: string; tags: string[]; enabled: boolean };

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

const AREA: React.CSSProperties = {
  ...FIELD,
  height: "auto",
  minHeight: "116px",
  padding: "8px 10px",
  lineHeight: 1.5,
  resize: "vertical",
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

const DANGER: React.CSSProperties = {
  ...BUTTON,
  background: "var(--ac-surface)",
  color: "var(--ac-danger)",
  border: "1px solid var(--ac-danger)",
};

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "16px",
        marginTop: "16px",
      }}
    >
      <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>{title}</h3>
      {hint && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>{hint}</p>
      )}
      <div style={{ marginTop: "12px" }}>{children}</div>
    </section>
  );
}

function Notice({ result }: { result: ReplyActionResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      style={{
        marginTop: "10px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </p>
  );
}

export function RepliesClient({ replies, knownTags }: { replies: Reply[]; knownTags: string[] }) {
  const [addResult, setAddResult] = useState<ReplyActionResult | null>(null);
  const [editResult, setEditResult] = useState<ReplyActionResult | null>(null);
  const [toggleResult, setToggleResult] = useState<ReplyActionResult | null>(null);
  const [deleteResult, setDeleteResult] = useState<ReplyActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  // The editor's fields are controlled so choosing a different reply replaces
  // what is in them. `defaultValue` would keep the first reply's text on screen
  // under the second reply's id, and the save would silently overwrite it.
  const [editId, setEditId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [enabled, setEnabled] = useState(true);

  function load(id: string) {
    setEditId(id);
    setEditResult(null);
    const reply = replies.find((candidate) => candidate.id === id);
    setTitle(reply?.title ?? "");
    setBody(reply?.body ?? "");
    setTags(reply?.tags.join(", ") ?? "");
    setEnabled(reply?.enabled ?? true);
  }

  return (
    <>
      <Card
        title="Add a reply"
        hint="Tags are how it is found again — comma separated, lower case. Two or three per reply is plenty."
      >
        <form
          action={(formData) => {
            startTransition(async () => setAddResult(await createReplyAction(formData)));
          }}
        >
          <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
            <div>
              <label style={LABEL} htmlFor="add-title">Title</label>
              <input
                id="add-title"
                name="title"
                required
                style={FIELD}
                placeholder="Refund timeline"
                maxLength={120}
              />
            </div>
            <div>
              <label style={LABEL} htmlFor="add-tags">Tags</label>
              <input id="add-tags" name="tags" style={FIELD} placeholder="refund, billing" list="known-tags" />
            </div>
          </div>

          {/* A datalist rather than a select: the existing tags are suggestions,
              and a new reply is often the first of a new tag. */}
          <datalist id="known-tags">
            {knownTags.map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>

          <div style={{ marginTop: "12px" }}>
            <label style={LABEL} htmlFor="add-body">Reply</label>
            <textarea
              id="add-body"
              name="body"
              required
              style={AREA}
              placeholder="Thanks for your patience — refunds reach the original card in 5 to 7 working days…"
            />
          </div>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              marginTop: "12px",
              fontSize: "var(--ac-text-sm)",
              color: "var(--ac-ink-2)",
            }}
          >
            <input type="checkbox" name="enabled" defaultChecked /> Show it in the picker
          </label>

          <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
            {pending ? "Saving…" : "Add reply"}
          </button>
          <Notice result={addResult} />
        </form>
      </Card>

      {replies.length > 0 && (
        <Card title="Edit a reply" hint="Choose one to load it, change the text, save.">
          <div style={{ maxWidth: "420px" }}>
            <label style={LABEL} htmlFor="edit-pick">Reply</label>
            <select id="edit-pick" style={FIELD} value={editId} onChange={(event) => load(event.target.value)}>
              <option value="">Choose…</option>
              {replies.map((reply) => (
                <option key={reply.id} value={reply.id}>{reply.title}</option>
              ))}
            </select>
          </div>

          {editId && (
            <form
              action={(formData) => {
                startTransition(async () => setEditResult(await updateReplyAction(formData)));
              }}
              style={{ marginTop: "14px" }}
            >
              <input type="hidden" name="id" value={editId} />
              <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
                <div>
                  <label style={LABEL} htmlFor="edit-title">Title</label>
                  <input
                    id="edit-title"
                    name="title"
                    required
                    style={FIELD}
                    maxLength={120}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </div>
                <div>
                  <label style={LABEL} htmlFor="edit-tags">Tags</label>
                  <input
                    id="edit-tags"
                    name="tags"
                    style={FIELD}
                    list="known-tags"
                    value={tags}
                    onChange={(event) => setTags(event.target.value)}
                  />
                </div>
              </div>

              <div style={{ marginTop: "12px" }}>
                <label style={LABEL} htmlFor="edit-body">Reply</label>
                <textarea
                  id="edit-body"
                  name="body"
                  required
                  style={AREA}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                />
              </div>

              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  marginTop: "12px",
                  fontSize: "var(--ac-text-sm)",
                  color: "var(--ac-ink-2)",
                }}
              >
                <input
                  type="checkbox"
                  name="enabled"
                  checked={enabled}
                  onChange={(event) => setEnabled(event.target.checked)}
                />{" "}
                Show it in the picker
              </label>

              <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
                {pending ? "Saving…" : "Save changes"}
              </button>
              <Notice result={editResult} />
            </form>
          )}
        </Card>
      )}

      {replies.length > 0 && (
        <Card
          title="Show or hide a reply"
          hint="Hidden is the usual retirement: it keeps the text and the usage history, and the picker stops offering it."
        >
          <form
            action={(formData) => {
              startTransition(async () => setToggleResult(await toggleReplyAction(formData)));
            }}
            style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}
          >
            <div style={{ minWidth: "220px", flex: "1 1 220px" }}>
              <label style={LABEL} htmlFor="toggle-reply">Reply</label>
              <select id="toggle-reply" name="id" style={FIELD}>
                {replies.map((reply) => (
                  <option key={reply.id} value={reply.id}>
                    {reply.enabled ? reply.title : `${reply.title} (hidden)`}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ minWidth: "140px" }}>
              <label style={LABEL} htmlFor="toggle-next">Set to</label>
              <select id="toggle-next" name="next" style={FIELD} defaultValue="false">
                <option value="false">Hidden</option>
                <option value="true">In the picker</option>
              </select>
            </div>
            <button type="submit" style={BUTTON} disabled={pending}>Apply</button>
          </form>
          <Notice result={toggleResult} />
        </Card>
      )}

      {replies.length > 0 && (
        <Card
          title="Delete a reply"
          hint="Permanent. Worth it only to free a title for rewriting — titles are unique, so a hidden reply still holds its own."
        >
          <form
            action={(formData) => {
              startTransition(async () => setDeleteResult(await deleteReplyAction(formData)));
            }}
            style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}
          >
            <div style={{ minWidth: "220px", flex: "1 1 220px" }}>
              <label style={LABEL} htmlFor="delete-reply">Reply</label>
              <select id="delete-reply" name="id" style={FIELD}>
                {replies.map((reply) => (
                  <option key={reply.id} value={reply.id}>{reply.title}</option>
                ))}
              </select>
            </div>
            <div style={{ minWidth: "240px", flex: "2 1 240px" }}>
              <label style={LABEL} htmlFor="delete-reason">Reason</label>
              <input
                id="delete-reason"
                name="reason"
                style={FIELD}
                minLength={8}
                required
                placeholder="Superseded by the shorter refund reply"
              />
            </div>
            <button type="submit" style={DANGER} disabled={pending}>
              {pending ? "Deleting…" : "Delete"}
            </button>
          </form>
          <Notice result={deleteResult} />
        </Card>
      )}
    </>
  );
}
