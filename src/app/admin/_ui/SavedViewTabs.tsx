"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ListChecks, MoreHorizontal, Pin, Plus, Users } from "lucide-react";

import { ReasonDialog } from "./ReasonDialog";
import {
  deleteViewAction,
  duplicateViewAction,
  renameViewAction,
  saveViewAction,
  setViewPinnedAction,
  setViewSharedAction,
  updateViewAction,
} from "../_lib/saved-view-actions";

/**
 * The saved-view tab strip that sits above a Ledger.
 *
 * The active tab comes from `?view=` — resolved on the server by
 * `activeViewIdFrom(searchParams)` and handed here as a prop — never from
 * component state. That is the rule the rest of the Ledger follows: the URL is
 * the state, so a view is a link you can paste, the back button works, and
 * there is no second copy of "which tab am I on" to drift out of step with the
 * rows actually on screen.
 *
 * Writes go through the server actions in `_lib/saved-view-actions.ts`, which
 * return `{ ok: false, error }` instead of throwing, so a name collision
 * arrives as a sentence rather than a production digest.
 */

/** Matches MAX_VIEW_NAME in _lib/saved-views.ts. Keep the two in step. */
const MAX_NAME = 60;
const MENU_WIDTH = 232;

const NO_OP_SUBSCRIBE = () => () => {};

/**
 * False while server-rendering, true on the client — without a setState in an
 * effect, which costs an extra render and which `react-hooks/set-state-in-effect`
 * refuses. `createPortal` needs a DOM, and the first client render has to agree
 * with the server's, which rendered no portal at all.
 */
function useIsClient(): boolean {
  return useSyncExternalStore(
    NO_OP_SUBSCRIBE,
    () => true,
    () => false,
  );
}

export type SavedViewTab = {
  id: string;
  name: string;
  /** Built on the server with `viewHref()`, so a tab is a plain link. */
  href: string;
  shared: boolean;
  pinned: boolean;
  workOrder: boolean;
  /** True when the signed-in person owns it, and so may edit it. */
  mine: boolean;
  /** Whose view it is. Null for your own. */
  ownerLabel: string | null;
  /**
   * Rows matching this view right now. Supply it for pinned views only — a
   * count per tab is a count query per tab.
   */
  count?: number | null;
  /**
   * Where "Work next" goes on a work-order view. Defaults to the view itself,
   * which for a priority-sorted queue *is* the next item; a surface that can
   * resolve the specific row should pass that row's href instead.
   */
  workNextHref?: string | null;
};

/** The table state in the URL right now, for "Save current view". */
export type CurrentViewState = {
  filters: unknown;
  columns: string[];
  sort: string | null;
  density: string;
};

export type SavedViewTabsProps = {
  /** The table these views belong to, e.g. "leads". */
  surface: string;
  /** This surface's path, revalidated after a write. Must start with /admin. */
  surfacePath: string;
  /** From `activeViewIdFrom(searchParams)`. Null means the unfiltered tab. */
  activeViewId: string | null;
  views: SavedViewTab[];
  current: CurrentViewState;
  /** The unfiltered tab's link. Usually the surface's own path. */
  allHref: string;
  allLabel?: string;
  /** The id of the element the tabs control, for `aria-controls`. */
  panelId?: string;
  /** False when the signed-in person has no staff record to own a view. */
  canSave?: boolean;
};

type PromptMode = "save" | "rename" | "duplicate";
type PromptState = { mode: PromptMode; id: string | null; value: string };
type MenuState = { id: string; top: number; left: number };
type ActionResult = { ok: true } | { ok: false; error: string };

const PROMPT_COPY: Record<PromptMode, { title: string; detail: string; confirm: string }> = {
  save: {
    title: "Save this view",
    detail: "The filters, columns, sort and density currently in the URL are stored under this name.",
    confirm: "Save view",
  },
  rename: { title: "Rename this view", detail: "Only the name changes.", confirm: "Rename" },
  duplicate: {
    title: "Duplicate this view",
    detail: "You get your own copy to change. The original is untouched and stays with its owner.",
    confirm: "Duplicate",
  },
};

export function SavedViewTabs({
  surface,
  surfacePath,
  activeViewId,
  views,
  current,
  allHref,
  allLabel = "All records",
  panelId,
  canSave = true,
}: SavedViewTabsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const mounted = useIsClient();
  const promptFieldId = useId();

  const active = views.find((view) => view.id === activeViewId) ?? null;
  const menuView = menu ? (views.find((view) => view.id === menu.id) ?? null) : null;
  const promptOpen = prompt !== null;

  useEffect(() => {
    if (!promptOpen) return;
    const timer = window.setTimeout(() => nameRef.current?.select(), 0);
    return () => window.clearTimeout(timer);
  }, [promptOpen]);

  const run = useCallback(
    (work: () => Promise<ActionResult>) => {
      setError(null);
      startTransition(async () => {
        const result = await work();
        if (!result.ok) {
          setError(result.error);
          // The menu overlay covers the page, so leaving it open would hide the
          // sentence explaining what went wrong.
          setMenu(null);
          return;
        }
        setMenu(null);
        setPrompt(null);
        setConfirmDelete(null);
        // The strip is server-rendered from the database, so a new or renamed
        // row only appears once this route segment is re-fetched.
        router.refresh();
      });
    },
    [router],
  );

  const applyCurrent = useCallback(
    (id: string) =>
      run(() =>
        updateViewAction({
          id,
          surfacePath,
          filters: current.filters,
          columns: current.columns,
          sort: current.sort,
          density: current.density,
        }),
      ),
    [current, run, surfacePath],
  );

  /**
   * Save the current URL as a new view, then select its tab.
   *
   * Not routed through `run`, because it has somewhere to go afterwards: the
   * state that was just saved *is* the current URL, so the new view's tab is
   * this URL plus its id. Without the navigation the tab appears but "All
   * records" stays highlighted, which reads as though the save did not take.
   */
  const saveCurrent = useCallback(
    (name: string) => {
      setError(null);
      startTransition(async () => {
        const result = await saveViewAction({
          surface,
          surfacePath,
          name,
          filters: current.filters,
          columns: current.columns,
          sort: current.sort,
          density: current.density,
        });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setPrompt(null);
        const url = new URL(window.location.href);
        url.searchParams.set("view", result.view.id);
        router.replace(`${url.pathname}${url.search}`);
      });
    },
    [current, router, surface, surfacePath],
  );

  const submitPrompt = useCallback(() => {
    if (!prompt) return;
    const name = prompt.value.trim();
    if (!name || name.length > MAX_NAME) return;

    if (prompt.mode === "save") {
      saveCurrent(name);
      return;
    }

    const id = prompt.id;
    if (!id) return;
    if (prompt.mode === "rename") {
      run(() => renameViewAction({ id, name, surfacePath }));
      return;
    }
    run(() => duplicateViewAction({ id, name, surfacePath }));
  }, [prompt, run, saveCurrent, surfacePath]);

  /**
   * Arrow keys move focus along the strip; Enter follows the focused link,
   * which is a link's native behaviour. Roving tabindex keeps the whole strip
   * one tab stop, as the tabs pattern requires.
   */
  const onStripKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = Array.from(stripRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
    if (tabs.length === 0) return;
    const index = tabs.indexOf(document.activeElement as HTMLElement);
    if (index === -1) return;
    event.preventDefault();
    const target =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : event.key === "ArrowLeft"
            ? (index - 1 + tabs.length) % tabs.length
            : (index + 1) % tabs.length;
    tabs[target]?.focus();
  }, []);

  const openMenu = useCallback((event: React.MouseEvent<HTMLButtonElement>, id: string) => {
    // Measured in the handler, never during render: reading layout while
    // rendering has no answer on the server and mismatches on hydration.
    const rect = event.currentTarget.getBoundingClientRect();
    const left = Math.min(Math.max(8, rect.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8);
    setMenu({ id, top: rect.bottom + 6, left: Math.max(8, left) });
  }, []);

  const tabFill = (isActive: boolean) =>
    isActive
      ? { background: "var(--ac-navy-500)", color: "#ffffff" }
      : { background: "var(--ac-surface)", color: "var(--ac-ink-2)" };

  const tabEdge = (isActive: boolean) => (isActive ? "var(--ac-navy-500)" : "var(--ac-line-strong)");

  return (
    <div className="mb-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          ref={stripRef}
          role="tablist"
          aria-label={`Saved views for ${surface}`}
          aria-orientation="horizontal"
          onKeyDown={onStripKeyDown}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
        >
          <Link
            role="tab"
            href={allHref}
            aria-selected={activeViewId === null}
            aria-controls={panelId}
            tabIndex={activeViewId === null ? 0 : -1}
            className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold"
            style={{ ...tabFill(activeViewId === null), borderColor: tabEdge(activeViewId === null) }}
          >
            {allLabel}
          </Link>

          {views.map((view) => {
            const isActive = view.id === activeViewId;
            return (
              <span key={view.id} className="inline-flex items-stretch">
                <Link
                  role="tab"
                  href={view.href}
                  aria-selected={isActive}
                  aria-controls={panelId}
                  tabIndex={isActive ? 0 : -1}
                  title={view.ownerLabel ? `Shared by ${view.ownerLabel}` : undefined}
                  className={
                    canSave
                      ? "inline-flex items-center gap-1.5 rounded-l-[var(--ac-radius-sm)] border border-r-0 py-1.5 pl-2.5 pr-2 text-[length:var(--ac-text-xs)] font-semibold"
                      : "inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold"
                  }
                  style={{ ...tabFill(isActive), borderColor: tabEdge(isActive) }}
                >
                  {view.workOrder && (
                    <>
                      <ListChecks aria-hidden className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} />
                      <span className="sr-only">Work queue:</span>
                    </>
                  )}
                  <span className="max-w-[16rem] truncate">{view.name}</span>
                  {view.shared && (
                    <>
                      <Users aria-hidden className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      <span className="sr-only">(shared)</span>
                    </>
                  )}
                  {view.pinned && (
                    <>
                      <Pin aria-hidden className="h-3 w-3 shrink-0 opacity-70" />
                      <span className="sr-only">(pinned)</span>
                    </>
                  )}
                  {view.pinned && typeof view.count === "number" && (
                    <span
                      className="ac-num ml-0.5 rounded-full px-1.5 py-0.5 text-[0.6875rem] font-bold leading-none"
                      style={
                        isActive
                          ? { background: "#ffffff", color: "var(--ac-navy-700)" }
                          : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }
                      }
                    >
                      {view.count.toLocaleString("en-IN")}
                    </span>
                  )}
                </Link>
                {canSave && (
                  <button
                    type="button"
                    onClick={(event) => openMenu(event, view.id)}
                    aria-haspopup="menu"
                    aria-expanded={menu?.id === view.id}
                    aria-label={`Options for ${view.name}`}
                    className="inline-flex items-center rounded-r-[var(--ac-radius-sm)] border px-1.5"
                    style={{ ...tabFill(isActive), borderColor: tabEdge(isActive) }}
                  >
                    <MoreHorizontal aria-hidden className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            );
          })}
        </div>

        {active?.workOrder && (
          <Link
            href={active.workNextHref || active.href}
            className="inline-flex shrink-0 items-center gap-1 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-bold"
            style={{
              background: "var(--ac-surface)",
              color: "var(--ac-navy-500)",
              borderColor: "var(--ac-line-strong)",
            }}
          >
            Work next
            <span aria-hidden>&rarr;</span>
          </Link>
        )}

        {canSave && (
          <div className="flex shrink-0 items-center gap-1.5">
            {active?.mine && (
              <button
                type="button"
                disabled={pending}
                onClick={() => applyCurrent(active.id)}
                className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
                style={{
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink-2)",
                  borderColor: "var(--ac-line-strong)",
                }}
              >
                Update this view
              </button>
            )}
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                setPrompt({ mode: "save", id: null, value: "" });
              }}
              className="inline-flex items-center gap-1 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-bold disabled:opacity-50"
              style={{
                background: "var(--ac-surface)",
                color: "var(--ac-navy-500)",
                borderColor: "var(--ac-line-strong)",
              }}
            >
              <Plus aria-hidden className="h-3.5 w-3.5" />
              Save current view
            </button>
          </div>
        )}
      </div>

      {error && !promptOpen && !confirmDelete && (
        <p
          role="alert"
          className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold"
          style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
        >
          {error}
        </p>
      )}

      {mounted &&
        menu &&
        menuView &&
        createPortal(
          <div className="ac-overlay fixed inset-0 z-[60]">
            <button
              type="button"
              aria-label="Close menu"
              tabIndex={-1}
              onClick={() => setMenu(null)}
              className="absolute inset-0 cursor-default"
            />
            <div
              role="menu"
              aria-label={`Options for ${menuView.name}`}
              onKeyDown={(event) => {
                if (event.key === "Escape") setMenu(null);
              }}
              className="absolute overflow-hidden rounded-[var(--ac-radius)] border py-1"
              style={{
                top: menu.top,
                left: menu.left,
                width: MENU_WIDTH,
                background: "var(--ac-surface)",
                borderColor: "var(--ac-line-strong)",
                boxShadow: "var(--ac-shadow-overlay)",
              }}
            >
              {!menuView.mine && (
                <p className="px-3 py-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {menuView.ownerLabel
                    ? `${menuView.ownerLabel} owns this view. Duplicate it to change anything.`
                    : "Someone else owns this view. Duplicate it to change anything."}
                </p>
              )}

              {menuView.mine && (
                <MenuItem
                  label="Update to the current filters"
                  disabled={pending}
                  onSelect={() => applyCurrent(menuView.id)}
                />
              )}
              {menuView.mine && (
                <MenuItem
                  label="Rename…"
                  disabled={pending}
                  onSelect={() => {
                    setMenu(null);
                    setPrompt({ mode: "rename", id: menuView.id, value: menuView.name });
                  }}
                />
              )}
              <MenuItem
                label="Duplicate…"
                disabled={pending}
                onSelect={() => {
                  setMenu(null);
                  setPrompt({
                    mode: "duplicate",
                    id: menuView.id,
                    value: `${menuView.name} (copy)`.slice(0, MAX_NAME),
                  });
                }}
              />
              {menuView.mine && (
                <MenuItem
                  label={menuView.shared ? "Stop sharing with my team" : "Share with my team"}
                  disabled={pending}
                  onSelect={() =>
                    run(() => setViewSharedAction({ id: menuView.id, shared: !menuView.shared, surfacePath }))
                  }
                />
              )}
              {menuView.mine && (
                <MenuItem
                  label={menuView.pinned ? "Unpin from the rail" : "Pin to the rail"}
                  disabled={pending}
                  onSelect={() =>
                    run(() => setViewPinnedAction({ id: menuView.id, pinned: !menuView.pinned, surfacePath }))
                  }
                />
              )}
              {menuView.mine && (
                <MenuItem
                  label={menuView.workOrder ? "Stop working as a queue" : "Work as a queue"}
                  disabled={pending}
                  onSelect={() =>
                    run(() =>
                      updateViewAction({ id: menuView.id, surfacePath, workOrder: !menuView.workOrder }),
                    )
                  }
                />
              )}
              {menuView.mine && (
                <MenuItem
                  label="Delete…"
                  tone="danger"
                  disabled={pending}
                  onSelect={() => {
                    setMenu(null);
                    setConfirmDelete({ id: menuView.id, name: menuView.name });
                  }}
                />
              )}
            </div>
          </div>,
          document.body,
        )}

      {mounted &&
        prompt &&
        createPortal(
          <div className="ac-overlay fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-4">
            <button
              type="button"
              aria-label="Cancel"
              tabIndex={-1}
              onClick={() => setPrompt(null)}
              className="absolute inset-0 cursor-default"
              style={{ background: "var(--ac-scrim)" }}
            />
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submitPrompt();
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !pending) setPrompt(null);
              }}
              role="dialog"
              aria-modal="true"
              aria-label={PROMPT_COPY[prompt.mode].title}
              className="relative w-full max-w-md overflow-hidden rounded-t-[var(--ac-radius)] sm:rounded-[var(--ac-radius)]"
              style={{ background: "var(--ac-surface)", boxShadow: "var(--ac-shadow-overlay)" }}
            >
              <div className="px-4 pt-4 sm:px-5">
                <h2 className="text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                  {PROMPT_COPY[prompt.mode].title}
                </h2>
                <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                  {PROMPT_COPY[prompt.mode].detail}
                </p>
              </div>

              <div className="px-4 py-4 sm:px-5">
                <label
                  htmlFor={promptFieldId}
                  className="mb-1 block text-[length:var(--ac-text-xs)] font-semibold"
                  style={{ color: "var(--ac-ink-2)" }}
                >
                  Name
                </label>
                <input
                  id={promptFieldId}
                  ref={nameRef}
                  value={prompt.value}
                  maxLength={MAX_NAME}
                  autoComplete="off"
                  onChange={(event) =>
                    setPrompt((state) => (state ? { ...state, value: event.target.value } : state))
                  }
                  placeholder="Overdue in Gurgaon"
                  className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)]"
                  style={{
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                    borderColor: "var(--ac-line-strong)",
                  }}
                />
                <span className="mt-1 block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {MAX_NAME - prompt.value.trim().length} characters left.
                </span>
                {error && (
                  <p
                    role="alert"
                    className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold"
                    style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
                  >
                    {error}
                  </p>
                )}
              </div>

              <div
                className="flex flex-wrap justify-end gap-2 border-t px-4 py-3 sm:px-5"
                style={{ background: "var(--ac-surface-2)", borderColor: "var(--ac-line)" }}
              >
                <button
                  type="button"
                  onClick={() => setPrompt(null)}
                  className="rounded-[var(--ac-radius-sm)] border px-4 py-2 text-[length:var(--ac-text-xs)] font-semibold"
                  style={{
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink-2)",
                    borderColor: "var(--ac-line-strong)",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pending || prompt.value.trim().length === 0}
                  className="rounded-[var(--ac-radius-sm)] px-4 py-2 text-[length:var(--ac-text-xs)] font-bold disabled:opacity-40"
                  style={{ background: "var(--ac-navy-500)", color: "#ffffff" }}
                >
                  {pending ? "Working…" : PROMPT_COPY[prompt.mode].confirm}
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}

      <ReasonDialog
        open={confirmDelete !== null}
        title={confirmDelete ? `Delete the view “${confirmDelete.name}”` : "Delete this view"}
        detail="The view disappears for everyone it was shared with. The rows it filtered are untouched."
        confirmLabel="Delete view"
        busy={pending}
        error={error}
        onCancel={() => {
          setConfirmDelete(null);
          setError(null);
        }}
        onConfirm={(reason) => {
          if (!confirmDelete) return;
          run(() => deleteViewAction({ id: confirmDelete.id, reason, surfacePath }));
        }}
      />
    </div>
  );
}

function MenuItem({
  label,
  onSelect,
  disabled,
  tone = "normal",
}: {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  tone?: "normal" | "danger";
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className="block w-full px-3 py-2 text-left text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
      style={{
        background: "var(--ac-surface)",
        color: tone === "danger" ? "var(--ac-danger)" : "var(--ac-ink)",
      }}
    >
      {label}
    </button>
  );
}
