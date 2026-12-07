import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BookDemoCta } from "@/components/booking/BookDemoCta";
import { useCurrentUser } from "../useCurrentUser";

/**
 * Who is signed in is asked once per page load. The hero CTA sits on every SEO page and used
 * to ask on mount; the header asked again a few seconds later; so did the tutor directory.
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const fetchMock = vi.fn<(url: string) => Promise<Response>>();
vi.stubGlobal("fetch", fetchMock);

function Probe() {
  const { user, loading } = useCurrentUser();
  return <p>{loading ? "…" : (user?.email ?? "guest")}</p>;
}

it("asks /api/auth/me once per page: never from the hero CTA on mount, and once for every other caller", async () => {
  // Phases share the page's module state, in this order.
  render(<BookDemoCta />);
  await act(async () => {});
  expect(fetchMock).not.toHaveBeenCalled();

  // Clicked while the backend is down: the guest path, and the failure is not kept.
  fetchMock.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
  fireEvent.click(screen.getByRole("button", { name: /book a demo/i }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/signup/?role=student&returnTo=%2Fstudent%2Ftutors%2F"));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  // The header and the tutor directory mount: one request between them.
  fetchMock.mockResolvedValue(Response.json({ success: true, data: { user: { id: "user_1", email: "ada@example.com" } } }));
  render(
    <>
      <Probe />
      <Probe />
    </>,
  );
  expect(await screen.findAllByText("ada@example.com")).toHaveLength(2);
  expect(fetchMock).toHaveBeenCalledTimes(2);

  // The CTA reuses that answer.
  fireEvent.click(screen.getByRole("button", { name: /book a demo/i }));
  await waitFor(() => expect(push).toHaveBeenLastCalledWith("/student/tutors/"));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
