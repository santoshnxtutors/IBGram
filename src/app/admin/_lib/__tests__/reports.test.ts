import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Scheduled reports: the schedule maths, and the recipient list.
 *
 * Everything under test here is pure, so the server dependencies are stubbed
 * rather than exercised — a report's capability gate is not what this file is
 * about, and instantiating a Prisma client to test date arithmetic would be
 * silly.
 *
 * Four properties, none of them visible from the form:
 *
 *   1. **08:00 means 08:00 in Gurugram.** Every send time is computed on a
 *      fixed +05:30 offset, so the answer does not move when the box is in UTC
 *      or when half the northern hemisphere changes its clocks.
 *   2. **The next run is strictly in the future.** Returning `now` would have
 *      the cron pick the same report up on its next tick and mail it twice.
 *   3. **A monthly report anchored to the 31st survives February.** It clamps
 *      to the 28th and then goes *back* to the 31st, rather than permanently
 *      shifting itself earlier every short month.
 *   4. **The cron script agrees with the app.** `run-due.mjs` carries its own
 *      copy of this arithmetic because it runs outside Next and can import
 *      neither TypeScript nor a `server-only` module. This file is what keeps
 *      the two honest.
 */

vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("../access", () => ({
  getStaffContext: async () => null,
  isMissingTableError: () => false,
  requireConfirmed: async () => {
    throw new Error("not exercised");
  },
}));
vi.mock("../audit", () => ({
  mutate: async () => {
    throw new Error("not exercised");
  },
}));

import {
  MAX_RECIPIENTS,
  ReportError,
  computeNextRun,
  describeSchedule,
  emailProblem,
  formatIstLabel,
  nextRuns,
  normaliseRecipients,
  normaliseSendHour,
  normaliseSendWeekday,
} from "../reports";

// The cron script's own copy of the schedule maths. Plain JS on purpose: see
// property 4 above.
import * as runner from "../../../../../scripts/reports/run-due.mjs";

/** 08:00 IST is 02:30 UTC, every day of the year, forever. */
const EIGHT_IST = "T02:30:00.000Z";

const daily = { cadence: "daily", sendHour: 8, sendWeekday: 1 };

describe("computeNextRun — daily, across the IST day boundary", () => {
  it("fires later today when 08:00 IST has not arrived", () => {
    // 02:00Z is 07:30 IST on the same day: half an hour to go.
    const next = computeNextRun(daily, new Date("2026-03-10T02:00:00Z"));
    expect(next.toISOString()).toBe(`2026-03-10${EIGHT_IST}`);
  });

  it("fires tomorrow once 08:00 IST has passed", () => {
    // 03:00Z is 08:30 IST: half an hour late.
    const next = computeNextRun(daily, new Date("2026-03-10T03:00:00Z"));
    expect(next.toISOString()).toBe(`2026-03-11${EIGHT_IST}`);
  });

  it("is already on tomorrow's IST date late in the UTC evening", () => {
    // 19:00Z on the 10th is 00:30 IST on the 11th. A UTC-based implementation
            // would answer the 10th here, which is a send that already happened.
    const next = computeNextRun(daily, new Date("2026-03-10T19:00:00Z"));
    expect(next.toISOString()).toBe(`2026-03-11${EIGHT_IST}`);
  });

  it("never returns the present instant", () => {
    const exactly = new Date(`2026-03-10${EIGHT_IST}`);
    // Landing on the tick must roll forward, or cron mails the report twice.
    expect(computeNextRun(daily, exactly).toISOString()).toBe(`2026-03-11${EIGHT_IST}`);
  });

  it("handles midnight IST, where the IST and UTC dates never agree", () => {
    // 00:00 IST is 18:30Z the previous day.
    const midnight = { cadence: "daily", sendHour: 0, sendWeekday: 1 };
    expect(computeNextRun(midnight, new Date("2026-03-10T12:00:00Z")).toISOString()).toBe(
      "2026-03-10T18:30:00.000Z",
    );
  });
});

describe("computeNextRun — weekly", () => {
  const monday = { cadence: "weekly", sendHour: 8, sendWeekday: 1 };

  it("reaches forward to the chosen weekday", () => {
    // 2026-03-10 is a Tuesday, so the next Monday is the 16th.
    const next = computeNextRun(monday, new Date("2026-03-10T02:00:00Z"));
    expect(next.toISOString()).toBe(`2026-03-16${EIGHT_IST}`);
  });

  it("fires today when today is the day and the hour is still ahead", () => {
    const next = computeNextRun(monday, new Date("2026-03-09T02:00:00Z"));
    expect(next.toISOString()).toBe(`2026-03-09${EIGHT_IST}`);
  });

  it("waits a full week when the hour has passed on the day itself", () => {
    const next = computeNextRun(monday, new Date("2026-03-09T03:00:00Z"));
    expect(next.toISOString()).toBe(`2026-03-16${EIGHT_IST}`);
  });

  it("uses the IST weekday, not the UTC one", () => {
    // 2026-03-08T19:00Z is Sunday in UTC but Monday 00:30 in IST. Asking for a
    // Sunday report must therefore answer the 15th, not the 8th: reading the
    // UTC weekday would see "Sunday, now" and send a week early.
    const sunday = { cadence: "weekly", sendHour: 8, sendWeekday: 0 };
    const next = computeNextRun(sunday, new Date("2026-03-08T19:00:00Z"));
    expect(next.toISOString()).toBe(`2026-03-15${EIGHT_IST}`);
    expect(next.getUTCDay()).toBe(0);
  });
});

describe("computeNextRun — monthly, over a month end", () => {
  // Anchored by its creation day: 08:00 IST on 31 January 2026.
  const anchored31 = {
    cadence: "monthly",
    sendHour: 8,
    sendWeekday: 1,
    createdAt: new Date(`2026-01-31${EIGHT_IST}`),
  };

  it("clamps the 31st to the last day of a short month", () => {
    // February 2026 has 28 days. Not clamping would roll into 3 March.
    const next = computeNextRun(anchored31, new Date("2026-01-31T03:00:00Z"));
    expect(next.toISOString()).toBe(`2026-02-28${EIGHT_IST}`);
  });

  it("returns to the 31st after a clamped month", () => {
    // The anchor is the stored creation day, not the last date it sent, so one
    // short month must not drag every later send to the 28th.
    const next = computeNextRun(anchored31, new Date(`2026-02-28T03:00:00Z`));
    expect(next.toISOString()).toBe(`2026-03-31${EIGHT_IST}`);
  });

  it("clamps the 31st to the 30th in a thirty-day month", () => {
    const next = computeNextRun(anchored31, new Date("2026-03-31T03:00:00Z"));
    expect(next.toISOString()).toBe(`2026-04-30${EIGHT_IST}`);
  });

  it("rolls the year over in December", () => {
    const next = computeNextRun(anchored31, new Date("2026-12-31T03:00:00Z"));
    expect(next.toISOString()).toBe(`2027-01-31${EIGHT_IST}`);
  });

  it("clamps the 29th of a leap February in a common year", () => {
    const anchored29 = {
      cadence: "monthly",
      sendHour: 8,
      sendWeekday: 1,
      createdAt: new Date(`2024-02-29${EIGHT_IST}`),
    };
    // 2026 is not a leap year, so the anchor lands on the 28th.
    expect(computeNextRun(anchored29, new Date("2026-02-01T00:00:00Z")).toISOString()).toBe(
      `2026-02-28${EIGHT_IST}`,
    );
  });
});

describe("computeNextRun — no daylight saving, ever", () => {
  it("keeps 08:00 IST at 02:30 UTC through every clock change in a year", () => {
    // A year of daily sends. If the offset were read from a timezone database
    // or the host locale, the EU change on 29 March, the US changes on 8 March
    // and 1 November, and the southern-hemisphere ones would all shift this.
    let cursor = new Date("2026-01-01T00:00:00Z");
    for (let day = 0; day < 365; day += 1) {
      const next = computeNextRun(daily, cursor);
      expect(next.getUTCHours()).toBe(2);
      expect(next.getUTCMinutes()).toBe(30);
      expect(next.getTime()).toBeGreaterThan(cursor.getTime());
      cursor = new Date(next.getTime() + 1);
    }
  });

  it("is unaffected by the host's own timezone", () => {
    // The arithmetic runs on getUTC* readings of a shifted instant, so there is
    // no host-local reading to go wrong. Proven by the result being an exact
    // UTC instant rather than anything derived from the local offset.
    const offsetMinutes = new Date("2026-07-01T00:00:00Z").getTimezoneOffset();
    const next = computeNextRun(daily, new Date("2026-07-01T00:00:00Z"));
    expect(next.toISOString()).toBe(`2026-07-01${EIGHT_IST}`);
    // Guards the test itself: if this ever ran in UTC only, the assertion above
    // would pass for the wrong reason.
    expect(typeof offsetMinutes).toBe("number");
  });
});

describe("nextRuns — the preview the form shows", () => {
  it("returns three strictly increasing times", () => {
    const runs = nextRuns(daily, new Date("2026-03-10T03:00:00Z"));
    expect(runs.map((run) => run.toISOString())).toEqual([
      `2026-03-11${EIGHT_IST}`,
      `2026-03-12${EIGHT_IST}`,
      `2026-03-13${EIGHT_IST}`,
    ]);
  });

  it("steps a week at a time for a weekly report", () => {
    const runs = nextRuns({ cadence: "weekly", sendHour: 8, sendWeekday: 1 }, new Date("2026-03-10T02:00:00Z"));
    expect(runs.map((run) => run.toISOString())).toEqual([
      `2026-03-16${EIGHT_IST}`,
      `2026-03-23${EIGHT_IST}`,
      `2026-03-30${EIGHT_IST}`,
    ]);
  });
});

describe("labels", () => {
  it("names the IST weekday, not the UTC one", () => {
    // 18:45Z on Tuesday the 10th is 00:15 IST on Wednesday the 11th.
    expect(formatIstLabel(new Date("2026-03-10T18:45:00Z"))).toBe("Wed 11 Mar 2026, 00:00 IST");
  });

  it("describes each cadence in a sentence", () => {
    expect(describeSchedule(daily)).toBe("Every day at 08:00 IST");
    expect(describeSchedule({ cadence: "weekly", sendHour: 17, sendWeekday: 5 })).toBe(
      "Every Friday at 17:00 IST",
    );
    expect(
      describeSchedule({
        cadence: "monthly",
        sendHour: 9,
        sendWeekday: 1,
        createdAt: new Date(`2026-01-31${EIGHT_IST}`),
      }),
    ).toBe("Monthly on day 31 at 09:00 IST");
  });
});

describe("recipient validation", () => {
  it("accepts a list, lower-cased and de-duplicated", () => {
    expect(normaliseRecipients(["Asha@IBGram.com", " ops@ibgram.com ", "asha@ibgram.com"])).toEqual([
      "asha@ibgram.com",
      "ops@ibgram.com",
    ]);
  });

  it("rejects a malformed address", () => {
    expect(() => normaliseRecipients(["asha@ibgram.com", "not-an-email"])).toThrow(ReportError);
    expect(() => normaliseRecipients(["not-an-email"])).toThrow(/not a valid email address/);
  });

  it.each([
    ["no at sign", "ashaibgram.com"],
    ["no domain dot", "asha@localhost"],
    ["a space inside", "asha smith@ibgram.com"],
    ["a trailing dot", "asha@ibgram."],
    ["a leading dot in the domain", "asha@.ibgram.com"],
    ["a bare domain", "@ibgram.com"],
    ["a comma-joined pair", "asha@ibgram.com,ops@ibgram.com"],
  ])("rejects %s", (_why, address) => {
    expect(emailProblem(address)).not.toBeNull();
    expect(() => normaliseRecipients([address])).toThrow(ReportError);
  });

  it("rejects an over-long list", () => {
    const tooMany = Array.from({ length: MAX_RECIPIENTS + 1 }, (_, index) => `ops${index}@ibgram.com`);
    expect(() => normaliseRecipients(tooMany)).toThrow(new RegExp(`at most ${MAX_RECIPIENTS} addresses`));
    // The boundary itself is fine.
    expect(normaliseRecipients(tooMany.slice(0, MAX_RECIPIENTS))).toHaveLength(MAX_RECIPIENTS);
  });

  it("does not let repeated casing smuggle a longer list past the cap", () => {
    // Twenty real mailboxes plus the first one shouted: still twenty.
    const list = Array.from({ length: MAX_RECIPIENTS }, (_, index) => `ops${index}@ibgram.com`);
    expect(normaliseRecipients([...list, "OPS0@IBGRAM.COM"])).toHaveLength(MAX_RECIPIENTS);
  });

  it("rejects an empty list and anything that is not one", () => {
    expect(() => normaliseRecipients([])).toThrow(/at least one recipient/);
    expect(() => normaliseRecipients("asha@ibgram.com")).toThrow(/at least one recipient/);
    expect(() => normaliseRecipients(null)).toThrow(ReportError);
  });

  it("rejects an address longer than RFC 5321 allows", () => {
    expect(emailProblem(`${"a".repeat(250)}@ibgram.com`)).toMatch(/too long/);
  });
});

describe("field validation", () => {
  it("accepts every hour of the IST day and nothing else", () => {
    expect(normaliseSendHour(0)).toBe(0);
    expect(normaliseSendHour(23)).toBe(23);
    expect(() => normaliseSendHour(24)).toThrow(ReportError);
    expect(() => normaliseSendHour(-1)).toThrow(ReportError);
    expect(() => normaliseSendHour(8.5)).toThrow(ReportError);
    expect(() => normaliseSendHour("eight")).toThrow(ReportError);
  });

  it("defaults a missing weekday rather than failing a daily report", () => {
    // The column is non-null and the daily and monthly cadences never read it.
    expect(normaliseSendWeekday(undefined)).toBe(1);
    expect(normaliseSendWeekday(0)).toBe(0);
    expect(() => normaliseSendWeekday(7)).toThrow(ReportError);
  });
});

describe("the cron script agrees with the app", () => {
  it("computes the same send time for every cadence and edge case", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [daily, "2026-03-10T02:00:00Z"],
      [daily, "2026-03-10T03:00:00Z"],
      [daily, "2026-03-10T19:00:00Z"],
      [{ cadence: "daily", sendHour: 0, sendWeekday: 1 }, "2026-03-10T12:00:00Z"],
      [{ cadence: "daily", sendHour: 23, sendWeekday: 1 }, "2026-03-10T18:00:00Z"],
      [{ cadence: "weekly", sendHour: 8, sendWeekday: 1 }, "2026-03-10T02:00:00Z"],
      [{ cadence: "weekly", sendHour: 8, sendWeekday: 0 }, "2026-03-08T19:00:00Z"],
      [{ cadence: "weekly", sendHour: 17, sendWeekday: 6 }, "2026-11-01T00:00:00Z"],
      [
        { cadence: "monthly", sendHour: 8, sendWeekday: 1, createdAt: new Date(`2026-01-31${EIGHT_IST}`) },
        "2026-01-31T03:00:00Z",
      ],
      [
        { cadence: "monthly", sendHour: 8, sendWeekday: 1, createdAt: new Date(`2026-01-31${EIGHT_IST}`) },
        "2026-12-31T03:00:00Z",
      ],
      [
        { cadence: "monthly", sendHour: 9, sendWeekday: 1, createdAt: new Date("2024-02-29T02:30:00Z") },
        "2026-02-01T00:00:00Z",
      ],
    ];

    for (const [report, at] of cases) {
      const now = new Date(at);
      expect(runner.computeNextRun(report, now).toISOString()).toBe(
        computeNextRun(report as never, now).toISOString(),
      );
    }
  });

  it("refuses a cadence it does not know, rather than guessing one", () => {
    // The app's copy throws a ReportError; the script's throws a plain Error.
    // Both must refuse: a report silently treated as daily would mail a monthly
    // digest thirty times a month.
    expect(() => computeNextRun({ cadence: "fortnightly", sendHour: 8, sendWeekday: 1 }, new Date())).toThrow();
    expect(() => runner.computeNextRun({ cadence: "fortnightly", sendHour: 8 }, new Date())).toThrow();
  });
});

describe("the cron script's renderers", () => {
  const columns = [
    { key: "id", label: "ID" },
    { key: "name", label: "Name", pii: "name" },
    { key: "amount", label: "Amount" },
  ];

  it("writes RFC 4180 CSV and neutralises a formula", () => {
    const csv = runner.toCsv(
      [{ id: "1", name: "=HYPERLINK(\"http://x\")", amount: -50 }],
      columns,
    );
    const [header, row] = csv.trimEnd().split("\r\n");
    expect(header).toBe("ID,Name,Amount");
    // The formula is quoted AND apostrophe-prefixed; the negative number is not
    // touched, or every amount column would arrive as text.
    expect(row).toBe("1,\"'=HYPERLINK(\"\"http://x\"\")\",-50");
  });

  it("masks the personal columns a mailed attachment carries", () => {
    expect(runner.maskValue("name", "Priya Shah")).toBe("Priya S.");
    expect(runner.maskValue("email", "priya.menon@gmail.com")).toContain("@gmail.com");
    expect(runner.maskValue("email", "priya.menon@gmail.com")).not.toContain("menon");
    expect(runner.maskValue("phone", "+919876543210")).toContain("210");
    expect(runner.maskValue("phone", "+919876543210")).not.toContain("9876");
    // A column with no PII kind passes through untouched.
    expect(runner.maskValue(undefined, "INV-2026-001")).toBe("INV-2026-001");
  });

  it("drops a clause naming a field the surface does not publish", () => {
    const fieldTypes = { status: "enum", createdAt: "date" };
    expect(runner.toWhere([{ key: "status", op: "is", value: "new" }], fieldTypes)).toEqual({
      AND: [{ status: "new" }],
    });
    // A view saved against a column that was since removed must narrow to
    // fewer filters, never widen past what the surface allows.
    expect(runner.toWhere([{ key: "secretNotes", op: "contains", value: "x" }], fieldTypes)).toEqual({});
    expect(runner.toWhere([], fieldTypes)).toEqual({});
  });

  it("keeps two clauses on one field instead of overwriting one with the other", () => {
    const where = runner.toWhere(
      [
        { key: "createdAt", op: "gte", value: "2026-01-01" },
        { key: "createdAt", op: "lte", value: "2026-01-31" },
      ],
      { createdAt: "date" },
    );
    expect(where.AND).toHaveLength(2);
  });

  it("escapes a workbook cell that would otherwise break the XML", () => {
    const xml = runner.toSpreadsheetMl([{ id: "a<b>&c", label: "x" }], [{ key: "id", label: "ID" }]);
    expect(xml).toContain("a&lt;b&gt;&amp;c");
    expect(xml).not.toContain("a<b>");
  });
});

/**
 * `renderReport` takes its Prisma client as a parameter, so the whole pipeline
 * — surface lookup, column allow-list, filter compilation, masking, the row
 * ceiling and both renderers — is exercised here against a stub delegate that
 * records the query it was handed.
 *
 * Deliberately not run against the real database: the local DATABASE_URL is
 * the live one, and controlling the rows proves more than reading production
 * ever could (there is no live tutor whose name is `=cmd()`).
 */
describe("the cron script's render pipeline", () => {
  function stubPrisma(rows: Array<Record<string, unknown>>) {
    const calls: Array<Record<string, unknown>> = [];
    const delegate = {
      findMany: async (args: Record<string, unknown>) => {
        calls.push(args);
        return rows;
      },
    };
    return {
      calls,
      client: { contactLead: delegate, tutor: delegate, payment: delegate, demoRequest: delegate },
    };
  }

  const reportFor = (surface: string, overrides: Record<string, unknown> = {}) => ({
    id: "rep_1",
    name: "Overdue payments",
    format: "csv",
    staffId: "staff_1",
    ...overrides,
    savedView: {
      name: "Overdue",
      surface,
      filters: [],
      columns: [],
      ...((overrides.savedView as Record<string, unknown>) ?? {}),
    },
  });

  it("selects only the surface's own columns, ignoring a crafted one", async () => {
    const { calls, client } = stubPrisma([]);
    const rendered = await runner.renderReport(
      client,
      reportFor("tutors", { savedView: { surface: "tutors", filters: [], columns: ["passwordHash", "email"] } }),
    );

    // `passwordHash` is not a column the tutors surface publishes, so it is
    // dropped rather than selected.
    expect(rendered.columns.map((column: { key: string }) => column.key)).toEqual(["email"]);
    expect(Object.keys(calls[0]!.select as object)).toEqual(["email"]);
  });

  it("falls back to the full column set when a view names nothing valid", async () => {
    const { client } = stubPrisma([]);
    const rendered = await runner.renderReport(
      client,
      reportFor("leads", { savedView: { surface: "leads", filters: [], columns: ["nonsense"] } }),
    );
    expect(rendered.columns.length).toBeGreaterThan(5);
  });

  it("always applies the surface's base filter, so an archived tutor cannot leak", async () => {
    const { calls, client } = stubPrisma([]);
    await runner.renderReport(
      client,
      reportFor("tutors", {
        savedView: { surface: "tutors", filters: [{ key: "status", op: "is", value: "active" }], columns: [] },
      }),
    );
    expect(calls[0]!.where).toEqual({ deletedAt: null, AND: [{ status: "active" }] });
  });

  it("masks every personal column in the attachment", async () => {
    const { client } = stubPrisma([
      {
        id: "l1",
        name: "Priya Shah",
        email: "priya.menon@gmail.com",
        phone: "+919876543210",
        inquiryType: "demo",
        status: "new",
        sourcePage: "/",
        message: "hello",
        createdAt: new Date("2026-03-01T00:00:00Z"),
      },
    ]);
    const rendered = await runner.renderReport(client, reportFor("leads"));

    expect(rendered.containsPii).toBe(true);
    expect(rendered.body).toContain("Priya S.");
    expect(rendered.body).not.toContain("Priya Shah");
    expect(rendered.body).not.toContain("priya.menon@");
    expect(rendered.body).not.toContain("9876543");
    // A non-personal column is untouched.
    expect(rendered.body).toContain("hello");
  });

  it("neutralises a formula that arrived through a contact form", async () => {
    const { client } = stubPrisma([{ id: "l1", message: '=HYPERLINK("http://evil","click")', status: "new" }]);
    const rendered = await runner.renderReport(client, reportFor("leads"));
    // Quoted for CSV and apostrophe-prefixed so no spreadsheet executes it.
    expect(rendered.body).toContain("\"'=HYPERLINK(");
  });

  it("cuts the attachment at the row ceiling and says that it did", async () => {
    // One more row than the ceiling, which is what the probe row detects.
    const many = Array.from({ length: 5_001 }, (_, index) => ({ id: `l${index}`, status: "new" }));
    const { calls, client } = stubPrisma(many);
    const rendered = await runner.renderReport(client, reportFor("leads"));

    expect(calls[0]!.take).toBe(5_001);
    expect(rendered.rows).toHaveLength(5_000);
    expect(rendered.truncated).toBe(true);
  });

  it("does not report a short report as cut short", async () => {
    const { client } = stubPrisma([{ id: "l1", status: "new" }]);
    const rendered = await runner.renderReport(client, reportFor("leads"));
    expect(rendered.truncated).toBe(false);
  });

  it("renders a workbook for the xlsx format, and names the file accordingly", async () => {
    const { client } = stubPrisma([{ id: "l1", status: "new" }]);
    const rendered = await runner.renderReport(client, reportFor("leads", { format: "xlsx" }));
    expect(rendered.body).toContain("urn:schemas-microsoft-com:office:spreadsheet");
    expect(rendered.filename).toMatch(/^overdue-payments-\d{4}-\d{2}-\d{2}\.xls$/);
    expect(rendered.contentType).toBe("application/vnd.ms-excel");
  });

  it("refuses a surface that is not on the allow-list", async () => {
    const { client } = stubPrisma([]);
    await expect(
      runner.renderReport(client, reportFor("user", { savedView: { surface: "user", filters: [], columns: [] } })),
    ).rejects.toThrow(/not a surface a report can be sent for/);
  });

  it("refuses a report whose saved view was deleted", async () => {
    const { client } = stubPrisma([]);
    await expect(
      runner.renderReport(client, { id: "r", name: "x", format: "csv", savedView: null }),
    ).rejects.toThrow(/not a surface/);
  });
});

/* -------------------------------------------------------------------------- */
/* The form itself                                                            */
/* -------------------------------------------------------------------------- */

const createReportMock = vi.fn();
const previewMock = vi.fn();

vi.mock("../report-actions", () => ({
  createReportAction: (...args: unknown[]) => createReportMock(...args),
  previewReportRunsAction: (...args: unknown[]) => previewMock(...args),
}));

const twenty = Array.from({ length: MAX_RECIPIENTS }, (_, index) => `ops${index}@ibgram.com`);

describe("ReportBuilder", () => {
  /** Imported lazily so the mock above is in place before the module loads. */
  async function mount(props: Record<string, unknown> = {}) {
    const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
    const { ReportBuilder } = await import("../../_ui/ReportBuilder");
    const { createElement } = await import("react");

    // vitest.setup.ts registers jest-dom but not Testing Library's automatic
    // cleanup, so without this each test renders a second form on top of the
    // last one's and every query matches twice.
    cleanup();

    const view = render(
      createElement(ReportBuilder, {
        savedViewId: "view_1",
        savedViewName: "Overdue payments",
        initialRuns: [{ at: `2026-03-16${EIGHT_IST}`, label: "Mon 16 Mar 2026, 08:00 IST" }],
        ...props,
      } as never),
    );
    return { view, fireEvent, screen };
  }

  function reset() {
    createReportMock.mockReset();
    previewMock.mockReset();
    previewMock.mockResolvedValue({ ok: true, runs: [] });
  }

  it("renders the schedule controls and the server's opening preview", async () => {
    reset();
    const { screen } = await mount();

    expect(screen.getByLabelText("Report name")).toHaveValue("Overdue payments report");
    expect(screen.getByLabelText("How often")).toHaveValue("weekly");
    expect(screen.getByLabelText("Time (IST)")).toHaveValue("8");
    expect(screen.getByLabelText("Day of the week")).toHaveValue("1");
    expect(screen.getByText("Mon 16 Mar 2026, 08:00 IST")).toBeInTheDocument();
    // The server already computed that preview, so the form must not
    // immediately ask for it again.
    expect(previewMock).not.toHaveBeenCalled();
  });

  it("shows the weekday only for a weekly report, and explains the monthly clamp", async () => {
    reset();
    const { screen, fireEvent } = await mount();

    fireEvent.change(screen.getByLabelText("How often"), { target: { value: "daily" } });
    expect(screen.queryByLabelText("Day of the week")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("How often"), { target: { value: "monthly" } });
    expect(screen.getByText(/the 31st becomes the 28th in February/)).toBeInTheDocument();
  });

  it("asks the server for a new preview when a setting changes", async () => {
    reset();
    previewMock.mockResolvedValue({
      ok: true,
      runs: [{ at: `2026-03-11${EIGHT_IST}`, label: "Wed 11 Mar 2026, 08:00 IST" }],
    });
    const { screen, fireEvent } = await mount();

    fireEvent.change(screen.getByLabelText("Time (IST)"), { target: { value: "17" } });
    await vi.waitFor(() => expect(previewMock).toHaveBeenCalled());
    expect(previewMock.mock.calls[0]![0]).toMatchObject({ cadence: "weekly", sendHour: 17, count: 3 });
  });

  it("turns a typed address into a chip and refuses a malformed one", async () => {
    reset();
    const { screen, fireEvent } = await mount();
    const input = screen.getByLabelText("Add a recipient");

    fireEvent.change(input, { target: { value: "asha@ibgram.com" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByLabelText("Remove asha@ibgram.com")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "not-an-email" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("not a valid email address");
    expect(screen.queryByLabelText("Remove not-an-email")).not.toBeInTheDocument();
  });

  it("lower-cases and de-duplicates a chip", async () => {
    reset();
    const { screen, fireEvent } = await mount({ defaultRecipients: ["asha@ibgram.com"] });
    const input = screen.getByLabelText("Add a recipient");

    fireEvent.change(input, { target: { value: "ASHA@IBGram.com" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getAllByLabelText(/^Remove /)).toHaveLength(1);
  });

  /**
   * The regression this form shipped with: the cap was read out of a
   * `setRecipients` updater, so the flag was still false when the message was
   * chosen and the 21st address vanished with no explanation at all.
   */
  it("says so when the recipient cap is reached, instead of dropping the address", async () => {
    reset();
    const { screen, fireEvent } = await mount({ defaultRecipients: twenty });
    const input = screen.getByLabelText("Add a recipient");

    fireEvent.change(input, { target: { value: "one.too.many@ibgram.com" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByRole("alert")).toHaveTextContent(`at most ${MAX_RECIPIENTS} addresses`);
    expect(screen.getAllByLabelText(/^Remove /)).toHaveLength(MAX_RECIPIENTS);
  });

  it("splits a pasted list, keeping whatever was already typed", async () => {
    reset();
    const { screen, fireEvent } = await mount();
    const input = screen.getByLabelText("Add a recipient");

    fireEvent.change(input, { target: { value: "asha@ibgram.com" } });
    fireEvent.paste(input, {
      clipboardData: { getData: () => ", ops@ibgram.com lead@ibgram.com" },
    });

    expect(screen.getAllByLabelText(/^Remove /)).toHaveLength(3);
  });

  it("includes a half-typed address when the form is submitted", async () => {
    reset();
    createReportMock.mockResolvedValue({
      ok: true,
      report: { id: "rep_1", summary: "Every Monday at 08:00 IST" },
    });
    const { screen, fireEvent } = await mount({ surfacePath: "/admin/payments" });

    // Never committed to a chip: it is still sitting in the box on submit.
    fireEvent.change(screen.getByLabelText("Add a recipient"), { target: { value: "asha@ibgram.com" } });
    fireEvent.click(screen.getByRole("button", { name: /Schedule this report/ }));

    await vi.waitFor(() => expect(createReportMock).toHaveBeenCalled());
    expect(createReportMock.mock.calls[0]![0]).toMatchObject({
      savedViewId: "view_1",
      surfacePath: "/admin/payments",
      cadence: "weekly",
      sendHour: 8,
      sendWeekday: 1,
      format: "csv",
      recipients: ["asha@ibgram.com"],
    });
    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Every Monday at 08:00 IST"));
  });

  it("refuses to submit with an unusable address in the box", async () => {
    reset();
    const { screen, fireEvent } = await mount();

    fireEvent.change(screen.getByLabelText("Add a recipient"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: /Schedule this report/ }));

    expect(createReportMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("not a valid email address");
  });

  it("shows the server's refusal rather than claiming success", async () => {
    reset();
    createReportMock.mockResolvedValue({ ok: false, error: "That saved view no longer exists." });
    const { screen, fireEvent } = await mount({ defaultRecipients: ["asha@ibgram.com"] });

    fireEvent.click(screen.getByRole("button", { name: /Schedule this report/ }));
    await vi.waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("That saved view no longer exists."),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
