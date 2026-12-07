"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Rows2, Rows3, Rows4 } from "lucide-react";

const MODES = [
  { id: "compact", label: "Compact", Icon: Rows4 },
  { id: "cozy", label: "Cozy", Icon: Rows3 },
  { id: "comfortable", label: "Comfortable", Icon: Rows2 },
] as const;

type Density = (typeof MODES)[number]["id"];
const STORAGE_KEY = "ibgram.admin.density";
const DEFAULT: Density = "cozy";

function isDensity(value: unknown): value is Density {
  return value === "compact" || value === "cozy" || value === "comfortable";
}

/**
 * A tiny external store rather than useState.
 *
 * The density lives in localStorage, which the server cannot see. Seeding
 * useState from it hydrates "cozy" on the server and "compact" on the client,
 * and React reports an attribute mismatch. useSyncExternalStore is the
 * primitive for exactly this: getServerSnapshot returns the default, the client
 * reconciles to the stored value after hydration, and no effect calls setState.
 */
const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  // Keep two open tabs in step.
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function getSnapshot(): Density {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isDensity(stored) ? stored : DEFAULT;
  } catch {
    // Private window or blocked site data — the default is fine.
    return DEFAULT;
  }
}

function getServerSnapshot(): Density {
  return DEFAULT;
}

function setDensity(next: Density) {
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Not persisting is acceptable; the session still honours the choice.
  }
  for (const listener of listeners) listener();
}

export function DensityToggle() {
  const density = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  // Applying the attribute is a DOM side effect, not state, so it belongs here.
  useEffect(() => {
    document.documentElement.setAttribute("data-ac-density", density);
  }, [density]);

  return (
    <div
      className="hidden items-center rounded-[var(--ac-radius-sm)] border p-0.5 xl:inline-flex"
      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)" }}
      role="group"
      aria-label="Row density"
    >
      {MODES.map(({ id, label, Icon }) => {
        const active = density === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => setDensity(id)}
            aria-pressed={active}
            title={label}
            className="grid size-7 place-items-center rounded-[4px] transition-colors"
            style={
              active
                ? { background: "var(--ac-azure-50)", color: "var(--ac-navy-700)" }
                : { color: "var(--ac-ink-3)" }
            }
          >
            <Icon aria-hidden className="size-3.5" />
            <span className="sr-only">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
