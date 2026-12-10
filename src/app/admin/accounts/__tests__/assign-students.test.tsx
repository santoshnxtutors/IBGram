import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The assign form's student list came from the newest 1,000 accounts of both
 * types, so past that a long-standing student could not be chosen — and
 * `?student=<id>` resolved to nobody, leaving submit disabled for good.
 */

type UserRow = { id: string; email: string; firstName: string; lastName: string; accountType: string; createdAt: Date };

const h = vi.hoisted(() => ({
  // 1,001 students, newest first, as `orderBy: { createdAt: "desc" }` returns them.
  users: Array.from({ length: 1001 }, (_, i) => ({
    id: `stu-${1000 - i}`,
    email: `s${1000 - i}@example.test`,
    firstName: "Student",
    lastName: String(1000 - i),
    accountType: "student",
    lastLoginAt: null,
    createdAt: new Date(Date.UTC(2026, 0, 1) + (1000 - i) * 60_000),
  })),
  /** The viewer's capabilities: an assigner without finance unless a test adds it. */
  held: new Set<string>(),
  tutors: vi.fn(),
  packages: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      // Honours skip/take, as the database would.
      findMany: vi.fn(async (args: { skip?: number; take?: number }) => {
        const start = args.skip ?? 0;
        return h.users.slice(start, args.take === undefined ? undefined : start + args.take);
      }),
      count: vi.fn(async () => h.users.length),
      groupBy: vi.fn(async () => [{ accountType: "student", _count: { _all: h.users.length } }]),
    },
    conversation: { count: vi.fn(async () => 0) },
    tutor: { findMany: h.tutors },
    tuitionPackage: { findMany: h.packages, count: vi.fn(async () => 0) },
  },
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ userId: "staff-1", capabilities: h.held })),
  canSeeContactDetails: vi.fn(async () => false),
  isMissingTableError: () => false,
  isUnmigratedSchemaError: () => false,
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/app/admin/_ui/RevealField", () => ({ RevealField: () => null }));
vi.mock("../AccountsClient", () => ({ AccountsClient: () => null }));
vi.mock("../AssignClient", () => ({ AssignClient: () => null }));

const { AssignClient } = await import("../AssignClient");
const { default: AdminAccountsPage } = await import("../page");

beforeEach(() => {
  h.held = new Set(["people.view", "students.edit"]);
  h.tutors.mockReset().mockImplementation(async (args: { select?: Record<string, boolean> }) =>
    // Only the "has a rate" probe selects nothing but the id.
    args.select && Object.keys(args.select).length === 1
      ? [{ id: "tut-1" }]
      : [
          {
            id: "tut-1",
            userId: "u-tut-1",
            displayName: "Dr Mehta",
            status: "active",
            approved: true,
            email: "mehta@example.test",
            ...(args.select?.hourlyRate ? { hourlyRate: "4321", currency: "INR" } : {}),
          },
        ],
  );
  h.packages.mockReset().mockImplementation(async (args: { select: Record<string, unknown> }) => [
    {
      id: "pkg-1",
      subject: "Maths",
      sessionsTotal: 10,
      sessionsUsed: 2,
      ...(args.select.ratePerSession ? { ratePerSession: "8765", currency: "INR" } : {}),
      startsAt: new Date("2026-11-01T00:00:00Z"),
      expiresAt: null,
      assignedById: null,
      assignedAt: null,
      assignmentNote: "weekly maths",
      tutor: { displayName: "Dr Mehta" },
    },
  ]);
});

type Tree = ReactElement<{ children: ReactNode }>;

async function page(): Promise<ReactElement[]> {
  const tree = (await AdminAccountsPage({ searchParams: Promise.resolve({ student: "stu-1" }) })) as Tree;
  return Children.toArray(tree.props.children).filter(isValidElement);
}

describe("assigning a tutor", () => {
  it("can choose a student older than the newest 1,000 accounts", async () => {
    const oldest = h.users.at(-1) as UserRow;
    const tree = (await AdminAccountsPage({ searchParams: Promise.resolve({ student: oldest.id }) })) as ReactElement<{
      children: ReactNode;
    }>;

    const assign = Children.toArray(tree.props.children).find(
      (child): child is ReactElement<{ students: Array<{ id: string }>; studentId: string }> =>
        isValidElement(child) && child.type === AssignClient,
    );

    expect(assign?.props.studentId).toBe(oldest.id);
    expect(assign?.props.students.map((person) => person.id)).toContain(oldest.id);
  });
});

describe("tutor rates and package prices are finance (money.rates)", () => {
  const assignProps = (children: ReactElement[]) =>
    children.find((child) => child.type === AssignClient)!.props as {
      rates: boolean;
      tutors: Array<Record<string, unknown>>;
    };
  const assignments = (children: ReactElement[]) =>
    children.find((child) => (child.type as { name?: string }).name === "CurrentAssignments")!;

  it("reads no rate or price, and sends none, without money.rates", async () => {
    const children = await page();

    expect(h.tutors.mock.calls.some(([args]) => args.select?.hourlyRate === true)).toBe(false);
    expect(h.packages.mock.calls[0]![0].select).toMatchObject({ ratePerSession: false, currency: false });

    const assign = assignProps(children);
    expect(assign.rates).toBe(false);
    // "Has a rate" is a status the dropdown still needs; the figure is not sent.
    expect(assign.tutors).toEqual([expect.objectContaining({ id: "tut-1", rated: true })]);
    expect(assign.tutors[0]).not.toHaveProperty("hourlyRate");
    expect(assign.tutors[0]).not.toHaveProperty("currency");

    const html = renderToString(assignments(children));
    expect(html).toContain("Maths");
    expect(html).not.toContain("8765");
    expect(html).not.toContain("a session");
  });

  it("reads and sends both with money.rates", async () => {
    h.held.add("money.rates");

    const children = await page();

    const assign = assignProps(children);
    expect(assign.rates).toBe(true);
    expect(assign.tutors[0]).toMatchObject({ hourlyRate: "4321", currency: "INR" });
    expect(renderToString(assignments(children)).replace(/<!-- -->/g, "")).toContain("INR 8765 a session");
  });

  it("draws no assign form for a viewer who cannot assign", async () => {
    h.held = new Set(["people.view"]);

    const children = await page();

    expect(children.some((child) => child.type === AssignClient)).toBe(false);
    expect(h.tutors).not.toHaveBeenCalled();
  });
});
