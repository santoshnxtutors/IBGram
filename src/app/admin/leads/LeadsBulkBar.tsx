"use client";

import { useRouter } from "next/navigation";

import { BulkBar, type BulkBarAction } from "../_ui/BulkBar";
import { useLedgerSelection } from "../_ui/LedgerSelection";
import type { MacroOption } from "../_ui/MacroMenu";

/**
 * Bridges the Ledger's selection context to the generic bulk bar.
 *
 * The bar is written to take a selection as a prop so it can be reused by a
 * surface that manages selection differently; this adapter is the one place
 * that knows the leads table keeps its selection in the Ledger's context.
 */

/**
 * The bulk actions a lead supports.
 *
 * Deliberately only status moves. "Delete" is absent: a lead is the record of
 * someone asking for help, and a bulk delete of 4,812 of them has no undo
 * worth the name even with the seven-day window — closing or marking spam
 * carries the same intent and is reversible in substance, not just in record.
 */
const ACTIONS: BulkBarAction[] = [
  { action: "lead.status", label: "Mark as reviewing", value: "reviewing", valueLabel: "Reviewing" },
  { action: "lead.status", label: "Mark as contacted", value: "contacted", valueLabel: "Contacted" },
  { action: "lead.status", label: "Close", value: "closed", valueLabel: "Closed" },
  { action: "lead.status", label: "Mark as spam", value: "spam", valueLabel: "Spam", tone: "danger" },
];

export function LeadsBulkBar({
  filters,
  totalMatching,
  macros,
}: {
  filters: string | null;
  totalMatching: number;
  /** Shown in the confirmation so the operator sees what "all matching" means. */
  describedFilters?: string[];
  /** The leads macros, offered in the bar so they can run on "all matching". */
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

/** The same actions, audited and undoable, on the one lead open in the inspector. */
export function LeadRecordActions({ id, macros }: { id: string; macros?: readonly MacroOption[] }) {
  const router = useRouter();
  return (
    <BulkBar
      record
      selection={{ mode: "ids", ids: [id] }}
      totalMatching={1}
      actions={ACTIONS}
      macros={macros}
      onSelectAllMatching={() => {}}
      onClear={() => router.refresh()}
      onChanged={() => router.refresh()}
    />
  );
}
