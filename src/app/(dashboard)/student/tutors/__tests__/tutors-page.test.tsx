import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

import type { FilterableTutor } from "@/lib/student/tutor-filters";
import type { MyTutor, StudentTutors } from "@/lib/student/tutors-loader";

/**
 * The Tutors page, RENDERED (designstudent.md §5.1 and §7).
 *
 * What these hold in place:
 *
 *   1. **"Ask for a tutor" is the header's action.** It left the rail, so this
 *      is where a family finds the request form.
 *   2. **Every search lands on the results.** A search used to reload at the
 *      top of the page, three sections above what it found.
 *   3. **A directory card is two actions, a profile link and a labelled heart.**
 *   4. **The other facets sit in a sheet inside the same form**, so closing the
 *      sheet loses nothing and either "Show tutors" sends them.
 *
 * The loaders and the server actions are mocked; the filtering, the shortlist
 * and the URL helpers run for real.
 */
const h = vi.hoisted(() => ({ tutors: vi.fn(), attainment: vi.fn(), inbox: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/student/tutors/",
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
vi.mock("@/lib/auth/server", () => ({
  getServerUser: async () => ({ id: "u-s-1", email: "aarav@example.com", accountType: "student" }),
}));
vi.mock("@/lib/student/tutors-loader", () => ({ loadStudentTutors: h.tutors }));
vi.mock("@/lib/student/home-loader", () => ({ loadAttainment: h.attainment }));
vi.mock("@/lib/student/proposal-inbox", () => ({ loadProposalInbox: h.inbox, liveProposals: () => [] }));
vi.mock("@/lib/search/log", () => ({ logSearch: vi.fn(async () => undefined) }));
vi.mock("../actions", () => ({
  bookDemo: vi.fn(),
  answerTutorProposal: vi.fn(),
  respondToProposal: vi.fn(),
  requestATutorChange: vi.fn(),
}));

const Page = (await import("../page")).default;

const NOW = Date.parse("2026-12-11T10:00:00Z");

function tutor(over: Partial<FilterableTutor> = {}): FilterableTutor {
  return {
    tutorId: "t-1",
    slug: "priya-menon",
    displayName: "Priya Menon",
    photoUrl: null,
    curricula: ["IB"],
    subjectSlugs: ["maths-aa-hl"],
    grades: [],
    modes: ["online"],
    citySlugs: [],
    areaSlugs: [],
    languages: ["English"],
    hourlyRate: "1200.00",
    currency: "INR",
    availability: [],
    rating: null,
    reviewCount: 0,
    experienceYears: 6,
    verified: true,
    headline: "IB maths, from the IA up",
    education: null,
    successRate: null,
    responseTime: null,
    availabilityText: null,
    ...over,
  };
}

const MINE: MyTutor = {
  tutorId: "t-1",
  slug: "priya-menon",
  displayName: "Priya Menon",
  photoUrl: null,
  subject: "Maths AA HL",
  nextClassAt: null,
  lastClassAt: null,
  classesDone: 4,
  conversationId: "c-1",
  lastMessageAt: null,
  lastMessage: null,
};

function data(): StudentTutors {
  return {
    now: NOW,
    migrated: true,
    classesMigrated: true,
    messagesMigrated: true,
    proposalsMigrated: true,
    directory: [
      tutor(),
      tutor({ tutorId: "t-2", slug: "arjun-rao", displayName: "Arjun Rao", subjectSlugs: ["physics-hl"], hourlyRate: null }),
    ],
    mine: [MINE],
    proposals: [],
    labels: { subjects: { "maths-aa-hl": "Maths AA HL", "physics-hl": "Physics HL" }, cities: {}, areas: {} },
    capped: false,
  };
}

async function open(params: Record<string, string> = {}) {
  const page = await Page({ searchParams: Promise.resolve(params) });
  let view!: ReturnType<typeof render>;
  // Inside act, so the viewer's zone resolving after mount lands before the assertions.
  await act(async () => {
    view = render(page);
  });
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.tutors.mockResolvedValue(data());
  h.attainment.mockResolvedValue([
    { subject: "Maths AA HL", band: 5, topicsCovered: 14, topicsTotal: 19, notes: 3 },
  ]);
  h.inbox.mockResolvedValue({ state: "ready", proposals: [] });
});

describe("the Tutors page", () => {
  it("puts Ask for a tutor in the header, as its one action", async () => {
    const { container } = await open();
    const header = container.querySelector("header") as HTMLElement;

    expect(within(header).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Ask for a tutor", "/student/requests"],
    ]);
  });

  it("jumps to all five sections, in the plan's order, and each one is there", async () => {
    const { container } = await open();
    const chips = within(screen.getByRole("navigation", { name: "On this page" })).getAllByRole("link");

    expect(chips.map((chip) => chip.textContent)).toEqual([
      "Your tutors",
      "Waiting on you",
      "Demos",
      "Shortlist",
      "Find a tutor",
    ]);
    for (const chip of chips) expect(container.querySelector(chip.getAttribute("href") as string)).not.toBeNull();
  });

  it("says what is empty when nothing waits and nobody is shortlisted, with one way on from each", async () => {
    const { container } = await open();

    const waiting = within(container.querySelector("#waiting") as HTMLElement);
    expect(waiting.getByText("No proposals yet")).toBeInTheDocument();
    expect(waiting.getByRole("link", { name: "Ask for a tutor" })).toHaveAttribute("href", "/student/requests");

    const shortlist = within(container.querySelector("#shortlist") as HTMLElement);
    expect(shortlist.getByText("Nobody on your shortlist yet")).toBeInTheDocument();
    expect(shortlist.getByRole("link", { name: "Find a tutor" })).toHaveAttribute("href", "#find");
  });

  it("shows a tutor's subject and working band as chips, with Message and Buy lessons", async () => {
    const { container } = await open();
    const card = within(container.querySelector("#your-tutors li") as HTMLElement);

    expect(card.getByText("Maths AA HL")).toBeInTheDocument();
    expect(card.getByText("Band 5 · 14 of 19 topics")).toBeInTheDocument();
    expect(card.getByRole("link", { name: "Message" })).toBeInTheDocument();
    expect(card.getByRole("link", { name: "Buy lessons" })).toHaveAttribute("href", "/payment/?tutor=priya-menon");
  });
});

describe("a search", () => {
  afterEach(() => {
    delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal;
  });

  it("lands on the results: the form and Clear filters both end in #find, and the shortlist survives", async () => {
    const { container } = await open({ subject: "maths-aa-hl", shortlist: "t-1" });

    // next/form drops the trailing slash when the app's trailingSlash flag is not set, as here.
    const form = container.querySelector("#find form") as HTMLFormElement;
    expect(form.getAttribute("action")).toMatch(/^\/student\/tutors\/?#find$/);
    expect(screen.getByRole("link", { name: "Clear 1 filter" })).toHaveAttribute(
      "href",
      "/student/tutors/?shortlist=t-1#find",
    );
  });

  it("keeps the other seven facets in a sheet inside the same form", async () => {
    const showModal = vi.fn();
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { value: showModal, configurable: true });
    const { container } = await open();

    const form = container.querySelector("#find form") as HTMLFormElement;
    const sheet = form.querySelector("dialog") as HTMLDialogElement;
    const names = (root: ParentNode) => [
      ...new Set([...root.querySelectorAll("[name]")].map((field) => field.getAttribute("name"))),
    ];

    expect(names(sheet)).toEqual(["grade", "city", "area", "language", "min", "max", "day", "from", "to"]);
    // In the open: the viewer's zone, the name box, and Subject, Level (curriculum) and Mode.
    expect(names(form).filter((name) => !names(sheet).includes(name))).toEqual([
      "tz",
      "q",
      "subject",
      "curriculum",
      "mode",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "More filters" }));
    expect(showModal).toHaveBeenCalledTimes(1);

    const send = [...sheet.querySelectorAll("button")].find((button) => button.textContent === "Show tutors");
    expect(send?.type).toBe("submit");
    expect(send?.form).toBe(form);
  });
});

describe("a directory card", () => {
  it("offers two actions, the name as the profile link, and a heart with its word", async () => {
    const { container } = await open();
    const card = container.querySelector("#tutor-t-1 article") as HTMLElement;

    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Free demo"]);
    const links = within(card).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/tutor-profile/priya-menon/",
      // The heart lands back on this card, not at the top of the page.
      "/student/tutors/?shortlist=t-1#tutor-t-1",
      "/payment/?tutor=priya-menon",
    ]);
    expect(links[2]).toHaveTextContent("Book & pay");

    // The word is on screen, not only read out.
    const heart = links[1] as HTMLElement;
    expect(heart.textContent).toBe("Shortlist Priya Menon");
    expect(heart.querySelector(".sr-only")?.textContent).toBe(" Priya Menon");
  });
});
