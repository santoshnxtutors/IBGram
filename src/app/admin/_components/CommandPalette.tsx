"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";

import { NAV_ITEMS } from "../_ui/nav";
import { lockBodyScroll } from "../_ui/scroll-lock";
import {
  MAX_GROUP_RESULTS,
  MIN_RECORD_QUERY,
  type CommandSearchResponse,
  normaliseQuery,
  rankByLabel,
} from "../_ui/command-search";

/**
 * ⌘K. Destinations, saved views, records and actions in one box.
 *
 * Destinations are ranked locally so the list is on screen the instant the box
 * opens and while a query is in flight; views, records and actions only exist
 * on the server, because which of them a viewer may see is a capability (and,
 * for a shared view, a team) decision and a client-side filter would be advice
 * rather than a boundary. Once a response for the query being shown arrives it
 * replaces the local list, so what is on screen is capability-filtered too.
 */

/** Long enough to skip the keystrokes of a word, short enough to feel live. */
const DEBOUNCE_MS = 250;

type Row = { key: string; label: string; meta: string; href: string; detail?: string };
type Group = { id: string; label: string; rows: Row[] };

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [remote, setRemote] = useState<CommandSearchResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Normalised with the same helper the route uses, so the echo below compares
  // like with like even for a query long enough to be truncated.
  const trimmed = normaliseQuery(query);

  /**
   * Only a response for the query currently in the box is shown. The abort
   * below already stops an older request, but a response can be in the socket
   * when the next keystroke lands, and showing it would mean the list briefly
   * answers a question the operator has moved past.
   */
  const fresh = remote && remote.query === trimmed ? remote : null;

  // Debounced so typing is not one request per keystroke. The AbortController
  // is what guarantees a slow earlier answer cannot overwrite a newer one.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      // Trailing slash: the canonical URL. Without it every keystroke paid a
      // 308 first — and over plain http the CSP's upgrade-insecure-requests
      // turned that hop into https and the search failed outright.
      fetch(`/admin/api/search/?q=${encodeURIComponent(trimmed)}`, {
        signal: controller.signal,
        headers: { accept: "application/json" },
      })
        .then((response) => {
          if (!response.ok) throw new Error(`search failed: ${response.status}`);
          return response.json() as Promise<CommandSearchResponse>;
        })
        .then((data) => {
          setRemote(data);
          setFailed(false);
        })
        .catch((error: unknown) => {
          // An abort is this effect being replaced, not a failure to report.
          if (controller.signal.aborted) return;
          setFailed(true);
          // Keeps the cause visible in the console rather than swallowed.
          console.error(error);
        });
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, trimmed]);

  // Same query and same cap as the route, so when the response replaces this
  // the only visible change is the removal of destinations the viewer may not
  // see — not a reshuffle of the ones they can.
  const localDestinations = useMemo(
    () =>
      rankByLabel(trimmed, NAV_ITEMS, trimmed ? MAX_GROUP_RESULTS : undefined).map((item) => ({
        key: `destination:${item.href}`,
        label: item.label,
        meta: item.group,
        href: item.href,
      })),
    [trimmed],
  );

  const groups: Group[] = useMemo(() => {
    const destinations = fresh
      ? fresh.destinations.map((item) => ({
          key: `destination:${item.href}`,
          label: item.label,
          meta: item.group,
          href: item.href,
        }))
      : localDestinations;

    const views = (fresh?.views ?? []).map((view) => ({
      key: `view:${view.id}`,
      label: view.label,
      meta: view.group,
      href: view.href,
    }));

    const records = (fresh?.records ?? []).map((record) => ({
      key: `record:${record.kind}:${record.id}`,
      label: record.label,
      meta: record.group,
      href: record.href,
      detail: record.detail,
    }));

    const actions = (fresh?.actions ?? []).map((action) => ({
      key: `action:${action.id}`,
      label: action.label,
      meta: action.group,
      href: action.href,
    }));

    return [
      { id: "destinations", label: "Destinations", rows: destinations },
      { id: "views", label: "Saved views", rows: views },
      { id: "records", label: "Records", rows: records },
      { id: "actions", label: "Actions", rows: actions },
    ].filter((group) => group.rows.length > 0);
  }, [fresh, localDestinations]);

  /**
   * Every row numbered once, across groups, so Up/Down crosses a group
   * boundary without either the key handler or the markup having to know where
   * the boundaries are.
   */
  const indexed = useMemo(() => {
    let offset = 0;
    return groups.map((group) => {
      const rows = group.rows.map((row, position) => ({ ...row, index: offset + position }));
      offset += rows.length;
      return { ...group, rows };
    });
  }, [groups]);

  const rows = useMemo(() => indexed.flatMap((group) => group.rows), [indexed]);

  // Clamped rather than reset: a response landing with fewer rows must not
  // leave the highlight pointing past the end of the list.
  const active = rows.length === 0 ? 0 : Math.min(cursor, rows.length - 1);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setCursor(0);
    setFailed(false);
    // Masked or not, a list of people has no reason to sit in component state
    // after the box is dismissed.
    setRemote(null);
  }, []);

  const go = useCallback(
    (href: string) => {
      close();
      router.push(href);
    },
    [close, router],
  );

  // ⌘K / Ctrl+K anywhere in the console.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((previous) => !previous);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    const release = lockBodyScroll();
    return () => {
      release();
      // Return focus to whatever opened the palette; it was being dropped on
      // <body>, so typing after Escape went nowhere.
      trigger?.focus?.();
    };
  }, [open]);

  // Keep the highlighted row in view when arrowing past the fold. Queried by
  // index rather than taken from `children`, because group headings are list
  // items too and the two indexes stopped agreeing once groups existed.
  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector(`[data-row-index="${active}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor(rows.length ? (active + 1) % rows.length : 0);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor(rows.length ? (active - 1 + rows.length) % rows.length : 0);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = rows[active];
      if (target) go(target.href);
    }
  }

  const emptyMessage = failed
    ? "Search is unavailable right now. Try again in a moment."
    : trimmed.length < MIN_RECORD_QUERY
      ? `Keep typing — people are looked up from ${MIN_RECORD_QUERY} characters.`
      : fresh
        ? `Nothing matches “${trimmed}”. Try a section name, a full phone number or an email address.`
        : "Searching…";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Search anything"
        aria-keyshortcuts="Control+K Meta+K"
        className="inline-flex h-9 items-center gap-2 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] transition-colors"
        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-3)" }}
      >
        <Search aria-hidden className="size-4" />
        <span aria-hidden className="hidden sm:inline">Search anything…</span>
        <kbd
          className="ac-data ml-1 hidden rounded border px-1.5 py-0.5 md:inline"
          style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-3)" }}
        >
          ⌘K
        </kbd>
      </button>

      {open && typeof document !== "undefined"
        ? createPortal(
            <div className="ac-overlay fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Command palette">
              <button
                type="button"
                aria-label="Close command palette"
                className="absolute inset-0 w-full cursor-default"
                style={{ background: "var(--ac-scrim)" }}
                onClick={close}
              />
              <div
                className="absolute left-1/2 top-[12vh] flex max-h-[70vh] w-[min(620px,92vw)] -translate-x-1/2 flex-col overflow-hidden rounded-[var(--ac-radius)] border"
                style={{
                  background: "var(--ac-surface)",
                  borderColor: "var(--ac-line-strong)",
                  boxShadow: "var(--ac-shadow-overlay)",
                }}
              >
                <div
                  className="flex shrink-0 items-center gap-2.5 border-b px-4"
                  style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
                  data-palette-input-row
                >
                  <Search aria-hidden className="size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} />
                  <input
                    ref={inputRef}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setCursor(0);
                    }}
                    onKeyDown={onInputKeyDown}
                    placeholder="Go to, find a person, or start a task…"
                    aria-label="Search the console"
                    aria-controls="command-palette-results"
                    aria-activedescendant={rows.length ? `command-palette-row-${active}` : undefined}
                    autoComplete="off"
                    className="ac-no-ring h-12 w-full border-0 bg-transparent text-[length:var(--ac-text-base)] outline-none"
                    style={{ color: "var(--ac-ink)" }}
                  />
                </div>

                {rows.length === 0 ? (
                  <p className="px-4 py-6 text-center text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                    {emptyMessage}
                  </p>
                ) : (
                  <ul
                    id="command-palette-results"
                    ref={listRef}
                    role="listbox"
                    aria-label="Search results"
                    className="ac-scroll min-h-0 flex-1 overflow-y-auto py-1"
                  >
                    {/*
                      One level deep on purpose: a heading nested in its own
                      <ul role="group"> puts a non-option between the listbox
                      and its options, which aria-activedescendant then points
                      across. Headings are presentational siblings instead.
                    */}
                    {indexed.flatMap((group) => [
                      <li key={`heading:${group.id}`} role="presentation" className="ac-section px-4 pb-1 pt-2.5">
                        {group.label}
                      </li>,
                      ...group.rows.map((row) => {
                        const selected = row.index === active;
                        return (
                          <li
                            key={row.key}
                            id={`command-palette-row-${row.index}`}
                            role="option"
                            aria-selected={selected}
                            data-row-index={row.index}
                          >
                            <button
                              type="button"
                              onMouseEnter={() => setCursor(row.index)}
                              onClick={() => go(row.href)}
                              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-[length:var(--ac-text-sm)]"
                              style={{
                                background: selected ? "var(--ac-azure-50)" : "transparent",
                                color: "var(--ac-ink)",
                              }}
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium">{row.label}</span>
                                {row.detail ? (
                                  <span className="ac-data block truncate" style={{ color: "var(--ac-ink-3)" }}>
                                    {row.detail}
                                  </span>
                                ) : null}
                              </span>
                              <span className="ac-section shrink-0">{row.meta}</span>
                            </button>
                          </li>
                        );
                      }),
                    ])}
                  </ul>
                )}

                {failed && rows.length > 0 ? (
                  <p
                    className="shrink-0 border-t px-4 py-2 text-[length:var(--ac-text-xs)]"
                    style={{ borderColor: "var(--ac-line)", color: "var(--ac-warn)" }}
                  >
                    Views, people and actions are unavailable right now — only pages are listed.
                  </p>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
