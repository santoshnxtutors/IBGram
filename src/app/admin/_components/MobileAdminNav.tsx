"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";

import { lockBodyScroll } from "../_ui/scroll-lock";

export function MobileAdminNav({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // The menu belongs to the page it was opened on, so navigating closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (next: boolean) => setOpenOn(next ? pathname : null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpenOn(null);
    document.addEventListener("keydown", onKey);
    const release = lockBodyScroll();
    return () => {
      document.removeEventListener("keydown", onKey);
      release();
    };
  }, [open]);

  return (
    <div className="lg:hidden">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open admin menu"
        aria-expanded={open}
        className="grid size-9 place-items-center rounded-[var(--ac-radius-sm)] border transition-colors"
        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
      >
        <Menu className="size-5" />
      </button>
      {/* Portal: the header's stacking context would otherwise trap this fixed drawer inside it. */}
      {open && createPortal(
        <div className="ac-overlay fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0"
            style={{ background: "var(--ac-scrim)" }}
            onClick={() => setOpen(false)}
          />
          <aside
            className="absolute inset-y-0 left-0 flex w-[var(--ac-rail-w)] max-w-[85vw] flex-col border-r"
            style={{ background: "var(--ac-surface-2)", borderColor: "var(--ac-line)", boxShadow: "var(--ac-shadow-overlay)" }}
          >
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close admin menu"
              className="absolute right-2 top-2 z-10 grid size-9 place-items-center rounded-[var(--ac-radius-sm)]"
              style={{ color: "var(--ac-ink-2)" }}
            >
              <X className="size-5" />
            </button>
            {children}
          </aside>
        </div>,
        document.body,
      )}
    </div>
  );
}
