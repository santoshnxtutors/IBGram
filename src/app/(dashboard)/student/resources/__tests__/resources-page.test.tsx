import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * My Resources, live: it opens on where the student left off (or what to start
 * with), owned papers show their scores, unowned ones sit on the shelf with a
 * price and open the same workspace locked, and nothing says "coming soon".
 * The real library loader runs; only the catalogue, grants and DB are faked.
 */
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

type Attempt = { productId: string; score: number; max: number; createdAt: Date };

const state = vi.hoisted(() => ({
  user: { id: "u1", firstName: "Aarav", lastName: "Mehta" } as { id: string; firstName: string; lastName: string } | null,
  grants: new Map<string, Date | null>(),
  attempts: [] as Attempt[],
  suites: [] as Record<string, unknown>[],
  counts: [] as { productId: string; year: number | null; extended: boolean; count: number }[],
  marks: [] as Record<string, unknown>[],
  due: [] as { productId: string; due: number }[],
  running: [] as { productId: string }[],
}));

const item = (slug: string, kind: string, title: string, position: number) => ({
  id: `id-${slug}`,
  slug,
  kind,
  programme: "IB DP",
  subject: null,
  level: null,
  code: "P1",
  title,
  summary: `${title} summary`,
  description: "",
  details: kind === "mock" ? { minutes: 90, marks: 80 } : {},
  priceInr: 499,
  priceUsd: 9,
  accessDays: 365,
  position,
  seoTitle: null,
  metaDescription: null,
  updatedAt: "2026-12-16T00:00:00.000Z",
  questionCount: 9,
});

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => state.user }));
vi.mock("@/lib/resources/catalogue", () => ({
  listCatalogue: async () => [
    item("mock-a", "mock", "Mock A: Paper 1", 1),
    item("practice-b", "practice", "Practice B: Algebra", 2),
    // Retired (24 Dec 2026): still listed here to prove it is never offered again.
    item("all-access-pass", "pass", "All-Access Pass: Everything", 0),
    { ...item("family-pass", "bundle", "Family Pass: every course, two children", 3), details: { family: true, includes: ["mock-a", "practice-b"] } },
    ...state.suites,
  ],
  courseCounts: async () => state.counts,
  // Only slugs off the shelf reach this; "retired-c" stands for a product moved to draft after purchase.
  productsBySlug: async (slugs: string[]) =>
    slugs.includes("retired-c") ? [item("retired-c", "practice", "Retired C: Old practice", 9)] : [],
}));
vi.mock("@/lib/resources/access", async () => {
  const { scopeFor } = await import("@/lib/resources/types");
  return {
    grantsOf: async () => state.grants,
    opens: (grants: Map<string, Date | null>, product: { slug: string; kind: string }) => {
      const held = ["all", scopeFor(product)].filter((s) => grants.has(s));
      return held.length ? (grants.get(held[0]) ?? null) : undefined;
    },
  };
});
vi.mock("@/lib/db", () => ({
  prisma: {
    resAttempt: { findMany: async () => state.attempts },
    resProgress: { findMany: async () => [] },
    resSitting: { findMany: async () => state.running },
    // Two counts are taken in the database: what is due on My list, and the marks course by course.
    $queryRaw: async (sql: TemplateStringsArray) => (sql.join("").includes('AS "due"') ? state.due : state.marks),
  },
}));
vi.mock("@/lib/resources/pricing", () => ({
  offeredPricesFor: async (items: { slug: string }[]) =>
    Object.fromEntries(
      items.map((i) => [i.slug, { INR: { currency: "INR", amount: 499, minor: 49900, label: "₹499", converted: false, rateText: null } }]),
    ),
}));

const { default: StudentResourcesPage } = await import("../page");

const DAY = 86_400_000;

beforeEach(() => {
  state.user = { id: "u1", firstName: "Aarav", lastName: "Mehta" };
  state.grants = new Map();
  state.suites = [];
  state.counts = [];
  state.marks = [];
  state.due = [];
  state.running = [];
  // Newest first, as the loader asks the DB for them.
  state.attempts = [
    { productId: "id-mock-a", score: 40, max: 80, createdAt: new Date(Date.now() - DAY) },
    { productId: "id-mock-a", score: 60, max: 80, createdAt: new Date(Date.now() - 5 * DAY) },
  ];
});

describe("My Resources", () => {
  it("is live: no coming-soon wording anywhere", async () => {
    render(await StudentResourcesPage());
    expect(screen.getByRole("heading", { level: 1, name: "Resources" })).toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
  });

  it("opens on the paper the student left off, with the last score circled and the best one", async () => {
    state.grants = new Map([["product:mock-a", new Date("2027-12-16T00:00:00Z")]]);
    render(await StudentResourcesPage());
    expect(screen.getByRole("heading", { name: "Pick up where you left off" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Continue/ })).toHaveAttribute("href", "/student/resources/mock-a/");
    expect(screen.getByRole("img", { name: "Last score 40 out of 80" })).toBeInTheDocument();
    expect(screen.getByText(/Best 75% · 2 sittings/)).toBeInTheDocument();
    const shelf = screen.getByRole("link", { name: /Practice B/ });
    expect(shelf).toHaveAttribute("href", "/student/resources/practice-b/");
    expect(within(shelf).getByText("See inside")).toBeInTheDocument();
  });

  it("suggests a first mock and offers the Family Pass, never the retired All-Access Pass, when the student owns nothing", async () => {
    state.attempts = [];
    render(await StudentResourcesPage());
    expect(screen.getByRole("heading", { name: "Not sure where to start?" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /See inside/ })[0]).toHaveAttribute("href", "/student/resources/mock-a/");
    expect(screen.getByRole("link", { name: /Every course for two children, one payment/ })).toHaveAttribute("href", "/resources/family-pass/");
    expect(screen.queryByText(/All-Access Pass/)).toBeNull();
  });

  it("treats the pass as owning everything", async () => {
    state.grants = new Map([["all", new Date("2027-12-16T00:00:00Z")]]);
    render(await StudentResourcesPage());
    expect(screen.getByRole("link", { name: /Continue/ })).toHaveAttribute("href", "/student/resources/mock-a/");
    expect(screen.getByRole("link", { name: /Practice B/ })).toHaveAttribute("href", "/student/resources/practice-b/");
    expect(screen.queryByText("See inside")).toBeNull();
    expect(screen.queryByText(/one payment/)).toBeNull();
  });

  it("warns when access ends within two weeks", async () => {
    state.grants = new Map([["product:practice-b", new Date(Date.now() + 3 * DAY - 60_000)]]);
    render(await StudentResourcesPage());
    expect(screen.getByText("Ends in 3 days")).toBeInTheDocument();
  });

  it("keeps a bought product in the library after it leaves the shelf", async () => {
    state.attempts = [];
    state.grants = new Map([
      ["product:mock-a", new Date("2027-12-16T00:00:00Z")],
      ["product:retired-c", new Date("2027-12-16T00:00:00Z")],
    ]);
    render(await StudentResourcesPage());
    expect(screen.getByRole("link", { name: /Retired C/ })).toHaveAttribute("href", "/student/resources/retired-c/");
  });

  describe("courses", () => {
    const suite = (slug: string, title: string, position: number, details: object, subject = "Mathematics", programme = "MYP") => ({
      ...item(slug, "suite", title, position),
      programme,
      subject,
      code: null,
      details,
    });
    const maths = suite("maths", "MYP 4–5 Extended Mathematics: complete course", 10, { years: [4, 5] });
    const standard = suite("maths-standard", "MYP 4–5 Standard Mathematics: complete course", 11, { years: [4, 5], pool: "maths", tier: "standard" });
    const maths4 = suite("maths-4", "MYP 4 Extended Mathematics", 12, { years: [4], pool: "maths" });
    const biology = suite("biology", "MYP 4–5 Biology: complete course", 13, { years: [4, 5] }, "Biology");
    const dp = suite("dp-aa", "DP Maths AA HL: complete course", 14, { years: [1, 2] }, "Mathematics", "IB DP");
    const bundle = { ...item("maths-bio", "bundle", "MYP 4 and 5: Extended Maths + Biology", 15), programme: "MYP", details: { includes: ["maths", "biology"] } };
    const marksIn = (productId: string, over = {}) => ({ productId, tried: 142, got: 300, outOf: 400, week: 14, mistakes: 9, last: new Date(Date.now() - 3_600_000), ...over });
    const counts = [
      { productId: "id-maths", year: null, extended: false, count: 1000 },
      { productId: "id-maths", year: 4, extended: false, count: 200 },
      { productId: "id-maths", year: 5, extended: true, count: 34 },
    ];

    beforeEach(() => {
      state.attempts = [];
      state.suites = [maths, standard, maths4, biology, dp, bundle];
      state.counts = counts;
    });

    it("opens on the course last used, with real progress and its rooms one tap away", async () => {
      state.grants = new Map([["product:maths", null]]);
      state.marks = [marksIn("id-maths")];
      render(await StudentResourcesPage());
      const lead = screen.getByRole("region", { name: "Pick up where you left off" });
      expect(within(lead).getByText("142 of 1,234 questions tried")).toBeInTheDocument();
      expect(within(lead).getByRole("link", { name: /Continue/ })).toHaveAttribute("href", "/student/resources/maths/");
      for (const [name, tab] of [["Question bank", "bank"], ["Practice bank", "practice"], ["Mock exams", "mocks"], ["My list", "list"]]) {
        expect(within(lead).getByRole("link", { name: new RegExp(name) })).toHaveAttribute("href", `/student/resources/maths/?tab=${tab}`);
      }
      expect(screen.getByText("14 in the last 7 days")).toBeInTheDocument();
      expect(screen.getByText("75%")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Mistakes to fix/ })).toHaveAttribute("href", "/student/resources/maths/?tab=list");
    });

    it("shows a Standard or one-year holder the work they did, out of what they can open", async () => {
      state.grants = new Map([["product:maths-standard", null]]);
      state.marks = [marksIn("id-maths")];
      render(await StudentResourcesPage());
      expect(screen.getByRole("heading", { name: "Pick up where you left off" })).toBeInTheDocument();
      expect(screen.getByText("142 of 1,200 questions tried")).toBeInTheDocument();
    });

    it("lists each course once however many products open it, and folds the rest away", async () => {
      state.grants = new Map(["maths", "maths-standard", "maths-4", "biology", "maths-bio"].map((slug) => [`product:${slug}`, null]));
      state.marks = [marksIn("id-maths")];
      render(await StudentResourcesPage());
      expect(screen.getAllByRole("article")).toHaveLength(1);
      expect(within(screen.getByRole("article")).getByRole("link", { name: "MYP 4–5 Biology" })).toHaveAttribute("href", "/student/resources/biology/");
      expect(screen.getByText("Also in your access (3)")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /MYP 4 and 5: Extended Maths \+ Biology/ })).toHaveAttribute("href", "/student/resources/maths-bio/");
      // The two products of one course share its progress: it counts once.
      expect(screen.getByText("142")).toBeInTheDocument();
    });

    it("groups courses by programme once a student has more than one", async () => {
      state.grants = new Map(["maths", "biology", "dp-aa"].map((slug) => [`product:${slug}`, null]));
      state.marks = [marksIn("id-maths")];
      render(await StudentResourcesPage());
      expect(screen.getByText("IB Diploma")).toBeInTheDocument();
      expect(screen.getByText("MYP", { selector: "p.mb-3" })).toBeInTheDocument();
    });

    it("sends a student back to a timed paper still running", async () => {
      state.grants = new Map([["product:maths", null], ["product:biology", null]]);
      state.marks = [marksIn("id-maths")];
      state.running = [{ productId: "id-biology" }];
      render(await StudentResourcesPage());
      expect(screen.getByRole("heading", { name: "Your timed paper is still running" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Return to the paper/ })).toHaveAttribute("href", "/student/resources/biology/?tab=mocks");
    });

    it("points at what is ready to review", async () => {
      state.grants = new Map([["product:maths", null]]);
      state.marks = [marksIn("id-maths")];
      state.due = [{ productId: "id-maths", due: 3 }];
      render(await StudentResourcesPage());
      expect(screen.getByRole("link", { name: /Ready to review/ })).toHaveAttribute("href", "/student/resources/maths/?tab=list");
      expect(screen.getByText("3 ready to review")).toBeInTheDocument();
    });

    it("shows no figures before the first question", async () => {
      state.grants = new Map([["product:maths", null]]);
      render(await StudentResourcesPage());
      expect(screen.getByRole("heading", { name: "Start here" })).toBeInTheDocument();
      expect(screen.queryByText("Your progress")).toBeNull();
    });
  });

  it("sends a signed-out visitor to sign in and back", async () => {
    state.user = null;
    await expect(StudentResourcesPage()).rejects.toThrow(/redirect:\/login/);
  });
});
