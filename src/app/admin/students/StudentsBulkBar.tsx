"use client";

import { useRouter } from "next/navigation";

import { BulkBar, type BulkBarAction } from "../_ui/BulkBar";
import { useLedgerSelection } from "../_ui/LedgerSelection";

/**
 * Bridges the Ledger's selection context to the generic bulk bar.
 *
 * The actions arrive as a prop, resolved on the server from the shared bulk
 * registry (`bulkActionsForSurface("students")`), rather than being listed
 * here. That is deliberate: the registry is the security boundary — it owns
 * which model, which column, which values are legal and which capability gates
 * them — and a second hardcoded copy in this file would be free to drift into
 * offering a button the server then refuses. Today the registry has no
 * `student.status` entry, so the page renders no bar at all; the moment one is
 * added this lights up with no change here.
 *
 * Deliberately no bulk delete. A student record is somebody's child's learning
 * history, and a bulk delete of it has no undo worth the name even inside the
 * seven-day window — closing carries the same intent and is reversible in
 * substance, not just in record.
 */
export function StudentsBulkBar({
  actions,
  filters,
  totalMatching,
}: {
  actions: readonly BulkBarAction[];
  filters: string | null;
  totalMatching: number;
  /** Shown in the confirmation so the operator sees what "all matching" means. */
  describedFilters?: string[];
}) {
  const router = useRouter();
  const selection = useLedgerSelection();
  if (!selection || actions.length === 0) return null;

  return (
    <BulkBar
      selection={selection.selection}
      totalMatching={totalMatching}
      filters={filters}
      actions={actions}
      onSelectAllMatching={selection.selectAllMatching}
      onClear={selection.clear}
      onChanged={() => {
        // Clear first: the rows behind the selection have changed, so holding
        // ids that may no longer match the filter would let a second action run
        // against a stale set.
        selection.clear();
        router.refresh();
      }}
    />
  );
}
