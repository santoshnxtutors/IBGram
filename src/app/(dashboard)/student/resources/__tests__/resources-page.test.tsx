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
  ],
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

  it("sends a signed-out visitor to sign in and back", async () => {
    state.user = null;
    await expect(StudentResourcesPage()).rejects.toThrow(/redirect:\/login/);
  });
});
