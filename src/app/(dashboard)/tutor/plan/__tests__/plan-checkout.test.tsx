import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The three controls on the plan page, PRESSED.
 *
 * `plan-desk.test.tsx` beside this asks what the page says. This asks the
 * different question — does pressing it reach the server action, with the
 * right argument, and does what comes back decide what the tutor is told.
 * All three actions sat in `_lib/subscription-actions.ts` with no caller in
 * `src/` for a release while the page explained that they did not exist, so
 * the thing worth pinning is the wiring itself.
 *
 * Two properties are load-bearing enough to be tested on their own:
 *
 *   - **Nothing about the money is computed here.** Only the interval is sent.
 *     Everything on the Razorpay sheet is read straight off the action's
 *     answer, because an amount this browser could influence is an amount a
 *     tutor could edit.
 *   - **A closed sheet is not a grant.** The term is written by the webhook
 *     after it re-reads the order, so the success state must not claim Pro.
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
 * The actions are mocked, like `attendance-board.test.tsx` mocks `t3-actions`.
 * They reach Prisma and the Razorpay REST client; what is under test is the
 * call this page makes and the answer it renders, not the write behind it.
 */
const actions = vi.hoisted(() => ({
  startCheckoutAction: vi.fn(),
  cancelSubscriptionAction: vi.fn(),
  resumeSubscriptionAction: vi.fn(),
}));

vi.mock("../../_lib/subscription-actions", () => actions);

import { PlanDesk, type PlanView } from "../PlanDesk";
import { PLAN_DEFINITIONS, PRICE, RECOMMENDED } from "@/lib/tutor/subscription";

const PRO = PLAN_DEFINITIONS.pro;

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

const payingTutor: PlanView = {
  ...freeTutor,
  plan: "pro",
  source: "paid",
  renewsOn: "14 May 2027",
};

/** The same tutor, after they have cancelled: still Pro, with an end date. */
const cancelledTutor: PlanView = { ...payingTutor, endingAt: "14 May 2027" };

/** What `startCheckoutAction` answers on the happy path, for the 1-year term. */
const order = {
  ok: true as const,
  orderId: "order_PZq1x2y3z4",
  keyId: "rzp_test_key",
  amount: PRICE[RECOMMENDED].amount * 100,
  currency: "INR",
  interval: RECOMMENDED,
  label: PRICE[RECOMMENDED].label,
  tutorName: "A Tutor",
};

/** Every option the page handed Razorpay, plus the handlers it attached. */
type Opened = {
  options: Record<string, unknown>;
  open: ReturnType<typeof vi.fn>;
  handlers: Record<string, () => void>;
};

let opened: Opened[] = [];

/**
 * Stubbing `window.Razorpay` is also what keeps the test off the network:
 * `loadCheckout()` returns the one already on `window` and never appends the
 * real `checkout.js` tag.
 */
function stubRazorpay() {
  (window as unknown as { Razorpay?: unknown }).Razorpay = function Razorpay(
    this: unknown,
    options: Record<string, unknown>,
  ) {
    const sheet: Opened = { options, open: vi.fn(), handlers: {} };
    opened.push(sheet);
    return {
      open: sheet.open,
      on: (event: string, handler: () => void) => {
        sheet.handlers[event] = handler;
      },
    };
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  opened = [];
  actions.startCheckoutAction.mockResolvedValue(order);
  actions.cancelSubscriptionAction.mockResolvedValue({ ok: true, message: "Teacher Pro will not renew." });
  actions.resumeSubscriptionAction.mockResolvedValue({ ok: true, message: "Teacher Pro will renew as normal." });
  stubRazorpay();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { Razorpay?: unknown }).Razorpay;
});

const subscribeButton = () => screen.getByRole("button", { name: /subscribe/i });

describe("subscribing", () => {
  it("sends the interval the radios have selected, and nothing else", async () => {
    render(<PlanDesk view={freeTutor} />);
    fireEvent.click(subscribeButton());

    await waitFor(() => expect(actions.startCheckoutAction).toHaveBeenCalledTimes(1));
    // One argument, and it is an interval key. A price or an amount reaching
    // the server from here would be a price the tutor could edit.
    expect(actions.startCheckoutAction.mock.calls[0]).toEqual([PRICE[RECOMMENDED].interval]);
  });

  it("follows the term the tutor picks rather than the default", async () => {
    render(<PlanDesk view={freeTutor} />);
    // The radio is labelled by the term's own label, e.g. "3 years".
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(PRICE.triennial.label) }));
    fireEvent.click(subscribeButton());

    await waitFor(() => expect(actions.startCheckoutAction).toHaveBeenCalledWith("triennial"));
  });

  it("hands Razorpay exactly what the server answered", async () => {
    render(<PlanDesk view={freeTutor} />);
    fireEvent.click(subscribeButton());

    await waitFor(() => expect(opened).toHaveLength(1));
    const sheet = opened[0]!;
    expect(sheet.options.key).toBe(order.keyId);
    expect(sheet.options.order_id).toBe(order.orderId);
    // Minor units, straight off the answer. If this ever equals the rupee
    // figure, something on the page has started doing money arithmetic.
    expect(sheet.options.amount).toBe(order.amount);
    expect(sheet.options.currency).toBe(order.currency);
    expect(sheet.open).toHaveBeenCalledOnce();
  });

  it("shows the action's own refusal and never opens a sheet", async () => {
    actions.startCheckoutAction.mockResolvedValue({ ok: false, error: "Payments are not configured yet." });
    render(<PlanDesk view={freeTutor} />);
    fireEvent.click(subscribeButton());

    // The gateway's wording, not a generic one: "not configured" and "card
    // declined" need different things done about them.
    expect(await screen.findByRole("alert")).toHaveTextContent("Payments are not configured yet.");
    expect(opened).toHaveLength(0);
  });

  it("says nothing was charged when the action itself cannot be reached", async () => {
    actions.startCheckoutAction.mockRejectedValue(new Error("digest 1a2b3c"));
    render(<PlanDesk view={freeTutor} />);
    fireEvent.click(subscribeButton());

    // A thrown action arrives as an opaque digest. The tutor needs to know
    // their card is untouched, which is the only thing we can honestly say.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/nothing has been charged/i);
    expect(alert).not.toHaveTextContent("digest");
  });

  it("reports a declined payment without claiming the plan changed", async () => {
    render(<PlanDesk view={freeTutor} />);
    fireEvent.click(subscribeButton());
    await waitFor(() => expect(opened).toHaveLength(1));

    act(() => opened[0]!.handlers["payment.failed"]!());

    expect(await screen.findByRole("alert")).toHaveTextContent(/nothing has been charged/i);
  });

  it("confirms the payment without claiming Teacher Pro is on", async () => {
    render(<PlanDesk view={freeTutor} />);
    fireEvent.click(subscribeButton());
    await waitFor(() => expect(opened).toHaveLength(1));

    act(() => (opened[0]!.options.handler as () => void)());

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(/payment received/i);
    // The webhook grants the term, so the page may only say the payment
    // landed. "You are on Teacher Pro" here would be true for a captured
    // payment and a lie for one that fails afterwards.
    expect(status).toHaveTextContent(new RegExp(`${PRO.label} switches on`, "i"));
    expect(status.textContent).not.toMatch(/you are on/i);
  });
});

describe("cancelling", () => {
  it("submits the typed reason to the action", async () => {
    render(<PlanDesk view={payingTutor} />);
    fireEvent.change(screen.getByRole("textbox", { name: /why are you stopping/i }), {
      target: { value: "Exams are over." },
    });
    fireEvent.click(screen.getByRole("button", { name: /stop it renewing/i }));

    await waitFor(() => expect(actions.cancelSubscriptionAction).toHaveBeenCalledWith("Exams are over."));
  });

  it("sends a blank reason rather than refusing to cancel without one", async () => {
    render(<PlanDesk view={payingTutor} />);
    fireEvent.click(screen.getByRole("button", { name: /stop it renewing/i }));

    // The reason is optional in `reasonSchema`. A cancellation that cannot be
    // completed without an explanation is a cancellation held hostage.
    await waitFor(() => expect(actions.cancelSubscriptionAction).toHaveBeenCalledWith(""));
  });

  it("repeats the action's confirmation back to the tutor", async () => {
    render(<PlanDesk view={payingTutor} />);
    fireEvent.click(screen.getByRole("button", { name: /stop it renewing/i }));

    expect(await screen.findByRole("status")).toHaveTextContent("Teacher Pro will not renew.");
  });

  it("shows the action's refusal when there was nothing to stop", async () => {
    actions.cancelSubscriptionAction.mockResolvedValue({
      ok: false,
      error: "There is no renewing Teacher Pro term on this account to stop.",
    });
    render(<PlanDesk view={payingTutor} />);
    fireEvent.click(screen.getByRole("button", { name: /stop it renewing/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/no renewing Teacher Pro term/i);
  });

  it("offers neither control on an earned month, which is not a subscription", () => {
    render(<PlanDesk view={{ ...payingTutor, source: "earned" }} />);
    expect(screen.queryByRole("button", { name: /stop it renewing/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /resume/i })).toBeNull();
  });

  it("cancels on the page, with no message-us link inside the form", () => {
    render(<PlanDesk view={payingTutor} />);
    // Messaging IBGram was the only way to cancel before the action was
    // wired. A link to it left inside the cancel form reads as a step to take
    // before the button, and Help & support is already in the shell's own
    // navigation for anybody who wants a person.
    expect(screen.getByRole("button", { name: /stop it renewing/i })).toBeInTheDocument();
    expect(document.querySelector('a[href="/contact-us"]')).toBeNull();
  });
});

describe("resuming", () => {
  it("offers resume to a tutor whose term is running out, not cancel", () => {
    render(<PlanDesk view={cancelledTutor} />);
    expect(screen.getByRole("button", { name: new RegExp(`Resume ${PRO.label}`, "i") })).toBeInTheDocument();
    // `cancelSubscriptionAction` matches `cancelAtPeriodEnd: false`, so a
    // second cancel could only ever fail. It is not offered.
    expect(screen.queryByRole("button", { name: /stop it renewing/i })).toBeNull();
  });

  it("offers resume to nobody whose term is still renewing", () => {
    render(<PlanDesk view={payingTutor} />);
    expect(screen.queryByRole("button", { name: /resume/i })).toBeNull();
  });

  it("promises nothing past the end date, because nothing renews by itself", () => {
    render(<PlanDesk view={cancelledTutor} />);
    // A term is a one-time order with no card on file, so un-cancelling
    // starts no next term when this one ends. Copy that said "the next one
    // only starts after that" told a tutor their Pro would carry on, and it
    // would have lapsed on the very date it named.
    const offer = screen.getByText(/changed your mind/i);
    expect(offer).toHaveTextContent(`runs to ${cancelledTutor.endingAt} either way`);
    expect(offer.textContent).not.toMatch(/renew|next one/i);
  });

  it("calls the action and repeats its confirmation", async () => {
    render(<PlanDesk view={cancelledTutor} />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`Resume ${PRO.label}`, "i") }));

    await waitFor(() => expect(actions.resumeSubscriptionAction).toHaveBeenCalledOnce());
    expect(await screen.findByRole("status")).toHaveTextContent("Teacher Pro will renew as normal.");
  });

  it("shows the action's refusal when the term has already lapsed", async () => {
    actions.resumeSubscriptionAction.mockResolvedValue({
      ok: false,
      error: "There is no cancelled term left to resume — start a new one instead.",
    });
    render(<PlanDesk view={cancelledTutor} />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`Resume ${PRO.label}`, "i") }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/start a new one instead/i);
  });
});
