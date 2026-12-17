"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, Loader2, X } from "lucide-react";

import { PersonAvatar } from "@/components/tutors/PersonAvatar";
import type { SendRefusal, Viewer } from "@/lib/threads/types";

import { Composer, ComposerDisabled } from "./Composer";
import { ReportDialog } from "./DashboardDialogs";
import { MessageBubble, useHydrated } from "./MessageBubble";
import {
  dayLabel,
  otherParticipants,
  threadTitle,
  type ThreadActions,
  type ThreadDetail,
  type ThreadMessage,
} from "./types";

export type ThreadViewProps = {
  thread: ThreadDetail | null;
  /** Server messages plus any optimistic bubbles, already in order. */
  messages: ThreadMessage[];
  viewer: Viewer;
  canSend: boolean;
  sendRefusal: SendRefusal | null;
  /** Omitted for a read-only observer: no composer, no reply, no delete, no report. */
  actions?: ThreadActions;
  /** First message that was still unread when the thread was opened. */
  firstUnreadId?: string | null;
  /** Earlier messages exist than the first one shown; `onLoadOlder` fetches a page. */
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  error?: string | null;
  onDismissError?: () => void;
  /** Mobile only: back to the thread list. */
  onBack?: () => void;
  /** Tapping the identity block. Omit and the header is not clickable. */
  onOpenProfile?: () => void;
  /** Meet, Close/Reopen, or the admin surface's Join. */
  headerActions?: ReactNode;
  /** A thread is selected but its detail has not arrived yet. */
  loading?: boolean;
  className?: string;
  /**
   * Replaces the bottom bar outright. The admin inbox passes its own text-only
   * staff reply (with canned replies), or its own reason there is none.
   */
  composer?: ReactNode;
  /** Messages somebody has reported, marked under the bubble for the safety team. */
  flaggedIds?: readonly string[];
  /** A photo onto the classroom board. Only the Studio tutor's chat passes it; without it no photo has the button. */
  onPutOnBoard?: (message: ThreadMessage) => void;
};

const PANE = "relative min-h-0 flex-col overflow-hidden rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-surface)]";
const FLASH = ["ring-2", "ring-[var(--ac-navy-500)]", "rounded-[var(--ac-radius)]"];

/**
 * The message pane: header, scroller, and the composer or the reason there
 * isn't one.
 *
 * Owns only what belongs to the pane itself — scroll position, the "N new"
 * counter, the reply being composed, the message being reported and the image
 * lightbox. Everything that outlives the pane (which thread is open, what the
 * server holds, optimistic bubbles) is the caller's, which is what lets the
 * admin inbox reuse this against a completely different API.
 *
 * All of that state belongs to ONE thread, so switching threads must clear it.
 * `ThreadsShell` does that with a `key` on this component rather than an
 * effect: an effect that zeroes the counters would then cascade into the
 * scroll effect below, which is a double render on every thread switch and is
 * exactly what `react-hooks/set-state-in-effect` exists to catch.
 */
export function ThreadView({
  thread,
  messages,
  viewer,
  canSend,
  sendRefusal,
  actions,
  firstUnreadId = null,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  error = null,
  onDismissError,
  onBack,
  onOpenProfile,
  headerActions,
  loading = false,
  className = "",
  composer,
  flaggedIds,
  onPutOnBoard,
}: ThreadViewProps) {
  const [replyTo, setReplyTo] = useState<ThreadMessage | null>(null);
  const [reporting, setReporting] = useState<ThreadMessage | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  /** Where the reader was when they asked for older messages, so the page grows above them instead of moving them. */
  const anchorRef = useRef<{ height: number; top: number } | null>(null);

  /**
   * The newest message when the reader scrolled away from the bottom.
   * Everything after it is what the "N new" badge counts — by id, not by how
   * many there were, so a page of older history loaded above is not "new".
   *
   * Derived into a badge rather than counted up inside the scroll effect, and
   * that is not a style choice: an effect that both writes `scrollTop` and
   * calls `setState` renders twice for every arriving message, which is what
   * `react-hooks/set-state-in-effect` is there to catch. Here the effect only
   * touches the DOM and every `setState` happens in an event handler.
   *
   * Recorded on leaving rather than on arriving, because arriving at the
   * bottom is not always an event: a thread short enough not to scroll, or one
   * whose first load pins itself, changes no scroll offset and fires no
   * `onScroll` at all. Leaving the bottom always does.
   */
  const [seenLastId, setSeenLastId] = useState<string | null>(messages[messages.length - 1]?.id ?? null);
  /**
   * Whether the reader is at the bottom, twice over.
   *
   * The ref is what the scroll effect reads, because the effect must not
   * re-run when the reader scrolls — that would yank them back down. The state
   * is what the badge reads, because a ref cannot be read during render. Both
   * are written in one place, the scroll handler, so they cannot diverge.
   */
  const [atBottom, setAtBottom] = useState(true);
  /** Day breaks are the reader's own calendar days; see `useHydrated`. */
  const hydrated = useHydrated();
  const seenAt = messages.findIndex((m) => m.id === seenLastId);
  const newBelow = atBottom || seenAt < 0 ? 0 : messages.length - 1 - seenAt;
  const newest = messages[messages.length - 1]?.id ?? null;

  /**
   * Stay pinned to the newest message only when the reader is already there.
   * Scrolled up reading history, they get a "N new" button instead of being
   * yanked to the bottom. Older history loaded above them keeps them where
   * they were.
   */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const anchor = anchorRef.current;
    if (anchor) {
      anchorRef.current = null;
      el.scrollTop = el.scrollHeight - anchor.height + anchor.top;
      return;
    }
    if (atBottomRef.current || messages[messages.length - 1]?.mine) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const loadOlder = () => {
    const el = scrollRef.current;
    if (el) anchorRef.current = { height: el.scrollHeight, top: el.scrollTop };
    onLoadOlder?.();
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    // Also set directly: a container that is not actually scrollable fires no
    // scroll event, and the badge would then never clear.
    atBottomRef.current = true;
    setAtBottom(true);
    setSeenLastId(newest);
  };

  /** Scroll a quoted message into view and flash it. */
  const jumpTo = (id: string) => {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add(...FLASH);
    setTimeout(() => el.classList.remove(...FLASH), 1200);
  };

  if (!thread) {
    return (
      <section className={`${PANE} ${className}`}>
        <div className="flex flex-1 items-center justify-center text-sm text-[var(--ac-ink-3)]">
          {loading ? <Loader2 className="size-5 animate-spin" /> : "Select a conversation"}
        </div>
      </section>
    );
  }

  const others = otherParticipants(thread.participants, viewer);
  const title = threadTitle(thread, viewer);
  const face = others[0];
  /**
   * More than one other person: say who each bubble is from. Staff always see
   * it — they read other people's conversations, where "them" means nobody.
   */
  const named = others.length > 1 || viewer.kind === "staff";
  const byId = new Map(thread.participants.map((p) => [p.userId, p]));
  /**
   * A line in a tutoring chat from somebody who is neither party is
   * operations, speaking after the visible join. The dashboards list only the
   * two parties, so unnamed it would read as the other party's own words.
   */
  const authorOf = (m: ThreadMessage) =>
    (named ? byId.get(m.senderId)?.name : undefined) ??
    (thread.kind === "tutoring" && !byId.has(m.senderId) ? "IB Gram operations" : undefined);
  /**
   * Reporting needs somebody to report TO. In a support thread the other side
   * already is operations, and a report there would put a complaint about the
   * team into the queue that team works — so it is offered in tutoring
   * threads only, and never to an observer (no `actions`).
   */
  const reportable = Boolean(actions) && thread.kind === "tutoring";
  const reported = reporting ? others.find((p) => p.userId === reporting.senderId) : undefined;

  const identity = (
    <>
      <span className="relative shrink-0">
        <PersonAvatar src={face?.avatarUrl ?? null} name={title} className="size-10 text-sm" />
        {face?.online && (
          <span
            className="absolute bottom-0 right-0 size-3 rounded-full border-2 border-[var(--ac-surface)] bg-[var(--ac-green-600)]"
            aria-label="Online"
          />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-semibold leading-tight text-[var(--ac-ink)]">{title}</span>
          {thread.permanent && (
            <span className="hidden shrink-0 rounded-[var(--ac-radius-sm)] bg-[var(--ac-ok-50)] px-1.5 py-0.5 text-[length:var(--ac-text-micro)] font-semibold uppercase tracking-wide text-[var(--ac-ok)] sm:inline">
              Booked
            </span>
          )}
        </span>
        <span className="block truncate text-xs text-[var(--ac-ink-3)]">
          {others.some((p) => p.typing) ? (
            <span className="font-semibold text-[var(--ac-navy-500)]">typing…</span>
          ) : face?.online ? (
            <span className="font-semibold text-[var(--ac-ok)]">Online</span>
          ) : onOpenProfile ? (
            "Tap for profile and class history"
          ) : (
            others.map((p) => p.name).join(", ")
          )}
        </span>
      </span>
    </>
  );

  return (
    <section className={`${PANE} ${className}`}>
      <header className="flex items-center gap-2 border-b border-[var(--ac-line)] px-2.5 py-2.5 sm:gap-3 sm:px-3">
        {onBack && (
          <button
            type="button"
            className="shrink-0 rounded-[var(--ac-radius-sm)] p-1 text-[var(--ac-ink-3)] hover:bg-[var(--ac-surface-2)] lg:hidden"
            onClick={onBack}
            aria-label="Back to chats"
          >
            <ArrowLeft className="size-5" />
          </button>
        )}
        {/* The whole identity block opens the contact panel, like every messenger. */}
        {onOpenProfile ? (
          <button
            type="button"
            onClick={onOpenProfile}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-[var(--ac-radius)] p-1 text-left transition-colors hover:bg-[var(--ac-surface-2)]"
            title="View profile"
          >
            {identity}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-3 p-1">{identity}</div>
        )}
        {headerActions}
      </header>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
          atBottomRef.current = near;
          // Mark the baseline on the way out, and only on the first scroll
          // event that leaves the bottom — later ones must not move it, or the
          // count would reset while the reader is still reading history.
          if (!near && atBottom) setSeenLastId(newest);
          // A no-op when unchanged, so scrolling about costs no extra renders.
          setAtBottom(near);
        }}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto bg-[var(--ac-canvas)] p-4"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          if (!actions || !canSend) return;
          e.preventDefault();
          for (const file of Array.from(e.dataTransfer.files)) actions.sendFile(file, "", replyTo?.id ?? null);
          setReplyTo(null);
        }}
      >
        {hasOlder && onLoadOlder && (
          <div className="flex justify-center pb-2">
            <button
              type="button"
              onClick={loadOlder}
              disabled={loadingOlder}
              className="rounded-full border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 py-1 text-xs font-semibold text-[var(--ac-ink-2)] transition-colors hover:bg-[var(--ac-surface-2)] disabled:opacity-60"
            >
              {loadingOlder ? "Loading earlier messages" : "Load earlier messages"}
            </button>
          </div>
        )}
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <PersonAvatar src={face?.avatarUrl ?? null} name={title} className="size-16 text-xl" />
            <div className="min-w-0">
              <p className="font-semibold text-[var(--ac-ink)]">{title}</p>
              <p className="mx-auto mt-1 max-w-xs text-sm text-[var(--ac-ink-2)]">
                {canSend && viewer.kind !== "staff"
                  ? `Say hello — photos, files and voice notes work here, and every message also reaches ${
                      face ? face.name.split(" ")[0] : "them"
                    } by email.`
                  : "Nothing has been said in this conversation yet."}
              </p>
            </div>
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = hydrated && (!prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt));
          // By sender, not by side: to staff every line is "not mine", and a
          // tutor's reply grouped under the student's would lose its name.
          const grouped =
            !newDay &&
            prev?.senderId === m.senderId &&
            prev.kind !== "system" &&
            !m.replyTo &&
            +new Date(m.createdAt) - +new Date(prev.createdAt) < 5 * 60_000;
          return (
            <div key={m.id}>
              {newDay && (
                <div className="sticky top-0 z-10 my-3 flex justify-center">
                  <span className="rounded-full border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 py-1 text-[length:var(--ac-text-micro)] font-semibold text-[var(--ac-ink-3)]">
                    {dayLabel(m.createdAt)}
                  </span>
                </div>
              )}
              {m.id === firstUnreadId && (
                <div className="my-3 flex items-center gap-2">
                  <span className="h-px min-w-0 flex-1 bg-[var(--ac-navy-500)]" />
                  <span className="rounded-full bg-[var(--ac-navy-50)] px-3 py-0.5 text-[length:var(--ac-text-micro)] font-semibold uppercase tracking-wide text-[var(--ac-navy-700)]">
                    New messages
                  </span>
                  <span className="h-px min-w-0 flex-1 bg-[var(--ac-navy-500)]" />
                </div>
              )}
              <MessageBubble
                message={m}
                grouped={grouped}
                authorName={authorOf(m)}
                onOpenImage={setLightbox}
                onReply={actions && canSend ? setReplyTo : undefined}
                onDelete={actions?.deleteMessage}
                onRetry={actions?.retryMessage}
                onReport={reportable ? setReporting : undefined}
                onJumpTo={jumpTo}
                onPutOnBoard={onPutOnBoard}
              />
              {flaggedIds?.includes(m.id) && (
                <p
                  className={`px-1 text-[length:var(--ac-text-micro)] font-semibold text-[var(--ac-danger)] ${
                    m.mine ? "text-right" : ""
                  }`}
                >
                  Reported
                </p>
              )}
            </div>
          );
        })}
      </div>

      {newBelow > 0 && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-24 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-[var(--ac-navy-500)] px-3.5 py-2 text-xs font-semibold text-[var(--ac-ink-on-fill)]"
          style={{ boxShadow: "var(--ac-shadow-overlay)" }}
        >
          <ArrowDown className="size-3.5" /> {newBelow} new message{newBelow > 1 ? "s" : ""}
        </button>
      )}

      {composer !== undefined ? (
        composer
      ) : actions && canSend ? (
        <Composer
          error={error}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onText={async (text) => {
            const id = replyTo?.id ?? null;
            setReplyTo(null);
            await actions.sendText(text, id);
          }}
          onFile={async (file) => {
            const id = replyTo?.id ?? null;
            setReplyTo(null);
            await actions.sendFile(file, "", id);
          }}
          onTyping={actions.notifyTyping}
          onDismissError={() => onDismissError?.()}
        />
      ) : (
        <ComposerDisabled refusal={sendRefusal} />
      )}

      {reporting && (
        <ReportDialog
          messageId={reporting.id}
          // Only the other person can be blocked. A line from anybody else in
          // a tutoring thread — an operations reply — is reported, not blocked.
          senderName={reported ? reported.name.split(" ")[0] || reported.name : "The sender"}
          canBlock={Boolean(reported)}
          onClose={() => setReporting(null)}
        />
      )}

      {lightbox && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-[color-mix(in_srgb,var(--ac-navy-900)_88%,transparent)] p-4"
          onClick={() => setLightbox(null)}
          role="dialog"
          aria-label="Image preview"
        >
          <button type="button" className="absolute right-4 top-4 text-[var(--ac-ink-on-fill)]" aria-label="Close">
            <X className="size-7" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={lightbox} alt="" className="max-h-full max-w-full rounded-[var(--ac-radius)] object-contain" />
        </div>
      )}
    </section>
  );
}
