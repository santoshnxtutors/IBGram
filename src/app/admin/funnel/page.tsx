import { prisma } from "@/lib/db";
import { buildFunnel, formatRate, overallConversion, type StageCount } from "@/lib/leads/funnel";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { scopeWhere, withScope } from "../_lib/scope";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { TrackMeter } from "../_ui/marks";

export const dynamic = "force-dynamic";
export const metadata = { title: "Funnel | IB Gram Admin" };

/**
 * Enquiry → demo → paid.
 *
 * The phase's completion criterion is that this "reconciles exactly to the
 * leads ledger", so the page says whether it does rather than leaving the
 * reader to trust it. A funnel whose numbers quietly stop matching the table
 * they came from is worse than no funnel — somebody plans hiring against it.
 *
 * Buckets are "furthest point reached", not "passed through", because that is
 * the only shape where each lead is counted exactly once.
 */

const BREAKDOWNS = [
  { key: "city", label: "City" },
  { key: "subject", label: "Subject" },
  { key: "sourceType", label: "Arrived as" },
  { key: "source", label: "Source page" },
  // Owner last because it is the only one that costs a second query — see
  // `ownerNames`. The others are plain columns on Lead.
  { key: "ownerId", label: "Owner" },
] as const;

type BreakdownKey = (typeof BREAKDOWNS)[number]["key"];
const BREAKDOWN_KEYS = new Set<string>(BREAKDOWNS.map((b) => b.key));

/**
 * What a null facet is called.
 *
 * An unowned lead is a real group, not a row to hide: the whole point of this
 * page is that the breakdown sums to the ledger, and dropping the nulls is the
 * fastest way to break that. "Unassigned" is also the word the demand desk
 * uses for the same state, so the two pages read as one system.
 */
const UNASSIGNED = "Unassigned";
const NOT_RECORDED = "Not recorded";

type BreakdownRow = {
  /**
   * Distinct from `label`, because an owner group is keyed by staff id. Two
   * colleagues with the same display name would otherwise collapse into one
   * row with a duplicate React key — and a merged row under-reports both.
   */
  key: string;
  label: string;
  total: number;
  paid: number;
  lost: number;
  rate: number | null;
};

const BREAKDOWN_COLUMNS: Array<LedgerColumn<BreakdownRow>> = [
  { key: "label", header: "Group", width: "18rem", primary: true, cell: (row) => row.label },
  { key: "total", header: "Enquiries", width: "9rem", align: "right", cell: (row) => row.total },
  { key: "paid", header: "Paid", width: "8rem", align: "right", cell: (row) => row.paid },
  { key: "lost", header: "Lost", width: "8rem", align: "right", cell: (row) => row.lost },
  {
    key: "rate",
    header: "Conversion",
    width: "11rem",
    align: "right",
    cell: (row) => formatRate(row.rate),
  },
];

/**
 * Owner ids turned into names, in one query.
 *
 * `Lead.ownerId` is a relation, so `groupBy(["ownerId"])` can only hand back
 * ids — and a cuid in a funnel report is unreadable. Resolved in a second pass
 * over exactly the ids that appeared, the same way the demand desk resolves
 * the person behind each lead, rather than joining StaffMember into the
 * grouped query and pulling a row per lead.
 *
 * Named columns: the User row behind a staff member carries a passwordHash.
 */
async function ownerNames(ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();

  const staff = await prisma.staffMember.findMany({
    where: { id: { in: unique } },
    select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } },
  });

  return new Map(
    staff.map((row) => [
      row.id,
      [row.user.firstName, row.user.lastName].filter(Boolean).join(" ").trim() || row.user.username,
    ]),
  );
}

export default async function FunnelPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("leads.view");
  const query = await searchParams;
  // The viewer's territory and reach, like the desk it reconciles to: the
  // funnel counts the leads they can see, and its total is that ledger's.
  const where = withScope({}, scopeWhere(viewer, "demand"));

  // `Object.hasOwn`-equivalent narrowing: the grouping key reaches a Prisma
  // `by` clause, so an unchecked value from the URL would be a column name
  // chosen by the caller.
  const requested = typeof query.by === "string" ? query.by : "";
  const by: BreakdownKey = BREAKDOWN_KEYS.has(requested) ? (requested as BreakdownKey) : "city";

  let stageCounts: StageCount[] = [];
  let breakdown: BreakdownRow[] = [];
  let ledgerTotal = 0;
  let loadError: string | null = null;

  try {
    const [byStage, byGroup, total] = await Promise.all([
      // Counts only. The page shows no money, so `Lead.value` is not summed:
      // a total nobody renders is still an amount read without `money.view`.
      prisma.lead.groupBy({ by: ["stage"], where, _count: { _all: true } }),
      /**
       * No `take`: Prisma requires `orderBy` alongside it, and ordering a
       * grouped count server-side would cut the tail before it is summed —
       * which is how a breakdown stops matching the ledger.
       */
      prisma.lead.groupBy({ by: [by, "stage"], where, _count: { _all: true } }),
      // Counted separately and compared, rather than assumed equal to the sum
      // of the groups. This is the reconciliation the phase asks for.
      prisma.lead.count({ where }),
    ]);

    stageCounts = byStage.map((row) => ({ stage: row.stage, count: row._count._all, value: 0 }));
    ledgerTotal = total;

    /**
     * `by` is chosen at runtime, so Prisma widens the row shape to a union it
     * cannot index. Narrowed here, AFTER `by` was checked against
     * BREAKDOWN_KEYS — the check is what stops a caller naming a column; this
     * only tells the compiler what the check already guarantees.
     */
    const groupRows = byGroup as unknown as Array<
      Record<string, unknown> & { stage: string; _count: { _all: number } }
    >;

    /**
     * Only for the owner breakdown, and only for the ids actually grouped.
     *
     * Tolerated as a failure: if the staff table cannot be read the rows keep
     * their ids as labels, which is ugly but still reconciles — and the
     * reconciliation is this page's stated completion criterion, so it must
     * not be what breaks when a name lookup does.
     */
    const names =
      by === "ownerId"
        ? await ownerNames(groupRows.flatMap((row) => (typeof row[by] === "string" ? [row[by] as string] : []))).catch(
            () => new Map<string, string>(),
          )
        : null;

    const grouped = new Map<string, { label: string; total: number; paid: number; lost: number }>();
    for (const row of groupRows) {
      // A null facet is a real group — "not recorded", or an unowned lead —
      // and hiding it would make the breakdown stop summing to the ledger.
      const raw = row[by];
      const id = typeof raw === "string" && raw.trim() ? raw : null;
      // A Map, not an object: these keys come from the database, and "__proto__"
      // as a city name would reach Object.prototype on a plain lookup.
      const key = id ?? (by === "ownerId" ? UNASSIGNED : NOT_RECORDED);
      // An id with no staff row (the row was deleted; ownerId is SetNull, so
      // this should not happen) keeps the id, so the gap is diagnosable rather
      // than merged into a nameless bucket with somebody else's leads.
      const label = id === null ? key : (names?.get(id) ?? id);
      const entry = grouped.get(key) ?? { label, total: 0, paid: 0, lost: 0 };
      entry.total += row._count._all;
      if (row.stage === "won") entry.paid += row._count._all;
      if (row.stage === "lost") entry.lost += row._count._all;
      grouped.set(key, entry);
    }

    breakdown = [...grouped.entries()]
      .map(([key, entry]) => ({
        key,
        label: entry.label,
        total: entry.total,
        paid: entry.paid,
        lost: entry.lost,
        rate: entry.total > 0 ? entry.paid / entry.total : null,
      }))
      .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The demand tables are not available on this environment yet. Apply the Phase 4 migration."
      : error instanceof Error
        ? error.message
        : "Could not build the funnel.";
  }

  const funnel = buildFunnel(stageCounts);
  const overall = overallConversion(funnel);
  const reconciles = funnel.reconciles && funnel.total === ledgerTotal;
  const first = funnel.steps[0];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Demand"
        title="Funnel"
        description="Enquiry to paid, counted once each. A lead appears at the furthest point it reached — so the steps add up to the ledger rather than overlapping."
      />

      <MetricRail
        metrics={[
          { label: "Enquiries", value: ledgerTotal, href: "/admin/demand" },
          { label: "Paid", value: funnel.steps.find((s) => s.key === "won")?.count ?? 0 },
          { label: "Lost", value: funnel.steps.find((s) => s.key === "lost")?.count ?? 0 },
          { label: "Conversion", value: formatRate(overall) },
          { label: "Reconciles", value: reconciles ? "yes" : "NO" },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Funnel unavailable" detail={loadError} />
      ) : (
        <>
          {!reconciles && (
            <Panel>
              {/* The one state that invalidates everything else on the page. */}
              <p style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                These steps total {funnel.total} but the leads ledger holds {ledgerTotal}. Something is
                being counted twice or not at all — do not plan against these numbers until it agrees.
              </p>
            </Panel>
          )}

          {funnel.unknown.length > 0 && (
            <Panel>
              <p style={{ color: "var(--ac-warn)", fontWeight: 600 }}>
                {funnel.unknown.reduce((sum, row) => sum + row.count, 0)} lead(s) sit in a stage the
                funnel does not chart:{" "}
                {funnel.unknown.map((row) => `${row.stage} (${row.count})`).join(", ")}. They are
                counted in the total above but have no step.
              </p>
            </Panel>
          )}

          <Section label="The funnel">
            <Panel>
              {ledgerTotal === 0 ? (
                <p style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-sm)" }}>
                  No enquiries yet. The funnel fills as leads arrive on the demand desk.
                </p>
              ) : (
                <div style={{ display: "grid", gap: "14px" }}>
                  {funnel.steps.map((step) => (
                    <div key={step.key}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: "12px",
                          fontSize: "var(--ac-text-sm)",
                          color: "var(--ac-ink)",
                        }}
                      >
                        <span style={{ fontWeight: 600 }}>{step.label}</span>
                        <span style={{ color: "var(--ac-ink-2)" }}>
                          {step.key === "lost" ? step.count : step.reached} ·{" "}
                          {step.conversionFromPrevious === null
                            ? "—"
                            : `${formatRate(step.conversionFromPrevious)} of previous`}
                        </span>
                      </div>
                      <TrackMeter
                        value={step.key === "lost" ? step.count : step.reached}
                        max={Math.max(1, first?.reached ?? 1)}
                        tone={step.key === "lost" ? "danger" : step.key === "won" ? "ok" : "info"}
                      />
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </Section>

          <Section label={`By ${BREAKDOWNS.find((b) => b.key === by)?.label.toLowerCase() ?? by}`}>
            <div
              style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}
            >
              {BREAKDOWNS.map((option) => (
                <a
                  key={option.key}
                  href={`/admin/funnel?by=${option.key}`}
                  style={{
                    padding: "4px 10px",
                    borderRadius: "var(--ac-radius-sm)",
                    border: "1px solid var(--ac-line-strong)",
                    fontSize: "var(--ac-text-xs)",
                    fontWeight: 600,
                    textDecoration: "none",
                    background: option.key === by ? "var(--ac-navy-500)" : "var(--ac-surface)",
                    color: option.key === by ? "var(--ac-ink-on-fill)" : "var(--ac-ink-2)",
                  }}
                >
                  {option.label}
                </a>
              ))}
            </div>

            <Ledger
              caption="Funnel breakdown"
              columns={BREAKDOWN_COLUMNS}
              rows={breakdown}
              getRowKey={(row) => row.key}
              empty={{
                title: "Nothing to break down yet",
                detail: "Once leads arrive they are grouped here by city, subject, source and owner.",
              }}
            />
          </Section>
        </>
      )}
    </AdminShell>
  );
}
