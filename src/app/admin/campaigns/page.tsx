import Link from "next/link";

import { prisma } from "@/lib/db";
import { emailTemplateChoices } from "@/lib/automation/actions";
import { parseRule, type ConditionNode, type ParsedRule } from "@/lib/automation/types";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { listViews } from "../_lib/saved-views";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { StatusDot, Timestamp } from "../_ui/marks";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { CampaignsClient, type TemplateOption, type ViewOption } from "./CampaignsClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Scheduled campaigns | IB Gram Admin" };

/**
 * A saved view, an email template and a schedule.
 *
 * There is no Campaign model and deliberately so: a campaign IS a scheduled
 * `AutomationRule` whose action is an email, which is what the schedule trigger
 * exists for. A parallel table would have needed its own runner, its own
 * ceiling and its own run log to end up saying what `AutomationRun` already
 * says — and two engines that both send email is how the same person gets the
 * same message twice.
 *
 * The consequence is visible and this page states it: everything here also
 * appears under Rules, because it is the same row.
 *
 * The audience is a COPY of the view's filters, translated into the rule's
 * condition tree when the campaign was created. Nothing in the engine reads a
 * saved view, so there is nowhere for a live reference to live — and a campaign
 * whose audience changed because a colleague edited a shared view would be far
 * worse than one that is explicit about being a snapshot.
 */

/** The surfaces a campaign audience can come from. Mirrors `AUDIENCE_SUBJECT`
 *  in `_lib/reply-actions.ts`, which is the validator — this list only decides
 *  what the form OFFERS, so a drift between them produces a refusal with a
 *  reason rather than a campaign that cannot send. */
const AUDIENCE_SURFACES: Array<{ key: string; label: string }> = [
  { key: "tutors", label: "Tutors" },
  { key: "students", label: "Students" },
];

type CampaignRow = {
  id: string;
  rule: ParsedRule;
  viewName: string | null;
  templateKey: string;
  everyMinutes: number;
  subject: string;
  filterCount: number;
  autoDisabledReason: string | null;
  lastRunAt: Date | null;
  lastError: string | null;
  /** Distinct addresses this campaign has emailed for real, from the email log. */
  recipients: number;
  /** How many of them it has emailed more than once (only before send-once). */
  repeats: number;
};

/**
 * Leaves in the tree, which is the only honest one-number summary of it.
 *
 * Read through one loose shape rather than narrowed with `in`: `ConditionNode`
 * includes the empty tree as `Record<string, never>`, against which every `in`
 * narrowing resolves to `never` and the recursion stops typechecking for
 * reasons that have nothing to do with the arithmetic.
 */
function countLeaves(node: ConditionNode): number {
  const tree = node as { all?: ConditionNode[]; any?: ConditionNode[]; not?: ConditionNode; field?: string };
  if (Array.isArray(tree.all)) return tree.all.reduce((sum, child) => sum + countLeaves(child), 0);
  if (Array.isArray(tree.any)) return tree.any.reduce((sum, child) => sum + countLeaves(child), 0);
  if (tree.not) return countLeaves(tree.not);
  return tree.field ? 1 : 0;
}

function intervalLabel(minutes: number): string {
  if (minutes === 60) return "Hourly";
  if (minutes === 1440) return "Daily";
  if (minutes === 10_080) return "Weekly";
  if (minutes % 60 === 0) return `Every ${minutes / 60}h`;
  return `Every ${minutes}m`;
}

/**
 * `viewId` / `viewName` ride along inside the trigger Json because the schema
 * has no column for them. `parseTrigger` rebuilds a clean `Trigger` from the
 * keys it knows and drops the rest, so these are read straight off the row and
 * read defensively: a campaign whose trigger was rewritten by the rule builder
 * loses the label, which is a missing caption rather than a broken page.
 */
function viewNameOf(trigger: unknown): string | null {
  if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) return null;
  const name = (trigger as { viewName?: unknown }).viewName;
  return typeof name === "string" && name.trim() ? name : null;
}

const COLUMNS: Array<LedgerColumn<CampaignRow>> = [
  { key: "name", header: "Campaign", width: "17rem", primary: true, cell: (row) => row.rule.name },
  {
    key: "audience",
    header: "Audience",
    width: "16rem",
    cell: (row) => (
      <span style={{ display: "block" }}>
        <span style={{ display: "block" }}>{row.viewName ?? "view not recorded"}</span>
        <span style={{ display: "block", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {row.subject} · {row.filterCount} {row.filterCount === 1 ? "filter" : "filters"}
        </span>
      </span>
    ),
  },
  { key: "template", header: "Sends", width: "13rem", cell: (row) => row.templateKey },
  { key: "schedule", header: "How often", width: "8rem", cell: (row) => intervalLabel(row.everyMinutes) },
  {
    key: "state",
    header: "State",
    width: "10rem",
    cell: (row) => {
      if (row.autoDisabledReason) return <StatusDot tone="danger" label="Auto-disabled" />;
      if (!row.rule.enabled) return <StatusDot tone="idle" label="Paused" />;
      return row.rule.dryRun ? (
        <StatusDot tone="info" label="Rehearsing" />
      ) : (
        <StatusDot tone="ok" label="Live" />
      );
    },
  },
  {
    key: "recipients",
    header: "Emailed",
    width: "8rem",
    align: "right",
    cell: (row) => row.recipients,
  },
  {
    key: "repeats",
    header: "Twice",
    width: "7rem",
    align: "right",
    cell: (row) =>
      row.repeats > 0 ? (
        <span style={{ color: "var(--ac-danger)", fontWeight: 700 }}>{row.repeats}</span>
      ) : (
        row.repeats
      ),
  },
  { key: "ceiling", header: "Runs/hr cap", width: "8rem", align: "right", cell: (row) => row.rule.hourlyCeiling },
  { key: "lastRunAt", header: "Last run", width: "9rem", cell: (row) => <Timestamp value={row.lastRunAt} /> },
];

export default async function CampaignsPage() {
  // automation.manage: a campaign decides that a list of real people receives
  // an email on a clock, which is the strongest thing this console can arrange
  // without a human in the loop.
  await requireCapability("automation.manage");

  let rows: CampaignRow[] = [];
  let views: ViewOption[] = [];
  let templates: TemplateOption[] = [];
  let unreadable = 0;
  let loadError: string | null = null;

  try {
    // ponytail: every rule is fetched and the campaigns filtered out here,
    // because "scheduled, with an email action" is a predicate over two Json
    // columns and `parseRule` is the only thing allowed to read them. A console
    // holds tens of rules; push a `trigger` path filter into the `where` if
    // that stops being true.
    const ruleRows = await prisma.automationRule.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        trigger: true,
        conditions: true,
        actions: true,
        enabled: true,
        dryRun: true,
        hourlyCeiling: true,
        autoDisabledReason: true,
        lastRunAt: true,
        lastError: true,
      },
    });

    const campaigns: Array<{ row: (typeof ruleRows)[number]; rule: ParsedRule }> = [];
    for (const row of ruleRows) {
      const rule = parseRule(row);
      if (!rule) {
        // Counted, not hidden. A rule the engine refuses is a rule that never
        // runs, and the operator who built it needs to know it exists.
        unreadable += 1;
        continue;
      }
      if (rule.trigger.kind !== "schedule") continue;
      if (!rule.actions.some((action) => action.type === "email")) continue;
      campaigns.push({ row, rule });
    }

    /**
     * Who has already been emailed, out of the email log.
     *
     * The outbound rows, not the run log: a run is `ok` when its email step was
     * skipped because that address already had this campaign, so counting runs
     * would call every re-sweep a second send. Only attempts that went out
     * count; a rehearsal sends nothing and writes no row.
     */
    const ids = campaigns.map((entry) => entry.row.id);
    const sent =
      ids.length === 0
        ? []
        : await prisma.outboundMessage.groupBy({
            by: ["ruleId", "toRef"],
            where: { ruleId: { in: ids }, channel: "email", status: { in: ["sent", "bounced", "complained"] } },
            _count: { _all: true },
          });

    const reach = new Map<string, { recipients: number; repeats: number }>();
    for (const group of sent) {
      if (!group.ruleId) continue;
      const tally = reach.get(group.ruleId) ?? { recipients: 0, repeats: 0 };
      tally.recipients += 1;
      if (group._count._all > 1) tally.repeats += 1;
      reach.set(group.ruleId, tally);
    }

    // What the Message menu offers: coded bodies plus enabled template rows.
    templates = await emailTemplateChoices();

    rows = campaigns.map(({ row, rule }) => {
      const email = rule.actions.find((action) => action.type === "email");
      const tally = reach.get(row.id) ?? { recipients: 0, repeats: 0 };
      return {
        id: row.id,
        rule,
        viewName: viewNameOf(row.trigger),
        templateKey: email && email.type === "email" ? email.templateKey : "—",
        everyMinutes: rule.trigger.kind === "schedule" ? rule.trigger.everyMinutes : 0,
        subject: rule.trigger.kind === "schedule" ? rule.trigger.subject : "—",
        filterCount: countLeaves(rule.conditions),
        autoDisabledReason: row.autoDisabledReason,
        lastRunAt: row.lastRunAt,
        lastError: row.lastError,
        recipients: tally.recipients,
        repeats: tally.repeats,
      };
    });

    // Own and shared views both, because the campaign copies the filters at
    // creation — unlike a scheduled report, which reads the view every send and
    // therefore has to insist on one you own.
    const bySurface = await Promise.all(
      AUDIENCE_SURFACES.map(async (surface) => ({
        surface,
        views: await listViews({ surface: surface.key }).catch(() => []),
      })),
    );
    views = bySurface.flatMap(({ surface, views: list }) =>
      list.map((view) => ({
        id: view.id,
        name: view.name,
        surfaceLabel: surface.label,
        filterCount: view.filters.length,
        ownerLabel: view.ownerLabel,
      })),
    );
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Automation is not set up on this environment yet — the Phase 6 migration has not been run."
      : error instanceof Error
        ? error.message
        : "Could not load campaigns.";
  }

  const live = rows.filter((row) => row.rule.enabled && !row.rule.dryRun).length;
  const rehearsing = rows.filter((row) => row.rule.enabled && row.rule.dryRun).length;
  const repeated = rows.reduce((sum, row) => sum + row.repeats, 0);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Automation"
        title="Scheduled campaigns"
        description="A saved view for the audience, an email template for the message, and a clock. Each one is a scheduled automation rule, so it also appears under Rules — it is the same row."
      />

      <MetricRail
        metrics={[
          { label: "Campaigns", value: rows.length },
          { label: "Live", value: live },
          { label: "Rehearsing", value: rehearsing },
          { label: "Sent twice", value: repeated },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Campaigns unavailable" detail={loadError} />
      ) : (
        <>
          <Panel>
            {/* The honest version of "a per-recipient ceiling applied". Three
                separate mechanisms get confused for one guarantee, and an
                operator who believes the engine dedupes will build a campaign
                that mails the same parent every tick. */}
            <h2
              style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)", marginBottom: "6px" }}
            >
              How a second send to the same person is prevented
            </h2>
            <ul
              style={{
                display: "grid",
                gap: "6px",
                fontSize: "var(--ac-text-sm)",
                color: "var(--ac-ink-2)",
                listStyle: "disc",
                paddingLeft: "18px",
              }}
            >
              <li>
                <strong>The hourly ceiling</strong> caps how many times a campaign may RUN in a rolling hour, and
                disables it on the way past. It bounds the blast; it does not look at who is in it.
              </li>
              <li>
                <strong>Each address gets a campaign once.</strong> Before every send the engine checks the
                email log for this campaign and that address; somebody already sent to, or held in the
                send queue, is skipped and the run trace says so. The mail sender checks the same thing
                again as a backstop. To reach the same people again, create a new campaign.
              </li>
              <li>
                <strong>The email log</strong> is what the <em>Emailed</em> and <em>Twice</em> columns below
                count. <em>Twice</em> can only be non-zero for sends made before the once-per-address rule
                existed.
              </li>
              <li>
                <strong>One sweep looks at the newest 200 records</strong> of the audience&rsquo;s table, the
                same as every schedule rule. A view that matches people older than that never reaches them,
                and the run log records the truncation when it happens. Narrow the view, or split it, if
                the audience is bigger.
              </li>
            </ul>
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginTop: "8px" }}>
              Every campaign therefore starts in rehearsal, and <Link href="/admin/logs/automation" style={{ color: "var(--ac-navy-500)", fontWeight: 600 }}>its runs</Link>{" "}
              show what it would have sent, to whom, before anybody is mailed.
            </p>
          </Panel>

          <Panel className="mt-4">
            {/* This panel used to say no scheduler existed. It was written
                before `/api/automation/tick` landed in the same batch, and it
                was wrong in the reassuring direction: an operator who believes
                a campaign is inert skips the rehearsal this page calls
                mandatory, and the first cron tick mails everybody. */}
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
              <strong>What makes a campaign actually send.</strong> The sweeper exists:{" "}
              <code>POST /api/automation/tick</code> runs every live schedule rule whose interval has
              elapsed. It needs two things that are not set from this page —{" "}
              <code>AUTOMATION_TICK_SECRET</code> in the environment, and something calling it on a
              schedule. Until both are true a campaign is defined and audited and never fires; once
              both are true it sends on its next interval, including any campaign left live from
              earlier.
            </p>
          </Panel>

          {unreadable > 0 && (
            <Panel className="mt-4">
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-danger)", fontWeight: 600 }}>
                {unreadable} automation {unreadable === 1 ? "rule" : "rules"} could not be read and{" "}
                {unreadable === 1 ? "is" : "are"} not shown here. A rule the engine refuses to parse never runs — open
                Rules to repair it.
              </p>
            </Panel>
          )}

          <Section label="Campaigns" className="mt-6">
            <Ledger
              caption="Scheduled campaigns"
              columns={COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              getRowState={(row) =>
                row.autoDisabledReason
                  ? "danger"
                  : !row.rule.enabled
                    ? "idle"
                    : row.rule.dryRun
                      ? "attention"
                      : "active"
              }
              empty={{
                title: "No campaigns",
                detail:
                  "A campaign needs a saved view to aim at. Filter the tutor or student table down to the people you mean, save that view, then build the campaign below.",
              }}
            />
          </Section>

          {rows.some((row) => row.autoDisabledReason || row.lastError) && (
            <Section label="Why a campaign stopped">
              <ul style={{ display: "grid", gap: "8px" }}>
                {rows
                  .filter((row) => row.autoDisabledReason || row.lastError)
                  .map((row) => (
                    <li
                      key={row.id}
                      style={{
                        border: "1px solid var(--ac-line)",
                        borderRadius: "var(--ac-radius)",
                        background: "var(--ac-surface)",
                        padding: "10px 12px",
                        fontSize: "var(--ac-text-sm)",
                      }}
                    >
                      <strong style={{ color: "var(--ac-ink)" }}>{row.rule.name}</strong>
                      <span style={{ color: "var(--ac-ink-2)" }}>
                        {" — "}
                        {row.autoDisabledReason ?? row.lastError}
                      </span>
                    </li>
                  ))}
              </ul>
            </Section>
          )}

          <CampaignsClient
            views={views}
            templates={templates}
            campaigns={rows.map((row) => ({
              id: row.id,
              name: row.rule.name,
              enabled: row.rule.enabled,
              dryRun: row.rule.dryRun,
            }))}
          />
        </>
      )}
    </AdminShell>
  );
}
