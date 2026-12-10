import Link from "next/link";

import { priorityLabel, workSpine } from "@/lib/work/queue";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { activeStaff, personLabel, problemsQueue, type WorkRow } from "../_lib/work";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { StatusDot, Timestamp } from "../_ui/marks";
import { ProblemAnswer } from "../work/WorkControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Problems | IB Gram Admin" };

/**
 * The Problems queue — spec bullet 6.
 *
 * Somebody working a queue who gets stuck has two options: guess, or stop. The
 * "Need help" button on a work item is the third, and this is where the raised
 * hands land.
 *
 * Gated on `people.edit`, which is the capability only leads and owners hold —
 * the spec says leads answer this queue, and `people.view` is held by every
 * level down to viewer, so gating on that would put a read-only account in
 * charge of unblocking the floor. A manager who needs to answer problems is
 * given `people.edit` as an explicit grant, which is the access model working
 * rather than being routed around.
 *
 * Oldest and most urgent first. A problem is a person who has stopped, so the
 * cost of a wait here is not the item, it is the hour.
 */

function buildColumns(
  now: Date,
  assignees: Array<{ id: string; label: string }>,
): Array<LedgerColumn<WorkRow>> {
  return [
    { key: "title", header: "Problem", width: "20rem", primary: true, cell: (row) => row.title },
    {
      key: "who",
      header: "Stuck",
      width: "11rem",
      cell: (row) => personLabel(row.assignee),
    },
    { key: "priority", header: "Priority", width: "7rem", cell: (row) => priorityLabel(row.priority) },
    {
      key: "waiting",
      header: "Raised",
      width: "9rem",
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
    {
      key: "dueAt",
      header: "Due",
      width: "9rem",
      cell: (row) =>
        row.dueAt ? <Timestamp value={row.dueAt} /> : <span style={{ color: "var(--ac-ink-3)" }}>No date</span>,
    },
    {
      key: "state",
      header: "State",
      width: "9rem",
      cell: (row) => (
        <StatusDot
          tone={row.status === "open" ? "warn" : "idle"}
          label={row.status === "open" ? "Waiting" : "Closed"}
        />
      ),
    },
    {
      // The last line of the notes is the question. The whole column would wrap
      // a day of appended notes into the row and push the controls off screen.
      key: "asked",
      header: "Asked",
      width: "18rem",
      cell: (row) => lastNote(row.notes) ?? <span style={{ color: "var(--ac-ink-3)" }}>No detail given</span>,
    },
    {
      key: "act",
      header: "",
      width: "28rem",
      cell: (row) => (
        <ProblemAnswer id={row.id} assignees={assignees.filter((person) => person.id !== row.assignee?.id)} />
      ),
    },
  ];
}

function lastNote(notes: string | null): string | null {
  if (!notes) return null;
  const lines = notes.split("\n").filter((line) => line.trim().length > 0);
  return lines.length > 0 ? lines[lines.length - 1]! : null;
}

export default async function AdminProblemsPage() {
  const viewer = await requireCapability("people.edit");
  const now = new Date();

  const [{ rows, answeredToday, error }, assignees] = await Promise.all([problemsQueue(viewer, now), activeStaff()]);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Demand"
        title="Problems"
        description="Everyone who has raised a hand on a piece of work. Answer it, take it, or hand it to somebody who can — the item goes back to its owner either way."
        actions={
          <Link
            href="/admin/work"
            style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-navy-500)" }}
          >
            My work today
          </Link>
        }
      />

      <MetricRail
        metrics={[
          { label: "Waiting on a lead", value: rows.filter((row) => row.status === "open").length },
          { label: "Answered today", value: answeredToday },
        ]}
      />

      {error ? (
        <AdminEmptyState title="Problems queue unavailable" detail={error} />
      ) : (
        <Ledger
          caption="Problems"
          columns={buildColumns(now, assignees)}
          rows={rows}
          getRowKey={(row) => row.id}
          getRowLabel={(row) => row.title}
          getRowState={(row) => workSpine(row, now)}
          empty={{
            title: "Nobody is stuck",
            detail:
              "When an operator presses Need help on a work item it appears here with what they asked, so an answer is one line rather than a meeting.",
          }}
        />
      )}
    </AdminShell>
  );
}
