"use client";

/**
 * The student and tutor messaging surface.
 *
 * Two of the three surfaces in §5.4 of the admin plan. It owns everything that
 * talks to `/api/chat/*` — the list, the detail, the live stream and the poll
 * that stands in for it, optimistic bubbles, the chime and the tab badge — and
 * hands `ThreadsShell` plain data and callbacks. The admin inbox will be a
 * sibling of this file against a different API, with `actions` omitted and
 * `canSend` false.
 *
 * The legacy API still speaks `Conversation`: one counterparty per thread,
 * reported as `other`. That is mapped to a participant list here so the shell
 * only ever sees the Phase 7 shape, which is also how the privacy rule stays
 * in one place — `visibleParticipants()` filters the list, for every surface.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";

import { UNREAD_CHANGED_EVENT } from "@/components/dashboard/Sidebar";
import { EmptyInvite, tutorButton } from "@/components/tutor";
import { backoff } from "@/lib/threads/stream";
import { sendRefusal as refusalFor, type Viewer } from "@/lib/threads/types";

import { ContactPanel, NewChatDialog, StartClassButton, SupportButton } from "./DashboardDialogs";
import { threadToOpen } from "./deep-link";
import { ThreadsShell } from "./ThreadsShell";
import {
  chime,
  mergeMessages,
  tempId,
  type ThreadActions,
  type ThreadDetail,
  type ThreadMessage,
  type ThreadParticipantView,
  type ThreadSummary,
} from "./types";

/* -------------------------------------------------------------------------- */
/* What /api/chat/* returns today                                             */
/* -------------------------------------------------------------------------- */

type ApiParty = {
  id: string;
  name: string;
  email?: string;
  avatarUrl: string | null;
  online?: boolean;
  typing?: boolean;
};

type ApiSummary = {
  id: string;
  viewerRole: "student" | "tutor";
  status: string;
  permanent: boolean;
  lastMessageAt: string | null;
  unread: number;
  other: ApiParty;
  preview: string | null;
  previewMine: boolean;
  /** Set on a support thread or an announcement, absent on a tutoring one, in both read modes. */
  kind?: "support" | "broadcast";
};

type ApiDetail = {
  id: string;
  viewerRole: "student" | "tutor";
  status: string;
  permanent: boolean;
  /** First message that was still unread when the thread was opened. */
  firstUnreadId: string | null;
  /** There are messages before the first one loaded. */
  hasOlder: boolean;
  other: ApiParty;
  messages: ThreadMessage[];
};

/**
 * The poll that stands in for the stream while it is down: 5 s, doubling to a
 * minute while it finds nothing, jittered so a restart's tabs do not ask
 * together.
 */
const POLL_BASE_MS = 5_000;
const POLL_MAX_MS = 60_000;
/**
 * With the stream up the open thread is still re-read this often. Read
 * receipts and unsends change a row without adding one, and a stream held by
 * another server process does not hear of them.
 */
const BACKSTOP_MS = 60_000;
/** A stream refused outright (signed out, server busy) is reopened by hand: 30 s doubling to 5 minutes. */
const REOPEN_BASE_MS = 30_000;
const REOPEN_MAX_MS = 300_000;

/**
 * Stand-in for the viewer's own user id until `/api/auth/me` answers.
 *
 * The API has already authorised this viewer — it would not have returned the
 * thread otherwise — so the self row must exist from the first paint. Leaving
 * it out instead would make `sendRefusal()` answer "not-a-participant" for a
 * moment and flash a greyed composer at somebody who can perfectly well post.
 */
const SELF = "self";

function participantsOf(
  other: ApiParty,
  viewerRole: "student" | "tutor",
  viewerId: string,
): ThreadParticipantView[] {
  return [
    {
      userId: other.id,
      role: viewerRole === "tutor" ? "student" : "tutor",
      invisible: false,
      leftAt: null,
      name: other.name,
      email: other.email,
      avatarUrl: other.avatarUrl,
      online: other.online,
      typing: other.typing,
    },
    {
      userId: viewerId,
      role: viewerRole,
      invisible: false,
      leftAt: null,
      name: "You",
      avatarUrl: null,
      isSelf: true,
    },
  ];
}

/**
 * One page of a thread: the newest with no `query`, `?after=<id>` for what came
 * since, `?before=<id>` for older history. Fetch only; merging it into the
 * screen is `applyPage`, so the first load can do that from a callback rather
 * than from an effect body.
 */
async function requestPage(id: string, query = ""): Promise<ApiDetail | null> {
  const res = await fetch(`/api/chat/conversations/${id}/${query}`, { cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  return (await res.json()).conversation as ApiDetail;
}

/** Shared by the student and tutor dashboards; the API decides what the viewer can see. */
export function DashboardThreads() {
  const [list, setList] = useState<ApiSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ApiDetail | null>(null);
  const [pending, setPending] = useState<ThreadMessage[]>([]);
  const [firstUnreadId, setFirstUnreadId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [showNewChat, setShowNewChat] = useState(false);
  const [isTutor, setIsTutor] = useState(false);
  const [viewerId, setViewerId] = useState(SELF);
  const [presence, setPresence] = useState<{ online: boolean; typing: boolean } | null>(null);
  const lastSeenIdRef = useRef<string | null>(null);
  /** The detail as last rendered, for the timers that need its newest id. */
  const detailRef = useRef<ApiDetail | null>(null);
  const listTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const readTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** A thread with the other side's messages on screen unread, while the tab was hidden. */
  const owedRead = useRef<string | null>(null);

  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  const loadList = useCallback(async () => {
    try {
      const res = await fetch("/api/chat/conversations/", { cache: "no-store" });
      if (!res.ok) return;
      const body = await res.json();
      const rows: ApiSummary[] = body.conversations ?? [];
      setList(rows);
      if (rows.some((c) => c.viewerRole === "tutor")) setIsTutor(true);
      setActiveId((cur) => cur ?? threadToOpen(window.location.search, rows.map((c) => c.id)));
    } finally {
      setLoading(false);
    }
  }, []);

  /** A send, an arrival and a read can all move the list at once; one fetch covers them. */
  const refreshList = useCallback(() => {
    clearTimeout(listTimer.current);
    listTimer.current = setTimeout(() => void loadList(), 1_000);
  }, [loadList]);

  /**
   * Tells the server the viewer has seen the other side's messages — once the
   * tab is actually being looked at, and once for a burst of arrivals. This
   * used to ride on every five-second GET as an UPDATE across the thread.
   */
  const markRead = useCallback(
    (id: string) => {
      clearTimeout(readTimer.current);
      readTimer.current = setTimeout(() => {
        if (document.hidden) {
          owedRead.current = id;
          return;
        }
        owedRead.current = null;
        void fetch(`/api/chat/conversations/${id}/read/`, { method: "POST" })
          .catch(() => {})
          .then(() => {
            refreshList();
            // The shell's badge: a read sends no stream frame for it to hear.
            window.dispatchEvent(new Event(UNREAD_CHANGED_EVENT));
          });
      }, 500);
    },
    [refreshList],
  );

  /** Merges a fetched page into what is on screen, and marks the other side's messages read. */
  const applyPage = useCallback(
    (id: string, query: string, convo: ApiDetail) => {
      setDetail((cur) =>
        !cur || cur.id !== id
          ? convo
          : {
              ...convo,
              // Only a page reaching back says what is older than everything loaded.
              hasOlder: query.startsWith("?before=") ? convo.hasOlder : cur.hasOlder,
              messages: mergeMessages(cur.messages, convo.messages),
            },
      );
      if (convo.messages.some((m) => !m.mine && !m.readAt)) markRead(id);
    },
    [markRead],
  );

  /** Fetches a page of a thread (see `requestPage`) and merges it into what is on screen. */
  const fetchPage = useCallback(
    async (id: string, query = ""): Promise<ApiDetail | null> => {
      const convo = await requestPage(id, query);
      if (convo) applyPage(id, query, convo);
      return convo;
    },
    [applyPage],
  );

  useEffect(() => {
    loadList();
    // The tutor-only actions must show even before the first thread exists.
    fetch("/api/auth/me/", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        const user = b?.data?.user;
        if (user?.id) setViewerId(user.id);
        setIsTutor(user?.accountType === "tutor");
      })
      .catch(() => {});
  }, [loadList]);

  // The first page of a newly opened thread. Only this load draws the "new messages" line.
  useEffect(() => {
    if (!activeId) return;
    let current = true;
    void requestPage(activeId).then((convo) => {
      // A late page for a thread the viewer has since left would replace the one now open.
      if (!current || !convo) return;
      applyPage(activeId, "", convo);
      if (convo.firstUnreadId) setFirstUnreadId((cur) => cur ?? convo.firstUnreadId);
    });
    return () => {
      current = false;
    };
  }, [activeId, applyPage]);

  /**
   * Live updates for the open thread: the stream first, a poll only while it
   * is down.
   *
   * The poll used to run every five seconds beside the stream whatever the
   * stream did — two requests per open thread, each re-reading up to 500
   * messages and writing read marks. Now, while the stream has said `ready`,
   * the thread is only re-read once a minute for receipts and unsends. When it
   * drops, the page asks for what came after its newest message, starting at
   * five seconds and backing off to a minute while nothing arrives, until the
   * stream is back. Every `ready` after the first is a reconnect, and asks
   * once for what arrived during the gap.
   */
  useEffect(() => {
    if (!activeId) return;
    const id = activeId;
    let stopped = false;
    let live = false;
    let opened = false;
    let attempt = 0;
    let refused = 0;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | null = null;

    const catchUp = async () => {
      const current = detailRef.current;
      const newest = current?.id === id ? current.messages[current.messages.length - 1]?.id : undefined;
      const page = await fetchPage(id, newest ? `?after=${encodeURIComponent(newest)}` : "");
      attempt = page && page.messages.length > 0 ? 0 : attempt + 1;
    };

    const schedule = () => {
      clearTimeout(pollTimer);
      if (stopped) return;
      pollTimer = setTimeout(
        async () => {
          if (!document.hidden) await (live ? fetchPage(id) : catchUp());
          schedule();
        },
        live ? BACKSTOP_MS : backoff(attempt, POLL_BASE_MS, POLL_MAX_MS),
      );
    };

    const connect = () => {
      if (stopped) return;
      let stream: EventSource;
      try {
        stream = new EventSource(`/api/threads/stream/?c=${encodeURIComponent(id)}`);
      } catch {
        return; // No EventSource here: the poll is the whole feature.
      }
      source = stream;

      stream.addEventListener("ready", () => {
        live = true;
        refused = 0;
        if (opened) void catchUp();
        opened = true;
        schedule();
      });

      stream.addEventListener("message", (event) => {
        let row: ThreadMessage;
        try {
          row = { ...(JSON.parse(event.data) as ThreadMessage), mine: false };
        } catch {
          return;
        }
        // Keyed by id, so a message already on screen is a no-op.
        setDetail((cur) => {
          if (!cur || cur.id !== id || cur.messages.some((m) => m.id === row.id)) return cur;
          // The frame carries the quoted message's id; the quote is drawn from the copy on screen.
          const quoted = row.replyToId ? cur.messages.find((m) => m.id === row.replyToId) : undefined;
          const replyTo = quoted
            ? { id: quoted.id, body: quoted.body, kind: quoted.kind, mine: quoted.mine, deletedAt: quoted.deletedAt }
            : null;
          return { ...cur, messages: mergeMessages(cur.messages, [{ ...row, replyTo }]) };
        });
        markRead(id);
        refreshList();
      });

      // One of the viewer's other threads moved.
      stream.addEventListener("activity", refreshList);
      // A read receipt or an unsend in this thread.
      stream.addEventListener("refresh", () => void fetchPage(id));

      // A custom event name is typed as a bare `Event`; only `message` carries
      // `data` in the DOM types, so the cast is how any named SSE frame is read.
      stream.addEventListener("presence", (event) => {
        try {
          setPresence(JSON.parse((event as MessageEvent<string>).data) as { online: boolean; typing: boolean });
        } catch {
          /* a malformed frame is not worth breaking the header over */
        }
      });

      stream.addEventListener("error", () => {
        // Down: poll, backing off, until `ready` again. EventSource retries a
        // drop by itself, on the jittered `retry:` the route sent.
        if (live) {
          live = false;
          attempt = 0;
          schedule();
        }
        // Refused outright (signed out, not found, server busy): EventSource
        // will not try again, so a new one is opened later, also jittered.
        if (stream.readyState === EventSource.CLOSED && !stopped) {
          clearTimeout(reopenTimer);
          reopenTimer = setTimeout(connect, backoff(refused++, REOPEN_BASE_MS, REOPEN_MAX_MS));
        }
      });
    };

    schedule();
    connect();

    return () => {
      stopped = true;
      clearTimeout(pollTimer);
      clearTimeout(reopenTimer);
      source?.close();
      setPresence(null);
    };
  }, [activeId, fetchPage, markRead, refreshList]);

  // Messages that arrived while the tab was hidden are marked read when it is looked at.
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden && owedRead.current) markRead(owedRead.current);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [markRead]);

  // A new message from the other side: chime, and badge the tab title.
  useEffect(() => {
    const last = detail?.messages[detail.messages.length - 1];
    const previous = lastSeenIdRef.current;
    lastSeenIdRef.current = last?.id ?? null;
    if (previous && last && last.id !== previous && !last.mine) chime();
  }, [detail?.messages]);

  useEffect(() => {
    const total = list.reduce((sum, c) => sum + c.unread, 0);
    const base = document.title.replace(/^\(\d+\)\s*/, "");
    document.title = total > 0 ? `(${total}) ${base}` : base;
  }, [list]);

  const openThread = useCallback((id: string) => {
    setActiveId(id);
    setDetail(null);
    setPending([]);
    setFirstUnreadId(null);
    setShowProfile(false);
    setError(null);
  }, []);

  /** The server has the message: it takes the place of its optimistic bubble. */
  const settle = useCallback(
    (id: string, message: ThreadMessage | undefined, temp?: string) => {
      if (message) {
        setDetail((cur) => (cur && cur.id === id ? { ...cur, messages: mergeMessages(cur.messages, [message]) } : cur));
      }
      if (temp) setPending((p) => p.filter((m) => m.id !== temp));
      refreshList();
    },
    [refreshList],
  );

  /** Earlier history, a page at a time. */
  const loadOlder = useCallback(async () => {
    const cur = detailRef.current;
    const oldest = cur?.messages[0]?.id;
    if (!cur || !cur.hasOlder || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    await fetchPage(cur.id, `?before=${encodeURIComponent(oldest)}`);
    setLoadingOlder(false);
  }, [fetchPage, loadingOlder]);

  /** Sends text; the optimistic bubble gives way to the server's copy. */
  const sendText = useCallback(
    async (text: string, replyToId: string | null) => {
      if (!activeId || !text.trim()) return;
      const id = activeId;
      const temp: ThreadMessage = {
        id: tempId(), senderId: viewerId, body: text.trim(), kind: "text", attachmentUrl: null, attachmentName: null,
        attachmentMime: null, attachmentSize: null, meta: null, createdAt: new Date().toISOString(), readAt: null,
        deletedAt: null, replyTo: null, mine: true, pending: true, retry: { text, replyToId },
      };
      setPending((p) => [...p, temp]);
      setError(null);
      try {
        const res = await fetch(`/api/chat/conversations/${id}/messages/`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: text, replyToId }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Could not send.");
        settle(id, body.message, temp.id);
      } catch (caught) {
        setPending((p) => p.map((m) => (m.id === temp.id ? { ...m, pending: false, failed: true } : m)));
        setError(caught instanceof Error ? caught.message : "Could not send.");
      }
    },
    [activeId, viewerId, settle],
  );

  /**
   * Uploads a photo, file or voice note straight into the thread.
   *
   * The file is the request body, which the server writes to disk as it
   * arrives; a caption and a quoted message ride in the query.
   */
  const sendFile = useCallback(
    async (file: File, caption = "", replyToId: string | null = null) => {
      if (!activeId) return;
      const id = activeId;
      const isImage = file.type.startsWith("image/");
      const temp: ThreadMessage = {
        id: tempId(), senderId: viewerId, body: caption, kind: isImage ? "image" : file.type.startsWith("audio/") ? "audio" : "file",
        attachmentUrl: isImage ? URL.createObjectURL(file) : null, attachmentName: file.name, attachmentMime: file.type,
        attachmentSize: file.size, meta: null, createdAt: new Date().toISOString(), readAt: null, deletedAt: null,
        replyTo: null, mine: true, pending: true, retry: { text: caption, file, replyToId },
      };
      setPending((p) => [...p, temp]);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (caption) params.set("caption", caption);
        if (replyToId) params.set("replyToId", replyToId);
        const query = params.toString();
        const res = await fetch(`/api/chat/conversations/${id}/attachments/${query ? `?${query}` : ""}`, {
          method: "POST",
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-File-Name": encodeURIComponent(file.name),
          },
          body: file,
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Upload failed.");
        settle(id, body.message, temp.id);
      } catch (caught) {
        setPending((p) => p.map((m) => (m.id === temp.id ? { ...m, pending: false, failed: true } : m)));
        setError(caught instanceof Error ? caught.message : "Upload failed.");
      }
    },
    [activeId, viewerId, settle],
  );

  /** Re-sends a bubble that failed, and drops the failed copy. */
  const retryMessage = useCallback(
    async (message: ThreadMessage) => {
      if (!message.retry) return;
      setPending((p) => p.filter((m) => m.id !== message.id));
      const { text, file, replyToId } = message.retry;
      if (file) await sendFile(file, text, replyToId);
      else await sendText(text, replyToId);
    },
    [sendFile, sendText],
  );

  const deleteMessage = useCallback(
    async (message: ThreadMessage) => {
      if (!activeId) return;
      if (message.failed || message.pending) {
        setPending((p) => p.filter((m) => m.id !== message.id));
        return;
      }
      if (!window.confirm("Delete this message for everyone?")) return;
      const id = activeId;
      const res = await fetch(`/api/chat/conversations/${id}/messages/${message.id}/`, { method: "DELETE" }).catch(
        () => null,
      );
      if (!res?.ok) return;
      // Emptied in place, as the server has it: the row keeps its spot in the thread.
      const gone = { ...message, body: "", attachmentUrl: null, meta: null, deletedAt: new Date().toISOString() };
      settle(id, gone);
    },
    [activeId, settle],
  );

  const notifyTyping = useCallback(() => {
    if (!activeId) return;
    fetch(`/api/chat/conversations/${activeId}/typing/`, { method: "POST" }).catch(() => {});
  }, [activeId]);

  const startClass = async (
    startsAt: string | null,
    minutes: number,
    note: string,
    subject: string,
  ) => {
    if (!activeId) return;
    const id = activeId;
    setError(null);
    const res = await fetch(`/api/chat/conversations/${id}/class/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startsAt, minutes, note, subject }),
    });
    const body = await res.json();
    if (!res.ok) {
      setError(body.error ?? "Could not schedule the class.");
      return;
    }
    settle(id, body.message);
  };

  const setStatus = async (status: "active" | "closed") => {
    if (!activeId) return;
    const id = activeId;
    const res = await fetch(`/api/chat/conversations/${id}/`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) setDetail((cur) => (cur && cur.id === id ? { ...cur, status } : cur));
    refreshList();
  };

  const startChat = async (payload: { studentId?: string; email?: string }) => {
    const res = await fetch("/api/chat/conversations/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) return body.error ?? "Could not start the chat.";
    await loadList();
    openThread(body.conversationId);
    setShowNewChat(false);
    return null;
  };

  /* ---------------------------------------------------------------------- */
  /* Mapping into the Phase 7 shapes                                        */
  /* ---------------------------------------------------------------------- */

  const viewer: Viewer = useMemo(() => ({ kind: "user", userId: viewerId }), [viewerId]);

  const threads: ThreadSummary[] = useMemo(
    () =>
      list.map((c) => ({
        id: c.id,
        // The API's own word for it. Hardcoding "tutoring" here once meant the
        // list's Support tag never rendered, and would now offer "Report" on a
        // reply from operations — inside the conversation with operations.
        kind: c.kind ?? "tutoring",
        subject: null,
        status: c.status,
        permanent: c.permanent,
        lastMessageAt: c.lastMessageAt,
        unread: c.unread,
        participants: participantsOf(c.other, c.viewerRole, viewerId),
        preview: c.preview,
        previewMine: c.previewMine,
      })),
    [list, viewerId],
  );

  // The detail payload carries no kind, so it is read from the list row the
  // thread was opened from.
  const detailKind = detail ? (list.find((c) => c.id === detail.id)?.kind ?? "tutoring") : "tutoring";

  const thread: ThreadDetail | null = useMemo(
    () =>
      detail
        ? {
            id: detail.id,
            kind: detailKind,
            subject: null,
            status: detail.status,
            permanent: detail.permanent,
            // The stream's presence frame wins over the last page's copy
            // when it is there, and is simply absent when it is not.
            participants: participantsOf(
              presence ? { ...detail.other, ...presence } : detail.other,
              detail.viewerRole,
              viewerId,
            ),
            messages: detail.messages,
          }
        : null,
    [detail, detailKind, viewerId, presence],
  );

  const messages = useMemo(() => [...(thread?.messages ?? []), ...pending], [thread?.messages, pending]);

  // The reason, not a boolean: a closed thread and a left thread read
  // differently to the person looking at the greyed box.
  const refusal = thread ? refusalFor(thread, thread.participants, viewer) : null;

  const actions: ThreadActions = useMemo(
    () => ({ sendText, sendFile, deleteMessage, retryMessage, notifyTyping }),
    [sendText, sendFile, deleteMessage, retryMessage, notifyTyping],
  );

  const viewerRole = detail?.viewerRole ?? (isTutor ? "tutor" : "student");

  return (
    <ThreadsShell
      viewerRole={viewerRole}
      viewer={viewer}
      threads={threads}
      activeId={activeId}
      onSelect={(id) => (id === null ? setActiveId(null) : openThread(id))}
      thread={thread}
      messages={messages}
      canSend={refusal === null}
      sendRefusal={refusal}
      actions={actions}
      firstUnreadId={firstUnreadId}
      hasOlder={detail?.hasOlder ?? false}
      loadingOlder={loadingOlder}
      onLoadOlder={loadOlder}
      error={error}
      onDismissError={() => setError(null)}
      onOpenProfile={() => setShowProfile(true)}
      loading={loading}
      detailLoading={activeId !== null && thread === null}
      headerActions={
        <>
          {viewerRole === "tutor" && thread?.status === "active" && <StartClassButton onCreate={startClass} />}
          {viewerRole === "tutor" && thread && (
            <button
              type="button"
              {...tutorButton("ghost", "shrink-0")}
              onClick={() => setStatus(thread.status === "active" ? "closed" : "active")}
            >
              {thread.status === "active" ? "Close" : "Reopen"}
            </button>
          )}
        </>
      }
      listActions={
        <>
          <SupportButton compact />
          {isTutor && (
            <button
              type="button"
              onClick={() => setShowNewChat(true)}
              title="New chat"
              aria-label="New chat"
              className="grid size-10 shrink-0 place-items-center rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] text-[var(--ac-ink-on-fill)] transition-colors hover:bg-[var(--ac-navy-700)]"
            >
              <Plus className="size-5" />
            </button>
          )}
        </>
      }
      emptyState={
        <EmptyInvite
          title="No conversations yet"
          action={
            <>
              {isTutor && (
                <button type="button" {...tutorButton("primary")} onClick={() => setShowNewChat(true)}>
                  <Plus className="size-4" /> Start a chat with a student
                </button>
              )}
              <SupportButton />
            </>
          }
        >
          A thread opens as soon as a demo class is confirmed, and stays open permanently once a tutor is booked.
        </EmptyInvite>
      }
    >
      {showProfile && activeId && <ContactPanel conversationId={activeId} onClose={() => setShowProfile(false)} />}
      {showNewChat && <NewChatDialog onClose={() => setShowNewChat(false)} onStart={startChat} onOpen={openThread} />}
    </ThreadsShell>
  );
}
