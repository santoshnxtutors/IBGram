import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * Profile strength on Account (docs/designstudent.md §7 and §9): a failed read
 * says what failed and offers Try again, and each missing item links to its
 * own field on the profile form.
 */

const h = vi.hoisted(() => ({ fetchMyStudentProfile: vi.fn() }));

vi.mock("@/lib/student/profile", () => ({ fetchMyStudentProfile: h.fetchMyStudentProfile }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { ProfileStrength } = await import("../_components/ProfileStrength");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ProfileStrength", () => {
  it("says the read failed in §9's words, and Try again reads it again", async () => {
    h.fetchMyStudentProfile.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      profile: {
        phone: "",
        parentName: "",
        curriculum: "IB",
        grade: "IB DP Year 1 (Grade 11)",
        dateOfBirth: "",
        school: "",
        subjects: ["Physics"],
        city: "Dubai",
        learningModes: ["online"],
        goals: "",
        status: "active",
      },
    });

    render(<ProfileStrength />);

    expect(
      await screen.findByText("Couldn’t load your profile strength. Check your connection and try again."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("60%")).toBeInTheDocument();
    expect(h.fetchMyStudentProfile).toHaveBeenCalledTimes(2);
    // The gaps link to their own fields; the filled ones are not links.
    expect(screen.getByRole("link", { name: "Add contact number" })).toHaveAttribute("href", "/student/profile#phone");
    expect(screen.getByRole("link", { name: "Add your goals" })).toHaveAttribute("href", "/student/profile#goals");
    expect(screen.queryByRole("link", { name: /subjects/i })).toBeNull();
  });
});
