import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The scheduled reconciliation endpoint.
 *
 * This is an unauthenticated-by-cookie URL that reads the gateway and writes
 * the queue the finance team works from, so the auth is the test:
 *
 *   1. **No secret configured means refused, not open.** The opposite default
 *      leaves a writing endpoint on by accident.
 *   2. **A wrong key gets a 404, not a 401.** A 401 confirms the endpoint
 *      exists and is worth attacking — the same disclosure rule the admin
 *      routes follow.
 *   3. **No Razorpay credentials degrades to a message and writes nothing.**
 *      The one genuinely dangerous answer here is a plausible one: "0
 *      mismatches" would tell finance the books agree when nothing was
 *      compared.
 */

const h = vi.hoisted(() => ({ razorpay: vi.fn(), runReconciliation: vi.fn() }));

vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay }));
vi.mock("@/app/admin/reconciliation/run-reconciliation", () => ({
  runReconciliation: h.runReconciliation,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
  REACH_ALL: { mode: "all", staffIds: [], teamIds: [] },
}));

const { POST } = await import("@/app/api/money/reconcile/route");
const { resolvePeriod } = await import("@/lib/money/settlement-import");

/** Only the two things the handler touches. */
function request(options: { key?: string; bearer?: string } = {}) {
  const url = new URL("http://localhost/api/money/reconcile");
  if (options.key) url.searchParams.set("key", options.key);
  return {
    headers: new Headers(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
    nextUrl: url,
  } as unknown as Parameters<typeof POST>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MONEY_RECONCILE_SECRET", "a-long-shared-secret");
  vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_key");
  vi.stubEnv("RAZORPAY_KEY_SECRET", "rzp_test_secret");
  h.razorpay.mockResolvedValue({ items: [] });
  h.runReconciliation.mockResolvedValue({
    lines: 0,
    matched: 0,
    mismatches: 0,
    created: 0,
    ignored: 0,
    errors: [],
    gatewayTotal: "₹0.00",
    localTotal: "₹0.00",
    clean: true,
    summary: "0 settlement lines reconciled with no mismatches.",
  });
});

describe("authentication", () => {
  it("refuses with 503 when no secret is configured, rather than defaulting to open", async () => {
    vi.stubEnv("MONEY_RECONCILE_SECRET", "");
    const response = await POST(request({ key: "anything" }));
    expect(response.status).toBe(503);
    expect(h.runReconciliation).not.toHaveBeenCalled();
  });

  it("answers 404 to a wrong key, not 401", async () => {
    const response = await POST(request({ key: "wrong-but-same-length" }));
    expect(response.status).toBe(404);
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("answers 404 to no key at all", async () => {
    expect((await POST(request())).status).toBe(404);
  });

  it("accepts the secret as a bearer token", async () => {
    const response = await POST(request({ bearer: "a-long-shared-secret" }));
    expect(response.status).toBe(200);
    expect(h.runReconciliation).toHaveBeenCalled();
  });

  it("accepts it as a query parameter, because schedulers differ", async () => {
    expect((await POST(request({ key: "a-long-shared-secret" }))).status).toBe(200);
  });
});

describe("without gateway credentials", () => {
  it("says what is missing and invents no settlement data", async () => {
    vi.stubEnv("RAZORPAY_KEY_ID", "");
    const response = await POST(request({ key: "a-long-shared-secret" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: false, configured: false });
    expect(body.message).toMatch(/Razorpay credentials/);
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(h.runReconciliation).not.toHaveBeenCalled();
  });
});

describe("pulling the report", () => {
  it("turns payment items into settlement lines and counts what it skipped", async () => {
    h.razorpay.mockResolvedValue({
      items: [
        {
          entity_id: "pay_A1",
          type: "payment",
          order_id: "order_A1",
          amount: 1200000,
          fee: 28320,
          tax: 5098,
          currency: "INR",
          settled_at: 1794182400,
          settlement_id: "setl_PA1",
        },
        { entity_id: "rfnd_C3", type: "refund", amount: 150000, settled_at: 1794182400, settlement_id: "setl_PA1" },
      ],
    });

    const response = await POST(request({ key: "a-long-shared-secret" }));
    expect(response.status).toBe(200);

    const [input] = h.runReconciliation.mock.calls[0]!;
    expect(input.lines).toHaveLength(1);
    // 1200000 paise = ₹12,000.00, with no float step in between.
    expect(input.lines[0].amount.toFixed(2)).toBe("12000.00");
    // The refund is counted, not dropped in silence.
    expect(input.ignored).toBe(1);
    // A cron is attributed to itself, never to a real person.
    expect(input.ctx.username).toBe("money-reconcile-cron");
    expect(input.ctx.staffId.startsWith("env:")).toBe(true);
  });

  it("asks Razorpay for the month it was told to", async () => {
    const url = new URL("http://localhost/api/money/reconcile?key=a-long-shared-secret&year=2026&month=4&day=2");
    await POST({ headers: new Headers(), nextUrl: url } as unknown as Parameters<typeof POST>[0]);
    expect(h.razorpay).toHaveBeenCalledWith(expect.stringContaining("year=2026&month=4"));
    expect(h.razorpay).toHaveBeenCalledWith(expect.stringContaining("day=2"));
  });

  it("refuses a nonsense month with 422 rather than asking the gateway", async () => {
    const url = new URL("http://localhost/api/money/reconcile?key=a-long-shared-secret&month=13");
    const response = await POST({ headers: new Headers(), nextUrl: url } as unknown as Parameters<typeof POST>[0]);
    expect(response.status).toBe(422);
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("explains a missing migration with a 503 instead of a stack trace", async () => {
    h.runReconciliation.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const response = await POST(request({ key: "a-long-shared-secret" }));
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/Phase 5 migration/);
  });
});

describe("resolvePeriod", () => {
  it("defaults to the current month in India, not UTC", async () => {
    // 2026-11-30T20:00:00Z is already 1 December in Asia/Kolkata (+05:30), so
    // a UTC default would reconcile November for a day and a half too long.
    expect(resolvePeriod(null, null, null, new Date("2026-11-30T20:00:00Z"))).toEqual({
      year: 2026,
      month: 12,
    });
  });

  it("refuses a year outside anything a settlement could have", async () => {
    expect(resolvePeriod("1066", null, null)).toMatchObject({ error: expect.any(String) });
  });
});
