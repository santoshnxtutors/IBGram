/**
 * Multi-login plans: one resource bought for several learners. Cheaper per
 * learner than buying one each, more in total, and with a teacher view for
 * tutors and schools. The seat price is a share of the product's single price
 * (today's price: a launch price while it runs), so a price change in admin
 * carries through; a product can override any plan in `details.licence`.
 *
 * The Family plan is different: it is the only way to buy a Family Pass
 * (`details.family`), and only there. Exactly two learner logins (a parent's
 * two children), for the product's own price, with a parent view.
 *
 * Pure: the price page, checkout and the server all read it.
 */

export type PlanKey = "group" | "tutor" | "school" | "family";

export type Plan = {
  key: PlanKey;
  name: string;
  /** Who it is for, in a line. */
  audience: string;
  minSeats: number;
  maxSeats: number;
  /** Each learner seat costs this share of the single price. */
  share: number;
  /** The buyer sees every learner's progress. */
  teacherView: boolean;
  /** The total is the product's price, whatever the seats (the Family plan); otherwise seats × share. */
  fixedTotal?: boolean;
};

/** Defaults. The owner sets the real numbers; products may override them. */
export const PLANS: Record<PlanKey, Plan> = {
  group: { key: "group", name: "Study group", audience: "Friends or classmates studying together, one login each", minSeats: 2, maxSeats: 5, share: 0.65, teacherView: false },
  tutor: { key: "tutor", name: "Tutor", audience: "A tutor and their students, with a teacher view of everyone's progress", minSeats: 3, maxSeats: 30, share: 0.5, teacherView: true },
  school: { key: "school", name: "School or institute", audience: "A class, a year group or a whole department, managed by a teacher", minSeats: 10, maxSeats: 500, share: 0.35, teacherView: true },
  family: { key: "family", name: "Family", audience: "A parent and two children, one login each, with a parent view of both", minSeats: 2, maxSeats: 2, share: 0.5, teacherView: true, fixedTotal: true },
};

/** "35% off per learner": what a plan saves on each learner's single price. */
export const offPerLearner = (plan: Pick<Plan, "share">) => `${Math.round((1 - plan.share) * 100)}% off per learner`;

/** Each seat may be handed to a new learner this many times a year (leavers, mistakes), not round a class. */
export const SWAPS_PER_SEAT = 2;

export type PlanOverrides = Partial<Record<Exclude<PlanKey, "family">, Partial<Pick<Plan, "minSeats" | "maxSeats" | "share">> & { off?: boolean }>>;

/** Which plans a product offers: a Family Pass only the Family plan (never overridden), every other product the rest. */
export function plansFor(overrides?: PlanOverrides | null, options: { family?: boolean } = {}): Plan[] {
  if (options.family) return [PLANS.family];
  return (Object.keys(PLANS) as PlanKey[])
    .filter((key): key is Exclude<PlanKey, "family"> => key !== "family")
    .filter((key) => !overrides?.[key]?.off)
    .map((key) => {
      const o = overrides?.[key] ?? {};
      const share = typeof o.share === "number" && o.share > 0 && o.share <= 1 ? o.share : PLANS[key].share;
      const min = Number.isInteger(o.minSeats) && (o.minSeats as number) >= 2 ? (o.minSeats as number) : PLANS[key].minSeats;
      const max = Number.isInteger(o.maxSeats) && (o.maxSeats as number) >= min ? (o.maxSeats as number) : Math.max(min, PLANS[key].maxSeats);
      return { ...PLANS[key], share, minSeats: min, maxSeats: max };
    });
}

export type Quote = { plan: PlanKey; seats: number; seatUsd: number; totalUsd: number; savingUsd: number };

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The price of `seats` learners on `plan`, in dollars; null when the plan or seat count is not on
 * offer. `singleUsd` is today's single price (`effectivePrice`), never the browser's figure.
 */
export function quote(singleUsd: number, plan: PlanKey, seats: number, overrides?: PlanOverrides | null, options: { family?: boolean } = {}): Quote | null {
  const p = plansFor(overrides, options).find((x) => x.key === plan);
  if (!p || !Number.isInteger(seats) || seats < p.minSeats || seats > p.maxSeats || !(singleUsd > 0)) return null;
  if (p.fixedTotal) {
    const totalUsd = cents(singleUsd);
    return { plan, seats, seatUsd: cents(totalUsd / seats), totalUsd, savingUsd: cents(singleUsd * seats - totalUsd) };
  }
  const seatUsd = cents(singleUsd * p.share);
  const totalUsd = cents(seatUsd * seats);
  return { plan, seats, seatUsd, totalUsd, savingUsd: cents(singleUsd * seats - totalUsd) };
}
