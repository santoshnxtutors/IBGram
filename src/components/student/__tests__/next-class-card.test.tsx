/**
 * studentplan.md S0 names this file and asks it for four things:
 *
 * > join disabled until T−10m, enabled at T−10m, countdown correct across a
 * > day boundary, cancelled state renders the danger spine.
 *
 * All four are here, plus the cases that turn out to matter more than any of
 * them once a real account is on screen:
 *
 *   - **An unconfirmed class is never joinable**, however close it is. There
 *     is nobody on the other side of the link, and an enabled Join on one of
 *     those sends a fourteen-year-old into an empty room.
 *   - **The join control is a disabled `<button>`, not a styled `<a>`.** A
 *     link that looks live and refuses on click is worse than a greyed
 *     button, and a `pointer-events: none` link is still in the tab order and
 *     still followed by Enter.
 *   - **The day word is computed in a timezone**, not from a UTC offset. A
 *     Dubai student and a Delhi tutor read the same instant as their own
 *     local time — Phase S2 names a spec for it and this is where the rule
 *     starts.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  NextClassCard,
  NoNextClass,
  classEndsAt,
  clockLabel,
  dayGap,
  dayLabel,
  nextClassState,
  zoneLabel,
  JOIN_WINDOW_MS,
  type NextClass,
} from "../next-class-card";

/* -------------------------------------------------------------- fixtures */

/** 4:30pm IST on a Thursday, as an instant. */
const START = Date.parse("2026-11-26T11:00:00.000Z");

const CLASS: NextClass = {
  id: "c1",
  startsAt: new Date(START).toISOString(),
  subject: "Mathematics AA HL",
  tutorName: "Priya Menon",
  mode: "online",
  durationMins: 60,
  confirmed: true,
  joinUrl: "/studio/sess-1",
};

const joinControl = () => screen.getByRole("button", { name: /join class/i });
const joinLink = () => screen.queryByRole("link", { name: /join class/i });

/* --------------------------------------------------------- the join window */

describe("the join window", () => {
  it("is shut one second before T−10m", () => {
    const now = START - JOIN_WINDOW_MS - 1000;
    expect(nextClassState(CLASS, now)).toBe("scheduled");

    render(<NextClassCard klass={CLASS} now={now} timeZone="Asia/Kolkata" />);
    expect(joinControl()).toBeDisabled();
    expect(joinLink()).toBeNull();
  });

  it("opens exactly AT T−10m, not a moment later", () => {
    /**
     * The boundary is `>=`, and that is the assertion.
     *
     * Written `>` it is off by one tick, which is invisible in every manual
     * test — nobody clicks at the exact millisecond — and shows up as "the
     * button took a minute to go live" once the page ticks once a minute.
     */
    const now = START - JOIN_WINDOW_MS;
    expect(nextClassState(CLASS, now)).toBe("joinable");

    render(<NextClassCard klass={CLASS} now={now} timeZone="Asia/Kolkata" />);
    const link = joinLink();
    expect(link).not.toBeNull();
    expect(link).toHaveAttribute("href", "/studio/sess-1");
  });

  it("stays open through the lesson and shuts at the end", () => {
    expect(nextClassState(CLASS, START + 30 * 60_000)).toBe("joinable");
    // 60 minutes after the start, by `durationMins`.
    expect(nextClassState(CLASS, START + 60 * 60_000)).toBe("ended");
  });

  it("tells the student when it will open rather than only greying out", () => {
    // A disabled control with no explanation reads as broken. 4:20pm IST.
    render(
      <NextClassCard klass={CLASS} now={START - 60 * 60_000} timeZone="Asia/Kolkata" />,
    );
    expect(screen.getByText(/opens 4:20/i)).toBeInTheDocument();
  });

  it("refuses a class the tutor has not confirmed, even inside the window", () => {
    const unconfirmed = { ...CLASS, confirmed: false };
    expect(nextClassState(unconfirmed, START - 60_000)).toBe("unconfirmed");

    render(<NextClassCard klass={unconfirmed} now={START - 60_000} timeZone="Asia/Kolkata" />);
    expect(joinControl()).toBeDisabled();
    expect(screen.getByText(/waiting for your tutor to confirm/i)).toBeInTheDocument();
  });

  it("does not offer a live Join when there is nowhere to join", () => {
    // Inside the window, confirmed, but no `joinUrl`: a tutor with no login
    // and no external link yet. Saying so beats a link to nowhere.
    const noRoom = { ...CLASS, joinUrl: null };
    render(<NextClassCard klass={noRoom} now={START} timeZone="Asia/Kolkata" />);
    expect(joinControl()).toBeDisabled();
    expect(screen.getByText(/will send the class link/i)).toBeInTheDocument();
  });
});

/* ------------------------------------------------------- the day boundary */

describe("the countdown and the day word", () => {
  it("says TOMORROW across a day boundary, in the viewer's zone", () => {
    /**
     * The case the plan names, and the one a naive implementation fails.
     *
     * 11:00 UTC on the 26th is 4:30pm on the 26th in Delhi — but 11:00 UTC on
     * the 25th is 4:30pm on the 25th there, so the gap is one day either way.
     * The trap is a different zone: at 23:00 UTC on the 25th it is already
     * the 26th in Delhi, so a class at 11:00 UTC on the 26th is TODAY for a
     * Delhi reader and TOMORROW for a London one. Both are asserted.
     */
    const nightBefore = Date.parse("2026-11-25T23:00:00.000Z");

    expect(dayLabel(new Date(START), new Date(nightBefore), "Asia/Kolkata")).toBe("TODAY");
    expect(dayLabel(new Date(START), new Date(nightBefore), "Europe/London")).toBe("TOMORROW");
  });

  it("counts calendar days, not 24-hour blocks, across a DST change", () => {
    /**
     * London moves off BST at 02:00 on 25 October 2026. The day containing
     * that change is 25 hours long, so "tomorrow = now + 86,400,000ms" lands
     * back on the SAME date and the card says TODAY for a class that is not
     * today. Differencing the dates themselves is immune.
     */
    const beforeChange = Date.parse("2026-10-24T22:00:00.000Z"); // 23:00 BST, the 24th
    const afterChange = Date.parse("2026-10-25T22:00:00.000Z"); // 22:00 GMT, the 25th

    expect(dayGap(new Date(afterChange), new Date(beforeChange), "Europe/London")).toBe(1);
    expect(dayLabel(new Date(afterChange), new Date(beforeChange), "Europe/London")).toBe("TOMORROW");
  });

  it("shows a countdown inside 24 hours and none outside it", () => {
    const { unmount } = render(
      <NextClassCard klass={CLASS} now={START - 19 * 60 * 60_000} timeZone="Asia/Kolkata" />,
    );
    expect(screen.getByText(/in 19h/i)).toBeInTheDocument();
    unmount();

    // Three days out, a live countdown is noise — the date already says it.
    render(<NextClassCard klass={CLASS} now={START - 72 * 60 * 60_000} timeZone="Asia/Kolkata" />);
    expect(screen.queryByText(/^in \d/i)).toBeNull();
  });

  it("never hardcodes IST", () => {
    // The same instant, read by three people. If any of these is "IST", the
    // zone has been baked in somewhere.
    const delhi = zoneLabel(new Date(START), "Asia/Kolkata");
    const dubai = zoneLabel(new Date(START), "Asia/Dubai");
    const london = zoneLabel(new Date(START), "Europe/London");

    expect(delhi).toMatch(/IST|GMT\+5/);
    // Asserted as "not Delhi's" rather than as a literal: ICU names this one
    // "GST", and pinning the exact abbreviation of every zone would make this
    // test a record of one Node version's CLDR data rather than of our rule.
    expect(dubai).not.toBe(delhi);
    expect(london).not.toBe(delhi);
    expect(new Set([delhi, dubai, london]).size).toBe(3);

    expect(clockLabel(new Date(START), "Asia/Kolkata")).toBe("4:30 PM");
    expect(clockLabel(new Date(START), "Asia/Dubai")).toBe("3:00 PM");
  });
});

/* -------------------------------------------------------------- the spine */

describe("the spine", () => {
  const spineOf = (container: HTMLElement) =>
    container.querySelector("[data-state]")?.getAttribute("state") ??
    container.querySelector("[data-state]")?.getAttribute("data-state");

  it("is danger when the class is cancelled, and says nothing was charged", () => {
    const { container } = render(
      <NextClassCard klass={{ ...CLASS, cancelled: true }} now={START - 60_000} timeZone="Asia/Kolkata" />,
    );
    expect(spineOf(container)).toBe("danger");
    expect(screen.getByText(/cancelled/i)).toBeInTheDocument();
    // Money is the first thing a parent thinks about; it is answered unasked.
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
    // And there is no Join on a cancelled class at all, disabled or otherwise.
    expect(screen.queryByRole("button", { name: /join/i })).toBeNull();
  });

  it("is attention — not azure — while the tutor has not confirmed", () => {
    const { container } = render(
      <NextClassCard klass={{ ...CLASS, confirmed: false }} now={START - 60_000} timeZone="Asia/Kolkata" />,
    );
    expect(spineOf(container)).toBe("attention");
  });

  it("is active for a normal upcoming class", () => {
    const { container } = render(
      <NextClassCard klass={CLASS} now={START - 60 * 60_000} timeZone="Asia/Kolkata" />,
    );
    expect(spineOf(container)).toBe("active");
  });
});

/* ------------------------------------------------------- bad data and empty */

describe("bad data", () => {
  it("degrades to scheduled rather than throwing on an unreadable time", () => {
    // One bad row must not take the whole dashboard down.
    const broken = { ...CLASS, startsAt: "not a date" };
    expect(nextClassState(broken, START)).toBe("scheduled");

    render(<NextClassCard klass={broken} now={START} timeZone="Asia/Kolkata" />);
    expect(screen.getByText(/time to be confirmed/i)).toBeInTheDocument();
  });

  it("falls back to 60 minutes when a class carries no duration", () => {
    const noDuration: NextClass = { ...CLASS };
    delete noDuration.durationMins;
    expect(classEndsAt(noDuration)).toBe(START + 60 * 60_000);
  });

  it("prefers an explicit end over a duration", () => {
    const explicit = { ...CLASS, endsAt: new Date(START + 90 * 60_000).toISOString() };
    expect(classEndsAt(explicit)).toBe(START + 90 * 60_000);
  });
});

describe("with no next class", () => {
  it("is an invitation with one action, never an empty rectangle", () => {
    const { container } = render(<NoNextClass />);
    const section = within(container.querySelector("section")!);
    expect(section.getByRole("link", { name: /find a tutor/i })).toHaveAttribute(
      "href",
      "/student/tutors",
    );
    // §4.3: the same slot, so the top of Home does not jump between states.
    expect(container.querySelector("section")).toHaveAttribute("aria-label", "Your next class");
    // And the same navy as a booked class and as the skeleton it loads under.
    expect(container.querySelector("section")).toHaveClass("st-on-dark");
    expect(section.getByRole("link", { name: "Ask for a tutor" })).toHaveAttribute("href", "/student/requests");
  });
});
