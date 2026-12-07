/**
 * How fast demand is being answered.
 *
 * Pure, like the rest of `src/lib/leads`: this shapes counts into bands, it
 * does not query. The dashboard is the one place every operator looks, and the
 * spec asks for response-time bands there — a breach that only shows on the
 * demand desk is a breach the people who could staff against it never see.
 *
 * The bands are deliberately about the CLOCK, not about volume. "47 enquiries"
 * tells a lead nothing; "9 answered late and 3 still running out of time" tells
 * them whether to move somebody.
 */

export type ResponseBandInput = {
  /** Answered inside the SLA window. */
  onTime: number;
  /** Answered, but after the deadline had passed. */
  late: number;
  /** Not yet answered, deadline not yet reached. */
  waiting: number;
  /** Not yet answered, deadline already passed. */
  breached: number;
  /** Open leads with no SLA policy covering their stage. */
  unclocked: number;
};

export type ResponseBand = {
  key: string;
  label: string;
  count: number;
  tone: "ok" | "warn" | "danger" | "idle";
  /** Share of the measured total, 0â€“1. Null when nothing is measured. */
  share: number | null;
  href: string;
};

export type ResponseBands = {
  bands: ResponseBand[];
  /** Everything with a clock. Excludes `unclocked`. */
  measured: number;
  /**
   * Answered on time as a share of everything ANSWERED. Null when nothing has
   * been answered yet — zero would read as "we answer nothing on time", which
   * is a claim about performance rather than an absence of data.
   */
  onTimeRate: number | null;
  /** True when anything is late or breached right now. */
  needsAttention: boolean;
};

const BASE = "/admin/demand";

export function buildResponseBands(input: ResponseBandInput): ResponseBands {
  const measured = input.onTime + input.late + input.waiting + input.breached;
  const share = (n: number) => (measured > 0 ? n / measured : null);

  const bands: ResponseBand[] = [
    {
      key: "breached",
      label: "Out of time",
      count: input.breached,
      tone: "danger",
      share: share(input.breached),
      href: `${BASE}?f=slaBreachedAt:notEmpty`,
    },
    {
      key: "waiting",
      label: "Still waiting",
      count: input.waiting,
      tone: "warn",
      share: share(input.waiting),
      href: `${BASE}?f=firstResponseAt:empty`,
    },
    {
      key: "late",
      label: "Answered late",
      count: input.late,
      tone: "warn",
      share: share(input.late),
      href: `${BASE}?f=slaBreachedAt:notEmpty`,
    },
    {
      key: "onTime",
      label: "Answered in time",
      count: input.onTime,
      tone: "ok",
      share: share(input.onTime),
      href: BASE,
    },
  ];

  if (input.unclocked > 0) {
    // Surfaced rather than folded into "on time". A lead with no policy is not
    // doing well; it is unmeasured, and quietly counting it as a success is how
    // a console reports 100% while half the pipeline has no clock at all.
    bands.push({
      key: "unclocked",
      label: "No clock",
      count: input.unclocked,
      tone: "idle",
      share: null,
      href: `${BASE}?f=slaDueAt:empty`,
    });
  }

  const answered = input.onTime + input.late;

  return {
    bands,
    measured,
    onTimeRate: answered > 0 ? input.onTime / answered : null,
    needsAttention: input.breached > 0 || input.late > 0,
  };
}

/** A percentage for display, or an em dash where there is nothing to divide. */
export function formatShare(share: number | null): string {
  if (share === null) return "—";
  return `${(share * 100).toFixed(share > 0 && share < 0.1 ? 1 : 0)}%`;
}
