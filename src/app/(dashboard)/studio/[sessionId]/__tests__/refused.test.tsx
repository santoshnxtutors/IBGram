import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Refused } from "../Refused";

/**
 * The refusal screen's way forward.
 *
 * Its two links were hardcoded to the student dashboard, and `page.tsx`
 * renders it for tutors too. A tutor arriving more than ten minutes early is
 * refused `too-early` — the commonest tutor refusal there is — and was sent to
 * a timetable that is not theirs, with "Message us" opening a student inbox.
 */

afterEach(cleanup);

/** `next/link` drops the trailing slash outside a real build; either form is the same page. */
const page = (path: string) => expect.stringMatching(new RegExp(`^${path}/?$`));

describe("Refused", () => {
  it("sends a refused tutor back to the tutor dashboard", () => {
    render(<Refused reason="too-early" message="The classroom opens ten minutes before the lesson starts." role="tutor" />);

    expect(screen.getByRole("link", { name: "My timetable" })).toHaveAttribute("href", page("/tutor/schedule"));
    expect(screen.getByRole("link", { name: "Message us" })).toHaveAttribute("href", page("/tutor/messages"));
  });

  it("keeps a student on theirs, and falls back there when no role came with the refusal", () => {
    // `getServerUser` has a null account type for staff, and the classroom
    // passes participant roles such as `parent`: neither has a tutor dashboard.
    for (const role of ["student", "parent", null, undefined]) {
      cleanup();
      render(<Refused reason="too-late" message="The classroom has closed for this lesson." role={role} />);
      expect(screen.getByRole("link", { name: "My timetable" })).toHaveAttribute("href", page("/student/schedule"));
    }
  });

  it("names a removal as a removal", () => {
    // `decideJoin` refuses `left-the-room` only for somebody a moderator put
    // out; leaving and coming back is ordinary. "You have left this class"
    // described the wrong person, over a body that said otherwise.
    render(<Refused reason="left-the-room" message="You were removed from this class." />);
    expect(screen.getByRole("heading", { name: "You were removed from this class" })).toBeInTheDocument();
  });
});
