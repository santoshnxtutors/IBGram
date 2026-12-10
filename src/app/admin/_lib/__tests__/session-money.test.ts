import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The two places Phase 8 moves money, and the two ways it was silently wrong.
 *
 * 1. **A cancellation fee reached nobody's books.** The figure was quoted to a
 *    parent, charged, written to `TeachingSession.cancellationFee` and
 *    recorded in audit metadata — and posted to no ledger account at all. So
 *    `/admin/finance` under-reported by the total of every late cancellation,
 *    and the discrepancy was invisible: both numbers were individually
 *    correct, and nothing compared them.
 *
 * 2. **A one-off class's earnings reach the ledger only by an explicit,
 *    audited action** — and must be impossible to post twice, because the
 *    second posting pays a tutor for teaching that happened once.
 *
 * ## Why these are tested through a fake database and not the real one
 *
 * `DATABASE_URL` on this machine is the LIVE production database. A test that
 * exercised `cancelSessionAction` against it would cancel a real family's real
 * class and post real ledger rows. So the transaction client is a recording
 * fake: assertions are about what was written and in what order, which is
 * exactly what these two defects were about.
 */

type Call = { path: string; args: unknown[] };

const state = vi.hoisted(() => ({
  /** Rows written through the transaction client, in order. */
  txCalls: [] as Call[],
  /** What `tuitionPackage.updateMany` should report having changed. */
  burnCount: 1,
  /** Existing ledger rows for the one-off txnId — the double-post guard. */
  existingOneOffRows: 0,
  /** The session the action loads. */
  session: null as Record<string, unknown> | null,
  /** The package the action loads. */
  pkg: null as Record<string, unknown> | null,
  /** What `can()` answers yes to. Finance by default; the money.rates block clears it. */
  held: new Set<string>(["money.rates"]),
}));

const db = vi.hoisted(() => {
  function recorder(sink: Call[]) {
    const model = (name: string) =>
      new Proxy(
        {},
        {
          get(_t, method: string) {
            return async (...args: unknown[]) => {
              sink.push({ path: `${name}.${method}`, args });

              if (name === "teachingSession" && method === "findUnique") return state.session;
              if (name === "teachingSession" && method === "updateMany") return { count: 1 };
              if (name === "tuitionPackage" && method === "findUnique") return state.pkg;
              if (name === "tuitionPackage" && method === "updateMany") {
                return { count: state.burnCount };
              }
              if (name === "ledgerEntry" && method === "count") return state.existingOneOffRows;
              if (name === "ledgerEntry" && method === "createMany") return { count: 2 };
              if (name === "auditLog" && method === "create") return { id: "a-1" };
              if (method === "count") return 0;
              if (method === "createMany") return { count: 0 };
              if (method === "findMany") return [];
              return null;
            };
          },
        },
      );

    return new Proxy(
      {},
      {
        get(_t, key: string) {
          if (key === "$queryRaw" || key === "$queryRawUnsafe") {
            return async (...args: unknown[]) => {
              sink.push({ path: "$queryRaw", args });
              return [{ id: "s-1" }];
            };
          }
          if (key === "$transaction") {
            return async (fn: (tx: unknown) => Promise<unknown>) => fn(recorder(sink));
          }
          return model(key);
        },
      },
    );
  }

  const client = recorder(state.txCalls) as Record<string, unknown> & {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
  };

  return { prisma: client };
});

vi.mock("@/lib/db", () => ({ prisma: db.prisma }));

/** Capability and audit are Phase 1/2 and tested there; granted here. */
vi.mock("../access", () => ({
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
  can: async (capability: string) => state.held.has(capability),
  requireCapability: async () => ({ userId: "u-staff", staffId: "st-1" }),
  requireConfirmed: async () => ({ userId: "u-staff", staffId: "st-1" }),
}));

vi.mock("../audit", () => ({
  AuditRequiredError: class extends Error {},
  /**
   * Runs the body against the transaction client and surfaces its return
   * value, so a test can assert on what the body wrote. It deliberately does
   * NOT swallow a throw: these actions rely on a throw rolling the whole group
   * back, and a mock that caught it would make the money paths look safe when
   * they are not.
   */
  mutateAs: async (
    _ctx: unknown,
    spec: { run: (tx: unknown) => Promise<unknown>; metadata?: unknown; action?: string },
  ) => {
    state.txCalls.push({ path: `audit:${spec.action ?? "?"}`, args: [spec.metadata] });
    return db.prisma.$transaction((tx) => spec.run(tx));
  },
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("../commission-admin", () => ({ loadRules: async () => [] }));

const { cancelSessionAction, markAttendanceAction, postOneOffEarningsAction, quoteCancellationAction } =
  await import("../session-actions");

/** The first argument of every call to one model method, in order. */
function callsTo(path: string): unknown[] {
  return state.txCalls.filter((c) => c.path === path).map((c) => c.args[0]);
}

/** Ledger rows written through the transaction, flattened. */
function ledgerRows(): Array<{ account: string; debit: string; credit: string }> {
  const call = state.txCalls.find((c) => c.path === "ledgerEntry.createMany");
  if (!call) return [];
  const arg = call.args[0] as { data: Array<{ account: string; debit: string; credit: string }> };
  return arg.data;
}

function netOn(account: string): number {
  return ledgerRows()
    .filter((r) => r.account === account)
    .reduce((sum, r) => sum + Number(r.debit) - Number(r.credit), 0);
}

const SCHEDULED_AT = new Date("2026-04-10T09:00:00Z");

/** One hour before the class: inside nothing, so the late fee applies. */
const QUOTED_AT = new Date("2026-04-10T08:00:00Z");

function cancelForm(overrides: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.set("sessionId", "s-1");
  form.set("cancelledBy", "student");
  form.set("quotedAt", QUOTED_AT.toISOString());
  // 50% of a 2,000 class under DEFAULT_POLICY's lateFeePercent.
  form.set("fee", "1000.00");
  form.set("reason", "parent rang to cancel");
  for (const [key, value] of Object.entries(overrides)) form.set(key, value);
  return form;
}

beforeEach(() => {
  state.held = new Set(["money.rates"]);
  state.txCalls.length = 0;
  state.burnCount = 1;
  state.existingOneOffRows = 0;
  vi.useFakeTimers();
  // Within the 10-minute quote TTL the action enforces.
  vi.setSystemTime(new Date("2026-04-10T08:02:00Z"));

  state.session = {
    id: "s-1",
    status: "scheduled",
    subject: "Physics HL",
    scheduledAt: SCHEDULED_AT,
    durationMinutes: 60,
    packageId: "pkg-1",
    tutorId: "tut-1",
    studentId: "u-student",
    tutor: { userId: "u-tutor", hourlyRate: "2000", currency: "INR", displayName: "Vikram" },
    package: {
      id: "pkg-1",
      ratePerSession: "2000",
      currency: "INR",
      sessionsTotal: 10,
      sessionsUsed: 3,
      status: "active",
    },
    attendance: [],
  };
  state.pkg = { id: "pkg-1", sessionsUsed: 3, sessionsTotal: 10, status: "active" };
});

describe("a cancellation fee reaches the ledger", () => {
  it("posts the fee when a prepaid package session is consumed", async () => {
    const result = await cancelSessionAction(cancelForm());

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(ledgerRows().length, "the fee was charged and posted nowhere").toBeGreaterThan(0);

    /**
     * The family already paid for this session, so the liability is released
     * into revenue rather than billed again as a receivable.
     *
     * The WHOLE session value (2,000) leaves `deferred_revenue`, not just the
     * 1,000 fee — the policy consumed the session, so the obligation to teach
     * it is discharged and cannot be left stranded on the balance sheet. The
     * 1,000 above the fee is forfeited prepayment, which is equally earned:
     * nothing is refunded.
     *
     * This asserted 1,000 before, matching an implementation that released
     * only the fee and left 1,000 of permanent, undeliverable liability per
     * late cancellation.
     */
    expect(netOn("deferred_revenue")).toBeCloseTo(2000, 2);
    expect(netOn("commission")).toBeCloseTo(-2000, 2);
    expect(netOn("receivable")).toBeCloseTo(0, 2);
  });

  it("locks the package before reading it, so a refund cannot move it under the burn", async () => {
    await cancelSessionAction(cancelForm());

    const paths = state.txCalls.map((c) => c.path);
    const lock = paths.findIndex((path, at) => path === "$queryRaw" && String(state.txCalls[at]!.args[0]).includes("TuitionPackage"));
    expect(lock, "no package lock was taken").toBeGreaterThanOrEqual(0);
    expect(lock, "the lock must precede the read").toBeLessThan(paths.indexOf("tuitionPackage.findUnique"));
  });

  it("never credits the tutor for a class nobody taught", async () => {
    // `DEFAULT_POLICY` gives the tutor no share. A credit here would have
    // /admin/payouts pay for a cancelled class, and nobody notices until
    // payouts are reconciled by hand.
    await cancelSessionAction(cancelForm());
    expect(netOn("tutor_payable")).toBeCloseTo(0, 2);
  });

  it("balances — debits equal credits", async () => {
    await cancelSessionAction(cancelForm());
    const rows = ledgerRows();
    const debits = rows.reduce((s, r) => s + Number(r.debit), 0);
    const credits = rows.reduce((s, r) => s + Number(r.credit), 0);
    expect(debits).toBeCloseTo(credits, 2);
  });

  it("bills the family when no prepaid session was consumed", async () => {
    /**
     * The compare-and-swap on the package applied to ZERO rows — another
     * operator consumed the last session first. No prepayment was released,
     * so the fee is owed rather than already held.
     *
     * This is why the posting reads the write's `count` instead of
     * `quote.consumesSession`: trusting the intent would release deferred
     * revenue that this transaction never touched, and the ledger would
     * disagree with the package.
     */
    state.burnCount = 0;

    await cancelSessionAction(cancelForm());

    expect(netOn("receivable")).toBeCloseTo(1000, 2);
    expect(netOn("deferred_revenue")).toBeCloseTo(0, 2);
  });

  it("posts nothing inside the free window", async () => {
    /**
     * More than 24 hours' notice waives the fee, and a waived fee must write
     * no ledger rows at all — not a balanced pair of zeroes, which would pass
     * every reconciliation check and add one useless entry per cancellation
     * for the commonest case there is.
     */
    vi.setSystemTime(new Date("2026-04-01T08:00:00Z"));
    const early = new Date("2026-04-01T08:00:00Z");

    const form = cancelForm({ quotedAt: early.toISOString(), fee: "0.00" });
    const result = await cancelSessionAction(form);

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(ledgerRows()).toEqual([]);
  });

  it("writes the fee and the ledger in ONE transaction", async () => {
    /**
     * A fee in the ledger for a class still marked `scheduled` is a charge
     * nobody can explain; a cancelled class with no ledger row is the
     * under-reporting this fixes. Both are only impossible if the two writes
     * share a transaction, which is what this asserts.
     */
    await cancelSessionAction(cancelForm());

    const paths = state.txCalls.map((c) => c.path);
    expect(paths).toContain("teachingSession.updateMany");
    expect(paths).toContain("ledgerEntry.createMany");
    // Both inside the audited mutation, which opens the transaction.
    expect(paths.indexOf("audit:session.cancel")).toBeLessThan(
      paths.indexOf("ledgerEntry.createMany"),
    );
  });
});

describe("posting a one-off class's earnings", () => {
  function oneOffForm(reason = "unpaid class, agreed with ops"): FormData {
    const form = new FormData();
    form.set("sessionId", "s-1");
    form.set("reason", reason);
    return form;
  }

  beforeEach(() => {
    // A completed one-off: no package, so attendance posted nothing.
    state.session = {
      ...(state.session as Record<string, unknown>),
      status: "completed",
      packageId: null,
      package: null,
    };
  });

  it("posts receivable, commission and the tutor's share", async () => {
    const result = await postOneOffEarningsAction(oneOffForm());

    expect(result.ok, result.ok ? "" : result.error).toBe(true);

    /**
     * 2,000/hour for 60 minutes. With no commission rules configured,
     * `resolveCommission` still applies the platform default of 20% — which is
     * why this asserts 1,600 to the tutor and not the whole 2,000. My first
     * version of this expectation assumed "no rules" meant "no commission",
     * and the code was right.
     */
    expect(netOn("receivable")).toBeCloseTo(2000, 2);
    expect(netOn("commission")).toBeCloseTo(-400, 2);
    expect(netOn("tutor_payable")).toBeCloseTo(-1600, 2);

    // And it balances, which is the property that makes the ledger checkable.
    const rows = ledgerRows();
    expect(rows.reduce((t, r) => t + Number(r.debit), 0)).toBeCloseTo(
      rows.reduce((t, r) => t + Number(r.credit), 0),
      2,
    );
    // NOT deferred revenue: there was no prepayment, and debiting it would
    // drive the liability negative — "we delivered more than we ever sold".
    expect(netOn("deferred_revenue")).toBeCloseTo(0, 2);
  });

  it("refuses a second posting, so a tutor cannot be paid twice", async () => {
    // The guard that matters. The first posting left rows under this class's
    // deterministic txnId; the second must find them and stop.
    state.existingOneOffRows = 3;

    const result = await postOneOffEarningsAction(oneOffForm());

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/already in the books/i);
    expect(ledgerRows()).toEqual([]);
  });

  it("takes a row lock before checking, so two operators cannot both win", async () => {
    /**
     * The idempotency guard cannot live in a Prisma `where` — the write is a
     * `createMany`, which has none. And count-then-insert is not enough:
     * Postgres defaults to READ COMMITTED, so two concurrent transactions both
     * count zero and both insert, crediting the tutor twice.
     *
     * So the action locks the session row first. This asserts the lock is
     * taken BEFORE the count, which is the whole point — a lock after the read
     * serialises nothing.
     */
    await postOneOffEarningsAction(oneOffForm());

    const paths = state.txCalls.map((c) => c.path);
    const lock = paths.indexOf("$queryRaw");
    const check = paths.indexOf("ledgerEntry.count");

    expect(lock, "no row lock was taken").toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThanOrEqual(0);
    expect(lock, "the lock must precede the duplicate check").toBeLessThan(check);
  });

  it("refuses a package class, which attendance already posted", async () => {
    state.session = { ...(state.session as Record<string, unknown>), packageId: "pkg-1" };

    const result = await postOneOffEarningsAction(oneOffForm());

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/came from a package/i);
    expect(ledgerRows()).toEqual([]);
  });

  it("refuses a class that has not happened", async () => {
    // The books must not show earnings for teaching that has not occurred.
    for (const status of ["scheduled", "cancelled", "no_show", "rescheduled"]) {
      state.txCalls.length = 0;
      state.session = { ...(state.session as Record<string, unknown>), status };

      const result = await postOneOffEarningsAction(oneOffForm());
      expect(result.ok, `${status} was allowed to post earnings`).toBe(false);
      expect(ledgerRows()).toEqual([]);
    }
  });

  it("refuses when the tutor has no rate, rather than posting zero", async () => {
    // A zero-value posting is a ledger row that says nothing happened, and it
    // would consume the deterministic txnId so the real figure could never be
    // posted afterwards.
    state.session = {
      ...(state.session as Record<string, unknown>),
      tutor: { userId: "u-tutor", hourlyRate: null, currency: "INR", displayName: "Vikram" },
    };

    const result = await postOneOffEarningsAction(oneOffForm());

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/no hourly rate/i);
  });

  it("demands a real reason", async () => {
    // This posts money. An 8-character minimum with its own message, because
    // the bundled Zod renders "Invalid input" for any rule lacking one.
    const result = await postOneOffEarningsAction(oneOffForm("oops"));

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/8 characters/i);
  });
});

/** A demo's class: `bookingId` set, no package, a tutor with an hourly rate. */
function asDemo(): void {
  state.session = { ...(state.session as Record<string, unknown>), bookingId: "b-1", packageId: null, package: null };
}

describe("a demo class is free to cancel", () => {
  /**
   * With no package, the class was priced at the tutor's 2,000/hour, so a late
   * cancel or a no-show charged the family for a demo they were promised free
   * and posted it to the ledger.
   */
  beforeEach(asDemo);

  it("quotes nothing for a late cancellation", async () => {
    const form = new FormData();
    form.set("sessionId", "s-1");
    form.set("cancelledBy", "student");

    // 58 minutes before the class, a priced hour would quote 1000.00.
    expect(await quoteCancellationAction(form)).toMatchObject({ ok: true, quote: { fee: "0.00" } });
  });

  it("marks a no-show without charging the family or posting to the ledger", async () => {
    const result = await cancelSessionAction(cancelForm({ cancelledBy: "no-show", fee: "0.00" }));

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(callsTo("teachingSession.updateMany")[0]).toMatchObject({
      data: { status: "no_show", cancellationFee: "0.00" },
    });
    expect(ledgerRows()).toEqual([]);
  });

  it("tells the family a cancelled class was cancelled, and a no-show nothing of the kind", async () => {
    // `dispatchEvent` reads the event's rules first; which events asked is what was raised.
    const raised = () =>
      callsTo("notificationRule.findMany").map((args) => (args as { where: { eventType: string } }).where.eventType);

    await cancelSessionAction(cancelForm({ cancelledBy: "no-show", fee: "0.00" }));
    expect(raised()).not.toContain("class.cancelled");

    await cancelSessionAction(cancelForm({ fee: "0.00" }));
    expect(raised()).toContain("class.cancelled");
  });
});

describe("marking attendance", () => {
  function markForm(tutorStatus: string, studentStatus: string): FormData {
    const form = new FormData();
    form.set("sessionId", "s-1");
    form.set("tutorStatus", tutorStatus);
    form.set("studentStatus", studentStatus);
    form.set("note", "");
    form.set("reason", "tutor rang in sick");
    return form;
  }

  describe("on a demo, the booking follows the class", () => {
    /**
     * A demo is two rows. Marking only the class left its `DemoBooking`
     * Confirmed: the demo desk listed it, the reminders still went out, and the
     * desk could record "held" for a class that was a no-show.
     */
    beforeEach(asDemo);

    it("cancels the booking when the tutor is excused in advance", async () => {
      const result = await markAttendanceAction(markForm("excused", "present"));

      expect(result.ok, result.ok ? "" : result.error).toBe(true);
      expect(callsTo("demoBooking.updateMany")).toEqual([
        {
          where: { id: "b-1", status: { in: ["requested", "confirmed"] } },
          data: { status: "cancelled", cancelledAt: new Date("2026-04-10T08:02:00Z"), cancelReason: "tutor rang in sick" },
        },
      ]);
    });

    it("records the booking as a no-show when the student did not join", async () => {
      await markAttendanceAction(markForm("present", "absent"));

      expect(callsTo("demoBooking.updateMany")).toMatchObject([{ data: { status: "no_show" } }]);
    });

    it("leaves the booking to the demo desk when the class was delivered", async () => {
      await markAttendanceAction(markForm("present", "present"));

      expect(callsTo("demoBooking.updateMany")).toEqual([]);
      // The Studio's end owns `endedAt`; the register must not stamp its own time over it.
      expect((callsTo("teachingSession.updateMany")[0] as { data: object }).data).not.toHaveProperty("endedAt");
    });
  });

  it("links the family's notification to their schedule, a page that exists", async () => {
    // /student/sessions has no page, so tapping the notification was a 404.
    await markAttendanceAction(markForm("absent", "present"));

    const [notice] = callsTo("notification.createMany") as Array<{ data: Array<{ href: string }> }>;
    expect(notice?.data.map((row) => row.href)).toEqual(["/student/schedule"]);
  });
});

describe("a cancellation fee is finance (money.rates)", () => {
  function quoteForm(): FormData {
    const form = new FormData();
    form.set("sessionId", "s-1");
    form.set("cancelledBy", "student");
    return form;
  }

  it("quotes the fee to finance", async () => {
    expect(await quoteCancellationAction(quoteForm())).toMatchObject({ ok: true, quote: { fee: "1000.00" } });
  });

  it("refuses the quote without money.rates, naming no figure", async () => {
    state.held = new Set();

    const result = await quoteCancellationAction(quoteForm());

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/finance access/i) });
    expect(JSON.stringify(result)).not.toMatch(/1000|2000/);
  });

  it("cancels without a quote for a viewer without money.rates, and says no amount", async () => {
    state.held = new Set();
    const form = cancelForm();
    form.delete("quotedAt");
    form.delete("fee");

    const result = await cancelSessionAction(form);

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/1000|2000/);
    // The policy still charges the fee; only the telling is withheld.
    expect(callsTo("teachingSession.updateMany")[0]).toMatchObject({ data: { cancellationFee: "1000.00" } });
  });

  it("never compares a non-holder's guessed fee with the real one", async () => {
    // A "the fee has changed (1000.00 now, 5.00 on screen)" refusal would
    // answer "is the fee 5?" for somebody who may not know it.
    state.held = new Set();

    const result = await cancelSessionAction(cancelForm({ fee: "5.00" }));

    expect(result.ok, result.ok ? "" : result.error).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/1000/);
  });

  it("says what the tutor earns from a marked class only to finance", async () => {
    const form = () => {
      const marked = new FormData();
      marked.set("sessionId", "s-1");
      marked.set("tutorStatus", "present");
      marked.set("studentStatus", "present");
      marked.set("note", "");
      marked.set("reason", "class went ahead");
      return marked;
    };

    const finance = await markAttendanceAction(form());
    expect(finance.ok, finance.ok ? "" : finance.error).toBe(true);
    expect(finance.ok ? finance.message : "").toMatch(/Tutor earns/);

    state.held = new Set();
    state.txCalls.length = 0;
    const operator = await markAttendanceAction(form());
    expect(operator.ok, operator.ok ? "" : operator.error).toBe(true);
    expect(operator.ok ? operator.message : "").not.toMatch(/Tutor earns|INR/);
  });
});
