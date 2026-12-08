import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

/**
 * The public "Book a Free Trial" modal and the demand desk.
 *
 *   1. **With a tutor**, the request goes to the backend as before, and the
 *      DemoRequest it returns is handed to the lead intake before the family
 *      sees "sent" — so the ask is owned within the click, not whenever
 *      somebody reads the request table.
 *   2. **Without a tutor**, the WhatsApp hand-off still opens, and the same
 *      enquiry is posted to /api/contact, the intake every public form uses.
 *   3. **A lead failure is not a booking failure.** The request exists either
 *      way; telling the family it failed would make them book twice.
 *   4. **Every open starts fresh.** The "sent" screen of the last tutor must not
 *      greet the next one (this used to be reset by a setState in an effect).
 */

const h = vi.hoisted(() => ({ createBooking: vi.fn(), recordDemoRequestLead: vi.fn() }));

vi.mock("@/lib/bookings/api", () => ({ createBooking: h.createBooking }));
vi.mock("@/lib/leads/demo-actions", () => ({ recordDemoRequestLead: h.recordDemoRequestLead }));

const { BookDemoModal } = await import("../BookDemoModal");

function fill() {
  fireEvent.change(screen.getByPlaceholderText("Student or parent name"), { target: { value: "Asha Rao" } });
  fireEvent.change(screen.getByPlaceholderText("+91 ..."), { target: { value: "+91 98100 00000" } });
  fireEvent.change(screen.getByPlaceholderText("e.g. Grade 10"), { target: { value: "Grade 11" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Board *" }), { target: { value: "IB (DP)" } });
  fireEvent.change(screen.getByPlaceholderText("e.g. Math, Physics"), { target: { value: "Physics" } });
}

const fetchMock = vi.fn();
const openMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.createBooking.mockResolvedValue({ booking: null, requestId: "req-1" });
  h.recordDemoRequestLead.mockResolvedValue({ ok: true });
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("open", openMock);
});

describe("BookDemoModal with a tutor", () => {
  it("books through the backend, then puts the request on the demand desk", async () => {
    render(<BookDemoModal open onClose={() => undefined} tutorId="tutor-1" tutorName="Priya Menon" />);
    fill();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Send request/ }));
    });

    expect(h.createBooking).toHaveBeenCalledWith(expect.objectContaining({ tutorId: "tutor-1", subject: "Physics" }));
    expect(h.recordDemoRequestLead).toHaveBeenCalledWith({ requestId: "req-1", sourcePage: "/" });
    expect(screen.getByText("Demo request sent")).toBeTruthy();
    // Booking with a tutor never opens WhatsApp or posts the contact form.
    expect(openMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still reports the request as sent when the lead call fails", async () => {
    h.recordDemoRequestLead.mockRejectedValue(new Error("network"));
    render(<BookDemoModal open onClose={() => undefined} tutorId="tutor-1" tutorName="Priya Menon" />);
    fill();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Send request/ }));
    });

    expect(screen.getByText("Demo request sent")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens on the form again, not on the last request's 'sent' screen", async () => {
    const { rerender } = render(<BookDemoModal open onClose={() => undefined} tutorId="tutor-1" />);
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Send request/ }));
    });
    expect(screen.getByText("Demo request sent")).toBeTruthy();

    rerender(<BookDemoModal open={false} onClose={() => undefined} tutorId="tutor-1" />);
    rerender(<BookDemoModal open onClose={() => undefined} tutorId="tutor-2" defaultSubject="Chemistry" />);

    expect(screen.queryByText("Demo request sent")).toBeNull();
    expect((screen.getByPlaceholderText("e.g. Math, Physics") as HTMLInputElement).value).toBe("Chemistry");
  });
});

describe("BookDemoModal without a tutor", () => {
  it("posts the enquiry to the contact intake and still opens WhatsApp", async () => {
    const onClose = vi.fn();
    render(<BookDemoModal open onClose={onClose} tutorName="Priya Menon" />);
    fill();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Send on WhatsApp/ }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/contact/");
    expect(init).toMatchObject({ method: "POST", keepalive: true });
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      name: "Asha Rao",
      phone: "+91 98100 00000",
      inquiryType: "Free trial class",
      sourcePage: "/",
    });
    expect(body.message).toContain("Subject(s): Physics");
    expect(body.message).toContain("Interested Tutor: Priya Menon");
    expect(openMock).toHaveBeenCalledWith(expect.stringContaining("https://wa.me/"), "_blank", "noopener,noreferrer");
    expect(onClose).toHaveBeenCalled();
    expect(h.createBooking).not.toHaveBeenCalled();
  });

  it("clips a long name and note to what the intake accepts, so the enquiry is not refused", async () => {
    render(<BookDemoModal open onClose={() => undefined} />);
    fill();
    fireEvent.change(screen.getByPlaceholderText("Student or parent name"), { target: { value: "A".repeat(400) } });
    fireEvent.change(screen.getByPlaceholderText("Any extra context (optional)"), { target: { value: "n".repeat(6000) } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Send on WhatsApp/ }));
    });

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.name).toHaveLength(160);
    expect(body.message.length).toBeLessThanOrEqual(5000);
    expect(body.message).toContain("Subject(s): Physics");
  });
});
