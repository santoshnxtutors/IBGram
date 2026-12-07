import { requireCapability } from "../../_lib/access";
import { loadLogsOverview } from "../../_lib/logs-admin";
import { MetricRail, Panel, WorkColumn, type WorkItem } from "../../_ui/page-shell";
import { LogsFrame, groupDigits, recordLogView } from "../_chrome";

export const dynamic = "force-dynamic";
export const metadata = { title: "Logs overview | IB Gram Admin" };

/**
 * The front door of the logs console.
 *
 * Its job is to answer "is anything wrong, and where do I go" in one screen,
 * which is why the rail counts the three things worth being woken up for —
 * failed sign-ins, reveals, exports waiting for sign-off — rather than a total
 * row count nobody can act on.
 *
 * A table that has not been migrated onto this environment shows a dash and
 * says so. A zero would be a claim, and the wrong one.
 */

function metricOf(value: number | null): string {
  return value === null ? "—" : groupDigits(value);
}

export default async function LogsOverviewPage() {
  // One door: 404 without logs.view, the same as every surface behind it.
  await requireCapability("logs.view");

  const [overview] = await Promise.all([loadLogsOverview(), recordLogView("/admin/logs/overview/")]);

  const items: WorkItem[] = [
    ...overview.lines.map((line) => ({
      id: line.surface,
      state: (line.count === null ? "idle" : line.count > 0 ? "active" : "idle") as WorkItem["state"],
      lead: line.count === null ? "—" : groupDigits(line.count),
      title: line.label,
      detail: line.count === null ? "Not on this environment yet — the migration has not been run." : line.blurb,
      actionLabel: "Open",
      actionHref: `/admin/logs/${line.surface}/`,
    })),
    {
      id: "reveals",
      state: (overview.reveals ? "attention" : "idle") as WorkItem["state"],
      lead: metricOf(overview.reveals),
      title: "Reveals",
      detail: "Every time a masked contact detail was unmasked, by whom and why.",
      actionLabel: "Open",
      actionHref: "/admin/logs/reveals/",
    },
    {
      id: "automation",
      state: (overview.automationFailures ? "danger" : "idle") as WorkItem["state"],
      lead: metricOf(overview.automationFailures),
      title: "Automation runs",
      detail: "Rule runs with their step trace. The count is failures — a rule that declined is not one.",
      actionLabel: "Open",
      actionHref: "/admin/logs/automation/",
    },
  ];

  return (
    <LogsFrame
      active="/admin/logs/overview/"
      title="Logs"
      description="Ten surfaces behind one capability: what was read, what was changed, who signed in, what was searched for, what left the building. Everything here is read-only — nothing on these pages changes a record."
      print={false}
      printHref="/admin/logs/overview/?print=1"
    >
      <MetricRail
        metrics={[
          { label: `Failed sign-ins, ${overview.days}d`, value: metricOf(overview.failedSignIns) },
          { label: `Reveals, ${overview.days}d`, value: metricOf(overview.reveals) },
          { label: "Exports waiting", value: metricOf(overview.pendingExports) },
          { label: `Automation failures, ${overview.days}d`, value: metricOf(overview.automationFailures) },
          { label: `Changes, ${overview.days}d`, value: metricOf(overview.lines.find((line) => line.surface === "audit")?.count ?? null) },
        ]}
      />

      <Panel className="mb-4">
        <p className="ac-section mb-2">How to read these</p>
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          Counts cover the last {overview.days} days. A dash means that table is not on this environment yet, which
          is different from nothing having happened. Contact details arrive masked on every surface — unmasking one
          needs the reveal capability, a written reason, and it leaves a row in the reveal log.
        </p>
      </Panel>

      <WorkColumn
        items={items}
        emptyTitle="No logs on this environment"
        emptyDetail="None of the log tables exist here yet."
      />
    </LogsFrame>
  );
}
