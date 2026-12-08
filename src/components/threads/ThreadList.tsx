"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Search } from "lucide-react";

import { PersonAvatar } from "@/components/tutors/PersonAvatar";
import type { Viewer } from "@/lib/threads/types";

import { listTime, otherParticipants, threadTitle, type ThreadSummary } from "./types";

export type ThreadListProps = {
  threads: ThreadSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  viewer: Viewer;
  /** Buttons for the search row: "+ new chat", "Message operations". */
  actions?: ReactNode;
  className?: string;
};

const TAG = "rounded-[var(--ac-radius-sm)] px-1.5 py-0.5 text-[length:var(--ac-text-micro)] font-semibold uppercase tracking-wide";

/** The left rail: search, actions, and one row per thread. */
export function ThreadList({ threads, activeId, onSelect, viewer, actions, className = "" }: ThreadListProps) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        threadTitle(t, viewer).toLowerCase().includes(q) || (t.preview ?? "").toLowerCase().includes(q),
    );
  }, [threads, query, viewer]);

  return (
    <aside
      className={`min-h-0 flex-col overflow-hidden rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-surface)] ${className}`}
    >
      <div className="flex items-center gap-2 border-b border-[var(--ac-line)] p-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--ac-ink-3)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-10 w-full rounded-[var(--ac-radius-sm)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] pl-9 pr-3 text-sm text-[var(--ac-ink)] outline-none placeholder:text-[var(--ac-ink-3)] focus:border-[var(--ac-navy-500)]"
          />
        </div>
        {actions}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <p className="p-6 text-center text-sm text-[var(--ac-ink-3)]">No chats match “{query}”.</p>
        ) : (
          filtered.map((t) => {
            const others = otherParticipants(t.participants, viewer);
            const face = others[0];
            const active = t.id === activeId;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelect(t.id)}
                aria-current={active ? "true" : undefined}
                className={`relative flex w-full items-center gap-3 border-b border-[var(--ac-line)] px-3 py-3 text-left transition-colors ${
                  active ? "bg-[var(--ac-navy-50)]" : "hover:bg-[var(--ac-surface-2)]"
                }`}
              >
                {active && <span className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-[var(--ac-navy-500)]" />}
                <PersonAvatar src={face?.avatarUrl ?? null} name={threadTitle(t, viewer)} className="size-11 text-sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-[var(--ac-ink)]">{threadTitle(t, viewer)}</span>
                    <span
                      className={`shrink-0 text-[length:var(--ac-text-micro)] font-semibold ${
                        t.unread ? "text-[var(--ac-navy-500)]" : "text-[var(--ac-ink-3)]"
                      }`}
                    >
                      {listTime(t.lastMessageAt)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-xs text-[var(--ac-ink-2)]">
                      {t.previewMine && <span className="mr-1 text-[var(--ac-ink-3)]">You:</span>}
                      {t.preview ?? "No messages yet"}
                    </p>
                    {t.unread > 0 && (
                      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--ac-navy-500)] text-[length:var(--ac-text-micro)] font-semibold text-[var(--ac-ink-on-fill)]">
                        {t.unread > 9 ? "9+" : t.unread}
                        <span className="sr-only"> unread</span>
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex gap-1.5">
                    {t.kind === "support" && (
                      <span className={`${TAG} bg-[var(--ac-navy-50)] text-[var(--ac-navy-700)]`}>Support</span>
                    )}
                    {t.kind === "broadcast" && (
                      <span className={`${TAG} bg-[var(--ac-navy-50)] text-[var(--ac-navy-700)]`}>Announcement</span>
                    )}
                    {t.permanent && <span className={`${TAG} bg-[var(--ac-ok-50)] text-[var(--ac-ok)]`}>Booked</span>}
                    {t.status === "closed" && (
                      <span className={`${TAG} bg-[var(--ac-surface-2)] text-[var(--ac-ink-3)]`}>Closed</span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
