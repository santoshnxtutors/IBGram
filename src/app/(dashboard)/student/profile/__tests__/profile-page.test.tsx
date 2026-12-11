import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * The profile form's three outcomes (docs/designstudent.md §7 and §9):
 *
 *   1. A failed read says so in §9's words, offers Try again, and shows no
 *      form — a blank form saved over a real profile would erase it.
 *   2. A save is confirmed by a toast, and "Browse tutors" appears beside
 *      Save. The first save says the team will be in touch.
 *   3. A refused save is said beside the Save button, where the press was.
 */

const h = vi.hoisted(() => ({
  fetchMyStudentProfile: vi.fn(),
  saveMyStudentProfile: vi.fn(),
}));

vi.mock("@/lib/student/profile", () => ({
  fetchMyStudentProfile: h.fetchMyStudentProfile,
  saveMyStudentProfile: h.saveMyStudentProfile,
  uploadStudentPhoto: vi.fn(),
}));
vi.mock("@/lib/auth/useCurrentUser", () => ({
  useCurrentUser: () => ({
    user: { accountType: "student", firstName: "Aarav", lastName: "Mehta", email: "aarav@example.com" },
    refresh: vi.fn(),
  }),
}));
vi.mock("@/components/dashboard/ViewingAs", () => ({
  NotWhileViewing: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const Page = (await import("../page")).default;

const PROFILE = {
  phone: "+971 50 123 4567",
  parentName: "",
  curriculum: "IB" as const,
  grade: "IB DP Year 1 (Grade 11)",
  dateOfBirth: "",
  school: "",
  subjects: ["Physics"],
  city: "Dubai",
  learningModes: ["online" as const],
  goals: "",
  status: "active",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the profile page", () => {
  it("shows no form when the read fails, and Try again loads it", async () => {
    h.fetchMyStudentProfile.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ profile: PROFILE });

    render(<Page />);

    expect(
      await screen.findByText("Couldn’t load your profile. Check your connection and try again."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("button", { name: "Save changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("City *")).toHaveValue("Dubai");
  });

  it("confirms a save with a toast", async () => {
    h.fetchMyStudentProfile.mockResolvedValue({ profile: PROFILE });
    h.saveMyStudentProfile.mockResolvedValue({ profile: PROFILE });

    render(<Page />);
    fireEvent.submit((await screen.findByRole("button", { name: "Save changes" })).closest("form")!);

    expect(await screen.findByText("Profile saved.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse tutors" })).toHaveAttribute("href", "/student/tutors/");
    expect(h.saveMyStudentProfile).toHaveBeenCalledWith(expect.objectContaining({ city: "Dubai", subjects: ["Physics"] }));
  });

  it("says the team will be in touch after the first save, and only then", async () => {
    h.fetchMyStudentProfile.mockResolvedValue({ profile: null });
    h.saveMyStudentProfile.mockResolvedValue({ profile: PROFILE });

    render(<Page />);
    const save = await screen.findByRole("button", { name: "Save profile" });
    expect(screen.queryByRole("link", { name: "Browse tutors" })).toBeNull();

    fireEvent.change(screen.getByLabelText(/Subjects you need help with/), { target: { value: "Physics" } });
    fireEvent.submit(save.closest("form")!);

    expect(await screen.findByText("Saved. Our team will contact you to match a tutor.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse tutors" })).toHaveAttribute("href", "/student/tutors/");

    fireEvent.submit(screen.getByRole("button", { name: "Save changes" }).closest("form")!);
    expect(await screen.findByText("Profile saved.")).toBeInTheDocument();
  });

  it("says why a save was refused beside the Save button", async () => {
    h.fetchMyStudentProfile.mockResolvedValue({ profile: null });

    render(<Page />);
    const save = await screen.findByRole("button", { name: "Save profile" });
    fireEvent.submit(save.closest("form")!);

    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("Add at least one subject you need help with.");
    expect(save.parentElement).toContainElement(error);
    expect(h.saveMyStudentProfile).not.toHaveBeenCalled();
  });
});
