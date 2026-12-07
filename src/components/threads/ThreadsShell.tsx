"use client";

import type { ReactNode } from "react";
import { Eye, Loader2 } from "lucide-react";

import type { SendRefusal, Viewer } from "@/lib/threads/types";

import { ThreadList } from "./ThreadList";
import { ThreadView } from "./ThreadView";
import type {
  ThreadActions,
  ThreadDetail,
  ThreadMessage,
  ThreadSummary,
  ViewerRole,
} from "./types";

export type ThreadsShellProps = {
  /** Which surface this is. Drives the observer marker, nothing else. */
  viewerRole: ViewerRole;
  /**
   * Who is looking, in the server contract's own shape.
   *
   * Passed straight to `visibleParticipants()`, so a staff viewer holding
   * `convos.view` sees the invisible observer rows and a student never can.
   * This is the privacy rule, not a display preference.
   */
  viewer: Viewer;

  threads: ThreadSummary[];
  activeId: string | null;
  onSelect: (id: string | null) => void;

  thread: ThreadDetail | null;
  /** Server messages plus optimistic bubbles, in order. */
  messages: ThreadMessage[];

  /** False renders the composer as a greyed bar explaining `sendRefusal`. */
  canSend: boolean;
  sendRefusal: SendRefusal | null;
  /** Omit for a read-only observer: no composer, no reply, no delete. */
  actions?: ThreadActions;

  firstUnreadId?: string | null;
  /** Earlier messages exist than the first one shown; `onLoadOlder` fetches a page. */
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  error?: string | null;
  onDismissError?: () => void;
  onOpenProfile?: () => void;

  /** Rendered in the thread header: Meet, Close/Reopen, admin Join. */
  headerActions?: ReactNode;
  /** Rendered in the list's search row: "+", "Message operations", filters. */
  listActions?: ReactNode;

  /** The list has not loaded yet. */
  loading?: boolean;
  /** A thread is selected but its messages have not arrived. */
  detailLoading?: boolean;
  /** Shown instead of the whole layout when there are no threads at all. */
  emptyState?: ReactNode;
  /** Overlays the surface owns: a profile panel, a dialog. */
  children?: ReactNode;
};

/**
 * The layout all three surfaces share.
 *
 * Presentational by design: it takes threads, messages and callbacks, and owns
 * no fetching of its own. The student and tutor dashboards hand it the
 * `/api/chat` payloads; the admin inbox will hand it the same shapes from a
 * different query, with `actions` omitted and `canSend` false, and get a
 * read-only observer view with no further work.
 */
export function ThreadsShell({
  viewerRole,
  viewer,
  threads,
  activeId,
  onSelect,
  thread,
  messages,
  canSend,
  sendRefusal,
  actions,
  firstUnreadId = null,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  error = null,
  onDismissError,
  onOpenProfile,
  headerActions,
  listActions,
  loading = false,
  detailLoading = false,
  emptyState,
  children,
}: ThreadsShellProps) {
  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center rounded-2xl border border-border/60 bg-card">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (threads.length === 0 && emptyState) {
    return (
      <>
        {emptyState}
        {children}
      </>
    );
  }

  return (
    <>
      <div className="grid h-[calc(100dvh-15rem)] min-h-[30rem] gap-4 lg:grid-cols-[clamp(260px,26%,340px)_1fr]">
        <ThreadList
          threads={threads}
          activeId={activeId}
          onSelect={onSelect}
          viewer={viewer}
          actions={listActions}
          // Full width on mobile until a chat is open.
          className={activeId ? "hidden lg:flex" : "flex"}
        />

        <ThreadView
          // Remount per thread: scroll position, the unread divider, a part-typed
          // reply and the lightbox all belong to the thread that is open, and a
          // key clears them without an effect that cascades into the scroll one.
          key={activeId ?? "none"}
          thread={thread}
          messages={messages}
          viewer={viewer}
          canSend={canSend}
          sendRefusal={sendRefusal}
          actions={actions}
          firstUnreadId={firstUnreadId}
          hasOlder={hasOlder}
          loadingOlder={loadingOlder}
          onLoadOlder={onLoadOlder}
          error={error}
          onDismissError={onDismissError}
          onBack={() => onSelect(null)}
          onOpenProfile={onOpenProfile}
          loading={detailLoading}
          headerActions={
            <>
              {/* Staff reading somebody else's thread must never be in doubt
                  about which hat they are wearing. */}
              {viewerRole === "staff" && (
                <span className="hidden shrink-0 items-center gap-1 rounded-lg bg-amber-400/15 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-amber-700 sm:inline-flex dark:text-amber-300">
                  <Eye className="size-3" /> {canSend ? "Staff" : "Observing"}
                </span>
              )}
              {headerActions}
            </>
          }
          className={activeId ? "flex" : "hidden lg:flex"}
        />
      </div>
      {children}
    </>
  );
}
