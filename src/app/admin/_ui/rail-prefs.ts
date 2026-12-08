import { useMemo, useSyncExternalStore } from "react";

/**
 * How this person likes the rail: which groups they folded, and whether it is
 * the 56px icon strip (adminplan §4.7, "Collapses to 56px icons").
 *
 * A per-browser preference, so localStorage — the same tiny external store as
 * DensityToggle, for the same reason: the server cannot see it, and seeding
 * useState from it would hydrate a different rail on the client than the
 * server rendered.
 */

export type RailPrefs = {
  /** The 56px icon strip. Desktop only — below 1024px the rail is a sheet. */
  compact: boolean;
  /** Group ids the person folded. */
  collapsed: readonly string[];
};

export const DEFAULT_RAIL_PREFS: RailPrefs = { compact: false, collapsed: [] };

const STORAGE_KEY = "ibgram.admin.rail";

/** Anything unreadable is the default, never an error: this is a preference. */
export function parseRailPrefs(raw: string | null | undefined): RailPrefs {
  if (!raw) return DEFAULT_RAIL_PREFS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_RAIL_PREFS;
  }
  if (!value || typeof value !== "object") return DEFAULT_RAIL_PREFS;
  const { compact, collapsed } = value as Record<string, unknown>;
  return {
    compact: compact === true,
    // Bounded: there are ten groups, so anything longer is not ours.
    collapsed: Array.isArray(collapsed)
      ? collapsed.filter((id): id is string => typeof id === "string").slice(0, 20)
      : [],
  };
}

export function toggleRailGroup(prefs: RailPrefs, groupId: string): RailPrefs {
  return {
    ...prefs,
    collapsed: prefs.collapsed.includes(groupId)
      ? prefs.collapsed.filter((id) => id !== groupId)
      : [...prefs.collapsed, groupId],
  };
}

const listeners = new Set<() => void>();
// The last choice, held only while storage refuses it (a private window), so
// the toggle still works for the rest of the visit. Null whenever storage
// took the write: storage is then the truth, including when it is cleared.
let memory: string | null = null;

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  // Keep two open tabs in step.
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function getSnapshot(): string {
  if (memory !== null) return memory;
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function getServerSnapshot(): string {
  return "";
}

export function saveRailPrefs(next: RailPrefs) {
  const raw = JSON.stringify({ compact: next.compact, collapsed: next.collapsed });
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
    memory = null;
  } catch {
    // Not persisted; `memory` honours it until the tab closes.
    memory = raw;
  }
  for (const listener of listeners) listener();
}

export function useRailPrefs(): RailPrefs {
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return useMemo(() => parseRailPrefs(raw), [raw]);
}
