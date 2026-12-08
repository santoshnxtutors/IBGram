"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { backoff } from "@/lib/threads/stream";

import { Panel } from "../_ui/page-shell";
import { Timestamp } from "../_ui/marks";
import { markTeamThreadReadAction, postTeamMessageAction, teamTypingAction } from "./actions";
import type { TeamMessage, TeamThreadView } from "./team-thread";

/**
 * One team thread: the transcript, the composer, and the live stream.
 *
 * The page renders the newest lines on the server; this adds what arrives
 * after, from `/admin/team-chat/stream/` — the same one-poller hub the
 * dashboards use. The list on screen is DERIVED (server lines merged with live
 * ones by id), so a `router.refresh()` that brings the same line back is a
 * no-op rather than a duplicate, and nothing copies props into state.
 *
 * While the stream is down the page refreshes itself, 5 s doubling to a
 * minute, until the stream says `ready` again; a stream refused outright is
 * reopened by hand after 30 s doubling to 5 minutes. A proxy that eats the
 * stream slows team chat down rather than stopping it.
 */

const POLL_BASE_MS = 5_000;
const POLL_MAX_MS = 60_000;
const REOPEN_BASE_MS = 30_000;
const REOPEN_MAX_MS = 300_000;
/** One typing ping per burst of keystrokes; the server mark lasts 6 s. */
const TYPING_EVERY_MS = 3_000;
/** Read in an event handler, never during render. */
const nowMs = (): number => Date.now();

const FIELD: React.CSSProperties = {
  width: "100%",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
  padding: "8px",
  resize: "vertical",
};

const BUTTON: React.CSSProperties = {
  height: "32px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-navy-500)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 14px",
  cursor: "pointer",
};

/** Server lines and live lines, one copy of each id, in thread order. */
export function mergeTeamMessages(...lists: TeamMessage[][]): TeamMessage[] {
  const byId = new Map<string, TeamMessage>();
  for (const list of lists) for (const message of list) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

type Presence = { online: boolean; typing: boolean };

export function TeamThread({ thread, viewerId }: { thread: TeamThreadView; viewerId: string }) {
  const router = useRouter();
  const [live, setLive] = useState<TeamMessage[]>([]);
  const [presence, setPresence] = useState<Presence | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const lastTyping = useRef(0);

  const messages = useMemo(() => mergeTeamMessages(thread.messages, live), [thread.messages, live]);
  const closed = thread.status !== "active";

  /** A line from the stream. A sender the page has no name for means it is stale: refresh it. */
  const onLine = useEffectEvent((line: TeamMessage) => {
    if (!(line.senderId in thread.names)) router.refresh();
    setLive((current) => mergeTeamMessages(current, [line]));
    if (!document.hidden) void markTeamThreadReadAction(thread.id);
  });

  // Read on open, and again whenever the tab is looked at after lines arrived unseen.
  useEffect(() => {
    const mark = () => {
      if (!document.hidden) void markTeamThreadReadAction(thread.id);
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [thread.id]);

  useEffect(() => {
    let stopped = false;
    let streaming = false;
    let opened = false;
    let attempt = 0;
    let refused = 0;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | null = null;

    // Only while the stream is down, and one timer at a time: EventSource's own
    // retries fire `error` again and again, and must not keep resetting it.
    const poll = () => {
      if (stopped || streaming || pollTimer !== undefined) return;
      pollTimer = setTimeout(() => {
        pollTimer = undefined;
        if (stopped || streaming) return;
        if (!document.hidden) router.refresh();
        attempt += 1;
        poll();
      }, backoff(attempt, POLL_BASE_MS, POLL_MAX_MS));
    };

    const connect = () => {
      if (stopped) return;
      let stream: EventSource;
      try {
        stream = new EventSource(`/admin/team-chat/stream/?c=${encodeURIComponent(thread.id)}`);
      } catch {
        poll(); // No EventSource here: the refresh is the whole feature.
        return;
      }
      source = stream;

      stream.addEventListener("ready", () => {
        streaming = true;
        refused = 0;
        attempt = 0;
        clearTimeout(pollTimer);
        pollTimer = undefined;
        // Every `ready` after the first is a reconnect: fetch what the gap missed.
        if (opened) router.refresh();
        opened = true;
      });

      stream.addEventListener("message", (event) => {
        try {
          const row = JSON.parse((event as MessageEvent<string>).data) as TeamMessage & { createdAt: string };
          onLine({
            id: row.id,
            senderId: row.senderId,
            body: row.deletedAt ? "" : row.body,
            kind: row.kind,
            createdAt: row.createdAt,
            deletedAt: row.deletedAt ?? null,
          });
        } catch {
          /* a malformed frame is not worth breaking the thread over */
        }
      });

      // An unsend or a read mark that no new line announces.
      stream.addEventListener("refresh", () => router.refresh());

      // A custom event is typed as a bare `Event`; the cast is how its data is read.
      stream.addEventListener("presence", (event) => {
        try {
          setPresence(JSON.parse((event as MessageEvent<string>).data) as Presence);
        } catch {
          /* keep the last good state */
        }
      });

      stream.addEventListener("error", () => {
        // Down, for whatever reason: refresh, backing off, until `ready` again.
        if (streaming) attempt = 0;
        streaming = false;
        poll();
        // Refused outright (signed out, not found, busy): EventSource will not
        // try again by itself, so a new one is opened later, also jittered.
        if (stream.readyState === EventSource.CLOSED && !stopped) {
          clearTimeout(reopenTimer);
          reopenTimer = setTimeout(connect, backoff(refused++, REOPEN_BASE_MS, REOPEN_MAX_MS));
        }
      });
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(pollTimer);
      clearTimeout(reopenTimer);
      source?.close();
    };
  }, [thread.id, router]);

  function send() {
    const text = draft.trim();
    if (!text || pending || closed) return;
    setError(null);
    startTransition(async () => {
      const result = await postTeamMessageAction({ threadId: thread.id, body: text });
      if (result.ok) {
        setLive((current) => mergeTeamMessages(current, [result.message]));
        setDraft("");
      } else {
        setError(result.error);
      }
    });
  }

  const status = presence?.typing
    ? `${thread.counterpart?.name} is typing…`
    : presence?.online
      ? `${thread.counterpart?.name} is here`
      : null;

  return (
    <>
      {thread.counterpart && (
        <p role="status" aria-live="polite" style={{ minHeight: "1.25rem", marginBottom: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {status}
        </p>
      )}

      <Panel padded={false}>
        {/* column-reverse keeps the newest line in view as lines arrive, with no scroll code. */}
        <div style={{ display: "flex", flexDirection: "column-reverse", maxHeight: "60vh", overflowY: "auto" }}>
          <div>
            {thread.hasOlder && (
              <p style={{ padding: "8px 12px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Showing the latest {thread.messages.length} lines and everything since.
              </p>
            )}
            {messages.length === 0 ? (
              <p style={{ padding: "12px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Nothing has been said yet.
              </p>
            ) : (
              <ul>
                {messages.map((message) => (
                  <li key={message.id} style={{ padding: "8px 12px", borderTop: "1px solid var(--ac-line)" }}>
                    <p style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "baseline" }}>
                      <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
                        {message.kind === "system"
                          ? "System"
                          : message.senderId === viewerId
                            ? "You"
                            : (thread.names[message.senderId] ?? "A former member")}
                      </span>
                      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                        <Timestamp value={message.createdAt} />
                      </span>
                    </p>
                    <p
                      style={{
                        marginTop: "2px",
                        fontSize: "var(--ac-text-sm)",
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                        color: message.deletedAt ? "var(--ac-ink-3)" : "var(--ac-ink)",
                        fontStyle: message.deletedAt || message.kind === "system" ? "italic" : "normal",
                      }}
                    >
                      {message.deletedAt ? "Unsent." : message.body}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Panel>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
        style={{ marginTop: "12px", display: "flex", flexDirection: "column", gap: "8px" }}
      >
        <label htmlFor="team-message" style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Message
        </label>
        <textarea
          id="team-message"
          value={draft}
          rows={3}
          maxLength={4000}
          disabled={closed}
          placeholder={closed ? "This thread is closed." : "Write to the thread. Enter sends, Shift+Enter is a new line."}
          onChange={(event) => {
            setDraft(event.target.value);
            const now = nowMs();
            if (!closed && now - lastTyping.current > TYPING_EVERY_MS) {
              lastTyping.current = now;
              void teamTypingAction(thread.id);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
          style={FIELD}
        />
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
          <button
            type="submit"
            disabled={closed || pending || !draft.trim()}
            style={{ ...BUTTON, opacity: closed || pending || !draft.trim() ? 0.5 : 1 }}
          >
            {pending ? "Sending…" : "Send"}
          </button>
          {error && (
            <span role="alert" style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-danger)" }}>
              {error}
            </span>
          )}
        </div>
      </form>
    </>
  );
}
