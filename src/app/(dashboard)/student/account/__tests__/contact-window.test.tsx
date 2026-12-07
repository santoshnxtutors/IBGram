import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * The contact window from the student's side: the save, and the form it is
 * saved from. `contact-window.test.ts` in `src/lib/student` pins what a window
 * means; these pin what reaches the database and what the student is shown.
 *
 *   1. **Refused before the CHECK.** The database holds the same rules, and
 *      its refusal would reach the student as a raw Postgres error.
 *   2. **The session's row and nobody else's.** The form is a public POST, so
 *      nothing in it may name whose profile is written.
 *   3. **A new window starts in the zone the browser is in.** The server does
 *      not know where the family is; a default of India would be quietly wrong
 *      for every family in the Gulf, which is the bug the zone column exists
 *      to prevent.
 */

const db = vi.hoisted(() => ({ studentProfile: { updateMany: vi.fn() } }));
const h = vi.hoisted(() => ({ getServerUser: vi.fn(), revalidatePath: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("@/lib/student/payments", () => ({
  // Restated rather than imported, because the module it lives in is mocked.
  // Codes only, never a message.
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { saveContactWindow } = await import("../contact-actions");
const { ContactWindowForm } = await import("../_components/contact-window");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "stu_1", email: "aarav@example.com" });
  db.studentProfile.updateMany.mockResolvedValue({ count: 1 });
});

describe("saveContactWindow", () => {
  it("refuses a window that ends before it starts without touching the database", async () => {
    const result = await saveContactWindow(null, form({ from: "20:00", until: "16:00", timeZone: "Asia/Dubai" }));

    expect(result).toEqual({ ok: false, message: expect.stringContaining("later than the start time") });
    expect(db.studentProfile.updateMany).not.toHaveBeenCalled();
  });

  it("writes all three columns to the signed-in account, whatever the form says about whose", async () => {
    const result = await saveContactWindow(
      null,
      form({ from: "16:00", until: "20:00", timeZone: "Asia/Dubai", userId: "stu_2" }),
    );

    expect(result.ok).toBe(true);
    expect(db.studentProfile.updateMany).toHaveBeenCalledWith({
      where: { userId: "stu_1" },
      data: { contactFrom: "16:00", contactUntil: "20:00", contactTimezone: "Asia/Dubai" },
    });
    expect(h.revalidatePath).toHaveBeenCalledWith("/student/account");
  });

  it("removes the window as all three columns at once", async () => {
    // The CHECK refuses a zone left behind without its times.
    await saveContactWindow(null, form({ intent: "clear", from: "16:00", until: "20:00", timeZone: "Asia/Dubai" }));

    expect(db.studentProfile.updateMany.mock.calls[0]![0].data).toEqual({
      contactFrom: null,
      contactUntil: null,
      contactTimezone: null,
    });
  });

  it("tells a student with no profile where the window lives, instead of claiming it saved", async () => {
    db.studentProfile.updateMany.mockResolvedValue({ count: 0 });

    const result = await saveContactWindow(null, form({ from: "16:00", until: "20:00", timeZone: "Asia/Dubai" }));

    expect(result).toEqual({ ok: false, message: expect.stringContaining("phone number on your profile") });
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("ContactWindowForm", () => {
  it("starts a new window in the browser's own zone, with nothing to remove", () => {
    render(<ContactWindowForm saved={null} hasProfile />);

    expect(screen.getByLabelText("Your time zone")).toHaveValue(new Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(screen.getByLabelText("From")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Remove the window" })).toBeNull();
  });

  it("shows a saved window in its own zone, even one outside the usual list", () => {
    render(<ContactWindowForm saved={{ from: "16:00", until: "20:00", timeZone: "Europe/Paris" }} hasProfile />);

    expect(screen.getByLabelText("Your time zone")).toHaveValue("Europe/Paris");
    expect(screen.getByLabelText("From")).toHaveValue("16:00");
    expect(screen.getByLabelText("Until")).toHaveValue("20:00");
    expect(screen.getByRole("button", { name: "Remove the window" })).toBeInTheDocument();
  });

  it("offers no form to a student with no profile to keep it on", () => {
    render(<ContactWindowForm saved={null} hasProfile={false} />);

    expect(screen.getByText("Add your phone number first")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});
