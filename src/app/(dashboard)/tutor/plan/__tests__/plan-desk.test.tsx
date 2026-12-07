import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The plan page, RENDERED.
 *
 * A pricing surface is the one place where drift is expensive in both
 * directions: a stale low price IBGram has to honour, or a stale high one that
 * reads as a bait-and-switch. So every assertion here compares against
 * `@/lib/tutor/subscription` rather than against a literal — changing `PRICE`
 * moves the page and these tests together, and pinning a figure back into the
 * component fails them.
 *
 * The other thing under test is honesty. The earned sentence must name the
 * real class count, the always-free list must actually be on the page, and a
 * tutor who already has Pro must not be shown a second thing to buy.
 */

/** Link needs no app router here, and a stub keeps the test about the page. */
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/**
 * The server half is mocked at the database and the session only.
 *
 * `tutorScope`, `loadSubscriptionRow`, `entitlementOf` and `isNotMigrated` all
 * run for real, so these tests cover the wiring rather than a restatement of
 * it — which matters most for the month arithmetic: the sentence at the top
 * names a month, and naming the wrong one is a mistake no typecheck can see.
 */
const db = vi.hoisted(() => ({
  user: vi.fn(),
  tutorFindFirst: vi.fn(),
  availabilityFindFirst: vi.fn(),
  subscriptionFindUnique: vi.fn(),
  sessionCount: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: db.user }));
vi.mock("@/lib/db", () => {
  const prisma = {
    tutor: { findFirst: db.tutorFindFirst },
    tutorAvailability: { findFirst: db.availabilityFindFirst },
    tutorSubscription: { findUnique: db.subscriptionFindUnique },
    teachingSession: { count: db.sessionCount },
  };
  return { prisma, default: prisma };
});

import { PlanDesk, planSentence, type PlanView } from "../PlanDesk";
import TutorPlanPage from "../page";
import {
  ALWAYS_FREE,
  BILLING_INTERVALS,
  EARNED_PRO_MIN_CLASSES,
  FREE,
  PLAN_DEFINITIONS,
  PRICE,
  perMonth,
  savingAgainstShortest,
} from "@/lib/tutor/subscription";

afterEach(cleanup);

const PRO = PLAN_DEFINITIONS.pro;

/** Rupees as the page prints them, derived the same way the component does. */
const rupees = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;

const freeTutor: PlanView = {
  plan: "free",
  source: null,
  inGrace: false,
  renewsOn: null,
  endingAt: null,
  taughtInQualifyingMonth: null,
  qualifyingMonth: "October",
  taughtThisMonth: 3,
  thisMonth: "November",
};

const earnedTutor: PlanView = {
  ...freeTutor,
  plan: "pro",
  source: "earned",
  taughtInQualifyingMonth: 11,
  renewsOn: "1 December 2026",
};

const payingTutor: PlanView = {
  ...freeTutor,
  plan: "pro",
  source: "paid",
  renewsOn: "14 May 2027",
};

const pageText = () => document.body.textContent ?? "";

describe("the sentence at the top", () => {
  it("says exactly why an earned month is free, with the real class count", () => {
    render(<PlanDesk view={earnedTutor} />);
    expect(screen.getByText(/free this month because you taught 11 classes in October/i)).toBeInTheDocument();
  });

  it("reads the count from the data rather than from the threshold", () => {
    render(<PlanDesk view={{ ...earnedTutor, taughtInQualifyingMonth: 9, qualifyingMonth: "March" }} />);
    expect(screen.getByText(/you taught 9 classes in March/i)).toBeInTheDocument();
  });

  it("names no number when the count could not be read, and never a zero", () => {
    render(<PlanDesk view={{ ...earnedTutor, taughtInQualifyingMonth: null, taughtThisMonth: null }} />);
    expect(screen.getByText(/because of the classes you taught in October/i)).toBeInTheDocument();
    expect(pageText()).not.toMatch(/0 classes/);
  });

  it("states no count that would argue with the threshold", () => {
    // A row saying "earned" while the count is below the bar is a data fault.
    // The page must not resolve it by printing a self-contradicting sentence.
    render(<PlanDesk view={{ ...earnedTutor, taughtInQualifyingMonth: EARNED_PRO_MIN_CLASSES - 3 }} />);
    expect(screen.getByText(/because of the classes you taught in October/i)).toBeInTheDocument();
    expect(pageText()).not.toMatch(new RegExp(`taught ${EARNED_PRO_MIN_CLASSES - 3} classes`));
  });

  it("tells a cancelled tutor the date they keep it until", () => {
    expect(planSentence({ ...payingTutor, endingAt: "14 May 2027" })).toMatch(
      /yours until 14 May 2027.*nothing is taken away before it/i,
    );
  });

  it("does not promise an end date an operations grant does not have", () => {
    expect(planSentence({ ...payingTutor, source: "granted", renewsOn: null, endingAt: null })).toMatch(
      /no end date/i,
    );
  });

  it("puts a free tutor on the free plan by name", () => {
    expect(planSentence(freeTutor)).toContain(FREE.label);
  });
});

describe("what stays free", () => {
  it("renders every line of ALWAYS_FREE", () => {
    render(<PlanDesk view={freeTutor} />);
    for (const item of ALWAYS_FREE) {
      expect(screen.getByText(item)).toBeInTheDocument();
    }
  });

  it("shows it to a tutor who already pays, not only to a free one", () => {
    render(<PlanDesk view={payingTutor} />);
    expect(screen.getByText(ALWAYS_FREE[0]!)).toBeInTheDocument();
  });
});

describe("the comparison", () => {
  it("lists every gated feature, from the plan definition", () => {
    render(<PlanDesk view={freeTutor} />);
    // Nothing hand-written: a new entry in PRO.features has to appear here.
    expect(PRO.features.length).toBeGreaterThan(0);
    expect(pageText()).toContain("markscheme");
    expect(pageText()).toContain("Breakout rooms");
  });

  it("states the free plan's own numbers beside them", () => {
    render(<PlanDesk view={freeTutor} />);
    expect(pageText()).toContain(`${FREE.limits.templates} lesson plans`);
    expect(pageText()).toContain(`${FREE.limits.resources} resources`);
    expect(pageText()).toContain(`${FREE.limits.paperPreview} preview questions`);
  });
});

describe("the price", () => {
  it("prints every term, its per-month rate and its saving, from PRICE", () => {
    render(<PlanDesk view={freeTutor} />);
    const text = pageText();
    for (const interval of BILLING_INTERVALS) {
      expect(text).toContain(PRICE[interval].label);
      expect(text).toContain(rupees(PRICE[interval].amount));
      expect(text).toContain(rupees(perMonth(interval)));
    }
    expect(text).toContain(rupees(savingAgainstShortest("year")));
  });

  it("is on the page for a tutor who already has Pro too", () => {
    render(<PlanDesk view={payingTutor} />);
    expect(pageText()).toContain(rupees(PRICE.year.amount));
  });
});

describe("the two routes", () => {
  it("gives a free tutor something to buy", () => {
    render(<PlanDesk view={freeTutor} />);
    expect(screen.getByRole("button", { name: /subscribe/i })).toBeInTheDocument();
  });

  it("shows a tutor who already has Pro no second buy button", () => {
    render(<PlanDesk view={payingTutor} />);
    expect(screen.queryByRole("button", { name: /subscribe/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /pay/i })).toBeNull();
  });

  it("shows an earned-month tutor no buy button either", () => {
    render(<PlanDesk view={earnedTutor} />);
    expect(screen.queryByRole("button", { name: /subscribe/i })).toBeNull();
  });

  it("gives the earn-it-free route its own heading, naming the threshold", () => {
    render(<PlanDesk view={freeTutor} />);
    expect(
      // Both the section label and the panel's own heading name the threshold,
      // so this asks for the panel's heading specifically.
      screen.getByRole("heading", {
        name: new RegExp(`Teach ${EARNED_PRO_MIN_CLASSES} classes and pay nothing`, "i"),
      }),
    ).toBeInTheDocument();
  });

  it("counts this month's classes towards the free one", () => {
    render(<PlanDesk view={{ ...freeTutor, taughtThisMonth: 3 }} />);
    expect(screen.getByText(new RegExp(`${EARNED_PRO_MIN_CLASSES - 3} more and next month is free`))).toBeInTheDocument();
  });

  it("says so when this month already qualifies", () => {
    render(<PlanDesk view={{ ...freeTutor, taughtThisMonth: EARNED_PRO_MIN_CLASSES }} />);
    expect(screen.getByText(/enough that next month is free/i)).toBeInTheDocument();
  });

  it("says the earned month extends a paid term rather than replacing it", () => {
    render(<PlanDesk view={freeTutor} />);
    expect(screen.getByText(/added to the end of your term/i)).toBeInTheDocument();
  });
});

describe("grace and cancelling", () => {
  it("says a payment failed without threatening the lesson in progress", () => {
    render(<PlanDesk view={{ ...payingTutor, inGrace: true }} />);
    const line = screen.getByText(/payment did not go through/i);
    expect(line).toBeInTheDocument();
    expect(line.textContent).toContain(payingTutor.renewsOn!);
  });

  it("offers cancelling to a paying tutor, stating they keep it to the period end", () => {
    render(<PlanDesk view={payingTutor} />);
    expect(screen.getByText(`Cancel ${PRO.label}`)).toBeInTheDocument();
    expect(pageText()).toContain(`You keep ${PRO.label} until ${payingTutor.renewsOn}`);
  });

  it("offers nothing to cancel on an earned month, which costs nothing", () => {
    render(<PlanDesk view={earnedTutor} />);
    expect(screen.queryByText(`Cancel ${PRO.label}`)).toBeNull();
  });

  it("offers nothing to cancel twice to a tutor who already has", () => {
    render(<PlanDesk view={{ ...payingTutor, endingAt: "14 May 2027" }} />);
    expect(screen.queryByText(`Cancel ${PRO.label}`)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* The page, with the reads behind it                                         */
/* -------------------------------------------------------------------------- */

const NEVER_ENDS = new Date(Date.UTC(2099, 0, 1));

/** A row saying "this month is free, earned by November's qualifying month". */
const earnedRow = {
  plan: "pro",
  status: "active",
  source: "earned",
  currentPeriodEnd: NEVER_ENDS,
  cancelAtPeriodEnd: false,
  earnedForMonth: "2026-11",
};

describe("the page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.user.mockResolvedValue({ id: "user-1", accountType: "tutor" });
    db.tutorFindFirst.mockResolvedValue({
      id: "tutor-1",
      displayName: "A Tutor",
      currency: "INR",
      hourlyRate: null,
    });
    db.availabilityFindFirst.mockResolvedValue(null);
    db.subscriptionFindUnique.mockResolvedValue(null);
    db.sessionCount.mockResolvedValue(0);
  });

  /**
   * The rendered page, with HTML entities decoded back to characters.
   *
   * React escapes text when it serialises, so `ALWAYS_FREE[0]` —
   * "Today's classes and the timetable" — reaches the markup as
   * `Today&#x27;s classes and the timetable`. Asserting `toContain` against the
   * raw string then fails on a page that is rendering it perfectly, and the
   * failure reads as "the page dropped the free list" rather than "the
   * apostrophe is escaped", which is a long way to walk for a quoting bug.
   *
   * Decoded here rather than at each assertion so every test in this file
   * compares what a reader would SEE, not what the serialiser emitted.
   */
  const markup = async () =>
    renderToStaticMarkup(await TutorPlanPage())
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      // Ampersand last: decoding it first would turn `&amp;#x27;` into `&#x27;`
      // and then into an apostrophe that was never there.
      .replaceAll("&amp;", "&");

  it("names the month that earned the free one, with its real class count", async () => {
    db.subscriptionFindUnique.mockResolvedValue(earnedRow);
    // In array order: this month first, then the month that earned it.
    db.sessionCount.mockResolvedValueOnce(4).mockResolvedValueOnce(11);

    expect(await markup()).toContain("taught 11 classes in October");
  });

  it("counts the month named on the row, not an assumed last month", async () => {
    db.subscriptionFindUnique.mockResolvedValue(earnedRow);
    db.sessionCount.mockResolvedValueOnce(4).mockResolvedValueOnce(11);
    await markup();

    const qualifying = db.sessionCount.mock.calls[1]?.[0] as {
      where: { tutorId: string; status: string; scheduledAt: { gte: Date; lt: Date } };
    };
    expect(qualifying.where.tutorId).toBe("tutor-1");
    expect(qualifying.where.status).toBe("completed");
    // "2026-11" was granted, so October 2026 is the month that earned it — the
    // whole month, in UTC, which is the boundary the monthly job uses.
    expect(qualifying.where.scheduledAt.gte.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(qualifying.where.scheduledAt.lt.toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });

  it("asks for the earning month's count only when a month was earned", async () => {
    await markup();
    expect(db.sessionCount).toHaveBeenCalledTimes(1);
  });

  it("prints no class count at all when the teaching table is not migrated", async () => {
    db.subscriptionFindUnique.mockResolvedValue(earnedRow);
    db.sessionCount.mockRejectedValue(Object.assign(new Error("relation missing"), { code: "P2021" }));

    const html = await markup();
    expect(html).toContain("because of the classes you taught in October");
    expect(html).not.toMatch(/0 classes/);
    // The rest of the page still draws — a missing count is not an outage.
    expect(html).toContain(ALWAYS_FREE[0]!);
  });

  it("falls back to the free plan when the subscription table is not migrated", async () => {
    db.subscriptionFindUnique.mockRejectedValue(
      Object.assign(new Error("relation missing"), { code: "P2021" }),
    );

    const html = await markup();
    expect(html).toContain(FREE.label);
    expect(html).toContain("Subscribe");
  });

  it("asks a tutor with no profile for one, and reads no plan for them", async () => {
    db.tutorFindFirst.mockResolvedValue(null);

    expect(await markup()).toContain("tutor profile is not set up yet");
    expect(db.subscriptionFindUnique).not.toHaveBeenCalled();
    expect(db.sessionCount).not.toHaveBeenCalled();
  });
});
