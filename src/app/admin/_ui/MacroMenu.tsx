"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Zap } from "lucide-react";

import { runMacroAction, type MacroActionResult } from "../_lib/macro-actions";
import { undoMacroBulkAction } from "../_lib/macro-bulk-actions";
import { useLedgerSelection } from "./LedgerSelection";
import { ReasonDialog } from "./ReasonDialog";

/**
 * The macro menu — one click, several field changes.
 *
 * Reads the selection from the Ledger's selection context rather than taking
 * it as a prop, so the same component serves the toolbar and the bulk bar
 * without the page having to thread state through both.
 *
 * It refuses to run against a "select all matching" selection. A macro is the
 * easiest button in the console to press by accident, and firing one at 4,812
 * rows resolved server-side — rather than at a list the operator can see — is
 * the one case where the seven-day undo is cold comfort. Those rows go through
 * the bulk bar, which shows a preview count first.
 *
 * A finished run keeps an Undo next to its result, for the same seven days
 * the bulk bar offers.
 */

export type MacroOption = {
  id: string;
  name: string;
  /** One line per action, from describeMacro(). */
  description: string[];
};

export function MacroMenu({
  surface,
  entityType,
  macros,
}: {
  surface: string;
  entityType: string;
  macros: readonly MacroOption[];
}) {
  const router = useRouter();
  const selection = useLedgerSelection();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<MacroOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<{ operationId: string; name: string } | null>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close on an outside click or Escape. Registered only while open, so the
  // page is not carrying two listeners per macro menu for its whole life.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (macros.length === 0) return null;

  const mode = selection?.selection.mode ?? "none";
  const selectedIds =
    selection?.selection.mode === "ids" ? selection.selection.ids : ([] as string[]);
  const count = selectedIds.length;

  const disabledReason =
    mode === "matching"
      ? "Run a macro on every matching row from the bulk bar, which previews the count first."
      : count === 0
        ? "Select some rows first."
        : null;

  async function confirmRun(reason: string) {
    if (!pending) return;
    setBusy(true);
    setError(null);

    const data = new FormData();
    data.set("macroId", pending.id);
    data.set("surface", surface);
    data.set("reason", reason);
    data.set(
      "targets",
      JSON.stringify(selectedIds.map((id) => ({ entityType, entityId: id }))),
    );

    let result: MacroActionResult;
    try {
      result = await runMacroAction(data);
    } catch {
      setError("That did not run. Try again, or check the server log.");
      setBusy(false);
      return;
    }

    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setLastRun(result.operationId ? { operationId: result.operationId, name: pending.name } : null);
    setPending(null);
    setNotice(result.message ?? "Done.");
    selection?.clear();
    router.refresh();
  }

  async function confirmUndo(reason: string) {
    if (!lastRun) return;
    setBusy(true);
    setError(null);
    const result = await undoMacroBulkAction({ operationId: lastRun.operationId, reason });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setUndoOpen(false);
    // A partial undo stays undoable: the rows that did not go back are still recorded.
    if (result.complete) setLastRun(null);
    setNotice(
      result.complete
        ? `Put ${result.restored} row${result.restored === 1 ? "" : "s"} back.`
        : `Put ${result.restored} back; ${result.failed} could not be restored, so this stays undoable.`,
    );
    router.refresh();
  }

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold"
        style={{
          borderColor: "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink-2)",
          fontSize: "var(--ac-text-xs)",
        }}
      >
        <Zap aria-hidden className="size-3.5" />
        Macro
        {count > 0 && <span style={{ color: "var(--ac-ink-3)" }}>· {count}</span>}
        <ChevronDown aria-hidden className="size-3.5" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-[var(--ac-radius)] border"
          style={{
            background: "var(--ac-surface)",
            borderColor: "var(--ac-line)",
            boxShadow: "var(--ac-shadow-overlay)",
          }}
        >
          {disabledReason && (
            <p
              className="border-b px-3 py-2"
              style={{
                borderColor: "var(--ac-line)",
                background: "var(--ac-surface-2)",
                color: "var(--ac-ink-3)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              {disabledReason}
            </p>
          )}

          <ul>
            {macros.map((macro) => (
              <li key={macro.id}>
                <button
                  type="button"
                  role="menuitem"
                  disabled={Boolean(disabledReason)}
                  onClick={() => {
                    setOpen(false);
                    setNotice(null);
                    setError(null);
                    setPending(macro);
                  }}
                  className="block w-full px-3 py-2 text-left disabled:opacity-40"
                  style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
                >
                  <span className="font-semibold">{macro.name}</span>
                  <span className="mt-0.5 block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    {macro.description.join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {notice && (
        <div
          className="absolute right-0 top-full z-20 mt-1 flex items-center gap-2 whitespace-nowrap rounded-[var(--ac-radius-sm)] px-2 py-1"
          style={{ background: "var(--ac-ok-50)", fontSize: "var(--ac-text-xs)" }}
        >
          <p role="status" className="font-semibold" style={{ color: "var(--ac-ok)" }}>
            {notice}
          </p>
          {lastRun && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setUndoOpen(true);
              }}
              className="rounded-[var(--ac-radius-sm)] border px-2 py-0.5 font-bold"
              style={{ borderColor: "var(--ac-danger)", background: "var(--ac-surface)", color: "var(--ac-danger)" }}
            >
              Undo
            </button>
          )}
        </div>
      )}

      <ReasonDialog
        open={pending !== null}
        title={pending ? `Run "${pending.name}" on ${count} row${count === 1 ? "" : "s"}` : ""}
        detail={
          pending
            ? `${pending.description.join(". ")}. Every row is recorded and the whole run can be undone for 7 days.`
            : undefined
        }
        confirmLabel="Run macro"
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => {
          setPending(null);
          setError(null);
        }}
        onConfirm={confirmRun}
      />

      <ReasonDialog
        open={undoOpen}
        title={lastRun ? `Undo "${lastRun.name}"` : "Undo"}
        detail="Every row this macro changed goes back to the values it had before, and anything edited since on those fields is overwritten."
        confirmLabel="Undo it"
        tone="danger"
        error={error}
        busy={busy}
        onCancel={() => {
          setUndoOpen(false);
          setError(null);
        }}
        onConfirm={confirmUndo}
      />
    </div>
  );
}
