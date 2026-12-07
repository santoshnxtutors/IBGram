/**
 * Enquiry → demo → paid.
 *
 * Pure, like the router and the clock: this shapes counts into a funnel, it
 * does not query. The caller supplies grouped rows and gets back stages that
 * reconcile — which is the whole requirement. A funnel whose numbers do not
 * add up to the ledger it came from is worse than no funnel: somebody will
 * plan hiring against it.
 *
 * The reconciliation rule is simple and strict: **every lead appears in
 * exactly one stage bucket, and the bucket totals sum to the ledger total.**
 * That is why the stages here are "furthest point reached" rather than "passed
 * through" — a lead counted in both Enquiry and Demo would double it.
 */

/** Pipeline order. Index is "how far it got". */
export const FUNNEL_ORDER = ["new", "contacted", "qualified", "demo", "won", "lost"] as const;
export type FunnelStage = (typeof FUNNEL_ORDER)[number];

const STAGE_INDEX = new Map<string, number>(FUNNEL_ORDER.map((stage, index) => [stage, index]));

export type StageCount = { stage: string; count: number; value: number };

export type FunnelStep = {
  key: string;
  label: string;
  /** Leads whose furthest point is exactly this step. */
  count: number;
  /** Leads that reached this step or beyond — what a conversion rate is from. */
  reached: number;
  value: number;
  /** Share of the step before it, 0–1. Null for the first step and for /0. */
  conversionFromPrevious: number | null;
};

export type Funnel = {
  steps: FunnelStep[];
  total: number;
  /** Rows whose stage is not in FUNNEL_ORDER. Surfaced, never silently dropped. */
  unknown: StageCount[];
  /** True when the steps sum to `total`. */
  reconciles: boolean;
};

const LABELS: Record<string, string> = {
  new: "Enquiry",
  contacted: "Contacted",
  qualified: "Qualified",
  demo: "Demo booked",
  won: "Paid",
  lost: "Lost",
};

/**
 * Build the funnel from grouped stage counts.
 *
 * `lost` is kept out of the "reached" chain on purpose. A lost lead did reach
 * whatever stage it died at, but it is a terminal state, not a step beyond
 * "won" — including it in the chain would make the conversion to Paid read
 * higher the more business was lost, which is precisely backwards.
 */
export function buildFunnel(counts: readonly StageCount[]): Funnel {
  const byStage = new Map<string, StageCount>();
  const unknown: StageCount[] = [];

  for (const row of counts) {
    if (!STAGE_INDEX.has(row.stage)) {
      // An unrecognised stage is a data problem worth seeing, not a row to
      // drop. Dropping it is exactly how a funnel stops reconciling.
      unknown.push(row);
      continue;
    }
    const existing = byStage.get(row.stage);
    byStage.set(
      row.stage,
      existing
        ? { stage: row.stage, count: existing.count + row.count, value: existing.value + row.value }
        : row,
    );
  }

  const chain = FUNNEL_ORDER.filter((stage) => stage !== "lost");

  const steps: FunnelStep[] = [];
  for (let index = 0; index < chain.length; index += 1) {
    const stage = chain[index]!;
    const own = byStage.get(stage);

    // "Reached" is this step plus everything further along the chain. A lead
    // sitting at "won" certainly reached "contacted".
    let reached = 0;
    for (let further = index; further < chain.length; further += 1) {
      reached += byStage.get(chain[further]!)?.count ?? 0;
    }

    const previous = steps[index - 1];
    steps.push({
      key: stage,
      label: LABELS[stage] ?? stage,
      count: own?.count ?? 0,
      reached,
      value: own?.value ?? 0,
      conversionFromPrevious:
        previous && previous.reached > 0 ? reached / previous.reached : null,
    });
  }

  const lost = byStage.get("lost");
  if (lost) {
    steps.push({
      key: "lost",
      label: LABELS.lost!,
      count: lost.count,
      reached: lost.count,
      value: lost.value,
      // Deliberately null: "conversion to lost" is not a rate anybody wants.
      conversionFromPrevious: null,
    });
  }

  const total =
    counts.reduce((sum, row) => sum + row.count, 0);
  const counted =
    steps.reduce((sum, step) => sum + step.count, 0) +
    unknown.reduce((sum, row) => sum + row.count, 0);

  return { steps, total, unknown, reconciles: counted === total };
}

/**
 * End-to-end conversion: enquiries that became paid.
 *
 * Returns null rather than 0 when there are no enquiries. Zero would read as
 * "nothing converts", which is a claim about performance; null is "nothing to
 * measure yet", which is the truth.
 */
export function overallConversion(funnel: Funnel): number | null {
  const first = funnel.steps[0];
  const paid = funnel.steps.find((step) => step.key === "won");
  if (!first || !paid || first.reached === 0) return null;
  return paid.reached / first.reached;
}

/** A percentage for display, or an em dash where there is nothing to divide. */
export function formatRate(rate: number | null): string {
  if (rate === null) return "—";
  return `${(rate * 100).toFixed(rate < 0.1 ? 1 : 0)}%`;
}
