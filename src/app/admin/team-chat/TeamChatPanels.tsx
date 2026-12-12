"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { backoff } from "@/lib/threads/stream";

import {
  acknowledgeBroadcastAction,
  createTeamGroupAction,
  openDirectTeamThreadAction,
  sendStaffBroadcastAction,
  type ThreadActionResult,
} from "../_lib/thread-actions";
import type { PersonOption, TeamThreadRow } from "../_lib/threads";
import { ReasonDialog } from "../_ui/ReasonDialog";
import { Timestamp } from "../_ui/marks";

/**
 * The team-chat panels.
 *
 * Live updates come from `/admin/team-chat/stream/`: `TeamChatLive` holds the
 * viewer's own channel open and refreshes the list when one of their threads
 * moves, and each thread page (`TeamThread`) streams its own lines, presence
 * and typing. Every count rendered here is the server's, so a dropped stream
 * degrades to "accurate on the next refresh", never to "wrong".
 */

const BUTTON: React.CSSProperties = {
  height: "30px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 10px",
  cursor: "pointer",
};

const FIELD: React.CSSProperties = {
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
  padding: "6px 8px",
};

const CARD: React.CSSProperties = {
  padding: "12px",
  borderRadius: "var(--ac-radius)",
  border: "1px solid var(--ac-line)",
  background: "var(--ac-surface-2)",
  display: "flex",
  flexDirection: "column",
  gap: "8px",
};

function Outcome({ result }: { result: ThreadActionResult | null }) {
  if (!result) return null;
  return (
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
  );
}

/* -------------------------------------------------------------------------- */
/* Live list                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Refreshes the page when one of the viewer's threads, or an announcement to
 * them, moves.
 *
 * The viewer's own channel says only THAT a line landed somewhere; the server
 * render says where, with the unread marks. A refused stream is reopened after
 * 30 s doubling to 5 minutes, and while it is down the page refreshes once a
 * minute. Renders nothing.
 */
export function TeamChatLive() {
  const router = useRouter();

  useEffect(() => {
    let stopped = false;
    let opened = false;
    let refused = 0;
    let source: EventSource | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;

    // A burst of lines is one refresh.
    const refreshSoon = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => router.refresh(), 1_000);
    };

    const connect = () => {
      if (stopped) return;
      let stream: EventSource;
      try {
        stream = new EventSource("/admin/team-chat/stream/");
      } catch {
        return;
      }
      source = stream;
      stream.addEventListener("ready", () => {
        refused = 0;
        clearInterval(pollTimer);
        pollTimer = undefined;
        // A reconnect: something may have landed in the gap.
        if (opened) refreshSoon();
        opened = true;
      });
      stream.addEventListener("message", refreshSoon);
      stream.addEventListener("error", () => {
        pollTimer ??= setInterval(() => {
          if (!document.hidden) router.refresh();
        }, 60_000);
        if (stream.readyState === EventSource.CLOSED && !stopped) {
          clearTimeout(reopenTimer);
          reopenTimer = setTimeout(connect, backoff(refused++, 30_000, 300_000));
        }
      });
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(refreshTimer);
      clearTimeout(reopenTimer);
      clearInterval(pollTimer);
      source?.close();
    };
  }, [router]);

  return null;
}

/* -------------------------------------------------------------------------- */
/* Starting a thread                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Direct and group, side by side.
 *
 * "Open or reuse" is the server's job: `openDirectTeamThreadAction` keys the
 * pair on the two sorted user ids, so picking the same colleague twice lands
 * in the thread you already have rather than making a second one.
 */
export function TeamThreadStarters({ staff }: { staff: PersonOption[] }) {
  const [direct, setDirect] = useState("");
  const [groupName, setGroupName] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [result, setResult] = useState<ThreadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle(userId: string) {
    setMembers((current) =>
      current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId],
    );
  }

  return (
    <div
      style={{
        marginBottom: "20px",
        display: "grid",
        gap: "12px",
        gridTemplateColumns: "repeat(auto-fit, minmax(18rem, 1fr))",
      }}
    >
      <div style={CARD}>
        <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Direct thread
        </span>
        <SearchSelect
          label="Colleague"
          value={direct}
          onChange={setDirect}
          options={staff.map((person) => ({ value: person.userId, label: person.name, hint: person.kind }))}
          placeholder="Pick a colleague"
          searchPlaceholder={`Search ${staff.length} people by name`}
          className="w-full"
          style={{ ...FIELD, height: "32px" }}
          menuClassName={AC_MENU}
        />
        <button
          type="button"
          style={{ ...BUTTON, opacity: direct && !pending ? 1 : 0.5 }}
          disabled={!direct || pending}
          onClick={() => {
            const form = new FormData();
            form.append("userId", direct);
            startTransition(async () => setResult(await openDirectTeamThreadAction(form)));
          }}
        >
          Open or reuse
        </button>
      </div>

      <div style={CARD}>
        <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Group
        </span>
        <input
          type="text"
          value={groupName}
          maxLength={80}
          placeholder="Gurgaon ops"
          aria-label="Group name"
          onChange={(event) => setGroupName(event.target.value)}
          style={FIELD}
        />
        <div
          style={{
            maxHeight: "9rem",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "2px",
          }}
        >
          {staff.map((person) => (
            <label
              key={person.userId}
              style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "var(--ac-text-xs)" }}
            >
              <input
                type="checkbox"
                checked={members.includes(person.userId)}
                onChange={() => toggle(person.userId)}
              />
              {person.name}
              <span style={{ color: "var(--ac-ink-3)" }}>{person.kind}</span>
            </label>
          ))}
        </div>
        <button
          type="button"
          style={{ ...BUTTON, opacity: groupName.trim().length >= 3 && members.length > 0 && !pending ? 1 : 0.5 }}
          disabled={groupName.trim().length < 3 || members.length === 0 || pending}
          onClick={() =>
            startTransition(async () => {
              const outcome = await createTeamGroupAction({ name: groupName, userIds: members });
              setResult(outcome);
              if (outcome.ok) {
                setGroupName("");
                setMembers([]);
              }
            })
          }
        >
          Create group
        </button>
      </div>

      <div style={{ gridColumn: "1 / -1" }}>
        <Outcome result={result} />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Thread list                                                                */
/* -------------------------------------------------------------------------- */

export function TeamThreadList({ threads }: { threads: TeamThreadRow[] }) {
  if (threads.length === 0) {
    return (
      <p
        style={{
          padding: "12px",
          borderRadius: "var(--ac-radius)",
          border: "1px solid var(--ac-line)",
          background: "var(--ac-surface)",
          fontSize: "var(--ac-text-xs)",
          color: "var(--ac-ink-3)",
        }}
      >
        No team threads yet. Open a direct one above, or start a group.
      </p>
    );
  }

  return (
    <ul
      style={{
        overflow: "hidden",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface)",
      }}
    >
      {threads.map((thread) => (
        <li
          key={thread.id}
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "10px",
            padding: "10px 12px",
            borderTop: "1px solid var(--ac-line)",
          }}
        >
          <span
            style={{
              flex: "1 1 14rem",
              minWidth: 0,
              fontSize: "var(--ac-text-sm)",
              fontWeight: thread.unread ? 700 : 500,
              color: "var(--ac-ink)",
            }}
          >
            {thread.subject ?? (thread.others.join(", ") || "Just you")}
          </span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {thread.direct ? "Direct" : "Group"} · {thread.messageCount} message
            {thread.messageCount === 1 ? "" : "s"}
          </span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            <Timestamp value={thread.lastMessageAt ?? thread.createdAt} />
          </span>
          <Link
            href={`/admin/team-chat/${thread.id}/`}
            style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
          >
            Open
          </Link>
        </li>
      ))}
    </ul>
  );
}

/* -------------------------------------------------------------------------- */
/* Announcements                                                              */
/* -------------------------------------------------------------------------- */

export type AnnouncementRow = {
  id: string;
  subject: string | null;
  body: string;
  sentAt: Date;
  recipients: number;
  read: number;
  acknowledged: number;
  acknowledgedByMe: boolean;
  mine: boolean;
};

/**
 * Staff announcements, with the "Got it" button and the honest count.
 *
 * `acknowledged` and `recipients` both come from the server, counted off the
 * `ThreadParticipant` rows, so the list says how many people have pressed the
 * button and not how many have opened it. The plan's "done when" is that this
 * list is accurate; the thing that would make it inaccurate is treating a read
 * as an acknowledgement, so the two are never added together here.
 */
export function StaffAnnouncements({ rows }: { rows: AnnouncementRow[] }) {
  const [result, setResult] = useState<ThreadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (rows.length === 0) {
    return (
      <p
        style={{
          padding: "12px",
          borderRadius: "var(--ac-radius)",
          border: "1px solid var(--ac-line)",
          background: "var(--ac-surface)",
          fontSize: "var(--ac-text-xs)",
          color: "var(--ac-ink-3)",
        }}
      >
        No announcements.
      </p>
    );
  }

  return (
    <>
      <ul style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        {rows.map((row) => (
          <li
            key={row.id}
            style={{
              padding: "12px",
              borderRadius: "var(--ac-radius)",
              border: `1px solid ${row.acknowledgedByMe || row.mine ? "var(--ac-line)" : "var(--ac-orange-500)"}`,
              background: "var(--ac-surface)",
            }}
          >
            <p style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "8px" }}>
              <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink)" }}>
                {row.subject ?? "(no subject)"}
              </span>
              <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                <Timestamp value={row.sentAt} />
              </span>
            </p>
            <p
              style={{
                marginTop: "4px",
                fontSize: "var(--ac-text-sm)",
                whiteSpace: "pre-wrap",
                color: "var(--ac-ink-2)",
              }}
            >
              {row.body}
            </p>
            <div
              style={{
                marginTop: "8px",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "10px",
              }}
            >
              <span className="ac-num" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {row.acknowledged}/{row.recipients} acknowledged · {row.read} opened
              </span>
              <Link
                href={`/admin/broadcasts/${row.id}`}
                style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
              >
                Who has and has not
              </Link>
              {row.mine ? (
                <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  You sent this.
                </span>
              ) : row.acknowledgedByMe ? (
                <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ok)" }}>Got it ✓</span>
              ) : (
                <button
                  type="button"
                  style={BUTTON}
                  disabled={pending}
                  onClick={() => {
                    const form = new FormData();
                    form.append("threadId", row.id);
                    startTransition(async () => setResult(await acknowledgeBroadcastAction(form)));
                  }}
                >
                  Got it
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div style={{ marginTop: "8px" }}>
        <Outcome result={result} />
      </div>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Staff broadcast composer                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Announce to the whole active staff list.
 *
 * Behind `ReasonDialog` like the customer broadcast, and for the same reason:
 * the server gates it on `broadcast.send` plus an eight-character reason, and
 * there is no way to unsend it.
 */
export function StaffBroadcastComposer({ recipients }: { recipients: number }) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [asking, setAsking] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [result, setResult] = useState<ThreadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const ready = subject.trim().length >= 4 && body.trim().length >= 20 && recipients > 0;

  return (
    <div style={{ ...CARD, marginTop: "20px" }}>
      <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
        New announcement
      </span>
      <input
        type="text"
        value={subject}
        maxLength={160}
        placeholder="Friday standup moves to 10:00"
        aria-label="Announcement subject"
        onChange={(event) => setSubject(event.target.value)}
        style={FIELD}
      />
      <textarea
        value={body}
        rows={4}
        maxLength={5000}
        placeholder="Everyone has to press Got it, so say exactly what changes and from when."
        aria-label="Announcement message"
        onChange={(event) => setBody(event.target.value)}
        style={{ ...FIELD, resize: "vertical" }}
      />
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
          Announce to {recipients}
        </button>
        <Outcome result={result} />
      </div>

      <ReasonDialog
        open={asking}
        title={`Announce “${subject.trim() || "this"}” to ${recipients} colleagues`}
        detail="Every active staff member gets it and has to acknowledge it. It cannot be unsent."
        confirmLabel="Send announcement"
        tone="normal"
        onCancel={() => setAsking(false)}
        onConfirm={(reason) => {
          setDialogError(null);
          startTransition(async () => {
            const outcome = await sendStaffBroadcastAction({ subject, body, reason });
            setResult(outcome);
            if (outcome.ok) {
              setAsking(false);
              setSubject("");
              setBody("");
            } else {
              setDialogError(outcome.error);
            }
          });
        }}
        error={dialogError}
        busy={pending}
      />
    </div>
  );
}
