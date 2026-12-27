import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pricing v2 (owner, 24 Dec 2026): HL includes SL, SL to HL for the
 * difference (credited at what was paid), exam passes to a fixed date, a paid
 * 7-day trial credited within 30 days (one per course), a launch price used
 * everywhere, the Family plan, and the new plan shares.
 */

type Row = Record<string, unknown>;
const store: { products: Row[]; access: Row[]; orders: Row[] } = { products: [], access: [], orders: [] };

const inList = (value: unknown, filter: unknown) => (filter && typeof filter === "object" && "in" in filter ? (filter as { in: unknown[] }).in.includes(value) : value === filter);
const liveAt = (row: Row, or: unknown) => {
  if (!Array.isArray(or)) return true;
  const gt = (or[1] as { validUntil?: { gt?: Date } })?.validUntil?.gt;
  return row.validUntil === null || (gt ? (row.validUntil as Date) > gt : true);
};

const db = {
  resProduct: {
    findMany: vi.fn(async ({ where }: { where?: Row } = {}) =>
      store.products.filter((p) => {
        if (!where) return true;
        if (where.slug !== undefined && !inList(p.slug, where.slug)) return false;
        const path = (where.details as { path?: string[]; equals?: string } | undefined)?.path;
        if (path) {
          const d = p.details as Record<string, Record<string, unknown>>;
          return d?.[path[0]]?.[path[1]] === (where.details as { equals: string }).equals;
        }
        return true;
      }),
    ),
  },
  resAccess: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.access.filter(
        (a) =>
          a.userId === where.userId &&
          inList(a.scope, where.scope) &&
          (where.revokedAt === undefined || a.revokedAt === null) &&
          (!(where.source as { not?: string })?.not || a.source !== (where.source as { not: string }).not) &&
          liveAt(a, where.OR),
      ),
    ),
    count: vi.fn(async ({ where }: { where: Row }) => store.access.filter((a) => a.userId === where.userId && inList(a.scope, where.scope)).length),
  },
  resOrder: {
    findFirst: vi.fn(async ({ where }: { where: Row }) => {
      const rows = store.orders.filter((o) => {
        if (where.id !== undefined && o.id !== where.id) return false;
        if (where.status !== undefined && o.status !== where.status) return false;
        if (where.userId !== undefined && o.userId !== where.userId) return false;
        if (where.seats === null && o.seats != null) return false;
        const slug = (where.product as { slug?: string } | undefined)?.slug;
        if (slug && o.slug !== slug) return false;
        const gte = (where.paidAt as { gte?: Date } | undefined)?.gte;
        if (gte && !((o.paidAt as Date) >= gte)) return false;
        return true;
      });
      return rows.sort((a, b) => (b.paidAt as Date).getTime() - (a.paidAt as Date).getTime())[0] ?? null;
    }),
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.orders.filter((o) => o.userId === where.userId && o.status === "paid" && String(o.upgradeFrom ?? "").includes((where.upgradeFrom as { contains: string }).contains)),
    ),
    count: vi.fn(async ({ where }: { where: Row }) => store.orders.filter((o) => o.userId === where.userId && o.status === "paid" && inList(o.productId, where.productId)).length),
  },
};
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));

const { includesMap, scopesOpening } = await import("../access");
const { offerFor, saleRefusal, trialUsed, upgradeFor } = await import("../upgrade");
const offer = await import("../offer");
const { PLANS, offPerLearner, plansFor, quote } = await import("../license-plans");
const { invitable, planGate } = await import("../org-rules");

const NOW = new Date("2026-12-24T06:00:00Z");
const DAY = 86_400_000;
const AA = "dp-maths-aa";
const choice = (option: string, name?: string) => ({ course: AA, option, ...(name && { name }) });
const credit = [{ slug: "dp-maths-aa-trial", withinDays: 30 }];

const hl = {
  id: "p-hl",
  slug: "dp-maths-aa-hl",
  kind: "suite",
  title: "DP Maths AA HL: complete course",
  subject: "Mathematics",
  programme: "IB DP",
  position: 1,
  priceUsd: 219,
  accessDays: 730,
  details: { years: [1, 2], includes: ["dp-maths-aa-sl"], upgradeFrom: ["dp-maths-aa-sl"], creditFrom: credit, choice: choice("full", "IB Maths AA (SL + HL)") },
};
const sl = { ...hl, id: "p-sl", slug: "dp-maths-aa-sl", title: "DP Maths AA SL: complete course", position: 2, priceUsd: 169, details: { years: [1, 2], pool: hl.slug, tier: "standard" as const, creditFrom: credit, choice: choice("sl") } };
const trial = { ...hl, id: "p-trial", slug: "dp-maths-aa-trial", kind: "bundle", title: "DP Maths AA: 7-day trial", position: 5, priceUsd: 35, accessDays: 7, details: { includes: [hl.slug, sl.slug], trial: { course: AA }, choice: choice("trial") } };
const exam = { ...hl, id: "p-exam", slug: "dp-maths-aa-exam-2027", kind: "bundle", title: "DP Maths AA: exam pass", position: 3, priceUsd: 129, accessDays: 365, details: { includes: [hl.slug, sl.slug], accessUntil: "2027-05-31", creditFrom: credit, choice: choice("exam") } };
const examSl = { ...exam, id: "p-exam-sl", slug: "dp-maths-aa-sl-exam-2027", position: 4, priceUsd: 99, details: { includes: [sl.slug], accessUntil: "2027-05-31", upgradeFrom: undefined, creditFrom: credit, choice: choice("exam-sl") } };

beforeEach(() => {
  vi.clearAllMocks();
  store.products = [hl, sl, trial, exam, examSl] as unknown as Row[];
  store.access = [];
  store.orders = [];
});

const grant = (scope: string, extra: Row = {}) => store.access.push({ userId: "u1", scope, validUntil: new Date(NOW.getTime() + 300 * DAY), revokedAt: null, source: "payment", orderId: null, ...extra });
const order = (extra: Row) => store.orders.push({ userId: "u1", status: "paid", seats: null, currency: "USD", paidAt: new Date(NOW.getTime() - 5 * DAY), createdAt: NOW, ...extra });

describe("HL includes SL", () => {
  it("opens SL through HL, the trial and the exam passes, any kind of product", () => {
    const map = includesMap(store.products.map((p) => ({ slug: p.slug as string, details: p.details })));
    expect(map.get(hl.slug)).toEqual([sl.slug]);
    expect(scopesOpening(sl, map).sort()).toEqual(["all", `product:${sl.slug}`, `product:${hl.slug}`, `product:${trial.slug}`, `product:${exam.slug}`, `product:${examSl.slug}`].sort());
    // HL itself is not opened by SL or by the SL-only exam pass.
    expect(scopesOpening(hl, map)).not.toContain(`product:${sl.slug}`);
    expect(scopesOpening(hl, map)).not.toContain(`product:${examSl.slug}`);
  });

  it("keeps bundles exactly as before", () => {
    const map = includesMap([{ slug: "myp-sciences-4-5", details: { includes: ["myp-biology-4-5", "myp-physics-4-5"] } }, { slug: "myp-biology-4-5", details: {} }]);
    expect(scopesOpening({ slug: "myp-biology-4-5", kind: "suite" }, map).sort()).toEqual(["all", "product:myp-biology-4-5", "product:myp-sciences-4-5"]);
  });
});

describe("SL to HL for the difference", () => {
  it("credits what the SL buyer actually paid, and ends when SL does", async () => {
    grant(`product:${sl.slug}`, { orderId: "o-sl" });
    order({ id: "o-sl", slug: sl.slug, productId: sl.id, amount: 149 });
    const up = await upgradeFor("u1", hl, NOW);
    expect(up).toMatchObject({ fromSlug: sl.slug, creditUsd: 149 });
    expect(up?.until).toEqual(store.access[0].validUntil);
    const o = await offerFor("u1", hl, NOW);
    expect(o.payUsd).toBe(70);
    expect(o.credits).toEqual([{ kind: "upgrade", slug: sl.slug, label: "Your DP Maths AA SL", usd: 149 }]);
    expect(o.spent).toBe(sl.slug);
  });

  it("falls back to SL's price today for a staff grant with no order", async () => {
    grant(`product:${sl.slug}`, { source: "admin" });
    expect((await upgradeFor("u1", hl, NOW))?.creditUsd).toBe(169);
  });

  it("ignores SL held through a bundle (exam pass, trial) or a seat", async () => {
    grant(`product:${exam.slug}`, { orderId: "o-exam" });
    grant(`product:${sl.slug}`, { source: "seat" });
    expect(await upgradeFor("u1", hl, NOW)).toBeNull();
  });

  it("caps the credit so at least one dollar is paid", async () => {
    grant(`product:${sl.slug}`, { orderId: "o-sl" });
    order({ id: "o-sl", slug: sl.slug, productId: sl.id, amount: 500 });
    expect((await offerFor("u1", hl, NOW)).payUsd).toBe(1);
  });
});

describe("exam pass to a fixed date", () => {
  it("ends at the end of 31 May 2027, India time, whenever it is bought", () => {
    const end = offer.endOfDay("2027-05-31")!;
    expect(end.toISOString()).toBe("2027-05-31T18:29:59.999Z");
    expect(offer.accessEnd(exam, NOW)).toEqual(end);
    expect(offer.accessEnd(exam, new Date("2027-03-01T00:00:00Z"))).toEqual(end);
    expect(offer.accessEnd(hl, NOW)).toEqual(new Date(NOW.getTime() + 730 * DAY));
    expect(offer.accessLine(exam)).toBe("Access until 31 May 2027");
    expect(offer.accessLine(hl)).toBe("2 years access");
    expect(offer.endOfDay("2027-02-30")).toBeNull();
  });

  it("is refused, and hidden from the shelf and the choices, after the date", async () => {
    const after = new Date("2027-05-31T18:30:00Z");
    expect(offer.onSale(exam, new Date("2027-05-31T18:29:00Z"))).toBe(true);
    expect(offer.onSale(exam, after)).toBe(false);
    expect(await saleRefusal("u1", exam, { now: NOW })).toBeNull();
    expect(await saleRefusal("u1", exam, { now: after })).toMatch(/no longer on sale/);
    const shelf = store.products as unknown as (typeof hl)[];
    expect(offer.choicesOf(hl, shelf, after).map((p) => p.slug)).toEqual([hl.slug, sl.slug, trial.slug]);
  });
});

describe("paid trial", () => {
  it("is one per buyer per course: a second is refused", async () => {
    expect(await trialUsed("u1", AA)).toBe(false);
    expect(await saleRefusal("u1", trial, { now: NOW })).toBeNull();
    grant(`product:${trial.slug}`, { validUntil: new Date(NOW.getTime() - DAY) });
    expect(await trialUsed("u1", AA)).toBe(true);
    expect(await saleRefusal("u1", trial, { now: NOW })).toMatch(/already had a trial/);
    expect(await trialUsed("u1", "dp-maths-ai")).toBe(false);
  });

  it("counts a paid trial order too (a parent's pay link)", async () => {
    order({ id: "o-t", slug: trial.slug, productId: trial.id, amount: 35 });
    expect(await trialUsed("u1", AA)).toBe(true);
  });

  it("credits a paid trial within 30 days, not after, and only once", async () => {
    order({ id: "o-t", slug: trial.slug, productId: trial.id, amount: 35, paidAt: new Date(NOW.getTime() - 10 * DAY) });
    expect((await offerFor("u1", sl, NOW)).credits).toEqual([{ kind: "trial", slug: trial.slug, label: "Your 7-day trial", usd: 35 }]);
    expect((await offerFor("u1", sl, new Date(NOW.getTime() + 21 * DAY))).credits).toEqual([]);
    // Used by an earlier purchase: gone.
    order({ id: "o-sl", slug: sl.slug, productId: sl.id, amount: 134, upgradeFrom: trial.slug });
    expect((await offerFor("u1", hl, NOW)).credits).toEqual([]);
  });

  it("adds trial and upgrade credits, each its own line", async () => {
    grant(`product:${sl.slug}`, { orderId: "o-sl" });
    order({ id: "o-sl", slug: sl.slug, productId: sl.id, amount: 169 });
    order({ id: "o-t", slug: trial.slug, productId: trial.id, amount: 35 });
    const o = await offerFor("u1", hl, NOW);
    expect(o.credits.map((c) => [c.kind, c.usd])).toEqual([["upgrade", 169], ["trial", 35]]);
    expect(o.payUsd).toBe(15);
    expect(o.spent).toBe(`${sl.slug},${trial.slug}`);
  });
});

describe("credits", () => {
  it("sum, capped at the price less one dollar, the last lines shrinking", () => {
    const lines = [
      { kind: "upgrade" as const, slug: "a", label: "A", usd: 40 },
      { kind: "trial" as const, slug: "b", label: "B", usd: 35 },
    ];
    expect(offer.applyCredits(100, lines)).toMatchObject({ creditUsd: 75, payUsd: 25 });
    const capped = offer.applyCredits(50, lines);
    expect(capped.credits.map((c) => c.usd)).toEqual([40, 9]);
    expect(capped).toMatchObject({ creditUsd: 49, payUsd: 1 });
    expect(offer.applyCredits(40, lines).credits.map((c) => c.usd)).toEqual([39]);
    expect(offer.applyCredits(219, [])).toEqual({ credits: [], creditUsd: 0, payUsd: 219 });
  });

  it("split a local-currency difference so the lines add up exactly", () => {
    const lines = [
      { kind: "upgrade" as const, slug: "a", label: "A", usd: 169 },
      { kind: "trial" as const, slug: "b", label: "B", usd: 35 },
    ];
    const parts = offer.splitLocal(17500, lines);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(17500);
    expect(parts[0]).toBeGreaterThan(parts[1]);
  });

  it("windows count whole days from payment", () => {
    const paid = new Date(NOW.getTime() - 30 * DAY);
    expect(offer.withinWindow(paid, 30, NOW)).toBe(true);
    expect(offer.withinWindow(paid, 29, NOW)).toBe(false);
    expect(offer.withinWindow(new Date(NOW.getTime() + DAY), 30, NOW)).toBe(false);
  });
});

describe("launch price", () => {
  const launched = { ...hl, details: { ...hl.details, launch: { priceUsd: 179, until: "2027-01-31" } } };

  it("is the price until the end of its day, then the set price", () => {
    expect(offer.effectivePrice(launched, NOW)).toEqual({ priceUsd: 179, listUsd: 219, launch: { until: "2027-01-31", label: "Offer until 31 Jan 2027" } });
    expect(offer.effectivePrice(launched, new Date("2027-01-31T18:29:00Z")).priceUsd).toBe(179);
    expect(offer.effectivePrice(launched, new Date("2027-01-31T18:30:00Z"))).toEqual({ priceUsd: 219, listUsd: 219, launch: null });
    // A "launch" price above the set price is ignored.
    expect(offer.effectivePrice({ ...hl, details: { launch: { priceUsd: 250, until: "2027-01-31" } } }, NOW).priceUsd).toBe(219);
    expect(offer.atTodaysPrice(launched, NOW).priceUsd).toBe(179);
  });

  it("with a start date, waits for the start of that day in India", () => {
    const summer = (launch: object) => ({ ...hl, details: { ...hl.details, launch: { priceUsd: 179, until: "2028-06-30", label: "Summer offer until 30 Jun 2028", ...launch } } });
    const offered = summer({ from: "2028-06-01" });
    expect(offer.effectivePrice(offered, NOW)).toEqual({ priceUsd: 219, listUsd: 219, launch: null });
    expect(offer.effectivePrice(offered, new Date("2028-05-31T18:29:59.999Z")).launch).toBeNull();
    expect(offer.effectivePrice(offered, new Date("2028-05-31T18:30:00Z"))).toEqual({
      priceUsd: 179,
      listUsd: 219,
      launch: { until: "2028-06-30", label: "Summer offer until 30 Jun 2028" },
    });
    expect(offer.effectivePrice(offered, new Date("2028-06-30T18:29:59Z")).priceUsd).toBe(179);
    expect(offer.effectivePrice(offered, new Date("2028-06-30T18:30:00Z")).priceUsd).toBe(219);
    // A start that is not a real day never starts the offer.
    for (const from of ["", "2028-06-31", "1 June 2028"]) {
      expect(offer.effectivePrice(summer({ from }), new Date("2028-06-10T00:00:00Z")).priceUsd).toBe(219);
      expect(offer.offerDetailErrors("x", summer({ from }).details)).toHaveLength(1);
    }
    expect(offer.offerDetailErrors("x", offered.details)).toEqual([]);
    expect(offer.offerDetailErrors("x", summer({ from: "2028-07-01" }).details)).toHaveLength(1);
  });

  it("is what credits come off, and what the cap is measured against", async () => {
    store.products = [launched, sl, trial] as unknown as Row[];
    grant(`product:${sl.slug}`, { orderId: "o-sl" });
    order({ id: "o-sl", slug: sl.slug, productId: sl.id, amount: 169 });
    order({ id: "o-t", slug: trial.slug, productId: trial.id, amount: 35 });
    const o = await offerFor("u1", launched, NOW);
    expect(o).toMatchObject({ priceUsd: 179, listUsd: 219, payUsd: 1, creditUsd: 178 });
    expect(o.credits.map((c) => c.usd)).toEqual([169, 9]);
    expect((await offerFor(null, launched, NOW)).payUsd).toBe(179);
  });

  it("is what seat quotes share", () => {
    const today = offer.effectivePrice(launched, NOW).priceUsd;
    expect(quote(today, "tutor", 10)?.seatUsd).toBe(89.5);
    expect(quote(today, "tutor", 10)?.totalUsd).toBe(895);
  });
});

describe("plans", () => {
  it("take the approved shares, with the saving said per learner", () => {
    expect(plansFor().map((p) => [p.key, p.minSeats, p.maxSeats, p.share])).toEqual([
      ["group", 2, 5, 0.65],
      ["tutor", 3, 30, 0.5],
      ["school", 10, 500, 0.35],
    ]);
    expect(plansFor().map(offPerLearner)).toEqual(["35% off per learner", "50% off per learner", "65% off per learner"]);
    expect(PLANS.tutor.teacherView && PLANS.school.teacherView && !PLANS.group.teacherView).toBe(true);
    // Per-product overrides still win.
    expect(quote(100, "group", 3, { group: { share: 0.9 } })?.seatUsd).toBe(90);
  });

  it("sell the Family Pass only as the Family plan: exactly two children, for the pass's own price", () => {
    expect(plansFor(null, { family: true }).map((p) => p.key)).toEqual(["family"]);
    expect(plansFor().some((p) => p.key === "family")).toBe(false);
    expect(quote(349, "family", 2, null, { family: true })).toEqual({ plan: "family", seats: 2, seatUsd: 174.5, totalUsd: 349, savingUsd: 349 });
    expect(quote(349, "family", 3, null, { family: true })).toBeNull();
    expect(quote(349, "family", 1, null, { family: true })).toBeNull();
    expect(quote(349, "family", 2)).toBeNull();
    expect(quote(349, "tutor", 5, null, { family: true })).toBeNull();
    expect(PLANS.family.teacherView).toBe(true);
    expect(invitable("family", 2)).toBe(2);
    expect(planGate({ accountType: "student", org: null }, "family")).toEqual({ ok: true });
  });

  it("refuse the Family Pass to a single login", async () => {
    const familyPass = { ...exam, slug: "family-pass", details: { family: true, includes: [hl.slug, sl.slug] } };
    expect(await saleRefusal("u1", familyPass, { now: NOW })).toMatch(/two children/);
    expect(await saleRefusal("u1", familyPass, { now: NOW, asLicence: true })).toBeNull();
    expect(await saleRefusal("u1", { ...exam, kind: "pass", slug: "all-access-pass" }, { now: NOW })).toMatch(/no longer sold/);
  });
});

describe("shelf and course pages", () => {
  const myp = (slug: string, years: number[], extra: Row = {}) => ({
    slug,
    kind: "suite",
    title: slug,
    programme: "MYP",
    subject: "Biology",
    position: 10,
    details: { years, ...(years.length < 2 && { pool: "myp-biology-4-5" }), ...extra },
  });
  const shelf = [
    hl,
    sl,
    exam,
    examSl,
    trial,
    myp("myp-biology-4-5", [4, 5]),
    myp("myp-biology-4", [4]),
    myp("myp-biology-5", [5]),
    { ...myp("all-access-pass", []), kind: "pass" },
    { ...myp("family-pass", []), kind: "bundle", details: { family: true } },
  ] as unknown as (typeof hl)[];

  it("shows each DP course once, MYP both years in front and single years behind Other options", () => {
    const { main, other } = offer.shelfOf(shelf, NOW);
    expect(main.map((p) => p.slug)).toEqual([hl.slug, "myp-biology-4-5"]);
    expect(other.map((p) => p.slug)).toEqual(["myp-biology-4", "myp-biology-5"]);
    expect(offer.shelfTitle(hl)).toBe("IB Maths AA (SL + HL)");
    expect(offer.shelfTitle(sl)).toBe(sl.title);
  });

  it("lists a course's choices in order: full, SL, exam pass HL + SL, exam pass SL, trial", () => {
    expect(offer.choicesOf(sl, shelf, NOW).map((p) => p.slug)).toEqual([hl.slug, sl.slug, exam.slug, examSl.slug, trial.slug]);
    expect(offer.choicesOf(sl, shelf, NOW).map((p) => offer.choiceName(p))).toEqual([
      "Full course SL + HL",
      "SL only",
      "Exam pass to May 2027 · HL + SL",
      "Exam pass to May 2027 · SL only",
      "7-day trial",
    ]);
  });

  it("puts both MYP years first", () => {
    const { both, others } = offer.yearOptionsOf(shelf[6], shelf);
    expect(both?.slug).toBe("myp-biology-4-5");
    expect(others.map((p) => p.slug)).toEqual(["myp-biology-4", "myp-biology-5"]);
  });

  it("checks the selling fields of details", () => {
    expect(offer.offerDetailErrors(hl.slug, hl.details)).toEqual([]);
    expect(offer.offerDetailErrors(exam.slug, exam.details)).toEqual([]);
    expect(offer.offerDetailErrors("x", { accessUntil: "31/05/2027", launch: { priceUsd: 0, until: "2027-01-31" }, choice: { course: "c", option: "nope" as never } })).toHaveLength(3);
  });
});

describe("re-import", () => {
  it("keeps the selling fields set in admin when the file leaves them out", async () => {
    const { keepSelling } = await import("../importer");
    const stored = { years: [1, 2], includes: ["dp-maths-aa-sl"], launch: { priceUsd: 179, until: "2027-01-31" }, choice: { course: AA, option: "full" } };
    expect(keepSelling(stored, { years: [1, 2], outline: ["x"] })).toEqual({ years: [1, 2], outline: ["x"], includes: ["dp-maths-aa-sl"], launch: stored.launch, choice: stored.choice });
    // The file wins where it says something.
    expect(keepSelling(stored, { launch: { priceUsd: 199, until: "2027-01-31" } }).launch?.priceUsd).toBe(199);
  });

  it("keeps the reveal settings, so a re-import never drops an enabled: false switch", async () => {
    const { keepSelling } = await import("../importer");
    expect(keepSelling({ reveal: { enabled: false } }, { years: [1, 2] }).reveal).toEqual({ enabled: false });
    expect(keepSelling({ reveal: { enabled: false } }, { reveal: { retries: 2 } }).reveal).toEqual({ retries: 2 });
  });
});
