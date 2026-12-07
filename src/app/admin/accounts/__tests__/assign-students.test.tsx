import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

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
    tutor: { findMany: vi.fn(async () => []) },
    tuitionPackage: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
  },
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ userId: "staff-1" })),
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
