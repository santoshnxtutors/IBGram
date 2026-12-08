import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));
vi.mock("@/lib/auth/useCurrentUser", () => ({ useCurrentUser: () => ({ user: null }) }));
vi.mock("@/components/booking/BookDemoModal", () => ({ BookDemoModal: () => null }));

import { TutorQuickView } from "../TutorQuickView";

const tutor = {
  id: "t1",
  slug: "asha",
  name: "Asha Rao",
  subject: "Mathematics",
  grade: "IB DP",
  rating: 0,
  experience: "15 yrs",
  rate: "₹2000/hr",
  image: "",
  bio: "Teaches HL maths.",
};

describe("the tutor popup", () => {
  it("offers a free demo and the profile, and never shows a zero rating", () => {
    render(<TutorQuickView tutor={tutor} onClose={() => {}} usdPerInr={null} />);
    expect(screen.getByRole("button", { name: "Book a free demo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Full Profile/ })).toBeInTheDocument();
    expect(screen.queryByText("Rating")).not.toBeInTheDocument();
    expect(screen.queryByText("Reviews")).not.toBeInTheDocument();
  });
});
