import { prisma } from "@/lib/db";
import { KILL_SWITCH_KEY, parseRule } from "@/lib/automation/types";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, isMissingTableError, requireCapability } from "../_lib/access";
import { canEverFire, describeConditions, describeTrigger } from "../_lib/rule-options";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { StatusDot, Timestamp } from "../_ui/marks";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { KillSwitchPanel, RuleBuilder, type RuleSummary } from "./RulesClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Rules | IB Gram Admin" };

/**
 * What the automation engine is set up to do, and whether it is armed.
 *
 * The three columns an operator actually needs are "when", "if" and "then", and
 * all three are generated from the stored Json by the same functions the
 * builder uses for its live sentence. That is deliberate: a hand-written
 * summary of a rule drifts from the rule, and this table is where somebody
 * decides whether a rule is safe to take live.
 *
 * `Mode` distinguishes three states, not two. Off is off; live can act on the
 * next matching record; dry run is enabled, writing traces and touching
 * nothing — and a dry-run rule reading as "on" is how a rehearsal gets
 * mistaken for a working automation, which is the exact confusion the starter
 * set's dry-run week depends on avoiding.
 */

type RuleRow = {
  id: string;
  name: string;
  trigger: unknown;
  conditions: unknown;
  actions: unknown;
  enabled: boolean;
  dryRun: boolean;
  hourlyCeiling: number;
  runCount: number;
  lastRunAt: Date | null;
  lastError: string | null;
  autoDisabledAt: Date | null;
  autoDisabledReason: string | null;
};

function actionCount(actions: unknown): number {
  return Array.isArray(actions) ? actions.length : 0;
}

/**
 * The kill switch row, narrowed.
 *
 * Anything this module did not write reads as off, for the reason
 * `kill-switch.ts` gives: `setKillSwitch` is the only writer, so an
 * unrecognised value means somebody edited the row by hand, and guessing their
 * intent from a shape we do not recognise is how a typo in psql halts the
 * business. The engine makes exactly this judgement on every run, so the
 * console must make the same one or it will report a state the engine is not in.
 */
function readKillSwitch(value: unknown): { on: boolean; reason: string | null; at: Date | null } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { on: false, reason: null, at: null };
  }
  const record = value as Record<string, unknown>;
  const at = typeof record.at === "string" ? new Date(record.at) : null;
  return {
    on: record.on === true,
    reason: typeof record.reason === "string" && record.reason ? record.reason : null,
    at: at && !Number.isNaN(at.getTime()) ? at : null,
  };
}

/**
 * Every column carries a width.
 *
 * A partial width budget is worse than none: the declared ones become binding
 * and the rest collapse to their content, which is how a status pill once
 * rendered one letter per line.
 */
const COLUMNS: Array<LedgerColumn<RuleRow>> = [
  { key: "name", header: "Rule", width: "15rem", primary: true, cell: (row) => row.name },
  {
    key: "trigger",
    header: "When",
    width: "13rem",
    cell: (row) => describeTrigger(row.trigger),
  },
  {
    key: "conditions",
    header: "If",
    width: "20rem",
    cell: (row) => describeConditions(row.conditions),
  },
  {
    key: "actions",
    header: "Then",
    width: "7rem",
    align: "right",
    cell: (row) => `${actionCount(row.actions)} step${actionCount(row.actions) === 1 ? "" : "s"}`,
  },
  {
    key: "mode",
    header: "Mode",
    width: "9rem",
    cell: (row) => {
      if (!row.enabled) return <StatusDot tone="idle" label="Off" />;
      if (row.dryRun) return <StatusDot tone="info" label="Dry run" />;
      /**
       * "Live" is a claim about whether this rule can actually run, not just
       * about its flags.
       *
       * Only a `schedule` trigger is swept today: `/api/automation/tick`
       * steps over every other kind, and `fireEvent` — which would serve an
       * `event` rule — has no caller anywhere in the app. Nothing evaluates a
       * `condition` trigger at all.
       *
       * So a rule built on either of those kinds and switched on would sit
       * here labelled Live and healthy, run nothing, write no AutomationRun
       * row, and leave "Last run" blank — which reads as "nothing matched
       * yet" rather than "this can never fire".
       */
      return canEverFire(row.trigger) ? (
        <StatusDot tone="ok" label="Live" />
      ) : (
        <StatusDot tone="warn" label="Cannot fire" />
      );
    },
  },
  { key: "runs", header: "Runs", width: "6rem", align: "right", cell: (row) => row.runCount },
  {
    key: "lastRunAt",
    header: "Last run",
    width: "8rem",
    cell: (row) => <Timestamp value={row.lastRunAt} />,
  },
  {
    key: "why",
    header: "Needs attention",
    width: "18rem",
    cell: (row) =>
      row.autoDisabledReason ? (
        <span style={{ color: "var(--ac-danger)" }}>{row.autoDisabledReason}</span>
      ) : row.lastError ? (
        <span style={{ color: "var(--ac-warn)" }}>{row.lastError}</span>
      ) : !parseRule({
          id: row.id,
          name: row.name,
          trigger: row.trigger,
          conditions: row.conditions,
          actions: row.actions,
          enabled: row.enabled,
          dryRun: row.dryRun,
          hourlyCeiling: row.hourlyCeiling,
        }) ? (
        // The engine skips a rule it cannot parse, silently. Without this the
        // row sits here looking armed, with a plausible sentence describing
        // behaviour that never happens.
        <span style={{ color: "var(--ac-danger)" }}>
          Stored shape is unreadable — the engine skips this rule entirely. Re-save it.
        </span>
      ) : !canEverFire(row.trigger) ? (
        <span style={{ color: "var(--ac-warn)" }}>
          Nothing sweeps this trigger kind yet, so it never runs. Only a schedule trigger fires today.
        </span>
      ) : (
        "—"
      ),
  },
];

export default async function RulesPage() {
  await requireCapability("automation.manage");
  // Automation is not finance: without money.view the builder does not offer
  // money fields, and rule-actions.ts refuses a condition or a test on one.
  const showMoney = await can("money.view");

  let rules: RuleRow[] = [];
  let staff: Array<{ id: string; label: string }> = [];
  let runs24h = 0;
  let killSwitch = { on: false, reason: null as string | null, at: null as Date | null };
  let loadError: string | null = null;

  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [ruleRows, staffRows, runCount, setting] = await Promise.all([
      prisma.automationRule.findMany({
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          name: true,
          trigger: true,
          conditions: true,
          actions: true,
          enabled: true,
          dryRun: true,
          hourlyCeiling: true,
          runCount: true,
          lastRunAt: true,
          lastError: true,
          autoDisabledAt: true,
          autoDisabledReason: true,
        },
      }),
      prisma.staffMember.findMany({
        where: { status: "active" },
        orderBy: { createdAt: "asc" },
        // Named columns: the User row behind a staff member carries a
        // passwordHash, and `select: { user: true }` would carry it into the
        // props of a client component.
        select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } },
      }),
      prisma.automationRun.count({ where: { startedAt: { gte: since } } }),
      prisma.siteSetting.findUnique({ where: { key: KILL_SWITCH_KEY }, select: { value: true } }),
    ]);

    rules = ruleRows as RuleRow[];
    staff = staffRows.map((row) => ({
      id: row.id,
      label:
        [row.user.firstName, row.user.lastName].filter(Boolean).join(" ").trim() || row.user.username,
    }));
    runs24h = runCount;
    killSwitch = readKillSwitch(setting?.value);
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Automation is not set up on this environment yet — the Phase 6 migration has not been run."
      : error instanceof Error
        ? error.message
        : "Could not load the rules.";
  }

  const live = rules.filter((rule) => rule.enabled && !rule.dryRun).length;
  const rehearsing = rules.filter((rule) => rule.enabled && rule.dryRun).length;
  const autoDisabled = rules.filter((rule) => rule.autoDisabledAt !== null).length;

  const summaries: RuleSummary[] = rules.map((rule) => ({
    id: rule.id,
    name: rule.name,
    hourlyCeiling: rule.hourlyCeiling,
    enabled: rule.enabled,
    dryRun: rule.dryRun,
    trigger: rule.trigger,
    conditions: rule.conditions,
    actions: rule.actions,
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Automation"
        title="Rules"
        description="When something happens, if a record looks a certain way, then do these things. Every rule is read back to you as a sentence — that sentence is generated from the rule itself, so it cannot disagree with what runs."
      />

      <MetricRail
        metrics={[
          { label: "Rules", value: rules.length },
          { label: "Live", value: live },
          { label: "In dry run", value: rehearsing },
          { label: "Auto-disabled", value: autoDisabled },
          { label: "Runs, last 24h", value: runs24h },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Automation unavailable" detail={loadError} />
      ) : (
        <>
          <KillSwitchPanel
            on={killSwitch.on}
            reason={killSwitch.reason}
            since={
              killSwitch.at
                ? new Intl.DateTimeFormat("en-IN", {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "Asia/Kolkata",
                  }).format(killSwitch.at)
                : null
            }
          />

          {autoDisabled > 0 && (
            <Panel className="mb-6">
              {/* The one state worth interrupting the page for: these rules are
                  off because they tripped their own ceiling, so whatever they
                  were supposed to be doing has not happened since. */}
              <p style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                {autoDisabled} rule{autoDisabled === 1 ? " has" : "s have"} been disabled automatically after
                crossing an hourly ceiling. Read the reason in the table, fix the cause or raise the ceiling,
                then switch the rule back on — re-enabling clears the auto-disable.
              </p>
            </Panel>
          )}

          <Section label="Every rule, oldest first">
            <Ledger
              caption="Automation rules"
              columns={COLUMNS}
              rows={rules}
              getRowKey={(row) => row.id}
              getRowState={(row) =>
                row.autoDisabledAt
                  ? "danger"
                  : !row.enabled
                    ? "idle"
                    : row.dryRun
                      ? "attention"
                      : "active"
              }
              empty={{
                title: "No rules yet",
                detail:
                  "Build one below, or install the seven starter rules from the plan — they arrive in dry run, so they log what they would do without doing it.",
              }}
            />
          </Section>

          <RuleBuilder rules={summaries} staff={staff} showMoney={showMoney} />
        </>
      )}
    </AdminShell>
  );
}
