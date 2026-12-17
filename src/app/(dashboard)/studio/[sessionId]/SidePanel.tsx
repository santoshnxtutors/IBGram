"use client";

import { type CSSProperties, type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { ConnectionState, type Participant, type Room, RoomEvent } from "livekit-client";

import { ThreadView } from "@/components/threads/ThreadView";
import { tempId, type ThreadActions, type ThreadMessage } from "@/components/threads/types";
import {
  CHANNEL_TOPIC,
  type ChannelMessage,
  type HandState,
  type KeptDoubt,
  MAX_DOUBT_LENGTH,
  encodeMessage,
  handQueue,
  LOST_TEXT,
  mayPinDoubt,
  maySend,
  type OutgoingMessage,
  parseMessage,
} from "@/lib/studio/channel";
import type { ClassroomThread } from "@/lib/studio/classroom-chat";
import { MODERATION_TOPIC, fromTutor, parseModeration } from "@/lib/studio/moderation";
import { coalesce, reloadIfDeployed } from "@/lib/studio/poll";
import { recall, remember } from "@/lib/studio/remember";
import { sendRefusal, type Viewer } from "@/lib/threads/types";

import { recordChannelAction } from "./actions";
import { type PutOnBoard, photoPicture } from "./board-picture";
import { useKeptSignals } from "./useKeptSignals";
import { say, useRetell } from "./useRetell";

/**
 * Chat, raised hands and pinned doubts.
 *
 * §5.7.8 chose not to record, and was explicit that it costs real things —
 * dispute evidence, catch-up, any after-the-fact view of teaching. This panel
 * is most of the stated substitute: the transcript, the hand raises and the
 * doubts are what answers "the tutor never showed" or "nothing was covered"
 * when there is no video to look at.
 *
 * The chat is the class's Phase 7 thread (`classroom-chat.ts`), drawn by the
 * same `ThreadView` as every other conversation — so photos, files, voice
 * notes, replies, unsend and read receipts are the shared stack's, not a
 * second copy of them. The room's data channel only tells the other browsers
 * there is something new to read. Hands and doubts still travel on it whole,
 * and `recordChannelAction` keeps them.
 */

type Props = {
  room: Room;
  roomId: string;
  role: string;
  canPublish: boolean;
  /** Keyed by participant identity, for rendering a name rather than an id. */
  nameOf: (identity: string) => string;
  /**
   * Which half is on screen, chosen by the classroom's rail ("Chat" or
   * "Doubts"). It used to be a second tab row inside this panel, under a rail
   * tab that already said "Chat".
   */
  tab: "chat" | "doubts";
  /** On screen now, rather than mounted behind another panel. */
  shown?: boolean;
  /** What the room shows of this panel while it is out of sight. */
  onState?: (state: PanelState) => void;
  /** Filled with "raise or lower my hand", for the bar along the bottom. */
  handRef?: MutableRefObject<(() => void) | null>;
  /** Filled with "I'm lost": the bar's button, pinned as a doubt like a typed one. */
  lostRef?: MutableRefObject<(() => void) | null>;
  /** The tutor's: a photo from the chat onto a new board page. Nobody else is handed it. */
  onPutOnBoard?: PutOnBoard;
};

/** New lines and doubts from other people, how many of them have a hand up, and whether this person has. */
export type PanelState = { unread: number; doubts: number; hands: number; handUp: boolean };

/** When to try again to keep a doubt the room has already been shown. */
const KEEP_AGAIN_MS = [1_000, 4_000];

type Doubt = Extract<ChannelMessage, { kind: "doubt.pin" }> & { identity: string; mine: boolean };

/**
 * A line sent from here. `serverId` is set once the server has it, so the read
 * that brings the real row back retires this copy — not an earlier read that
 * started before the row existed.
 */
type Bubble = ThreadMessage & { serverId?: string };

/**
 * The shared thread components paint in shadcn's tokens; the classroom paints
 * in `--ac-*`, which is what follows the room into its dark theme. Re-pointed
 * here, the same bridge `tokens.css` builds for the console. Left alone, the
 * composer's text inherits the dark room's pale ink onto a light box and
 * cannot be read.
 *
 * `--ac-info` rather than the navy, because `--primary` is text here as well as
 * a fill, and the dark room's navy is 3.8:1 as text on its own surface.
 */
const ROOM_PALETTE = {
  "--card": "var(--ac-surface)",
  "--background": "var(--ac-surface-2)",
  "--foreground": "var(--ac-ink)",
  "--muted": "var(--ac-surface-2)",
  "--muted-foreground": "var(--ac-ink-2)",
  "--border": "var(--ac-line)",
  "--primary": "var(--ac-info)",
  "--primary-foreground": "var(--ac-surface)",
  "--destructive": "var(--ac-danger)",
  color: "var(--ac-ink)",
} as CSSProperties;

/**
 * The first line of every class chat, drawn rather than stored.
 *
 * It says what a student most needs to know before typing: this is kept, and
 * unsending does not unkeep it — the `chat` event is the record. It also means
 * the pane is never empty, because `ThreadView`'s own empty state promises that
 * every message "also reaches them by email", which is true of a tutoring
 * thread and false here.
 *
 * `mine`, so the first line from somebody else is never grouped under it and
 * keeps its author's name.
 */
function noticeFor(thread: ClassroomThread): ThreadMessage {
  return {
    id: "classroom-notice",
    senderId: "",
    body: "This chat is kept with the lesson record. Deleting a message removes it here, not from the record.",
    kind: "system",
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    meta: null,
    createdAt: thread.createdAt,
    readAt: null,
    deletedAt: null,
    replyTo: null,
    mine: true,
  };
}

/**
 * An incremental read laid over what is already drawn: a line with the same id
 * is replaced (read, or unsent), a new one is added, and all of it is put back
 * in the server's order.
 */
function mergeLines(known: readonly ThreadMessage[], changed: readonly ThreadMessage[]): ThreadMessage[] {
  const byId = new Map(known.map((line) => [line.id, line]));
  for (const line of changed) byId.set(line.id, line);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

function localBubble(senderId: string, fields: Partial<ThreadMessage>): Bubble {
  return {
    id: tempId(),
    senderId,
    body: "",
    kind: "text",
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    meta: null,
    createdAt: new Date().toISOString(),
    readAt: null,
    deletedAt: null,
    replyTo: null,
    mine: true,
    pending: true,
    ...fields,
  };
}

export function SidePanel({
  room,
  roomId,
  role,
  canPublish,
  nameOf,
  tab,
  shown = true,
  onState,
  handRef,
  lostRef,
  onPutOnBoard,
}: Props) {
  const { sessionId } = useParams<{ sessionId: string }>();
  const endpoint = `/studio/${sessionId}/chat/`;

  const [thread, setThread] = useState<ClassroomThread | null>(null);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [doubts, setDoubts] = useState<Doubt[]>([]);
  const [hands, setHands] = useState<HandState>(new Map());
  const draftKey = `ibgram.studio.doubt.${roomId}`;
  const [doubtDraft, setDoubtDraft] = useState(() => recall(draftKey) ?? "");
  const [doubtError, setDoubtError] = useState<string | null>(null);

  /** When the newest line this screen has shown was sent. Remembered, or a reload would call every line new. */
  const seenKey = `ibgram.studio.chat-seen.${roomId}`;
  const [seenAt, setSeenAt] = useState(() => recall(seenKey) ?? "");
  const seenDoubtsKey = `ibgram.studio.doubts-seen.${roomId}`;
  const [seenDoubts, setSeenDoubts] = useState(() => Number(recall(seenDoubtsKey)) || 0);
  if (shown && tab === "doubts" && seenDoubts !== doubts.length) setSeenDoubts(doubts.length);
  useEffect(() => remember(seenDoubtsKey, String(seenDoubts)), [seenDoubtsKey, seenDoubts]);

  /** The newest read started. An older one that answers late is dropped. */
  const latestRead = useRef(0);
  /** Where the last read left off. The next asks only for what changed since. */
  const cursor = useRef<string | null>(null);
  /** Every line drawn so far, which an incremental read is merged into. */
  const lines = useRef<ThreadMessage[]>([]);
  /** Whether the chat is on screen, kept by the observer below. */
  const onScreen = useRef(false);
  const chatRef = useRef<HTMLDivElement | null>(null);
  const doubtsRef = useRef<HTMLDivElement | null>(null);

  const me = room.localParticipant.identity;
  const myHandUp = hands.has(me);

  /* ---------------------------------------------------------------- the wire */

  const publish = useCallback(
    (message: OutgoingMessage, to?: string): boolean => {
      if (!maySend(message, { canPublish, role })) return false;
      say(room, CHANNEL_TOPIC, encodeMessage(message), to);
      return true;
    },
    [room, canPublish, role],
  );

  /** A doubt to the room, or to `to` alone. "I'm lost" only ever to a tutor's seat. */
  const sendPin = useCallback(
    (message: Extract<OutgoingMessage, { kind: "doubt.pin" }>, to?: Participant): boolean => {
      if (message.text !== LOST_TEXT) return publish(message, to?.identity);
      if (!maySend(message, { canPublish, role })) return false;
      for (const seat of to ? [to] : room.remoteParticipants.values()) {
        if (fromTutor(seat)) publish(message, seat.identity);
      }
      return true;
    },
    [publish, canPublish, role, room],
  );

  /** "The class thread changed." No text: the row is the message, this is the doorbell. */
  const ping = useCallback(() => {
    publish({ kind: "chat", id: crypto.randomUUID() });
  }, [publish]);

  /* ---------------------------------------------------------------- the chat */

  /** One read of the thread: the whole of it once, then only what changed since the last read. */
  const readOnce = useCallback(async () => {
    const mine = ++latestRead.current;
    const query = new URLSearchParams();
    if (onScreen.current && document.visibilityState === "visible") query.set("read", "1");
    if (cursor.current) query.set("since", cursor.current);
    const search = query.toString();
    try {
      const res = await fetch(search ? `${endpoint}?${search}` : endpoint, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      // Before the stale check: whoever sent those lines should see them read
      // even when a newer read here is the one that gets drawn.
      if (body?.marked > 0) ping();
      if (mine !== latestRead.current) return;
      if (!res.ok || !body?.thread) {
        setLoadError(body?.error ?? "The class chat could not be loaded.");
        return;
      }
      const loaded = body.thread as ClassroomThread;
      lines.current = cursor.current ? mergeLines(lines.current, loaded.messages) : loaded.messages;
      cursor.current = typeof body.cursor === "string" ? body.cursor : null;
      const newest = lines.current.at(-1)?.createdAt;
      if (newest && query.has("read")) {
        setSeenAt(newest);
        remember(seenKey, newest);
      }
      const arrived = new Set(lines.current.map((message) => message.id));
      setThread({ ...loaded, messages: lines.current });
      setLoadError(null);
      setBubbles((current) => current.filter((bubble) => !bubble.serverId || !arrived.has(bubble.serverId)));
    } catch {
      if (mine === latestRead.current) setLoadError("The class chat could not be loaded. Check your connection.");
    }
  }, [endpoint, ping, seenKey]);

  /**
   * One read at a time — every line rings every browser, and a burst of rings
   * folds into a single read after the one in flight.
   *
   * The coalescer is built on first use, inside the callback, not during
   * render: built in a `useMemo` it was handed a function that reads refs
   * while React was rendering, which is the `react-hooks/refs` failure.
   */
  const reader = useRef<{ of: () => Promise<void>; run: () => Promise<void> } | null>(null);
  const read = useCallback(() => {
    if (reader.current?.of !== readOnce) reader.current = { of: readOnce, run: coalesce(readOnce) };
    return reader.current.run();
  }, [readOnce]);

  // On mount, and again on a move into or out of a breakout: pings sent in the
  // other room never reached this one.
  useEffect(() => {
    void read();
  }, [read]);

  /**
   * Is the chat actually on screen?
   *
   * The panel stays mounted behind the other rails so that no line is missed,
   * which means "loaded" is not "seen". This decides whether a read may mark
   * lines read, and reads again the moment the chat comes into view so the
   * sender's ticks turn when somebody looked, not when a socket did.
   */
  useEffect(() => {
    const el = chatRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.some((entry) => entry.isIntersecting);
      const appeared = visible && !onScreen.current;
      onScreen.current = visible;
      if (appeared) void read();
    });
    observer.observe(el);
    const onTab = () => {
      if (document.visibilityState === "visible" && onScreen.current) void read();
    };
    document.addEventListener("visibilitychange", onTab);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onTab);
    };
  }, [read]);

  /** One optimistic bubble, one POST. A failure keeps the bubble, marked, holding what a retry needs. */
  const post = useCallback(
    async (bubble: Bubble, init: RequestInit) => {
      setBubbles((current) => [...current, bubble]);
      setSendError(null);
      try {
        const res = await fetch(endpoint, { method: "POST", ...init });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.message?.id) throw new Error(body?.error ?? "Could not send.");
        const serverId = String(body.message.id);
        setBubbles((current) => current.map((b) => (b.id === bubble.id ? { ...b, serverId } : b)));
        ping();
        await read();
      } catch (caught) {
        setBubbles((current) =>
          current.map((b) => (b.id === bubble.id ? { ...b, pending: false, failed: true } : b)),
        );
        setSendError(caught instanceof Error ? caught.message : "Could not send.");
      }
    },
    [endpoint, ping, read],
  );

  const sendText = useCallback(
    async (text: string, replyToId: string | null) => {
      const body = text.trim();
      if (!body) return;
      await post(localBubble(me, { body, retry: { text: body, replyToId } }), {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, replyToId }),
      });
    },
    [me, post],
  );

  const sendFile = useCallback(
    async (file: File, caption: string, replyToId: string | null) => {
      const image = file.type.startsWith("image/");
      const form = new FormData();
      form.set("file", file);
      if (caption) form.set("caption", caption);
      if (replyToId) form.set("replyToId", replyToId);
      await post(
        localBubble(me, {
          body: caption,
          kind: image ? "image" : file.type.startsWith("audio/") ? "audio" : "file",
          attachmentUrl: image ? URL.createObjectURL(file) : null,
          attachmentName: file.name,
          attachmentMime: file.type,
          attachmentSize: file.size,
          retry: { text: caption, file, replyToId },
        }),
        { body: form },
      );
    },
    [me, post],
  );

  const retryMessage = useCallback(
    async (message: ThreadMessage) => {
      if (!message.retry) return;
      setBubbles((current) => current.filter((b) => b.id !== message.id));
      const { text, file, replyToId } = message.retry;
      await (file ? sendFile(file, text, replyToId) : sendText(text, replyToId));
    },
    [sendFile, sendText],
  );

  const deleteMessage = useCallback(
    async (message: ThreadMessage) => {
      if (message.pending || message.failed) {
        setBubbles((current) => current.filter((b) => b.id !== message.id));
        return;
      }
      // Says what unsend does here: the line leaves the chat, the record keeps it.
      if (!window.confirm("Delete this message for everyone? The lesson record keeps it.")) return;
      const res = await fetch(`${endpoint}?message=${encodeURIComponent(message.id)}`, { method: "DELETE" }).catch(
        () => null,
      );
      if (!res?.ok) {
        const body = await res?.json().catch(() => null);
        setSendError(body?.error ?? "That message could not be deleted.");
        return;
      }
      ping();
      await read();
    },
    [endpoint, ping, read],
  );

  const actions: ThreadActions = useMemo(
    () => ({
      sendText,
      sendFile,
      deleteMessage,
      retryMessage,
      // ponytail: no typing indicator in the classroom; a ping per typing burst would add one.
      notifyTyping: () => {},
    }),
    [sendText, sendFile, deleteMessage, retryMessage],
  );

  /* ------------------------------------------------------- hands and doubts */

  /**
   * The doubts a reload took away, back from the record. One already drawn
   * from a live packet is not drawn twice: it is kept under the id it
   * travelled with. Somebody else's "I'm lost" only for a tutor, as live.
   */
  const restoreDoubts = useCallback(
    (kept: KeptDoubt[]) => {
      const restored: Doubt[] = kept
        .filter((doubt) => role === "tutor" || doubt.identity === me || doubt.text !== LOST_TEXT)
        .map((doubt) => ({
          kind: "doubt.pin",
          id: doubt.id,
          at: doubt.at,
          text: doubt.text,
          identity: doubt.identity,
          mine: doubt.identity === me,
        }));
      const known = new Set(restored.map((doubt) => doubt.id));
      setDoubts((drawn) => [...restored, ...drawn.filter((doubt) => !known.has(doubt.id))]);
    },
    [me, role],
  );
  const moveHand = useKeptSignals(roomId, setHands, restoreDoubts);
  /** A hand moved here with the line down, so nobody heard it. */
  const owedHand = useRef<"hand.raise" | "hand.lower" | null>(null);

  // A hand or a doubt sent into a dropped line reached nobody, and nor did one
  // sent while the tutor's was down. The other side draws each of them once.
  // To the room, only the hand move nobody heard: a reloaded page does not know
  // its hand yet, and saying "lowered" then took down a hand that was still up.
  useRetell(room, (to) => {
    if (!to) void read();
    const hand = to ? (myHandUp ? "hand.raise" : null) : owedHand.current;
    if (hand) publish({ kind: hand, id: crypto.randomUUID() }, to?.identity);
    if (!to) owedHand.current = null;
    for (const { id, text, mine } of doubts) if (mine) sendPin({ kind: "doubt.pin", id, text }, to);
  });

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      participant?: { identity?: string; attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic !== CHANNEL_TOPIC && topic !== MODERATION_TOPIC) return;

      /**
       * The sender is LiveKit's participant record, never anything inside the
       * payload. The SFU knows who sent a packet; the body is a claim, and
       * trusting it lets one student raise a hand or pin a doubt as somebody
       * else.
       */
      const identity = participant?.identity;
      if (!identity) return;

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }

      // The tutor took somebody's hand down. Without this the student's own
      // button still said "Lower hand" after the tutor had answered them.
      if (topic === MODERATION_TOPIC) {
        const moderation = parseModeration(body);
        if (moderation?.kind !== "hand.clear" || !fromTutor(participant)) return;
        moveHand({ identity: moderation.target, kind: "hand.lower", at: Date.now() });
        return;
      }

      const parsed: ChannelMessage | null = parseMessage(body);
      if (!parsed) return;

      if (parsed.kind === "chat") {
        void read();
        return;
      }
      if (parsed.kind === "hand.raise" || parsed.kind === "hand.lower") {
        moveHand({ identity, kind: parsed.kind, at: parsed.at });
        return;
      }
      const doubt = parsed;
      // Only from a seat that may pin one, by the role signed into its token:
      // a parent's would sit in the tutor's list as if the student had asked.
      if (!mayPinDoubt(participant?.attributes?.role ?? "")) return;
      setDoubts((current) =>
        current.some((line) => line.id === doubt.id) ? current : [...current, { ...doubt, identity, mine: false }],
      );
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, read, moveHand]);

  useEffect(() => {
    const el = doubtsRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [doubts.length, tab]);

  /** A hand: on the wire whole, and kept as the room's evidence. */
  const toggleHand = useCallback(() => {
    const kind = myHandUp ? "hand.lower" : "hand.raise";
    if (!publish({ kind, id: crypto.randomUUID() })) return;
    owedHand.current = room.state === ConnectionState.Connected ? null : kind;
    moveHand({ identity: me, kind, at: Date.now() });
    void recordChannelAction({ roomId, kind });
  }, [publish, room, me, myHandUp, roomId, moveHand]);

  useEffect(() => {
    if (!handRef) return;
    handRef.current = toggleHand;
    return () => {
      handRef.current = null;
    };
  }, [handRef, toggleHand]);

  /** One that could not be kept goes out again under its own id, so nobody is shown it twice. */
  const unkept = useRef<{ id: string; text: string } | null>(null);

  /**
   * A doubt is homework only once the server has it. The room is shown it at
   * once, and it is tried three times; after that it goes back in the box with
   * the reason, instead of sitting in the list looking pinned.
   *
   * Not `typed` for "I'm lost", which leaves the box holding whatever the
   * student was halfway through writing.
   */
  const pin = useCallback(
    async (text: string, typed: boolean) => {
      if (!text || !mayPinDoubt(role)) return;
      const id = unkept.current?.text === text ? unkept.current.id : crypto.randomUUID();
      if (!sendPin({ kind: "doubt.pin", id, text })) return;
      unkept.current = null;
      if (typed) setDoubtDraft("");
      setDoubtError(null);
      setDoubts((current) => [...current, { kind: "doubt.pin", id, text, at: Date.now(), identity: me, mine: true }]);

      for (const wait of [...KEEP_AGAIN_MS, null]) {
        try {
          await recordChannelAction({ roomId, kind: "doubt.pin", text, id });
          if (typed) remember(draftKey, "");
          return;
        } catch (error) {
          // Before the page reloads onto a new build, so the words are in the box when it is back.
          if (typed) remember(draftKey, text);
          if (reloadIfDeployed(error)) return;
          if (wait !== null) await new Promise((resolve) => setTimeout(resolve, wait));
        }
      }
      unkept.current = { id, text };
      setDoubts((current) => current.filter((doubt) => doubt.id !== id));
      setDoubtDraft((draft) => draft || text);
      setDoubtError("That doubt was not saved, so it is not homework yet. Check your connection and pin it again.");
    },
    [role, sendPin, me, roomId, draftKey],
  );
  const pinDoubt = () => pin(doubtDraft.trim(), true);

  useEffect(() => {
    if (!lostRef) return;
    lostRef.current = () => void pin(LOST_TEXT, false);
    return () => {
      lostRef.current = null;
    };
  }, [lostRef, pin]);

  /* ------------------------------------------------------------------ render */

  const viewer: Viewer = useMemo(() => ({ kind: "user", userId: me }), [me]);
  // The contract's own rule, over the roster the server already filtered.
  const refusal = thread ? sendRefusal(thread, thread.participants, viewer) : null;
  const canChat = canPublish && refusal === null;
  const messages = useMemo(
    () => (thread ? [noticeFor(thread), ...thread.messages, ...bubbles] : []),
    [thread, bubbles],
  );
  const queue = handQueue(hands);

  const unread = thread?.messages.filter((line) => !line.mine && !line.deletedAt && line.createdAt > seenAt).length ?? 0;
  const newDoubts = doubts.slice(seenDoubts).filter((doubt) => !doubt.mine).length;
  const othersHands = queue.filter((identity) => identity !== me).length;
  useEffect(() => {
    onState?.({ unread, doubts: newDoubts, hands: othersHands, handUp: myHandUp });
  }, [onState, unread, newDoubts, othersHands, myHandUp]);

  return (
    // Full width of the rail. `lg:w-80` held it at 320px inside a 384px rail,
    // so its right edge stopped 64px short of everything above it.
    <aside
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      {queue.length > 0 && (
        <div
          className="border-b px-3 py-2.5 text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-warn-50)", color: "var(--ac-ink)" }}
        >
          {/* Longest-waiting first — the only fair order for a queue. */}
          ✋ {queue.map(nameOf).join(", ")} {queue.length === 1 ? "has" : "have"} a question
        </div>
      )}

      {/* Hidden rather than unmounted on the Doubts tab, so a half-typed reply
          survives a look at the doubts. Below `lg` the rail is 18rem tall,
          and the thread's header would spend a third of it naming the class
          the reader is sitting in. */}
      <div
        ref={chatRef}
        className={`min-h-0 flex-1 flex-col max-lg:[&_header]:hidden ${tab === "chat" ? "flex" : "hidden"}`}
        style={ROOM_PALETTE}
      >
        {thread || !loadError ? (
          <ThreadView
            // Until the room connects this seat has no identity, and the thread's
            // rule read that as "not part of this conversation".
            thread={me ? thread : null}
            messages={messages}
            viewer={viewer}
            canSend={canChat}
            sendRefusal={refusal ?? (canPublish ? null : "observer-cannot-send")}
            actions={canChat ? actions : undefined}
            onPutOnBoard={
              onPutOnBoard &&
              ((message) => {
                if (message.attachmentUrl) onPutOnBoard(photoPicture(message.attachmentUrl), "Chat photo");
              })
            }
            error={sendError ?? loadError}
            onDismissError={() => {
              setSendError(null);
              setLoadError(null);
            }}
            loading={!thread || !me}
            className="flex min-h-0 flex-1 rounded-none! border-0!"
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
            <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => void read()}
              className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
              style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)", minHeight: 44 }}
            >
              Try again
            </button>
          </div>
        )}
      </div>

      <div className={`min-h-0 flex-1 flex-col ${tab === "doubts" ? "flex" : "hidden"}`}>
        {/* Spacing matched to the chat beside it: p-4 for the list (the chat's
            message area), p-2.5 for the composer (the chat's composer), so
            switching rails moves no edge. */}
        <div ref={doubtsRef} className="min-h-0 flex-1 overflow-y-auto p-4">
          {doubts.length === 0 && (
            <p className="py-6 text-center text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              No doubts pinned. A doubt pinned here becomes homework, with the board attached.
            </p>
          )}
          {doubts.map((line) => (
            <div key={line.id} className="mb-3 last:mb-0">
              <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                {line.mine ? "You" : nameOf(line.identity)}
              </p>
              <p
                className="whitespace-pre-wrap break-words text-[length:var(--ac-text-sm)]"
                style={{ color: "var(--ac-ink)" }}
              >
                {line.text}
              </p>
            </div>
          ))}
        </div>

        {canPublish ? (
          <div className="border-t p-2.5" style={{ borderColor: "var(--ac-line)" }}>
            <div className="flex items-center gap-2">
              <input
                value={doubtDraft}
                onChange={(event) => setDoubtDraft(event.target.value.slice(0, MAX_DOUBT_LENGTH))}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void pinDoubt();
                  }
                }}
                placeholder={role === "tutor" ? "What did the student ask?" : "What did not make sense?"}
                aria-label="Pin a doubt"
                className="min-h-11 min-w-0 flex-1 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
                style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
              />
              <button
                type="button"
                onClick={() => void pinDoubt()}
                disabled={!doubtDraft.trim() || !mayPinDoubt(role)}
                className="shrink-0 rounded-[var(--ac-radius-sm)] px-4 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
                style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
              >
                Pin
              </button>
            </div>

            {doubtError && (
              <p role="alert" className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-danger)" }}>
                {doubtError}
              </p>
            )}

            {role !== "student" && (
              <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
                {mayPinDoubt(role)
                  ? "Pin what the student asked out loud. It goes on their homework with the board attached, and the record keeps that you pinned it. Set other work in the lesson note."
                  : "Only the student, or the tutor for them, pins a doubt — it becomes the student's homework."}
              </p>
            )}
          </div>
        ) : (
          <p
            className="border-t p-2.5 text-[length:var(--ac-text-xs)] leading-5"
            style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}
          >
            You are observing. The room cannot see you, and you cannot type here.
          </p>
        )}
      </div>
    </aside>
  );
}
