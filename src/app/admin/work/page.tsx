import Link from "next/link";

import { canUndo, outcomeLabel, priorityLabel, workSpine } from "@/lib/work/queue";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { activeStaff, myWorkToday, personLabel, type WorkRow } from "../_lib/work";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { AddWorkForm, BulkCheckbox, BulkOutcomeForm, WorkRowActions } from "./WorkControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "My work today | IB Gram Admin" };

/**
 * My work today.
 *
 * One screen of what this person owes, overdue first. Not a filtered view of a
 * table of everybody's work: the point of a day list is that it is short enough
 * to finish, so it carries no pager and no cross-team filter. Work for other
 * days lives on the record it belongs to.
 *
 * Rows already dealt with today stay on the list until the page is next loaded
 * fresh, which is not padding — it is what makes Undo reachable. An outcome
 * that removed its own row would take the undo control with it.
 */

const TYPE_LABEL: Record<string, string> = {
  call: "Call",
  followup: "Follow up",
  document: "Document",
  demo: "Demo",
  problem: "Problem",
  handover: "Handover",
};

const STATUS_TONE: Record<string, DotTone> = {
  open: "info",
  done: "ok",
  cancelled: "idle",
  blocked: "warn",
};

/** `Object.hasOwn`: `type` and `status` are free-text columns. */
function typeLabel(value: string): string {
  return Object.hasOwn(TYPE_LABEL, value) ? TYPE_LABEL[value]! : value;
}
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

/**
 * Every column declares a width, or none may.
 *
 * The Ledger only switches to `table-layout: fixed` when all of them are
 * budgeted, and a partially budgeted table crushes the action column to a few
 * pixels and wraps its buttons one letter per line. That has shipped here once.
 */
function buildColumns(
  now: Date,
  assignees: Array<{ id: string; label: string }>,
): Array<LedgerColumn<WorkRow>> {
  return [
    {
      key: "select",
      header: "",
      width: "2.5rem",
      cell: (row) => <BulkCheckbox id={row.id} label={row.title} />,
    },
    { key: "title", header: "What", width: "20rem", primary: true, cell: (row) => row.title },
    { key: "type", header: "Kind", width: "8rem", cell: (row) => typeLabel(row.type) },
    {
      key: "priority",
      header: "Priority",
      width: "7rem",
      cell: (row) => priorityLabel(row.priority),
    },
    {
      key: "dueAt",
      header: "Due",
      width: "9rem",
      cell: (row) =>
        row.dueAt ? (
          <Timestamp value={row.dueAt} />
        ) : (
          // "No date" is honest; a dash in a Due column reads as a bug.
          <span style={{ color: "var(--ac-ink-3)" }}>No date</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      width: "9rem",
      cell: (row) =>
        row.status === "open" ? (
          <StatusDot tone={row.needsHelp ? "warn" : "info"} label={row.needsHelp ? "Help asked" : "Open"} />
        ) : (
          <StatusDot tone={statusTone(row.status)} label={outcomeLabel(row.outcome)} />
        ),
    },
    {
      key: "from",
      header: "Came from",
      width: "11rem",
      cell: (row) => {
        if (!row.handedFrom) return <span style={{ color: "var(--ac-ink-3)" }}>—</span>;
        return (
          <span>
            {personLabel(row.handedFrom)}
            {row.giveBackAt && (
              <>
                {" "}
                <span style={{ color: "var(--ac-orange-500)", fontSize: "var(--ac-text-xs)" }}>
                  back <Timestamp value={row.giveBackAt} />
                </span>
              </>
            )}
          </span>
        );
      },
    },
    {
      key: "act",
      header: "",
      width: "30rem",
      cell: (row) => (
        <WorkRowActions
          id={row.id}
          status={row.status}
          needsHelp={row.needsHelp}
          undoable={canUndo(row, now)}
          notes={row.notes}
          assignees={assignees.filter((person) => person.id !== row.assignee?.id)}
        />
      ),
    },
  ];
}

export default async function AdminWorkPage() {
  const viewer = await requireCapability("leads.manage");
  // Read once, outside every component, and passed down. A component that
  // calls `new Date()` renders differently on the server and in the browser.
  const now = new Date();

  const [{ rows, counts, error }, assignees] = await Promise.all([
    myWorkToday(viewer.staffId, now),
    activeStaff(),
  ]);

  const columns = buildColumns(now, assignees);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Demand"
        title="My work today"
        description="What you owe today, with the late things first. One tap records an outcome and gives you two minutes to take it back."
        actions={
          <Link
            href="/admin/problems"
            style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-navy-500)" }}
          >
            Problems queue
          </Link>
        }
      />

      <MetricRail
        metrics={[
          { label: "Overdue", value: counts.overdue },
          { label: "Open", value: counts.openToday },
          { label: "Help asked", value: counts.needsHelp },
          { label: "Covering for someone", value: counts.onCover },
          { label: "Done today", value: counts.doneToday },
        ]}
      />

      <AddWorkForm assignees={assignees} />

      {error ? (
        <AdminEmptyState title="Work queue unavailable" detail={error} />
      ) : (
        <BulkOutcomeForm>
          <Ledger
            caption="My work today"
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowLabel={(row) => row.title}
            getRowState={(row) => workSpine(row, now)}
            empty={{
              title: "Nothing owed today",
              detail:
                "Work raised against a lead, a document or a demo lands here on its due date. Add something above if you need to remember it.",
            }}
          />
        </BulkOutcomeForm>
      )}
    </AdminShell>
  );
}
