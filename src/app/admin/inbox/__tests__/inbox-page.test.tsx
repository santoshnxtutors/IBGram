import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The inbox, RENDERED.
 *
 * A typecheck proves it compiles and proves nothing about whether it draws.
 * Two pages shipped broken earlier in this rebuild and both were found by a
 * human looking at a screen, so the page is rendered here.
 *
 * The real `myInbox` runs against a mocked database on purpose: the thing most
 * worth asserting about this page is the query it causes, scoped to the signed
 * -in staff member with no parameter that could name another inbox.
 */

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  staffId: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { notification: { findMany: h.findMany, count: h.count } },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: h.staffId() })),
  getStaffContext: vi.fn(async () => ({ staffId: h.staffId() })),
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
  AccessDeniedError: class extends Error {},
}));

/**
 * `renderToString` mounts no app router, so any client component calling
 * `useRouter` throws "invariant expected app router to be mounted". Mocked at
 * the router rather than per component, for the same reason the demand desk's
 * test does it: stubbing the controls would stub the page under test.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/inbox",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const Page = (await import("../page")).default;

/** React writes `<!-- -->` between adjacent text children. */
async function render(): Promise<string> {
  return renderToString(await Page()).replace(/<!-- -->/g, "");
}

function notice(overrides: Record<string, unknown> = {}) {
  return {
    id: "n-1",
    kind: "lead.sla_breached",
    title: "A lead went unanswered past its SLA",
    body: "The reply deadline passed at 2026-11-11 14:30 UTC and nobody has answered.",
    href: "/admin/demand?focus=lead-1",
    priority: "urgent",
    subjectType: "Lead",
    subjectId: "lead-1",
    readAt: null,
    createdAt: new Date("2026-11-11T15:00:00Z"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.staffId.mockReturnValue("me");
  h.findMany.mockResolvedValue([notice()]);
  h.count.mockResolvedValue(1);
});

describe("the inbox renders", () => {
  it("draws the notice, what raised it, and the unread count", async () => {
    const html = await render();
    expect(html).toContain("Inbox");
    expect(html).toContain("A lead went unanswered past its SLA");
    expect(html).toContain("SLA breach");
    expect(html).toContain("1 unread");
    expect(html).toContain("Urgent");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("links the row at where to go and act on it", async () => {
    const html = await render();
    expect(html).toContain("/admin/demand?focus=lead-1");
  });

  it("paints an unread urgent notice on the spine", async () => {
    // The orange-spine half of the SLA rule, in the place a person is meant to
    // notice it rather than in an audit row nobody reads at 2am.
    const html = await render();
    expect(html).toContain('data-state="danger"');
  });

  it("stops shouting about a notice that has been read", async () => {
    h.findMany.mockResolvedValue([notice({ readAt: new Date("2026-11-11T16:00:00Z") })]);
    h.count.mockResolvedValue(0);
    const html = await render();
    expect(html).toContain('data-state="done"');
    expect(html).toContain("Nothing unread");
    // A read row keeps its place — the inbox is also the record of what you
    // were told — so it offers no control.
    expect(html).not.toContain("Mark read");
  });

  it("explains itself when there is nothing waiting", async () => {
    h.findMany.mockResolvedValue([]);
    h.count.mockResolvedValue(0);
    const html = await render();
    expect(html).toContain("Nothing for you");
  });

  it("degrades to a message when the migration has not run", async () => {
    h.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const html = await render();
    expect(html).toContain("Phase 4 migration");
    expect(html).not.toContain("A lead went unanswered");
  });

  it("renders a kind it has no label for without reading Object.prototype", async () => {
    // `MAP["__proto__"]` returns the prototype object, which renders as
    // "[object Object]" at best; the lookup is guarded by Object.hasOwn.
    h.findMany.mockResolvedValue([notice({ kind: "__proto__", subjectType: "__proto__" })]);
    const html = await render();
    expect(html).not.toContain("[object");
    expect(html).toContain("__proto__");
  });
});

describe("whose inbox it is", () => {
  it("reads the signed-in person's notifications and nobody else's", async () => {
    await render();
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ staffId: "me" });
    expect(h.count.mock.calls[0]![0].where).toEqual({ staffId: "me", readAt: null });
  });

  it("follows the session when a different person signs in", async () => {
    h.staffId.mockReturnValue("someone-else");
    await render();
    // There is no parameter on this page that could have chosen "me" instead:
    // the staff id comes from the session and nowhere else.
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ staffId: "someone-else" });
  });
});
