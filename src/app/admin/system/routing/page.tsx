import { prisma } from "@/lib/db";
import { DEFAULT_BUSINESS_HOURS } from "@/lib/leads/sla";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../../_lib/access";
import { STRATEGIES } from "../../_lib/routing-admin";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail, Panel, Section } from "../../_ui/page-shell";
import { StatusDot, Timestamp } from "../../_ui/marks";
import { RoutingForms } from "./RoutingForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Routing & SLA | IB Gram Admin" };

/**
 * Where new work goes, and when it is late.
 *
 * Both of these were database-only when Phase 4 shipped its engine: the rules
 * worked, but changing one meant writing SQL against production. A routing
 * rule nobody can read is a queue that changes shape without explanation, and
 * the operator whose leads stop arriving has no way to find out why.
 *
 * Rules are evaluated lowest `priority` first and the FIRST match wins, so the
 * order on this page is the order the engine uses — not a sort the reader
 * chose. That is why the table is not sortable.
 */

type RuleRow = {
  id: string;
  name: string;
  /** "leads" or "support": which queue the rule hands out. */
  surface: string;
  priority: number;
  strategy: string;
  match: unknown;
  enabled: boolean;
  targetStaffId: string | null;
  targetTeamId: string | null;
  updatedAt: Date;
  targetStaff: { user: { username: string } } | null;
  targetTeam: { name: string } | null;
};

type PolicyRow = {
  id: string;
  name: string;
  stage: string;
  minutes: number;
  businessHoursOnly: boolean;
  enabled: boolean;
  escalateTo: { user: { username: string } } | null;
};

const STRATEGY_LABEL: Record<string, string> = Object.fromEntries(
  STRATEGIES.map((s) => [s.value, s.label]),
);

/** `Object.hasOwn`, because the stored strategy is a free string column. */
function strategyLabel(value: string): string {
  return Object.hasOwn(STRATEGY_LABEL, value) ? STRATEGY_LABEL[value]! : value;
}

/**
 * The rule's facets, in words.
 *
 * An empty object is the catch-all and must say so: rendering it as a blank
 * cell makes the most important rule on the page look like a broken row.
 */
function describeMatch(match: unknown): string {
  if (!match || typeof match !== "object" || Array.isArray(match)) return "Anything";
  const entries = Object.entries(match as Record<string, unknown>).filter(
    ([, v]) => v !== null && v !== undefined && v !== "",
  );
  if (entries.length === 0) return "Anything";

  const labels: Record<string, string> = {
    subject: "subject",
    curriculum: "curriculum",
    city: "city",
    language: "language",
    valueMin: "value ≥",
    valueMax: "value <",
  };
  return entries
    .map(([key, value]) => `${Object.hasOwn(labels, key) ? labels[key] : key} ${String(value)}`)
    .join(" · ");
}

function targetLabel(rule: RuleRow): string {
  if (rule.strategy === "named") return rule.targetStaff?.user.username ?? "nobody named";
  if (rule.targetTeam) return `${rule.targetTeam.name} team`;
  return "Everyone available";
}

const RULE_COLUMNS: Array<LedgerColumn<RuleRow>> = [
  { key: "priority", header: "Order", width: "6rem", align: "right", cell: (row) => row.priority },
  { key: "name", header: "Rule", width: "16rem", primary: true, cell: (row) => row.name },
  {
    key: "surface",
    header: "Queue",
    width: "11rem",
    cell: (row) => (row.surface === "support" ? "Support conversations" : "New enquiries"),
  },
  { key: "match", header: "Matches", width: "18rem", cell: (row) => describeMatch(row.match) },
  { key: "strategy", header: "Sends to", width: "11rem", cell: (row) => strategyLabel(row.strategy) },
  { key: "target", header: "Pool", width: "13rem", cell: (row) => targetLabel(row) },
  {
    key: "enabled",
    header: "Live",
    width: "8rem",
    cell: (row) =>
      row.enabled ? <StatusDot tone="ok" label="On" /> : <StatusDot tone="idle" label="Off" />,
  },
  {
    key: "updatedAt",
    header: "Changed",
    width: "8rem",
    cell: (row) => <Timestamp value={row.updatedAt} />,
  },
];

const POLICY_COLUMNS: Array<LedgerColumn<PolicyRow>> = [
  {
    key: "stage",
    header: "Stage",
    width: "10rem",
    primary: true,
    // Saved before the console was limited to "new": nothing clocks it, so say so.
    cell: (row) => (row.stage === "new" ? row.stage : `${row.stage} (not timed)`),
  },
  { key: "name", header: "Policy", width: "18rem", cell: (row) => row.name },
  {
    key: "minutes",
    header: "Within",
    width: "10rem",
    align: "right",
    cell: (row) => (row.minutes >= 60 ? `${(row.minutes / 60).toFixed(1)}h` : `${row.minutes}m`),
  },
  {
    key: "hours",
    header: "Clock",
    width: "12rem",
    cell: (row) => (row.businessHoursOnly ? "Business hours" : "Wall clock"),
  },
  {
    key: "escalate",
    header: "Escalates to",
    width: "12rem",
    cell: (row) => row.escalateTo?.user.username ?? "Every lead",
  },
  {
    key: "enabled",
    header: "Live",
    width: "8rem",
    cell: (row) =>
      row.enabled ? <StatusDot tone="ok" label="On" /> : <StatusDot tone="idle" label="Off" />,
  },
];

export default async function RoutingPage() {
  // automation.manage, not leads.manage: changing where every future lead goes
  // is a different power from working the leads you already own.
  await requireCapability("automation.manage");

  let rules: RuleRow[] = [];
  let policies: PolicyRow[] = [];
  let staff: Array<{ id: string; label: string }> = [];
  let teams: Array<{ id: string; name: string }> = [];
  let loadError: string | null = null;

  try {
    const [ruleRows, policyRows, staffRows, teamRows] = await Promise.all([
      prisma.routingRule.findMany({
        // Support conversations are routed by their own rules, tried in their
        // own order (src/lib/support/routing.ts); both are managed here.
        where: { surface: { in: ["leads", "support"] } },
        orderBy: [{ surface: "asc" }, { priority: "asc" }, { id: "asc" }],
        select: {
          id: true,
          name: true,
          surface: true,
          priority: true,
          strategy: true,
          match: true,
          enabled: true,
          targetStaffId: true,
          targetTeamId: true,
          updatedAt: true,
          // Named columns: the User row carries a passwordHash.
          targetStaff: { select: { user: { select: { username: true } } } },
          targetTeam: { select: { name: true } },
        },
      }),
      prisma.slaPolicy.findMany({
        where: { surface: "leads" },
        orderBy: { stage: "asc" },
        select: {
          id: true,
          name: true,
          stage: true,
          minutes: true,
          businessHoursOnly: true,
          enabled: true,
          escalateTo: { select: { user: { select: { username: true } } } },
        },
      }),
      prisma.staffMember.findMany({
        where: { status: "active" },
        orderBy: { createdAt: "asc" },
        select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } },
      }),
      prisma.team.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ]);

    rules = ruleRows as RuleRow[];
    policies = policyRows as PolicyRow[];
    staff = staffRows.map((row) => ({
      id: row.id,
      label:
        [row.user.firstName, row.user.lastName].filter(Boolean).join(" ").trim() || row.user.username,
    }));
    teams = teamRows;
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Routing is not set up on this environment yet — the Phase 4 migration has not been run."
      : error instanceof Error
        ? error.message
        : "Could not load routing.";
  }

  const live = rules.filter((r) => r.enabled).length;
  const hasCatchAll = rules.some(
    (r) =>
      r.surface === "leads" &&
      r.enabled &&
      (!r.match || typeof r.match !== "object" || Object.keys(r.match as object).length === 0),
  );
  const supportLive = rules.some((r) => r.surface === "support" && r.enabled);
  const { startHour, endHour, workingDays } = DEFAULT_BUSINESS_HOURS;
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Routing & SLA"
        description="Where a new enquiry or support conversation goes, and how long an enquiry may wait. Each queue's rules are tried in order and the first match wins — so the order below is the order the router uses."
      />

      <MetricRail
        metrics={[
          { label: "Rules", value: rules.length },
          { label: "Live", value: live },
          { label: "Catch-all", value: hasCatchAll ? "yes" : "MISSING" },
          { label: "Support routing", value: supportLive ? "on" : "off" },
          { label: "SLA policies", value: policies.filter((p) => p.enabled).length },
          {
            label: "Business hours",
            value: `${startHour}:00–${endHour}:00 ${workingDays.map((d) => dayNames[d]).join(" ")}`,
          },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Routing unavailable" detail={loadError} />
      ) : (
        <>
          {!hasCatchAll && (
            <Panel>
              {/* The single most consequential state this page can be in. A
                  specific-rules-only set drops every lead that matches none of
                  them, silently, with no owner and no error anywhere. */}
              <p style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                No catch-all rule is live. Any enquiry matching none of the rules below will arrive
                with no owner. Add a rule that matches anything, at the highest order number.
              </p>
            </Panel>
          )}

          <Section label="Rules, in the order they are tried">
            <Ledger
              caption="Routing rules"
              columns={RULE_COLUMNS}
              rows={rules}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.enabled ? "active" : "idle")}
              empty={{
                title: "No routing rules",
                detail:
                  "Without a rule, every enquiry arrives unassigned. Add one below — a rule matching anything is the safe first one.",
              }}
            />
          </Section>

          <Section label="How long a stage may wait">
            <Ledger
              caption="SLA policies"
              columns={POLICY_COLUMNS}
              rows={policies}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.enabled ? "active" : "idle")}
              empty={{
                title: "No SLA policies",
                detail: "Without a policy nothing is ever late, and the demand desk shows no clock.",
              }}
            />
          </Section>

          <RoutingForms
            staff={staff}
            teams={teams}
            strategies={STRATEGIES.map((s) => ({ value: s.value, label: s.label, detail: s.detail }))}
            rules={rules.map((r) => ({ id: r.id, name: r.name, priority: r.priority }))}
          />
        </>
      )}
    </AdminShell>
  );
}
