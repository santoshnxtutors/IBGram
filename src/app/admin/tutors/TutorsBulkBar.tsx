"use client";

import { useRouter } from "next/navigation";

import { BulkBar, type BulkBarAction } from "../_ui/BulkBar";
import { useLedgerSelection } from "../_ui/LedgerSelection";
import type { MacroOption } from "../_ui/MacroMenu";

/**
 * Bridges the Ledger's selection context to the generic bulk bar.
 *
 * The bar takes a selection as a prop so it can be reused by a surface that
 * manages selection differently; this adapter is the one place that knows the
 * tutors table keeps its selection in the Ledger's context.
 */

/**
 * The bulk actions a tutor supports.
 *
 * Status moves only, and they map 1:1 onto the `tutor.status` registry entry —
 * the values here must stay inside its option list or the run is refused
 * server-side. "Delete" is absent on purpose: deleting a tutor cascades to
 * their subjects, locations, reviews and reach pages, so the seven-day undo
 * window cannot honestly restore one. Archiving is the reversible move that
 * carries the same intent, and it is what the delete route sets anyway.
 */
const ACTIONS: BulkBarAction[] = [
  { action: "tutor.status", label: "Publish (active)", value: "active", valueLabel: "Active" },
  { action: "tutor.status", label: "Pause", value: "paused", valueLabel: "Paused" },
  { action: "tutor.status", label: "Move to draft", value: "draft", valueLabel: "Draft" },
  { action: "tutor.status", label: "Archive", value: "archived", valueLabel: "Archived", tone: "danger" },
];

export function TutorsBulkBar({
  filters,
  totalMatching,
  macros,
}: {
  filters: string | null;
  totalMatching: number;
  /** The tutors macros, offered in the bar so they can run on "all matching". */
  macros?: readonly MacroOption[];
}) {
  const router = useRouter();
  const selection = useLedgerSelection();
  if (!selection) return null;

  return (
    <BulkBar
      selection={selection.selection}
      totalMatching={totalMatching}
      filters={filters}
      actions={ACTIONS}
      macros={macros}
      onSelectAllMatching={selection.selectAllMatching}
      onClear={selection.clear}
      onChanged={() => {
        // Clear first: the rows behind the selection have changed, so holding
        // ids that may no longer match the filter would let a second action
        // run against a stale set.
        selection.clear();
        router.refresh();
      }}
    />
  );
}
