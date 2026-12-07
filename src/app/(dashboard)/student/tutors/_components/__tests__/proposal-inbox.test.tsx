import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { TutorPitch } from "@/lib/student/proposals";

/**
 * The inbox, RENDERED.
 *
 * `proposals.test.ts` proves which answers are legal and `answer-proposal.test.ts`
 * proves what each one writes. Neither asks whether the family can actually
 * reach them: a rule that is right behind a button nobody renders is still a
 * proposal nobody can answer. So these check the controls themselves:
 *
 *   1. **One Book button per offered time still ahead.** The tutor already said
 *      when they are free; the button names the time, and the time pressed is
 *      the time sent.
 *   2. **Every refusal is a sentence on the card.** A Book button that silently
 *      disappears teaches a family nothing; "This request is closed" does.
 *   3. **A decline is a choice from the fixed list.** No free-text box, because
 *      a reason nobody can count is not a reason.
 *   4. **A refused answer leaves the panel open**, with what the family chose
 *      still on screen, so they can read why and send it again.
 *
 * The action is mocked — it reaches Prisma — and so is the viewer's clock: the
 * zone resolves after mount and is the timezone module's business, tested
 * there. Here a time renders as its ISO string, so it can be named exactly.
 */
const h = vi.hoisted(() => ({ answer: vi.fn() }));

vi.mock("../../actions", () => ({ answerTutorProposal: h.answer }));
vi.mock("../viewer-clock", () => ({
  WhenLocal: ({ at }: { at: string }) => <time dateTime={at}>{at}</time>,
}));

const { ProposalInbox } = await import("../proposal-inbox");

const NOW = Date.parse("2026-11-30T10:00:00Z");
const SOON = new Date("2026-12-02T11:00:00Z");
const ALSO_SOON = new Date("2026-12-03T16:30:00Z");
const PAST = new Date("2026-11-20T11:00:00Z");

function pitch(over: Partial<TutorPitch> = {}): TutorPitch {
  return {
    id: "p-1",
    requestId: "r-1",
    tutorId: "t-1",
    tutorName: "Priya Menon",
    state: "viewed",
    expiresAt: null,
    slots: [SOON, ALSO_SOON],
    pitch: "I would start with the IA criteria, since that is where most of the marks are.",
    rate: "1200.00",
    currency: "INR",
    sentAt: PAST,
    viewedAt: PAST,
    repliedAt: null,
    declineReason: null,
    ...over,
    request: {
      id: "r-1",
      state: "open",
      outcome: null,
      openToOthers: true,
      subject: "Maths AA HL",
      curriculum: "IB",
      city: "Gurugram",
      language: null,
      budget: null,
      ...over.request,
    },
  };
}

const bookButtons = () => screen.queryAllByRole("button", { name: /^Book/ });

beforeEach(() => {
  vi.clearAllMocks();
  h.answer.mockResolvedValue({ ok: true, message: "Booked with Priya Menon. They have your details now and will confirm the time." });
});

describe("ProposalInbox — booking", () => {
  it("offers one Book button per offered time that is still ahead", () => {
    // Point 1. The past slot gets no button: booking it would send the family
    // to a lesson that has already not happened.
    render(<ProposalInbox proposals={[pitch({ slots: [SOON, PAST, ALSO_SOON] })]} now={NOW} />);

    expect(bookButtons().map((button) => button.textContent)).toEqual([
      `Book ${SOON.toISOString()}`,
      `Book ${ALSO_SOON.toISOString()}`,
    ]);
  });

  it("sends the time that was pressed, and says what happened", async () => {
    render(<ProposalInbox proposals={[pitch()]} now={NOW} />);

    fireEvent.click(screen.getByRole("button", { name: `Book ${ALSO_SOON.toISOString()}` }));

    expect(h.answer).toHaveBeenCalledWith({ proposalId: "p-1", answer: "book", slot: ALSO_SOON.toISOString() });
    expect(await screen.findByRole("status")).toHaveTextContent("Booked with Priya Menon");
  });

  it("says in words why there is nothing to book when every time has passed", () => {
    // Point 2. Nothing sweeps stale proposals, so this is the normal case.
    render(<ProposalInbox proposals={[pitch({ slots: [PAST] })]} now={NOW} />);

    expect(bookButtons()).toHaveLength(0);
    expect(
      screen.getByText("None of the times Priya Menon offered are still ahead. Reply to ask for new ones."),
    ).toBeInTheDocument();
  });

  it("takes Book away on a closed request, says so, and still lets the family reply", () => {
    // The request closed under a live pitch. Replying is still how the family
    // tells the tutor; booking is the one thing that no longer makes sense.
    const { container } = render(
      <ProposalInbox proposals={[pitch({ request: { id: "r-1", state: "closed", openToOthers: false } })]} now={NOW} />,
    );

    expect(bookButtons()).toHaveLength(0);
    expect(screen.getByText("This request is closed.")).toBeInTheDocument();
    expect([...container.querySelectorAll("summary")].map((node) => node.textContent)).toEqual(["Reply", "Decline"]);
  });
});

describe("ProposalInbox — declining", () => {
  it("offers the fixed reasons as a choice, with no free-text box", () => {
    // Point 3.
    const { container } = render(<ProposalInbox proposals={[pitch()]} now={NOW} />);

    const decline = [...container.querySelectorAll("details")].find(
      (node) => node.querySelector("summary")?.textContent === "Decline",
    ) as HTMLElement;
    const radios = within(decline).getAllByRole("radio", { hidden: true });

    expect(radios.length).toBeGreaterThanOrEqual(6);
    expect(radios.every((radio) => radio.getAttribute("name") === "reason" && radio.hasAttribute("required"))).toBe(
      true,
    );
    expect(decline.querySelector("textarea, input[type=text]")).toBeNull();
  });

  it("keeps the panel open, with the reason still chosen, when the decline is refused", async () => {
    // Point 4.
    h.answer.mockResolvedValue({ ok: false, message: "This proposal is booked." });
    const { container } = render(<ProposalInbox proposals={[pitch()]} now={NOW} />);

    const decline = [...container.querySelectorAll("details")].find(
      (node) => node.querySelector("summary")?.textContent === "Decline",
    ) as HTMLDetailsElement;
    decline.open = true;
    const reason = within(decline).getAllByRole("radio")[0] as HTMLInputElement;
    fireEvent.click(reason);
    fireEvent.submit(decline.querySelector("form") as HTMLFormElement);

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("This proposal is booked."));
    expect(h.answer).toHaveBeenCalledWith({ proposalId: "p-1", answer: "decline", reasonCode: reason.value });
    expect(decline.open).toBe(true);
    expect(reason.checked).toBe(true);
  });

  it("quotes the family's own reason back on a declined proposal", () => {
    render(
      <ProposalInbox
        proposals={[pitch({ state: "declined", declineReason: "The rate is more than we can pay" })]}
        now={NOW}
      />,
    );

    expect(screen.getByText("You declined this: the rate is more than we can pay.")).toBeInTheDocument();
  });
});

describe("ProposalInbox — a finished proposal", () => {
  it("offers nothing to answer on a booked proposal, and says booked in words", () => {
    // Status is never colour alone: the word beside the dot is the state.
    const { container } = render(<ProposalInbox proposals={[pitch({ state: "booked" })]} now={NOW} />);

    expect(screen.getByText("Booked")).toBeInTheDocument();
    expect(bookButtons()).toHaveLength(0);
    expect(container.querySelector("details")).toBeNull();
  });
});
